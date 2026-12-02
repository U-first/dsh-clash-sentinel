/**
 * Transactional probe isolation for Mihomo proxy groups.
 * Supports:
 * - probe-group: uses a dedicated Selector group so active user traffic is untouched.
 * - snapshot-rollback: snapshots the target group's current node and guarantees rollback.
 */

import type { ProbeIsolationMode } from "../shared/models.js";
import { SentinelError } from "../shared/contracts.js";
import type { MihomoClient, MihomoProxyItem } from "./mihomo.js";

export type ResolvedIsolationMode = "probe-group" | "snapshot-rollback";

export interface ProbeIsolationPlan {
  mode: ResolvedIsolationMode;
  probeGroup: string;
  originalNode: string;
}

export function planProbeIsolation(
  proxies: Record<string, MihomoProxyItem>,
  targetGroup: string,
  configuredProbeGroup: string,
  requestedMode: ProbeIsolationMode,
): ProbeIsolationPlan {
  const target = proxies[targetGroup];
  const targetNow = target?.now ?? "";

  if (requestedMode !== "snapshot-rollback" && configuredProbeGroup.trim()) {
    const candidateName = configuredProbeGroup.trim();
    const candidate = proxies[candidateName];
    if (
      candidate &&
      candidate.name !== targetGroup &&
      candidate.type.toLowerCase() === "selector"
    ) {
      return {
        mode: "probe-group",
        probeGroup: candidate.name,
        originalNode: candidate.now ?? "",
      };
    }
  }

  if (requestedMode === "probe-group") {
    throw new SentinelError(
      "ISOLATION_UNAVAILABLE",
      `Explicit probe-group isolation requires a dedicated Selector group different from active group "${targetGroup}"`,
      422,
    );
  }

  return {
    mode: "snapshot-rollback",
    probeGroup: targetGroup,
    originalNode: targetNow,
  };
}

export type ProbeRestoreSkipReason = "no-original-node" | null;

export interface ProbeIsolationSession {
  readonly plan: ProbeIsolationPlan;
  readonly skippedRestoreReason: ProbeRestoreSkipReason;
  selectForProbe(nodeName: string): Promise<void>;
  restore(): Promise<boolean>;
}

export interface ProbeIsolationSessionOptions {
  maxRestoreAttempts?: number;
  restoreBackoffMs?: number;
}

export function createProbeIsolationSession(
  client: Pick<MihomoClient, "selectProxy">,
  plan: ProbeIsolationPlan,
  opts: ProbeIsolationSessionOptions = {},
): ProbeIsolationSession {
  const maxAttempts = Math.max(1, opts.maxRestoreAttempts ?? 3);
  const backoffMs = Math.max(0, opts.restoreBackoffMs ?? 150);
  let dirty = false;
  let restored = false;
  let skippedRestoreReason: ProbeRestoreSkipReason = null;

  return {
    plan,
    get skippedRestoreReason() {
      return skippedRestoreReason;
    },
    async selectForProbe(nodeName: string): Promise<void> {
      dirty = true;
      restored = false;
      skippedRestoreReason = null;
      await client.selectProxy(plan.probeGroup, nodeName);
    },
    async restore(): Promise<boolean> {
      if (!dirty || restored) {
        return false;
      }
      if (!plan.originalNode) {
        skippedRestoreReason = "no-original-node";
        return false;
      }
      let lastError: unknown = null;
      const canFallbackDirect = plan.originalNode.toUpperCase() !== "DIRECT";
      for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
        try {
          await client.selectProxy(plan.probeGroup, plan.originalNode);
          restored = true;
          return true;
        } catch (err) {
          lastError = err;
          if (canFallbackDirect) {
            await client.selectProxy(plan.probeGroup, "DIRECT").catch(() => {});
          }
          if (attempt + 1 < maxAttempts && backoffMs > 0) {
            const delayMs = backoffMs * 2 ** attempt;
            await new Promise<void>((r) => {
              const timer = setTimeout(r, delayMs);
              timer.unref?.();
            });
          }
        }
      }
      const detail = lastError instanceof Error ? lastError.message : String(lastError);
      throw new SentinelError(
        "RESTORE_FAILED",
        `Failed to restore group "${plan.probeGroup}" to "${plan.originalNode}" after ${maxAttempts} attempts: ${detail}`,
        500,
      );
    },
  };
}
