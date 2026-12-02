/**
 * Stateful Sentinel service coordinating Mihomo discovery, single-flight runs,
 * SSE event streaming, config updates, manual switching, and persistence.
 */

import crypto from "node:crypto";
import type {
  ControllerStatus,
  HealthCheckState,
  NodeEvaluation,
  RunPhase,
  RunProgress,
  RunSummary,
  SentinelAlert,
  SentinelConfig,
  SentinelConfigDisplay,
  SentinelSnapshot,
  SwitchDecision,
} from "../shared/models.js";
import type {
  RunEvaluateRequest,
  SentinelConfigPatch,
  SentinelStreamEvent,
  SwitchNodeRequest,
} from "../shared/contracts.js";
import { DEFAULT_CONFIG, PLUGIN_VERSION } from "../shared/presets.js";
import {
  SentinelError,
  redactSecret,
  validateControllerUrl,
  validateProxyUrl,
} from "../shared/contracts.js";
import {
  createDisconnectedStatus,
  discoverController,
  type MihomoClient,
} from "../adapters/mihomo.js";
import {
  EngineStateStore,
  ExitIpRiskCache,
  type PersistedEngineState,
} from "./cache.js";
import {
  runEvaluationPipeline,
  sortAndRankEvaluations,
  type ProbeEndpointOverrides,
} from "./pipeline.js";
import { BackgroundWatchScheduler } from "./scheduler.js";

const MAX_RECENT_ALERTS = 20;

export interface SentinelPersistence {
  saveConfig?: (config: SentinelConfig) => Promise<void> | void;
  saveState?: (state: PersistedEngineState) => Promise<void> | void;
  saveSecret?: (secret: string | null) => Promise<void> | void;
}

export interface SentinelServiceInit {
  config?: Partial<SentinelConfig>;
  controllerSecret?: string;
  state?: Partial<PersistedEngineState>;
  persistence?: SentinelPersistence;
  discoverControllerFn?: typeof discoverController;
  probeEndpoints?: ProbeEndpointOverrides;
  healthCheckIntervalSec?: number;
}

export class SentinelService {
  private config: SentinelConfig;
  private controllerSecret: string | undefined;
  private readonly persistence: SentinelPersistence;
  private readonly discoverFn: typeof discoverController;
  private readonly probeEndpoints?: ProbeEndpointOverrides;
  private readonly healthCheckIntervalSec: number;
  private readonly store = new EngineStateStore();
  private readonly riskCache = new ExitIpRiskCache();
  private readonly subscribers = new Set<(event: SentinelStreamEvent) => void>();
  private readonly scheduler: BackgroundWatchScheduler;

  private phase: RunPhase = "IDLE";
  private progress: RunProgress | null = null;
  private controller: ControllerStatus;
  private evaluations: NodeEvaluation[] = [];
  private lastDecision: SwitchDecision | null = null;
  private lastSummary: RunSummary | null = null;
  private lastError: string | null = null;
  private lastRunAt: number | null = null;
  private activeAbort: AbortController | null = null;
  private activeClient: MihomoClient | null = null;
  private disposed = false;
  private healthChecking = false;
  private health: HealthCheckState = {
    lastCheckedAt: null,
    healthy: null,
    latencyMs: null,
    consecutiveFailures: 0,
    node: null,
  };
  private recentAlerts: SentinelAlert[] = [];

  constructor(init: SentinelServiceInit = {}) {
    this.config = { ...DEFAULT_CONFIG, ...init.config };
    this.controllerSecret = init.controllerSecret?.trim() || undefined;
    this.persistence = init.persistence ?? {};
    this.discoverFn = init.discoverControllerFn ?? discoverController;
    this.probeEndpoints = init.probeEndpoints;
    this.healthCheckIntervalSec = init.healthCheckIntervalSec ?? 60;
    this.store.hydrate(init.state);
    this.controller = createDisconnectedStatus(this.config.mixedProxyUrl, "Not connected yet");
    this.scheduler = new BackgroundWatchScheduler({
      isBusy: () => this.activeAbort !== null || this.healthChecking,
      onTick: async () => {
        await this.runEvaluate({});
      },
      onHealthTick: async () => {
        await this.runHealthCheck();
      },
    });
    this.scheduler.configure(
      this.config.backgroundWatchEnabled,
      this.config.backgroundWatchIntervalSec,
      this.healthCheckIntervalSec,
    );
  }

  private getDisplayConfig(): SentinelConfigDisplay {
    return {
      ...this.config,
      hasControllerSecret: Boolean(this.controllerSecret),
    };
  }

  getSnapshot(): SentinelSnapshot {
    return {
      pluginVersion: PLUGIN_VERSION,
      phase: this.phase,
      progress: this.progress,
      controller: { ...this.controller, groups: [...this.controller.groups] },
      config: this.getDisplayConfig(),
      evaluations: [...this.evaluations],
      lastDecision: this.lastDecision,
      lastSummary: this.lastSummary,
      lastError: this.lastError,
      lastRunAt: this.lastRunAt,
      auditLogCount: this.store.getAuditCount(),
      health: { ...this.health },
      recentAlerts: [...this.recentAlerts],
    };
  }

  private pushAlert(input: Omit<SentinelAlert, "id" | "timestamp">): SentinelAlert {
    const alert: SentinelAlert = {
      id: crypto.randomUUID().slice(0, 8),
      timestamp: Date.now(),
      ...input,
    };
    this.recentAlerts.unshift(alert);
    if (this.recentAlerts.length > MAX_RECENT_ALERTS) {
      this.recentAlerts.length = MAX_RECENT_ALERTS;
    }
    this.emit({ type: "alert", alert });
    return alert;
  }

  getAuditLog(limit = 50): { entries: SwitchDecision[]; total: number } {
    return {
      entries: this.store.getAuditLog(limit),
      total: this.store.getAuditCount(),
    };
  }

  subscribe(listener: (event: SentinelStreamEvent) => void): () => void {
    this.subscribers.add(listener);
    return () => {
      this.subscribers.delete(listener);
    };
  }

  private emit(event: SentinelStreamEvent): void {
    for (const listener of this.subscribers) {
      try {
        listener(event);
      } catch {
        // isolate listener errors
      }
    }
  }

  isDisposed(): boolean {
    return this.disposed;
  }

  isRunning(): boolean {
    return this.activeAbort !== null;
  }

  private assertActive(): void {
    if (this.disposed) {
      throw new SentinelError("DISPOSED", "Clash Sentinel service has been disposed", 503);
    }
  }

  private async connectClient(signal?: AbortSignal): Promise<MihomoClient> {
    this.assertActive();
    const { client, status } = await this.discoverFn(
      {
        mode: this.config.controllerMode,
        controllerUrl: this.config.controllerUrl,
        controllerPipe: this.config.controllerPipe,
        controllerSecret: this.controllerSecret,
        allowRemoteController: this.config.allowRemoteController,
        mixedProxyUrl: this.config.mixedProxyUrl,
      },
      this.config.targetGroup || undefined,
      signal,
    );
    if (this.disposed) {
      client.destroy?.();
      throw new SentinelError("DISPOSED", "Clash Sentinel service has been disposed", 503);
    }
    if (this.activeClient && this.activeClient !== client) {
      this.activeClient.destroy?.();
    }
    this.activeClient = client;
    this.controller = status;
    return client;
  }

  async refreshController(): Promise<ControllerStatus> {
    if (this.disposed) return this.controller;
    try {
      await this.connectClient();
      if (this.disposed) return this.controller;
      this.lastError = null;
    } catch (err) {
      if (this.disposed) return this.controller;
      const raw = err instanceof Error ? err.message : String(err);
      const msg = redactSecret(raw, this.controllerSecret);
      this.controller = createDisconnectedStatus(this.config.mixedProxyUrl, msg);
      this.lastError = msg;
    }
    this.emit({ type: "snapshot", snapshot: this.getSnapshot() });
    return this.controller;
  }

  async updateConfig(patch: SentinelConfigPatch): Promise<SentinelConfigDisplay> {
    this.assertActive();
    const { controllerSecret, clearControllerSecret, ...rest } = patch;
    const nextConfig: SentinelConfig = { ...this.config, ...rest };

    if (rest.controllerUrl !== undefined || rest.allowRemoteController !== undefined) {
      const check = validateControllerUrl(
        nextConfig.controllerUrl,
        nextConfig.allowRemoteController,
      );
      if (!check.ok) {
        throw new SentinelError("VALIDATION_ERROR", check.error, 400);
      }
      nextConfig.controllerUrl = check.normalized;
    }

    if (rest.mixedProxyUrl !== undefined || rest.allowRemoteController !== undefined) {
      const check = validateProxyUrl(
        nextConfig.mixedProxyUrl,
        nextConfig.allowRemoteController,
      );
      if (!check.ok) {
        throw new SentinelError("VALIDATION_ERROR", check.error, 400);
      }
      nextConfig.mixedProxyUrl = check.normalized;
    }

    this.config = nextConfig;
    this.scheduler.configure(
      this.config.backgroundWatchEnabled,
      this.config.backgroundWatchIntervalSec,
      this.healthCheckIntervalSec,
    );
    await this.persistence.saveConfig?.(this.config);

    if (clearControllerSecret) {
      this.controllerSecret = undefined;
      await this.persistence.saveSecret?.(null);
    } else if (controllerSecret !== undefined) {
      const trimmed = controllerSecret.trim();
      this.controllerSecret = trimmed || undefined;
      await this.persistence.saveSecret?.(this.controllerSecret ?? null);
    }

    this.emit({ type: "snapshot", snapshot: this.getSnapshot() });
    return this.getDisplayConfig();
  }

  async pinNode(node: string | null): Promise<SentinelSnapshot> {
    const normalized = node?.trim() || null;
    this.config = { ...this.config, pinnedNode: normalized };
    await this.persistence.saveConfig?.(this.config);
    if (this.evaluations.length > 0 && this.controller.currentNode) {
      this.evaluations = sortAndRankEvaluations(
        this.evaluations,
        this.controller.currentNode,
        this.config.pinnedNode,
      );
    }
    const snapshot = this.getSnapshot();
    this.emit({ type: "snapshot", snapshot });
    return snapshot;
  }

  cancelRun(): boolean {
    if (!this.activeAbort) return false;
    this.activeAbort.abort();
    return true;
  }

  async switchNode(req: SwitchNodeRequest): Promise<SwitchDecision> {
    const client = await this.connectClient();
    const group = req.group || this.controller.activeGroup || this.config.targetGroup;
    if (!group) {
      throw new Error("No active proxy group available to switch");
    }
    const previousNode = this.controller.currentNode ?? "";
    const now = Date.now();
    await client.selectProxy(group, req.node);

    let verified: boolean | undefined;
    let action: SwitchDecision["action"] = "SWITCHED";
    let reason = req.reason?.trim() || `Manual switch to ${req.node}`;

    if (req.verify !== false) {
      const delay = await client.testProxyDelay(req.node);
      if (delay === null && previousNode && previousNode !== req.node) {
        await client.selectProxy(group, previousNode).catch(() => {});
        verified = false;
        action = "ROLLED_BACK";
        reason = `Verification failed on ${req.node}; rolled back to ${previousNode}`;
      } else {
        verified = delay !== null;
      }
    }

    const fromEval = this.evaluations.find((e) => e.name === previousNode);
    const toEval = this.evaluations.find((e) => e.name === req.node);
    const fromScore = fromEval?.score.total ?? null;
    const toScore = toEval?.score.total ?? null;
    const scoreDelta =
      fromScore !== null && toScore !== null
        ? Math.round((toScore - fromScore) * 10) / 10
        : 0;

    const decision: SwitchDecision = {
      action,
      group,
      fromNode: previousNode,
      toNode: req.node,
      fromScore,
      toScore,
      scoreDelta,
      reason,
      failoverBypass: false,
      verified,
      timestamp: now,
    };

    this.store.recordDecision(decision);
    this.lastDecision = decision;
    const finalNode = action === "ROLLED_BACK" ? previousNode : req.node;
    this.controller = { ...this.controller, activeGroup: group, currentNode: finalNode };
    if (this.evaluations.length > 0) {
      this.evaluations = sortAndRankEvaluations(
        this.evaluations,
        finalNode,
        this.config.pinnedNode,
      );
    }
    await this.persistence.saveState?.(this.store.serialize());
    if (decision.action === "ROLLED_BACK") {
      this.pushAlert({
        kind: "rollback",
        severity: "warning",
        title: "节点切换验证失败，已自动回滚",
        message: decision.reason,
        group: decision.group,
        fromNode: decision.fromNode,
        toNode: decision.toNode,
      });
    }
    this.emit({ type: "decision", runId: "manual", decision });
    this.emit({ type: "snapshot", snapshot: this.getSnapshot() });
    return decision;
  }

  async runHealthCheck(): Promise<HealthCheckState> {
    if (this.healthChecking || this.activeAbort !== null) {
      return { ...this.health };
    }
    this.healthChecking = true;
    const now = Date.now();
    try {
      const client = await this.connectClient();
      const currentNode = this.controller.currentNode;
      if (!currentNode) {
        this.health = {
          lastCheckedAt: now,
          healthy: null,
          latencyMs: null,
          consecutiveFailures: 0,
          node: null,
          reason: "No active proxy node",
        };
        this.emit({ type: "health", health: { ...this.health } });
        return { ...this.health };
      }

      const delay = await client.testProxyDelay(currentNode);
      if (delay !== null) {
        this.health = {
          lastCheckedAt: now,
          healthy: true,
          latencyMs: delay,
          consecutiveFailures: 0,
          node: currentNode,
        };
        this.emit({ type: "health", health: { ...this.health } });
        return { ...this.health };
      }

      const failures =
        this.health.node === currentNode ? this.health.consecutiveFailures + 1 : 1;
      this.health = {
        lastCheckedAt: now,
        healthy: false,
        latencyMs: null,
        consecutiveFailures: failures,
        node: currentNode,
        reason: `节点 ${currentNode} 连续 ${failures} 次探测超时/不可达`,
      };
      this.emit({ type: "health", health: { ...this.health } });

      const threshold = Math.max(1, this.config.healthWatchFailureThreshold);
      if (failures >= threshold) {
        this.pushAlert({
          kind: "health-degraded",
          severity: "warning",
          title: "当前代理节点健康异常",
          message:
            this.config.backgroundFailoverEnabled && !this.config.pinnedNode
              ? `${currentNode} 连续 ${failures} 次不可达，正在触发自动 Failover 评估`
              : `${currentNode} 连续 ${failures} 次不可达，建议手动测优切换`,
          group: this.controller.activeGroup ?? undefined,
          fromNode: currentNode,
        });

        if (this.config.backgroundFailoverEnabled && !this.config.pinnedNode) {
          this.healthChecking = false;
          try {
            await this.runEvaluate({ autoSwitch: true });
          } catch {
            // evaluation error already emitted via SSE
          }
          return { ...this.health };
        }
      }

      return { ...this.health };
    } catch (err) {
      const raw = err instanceof Error ? err.message : String(err);
      const msg = redactSecret(raw, this.controllerSecret);
      this.health = {
        lastCheckedAt: now,
        healthy: false,
        latencyMs: null,
        consecutiveFailures: this.health.consecutiveFailures + 1,
        node: this.controller.currentNode,
        reason: msg,
      };
      this.emit({ type: "health", health: { ...this.health } });
      return { ...this.health };
    } finally {
      this.healthChecking = false;
    }
  }

  async runEvaluate(req: RunEvaluateRequest = {}): Promise<SentinelSnapshot> {
    this.assertActive();
    if (this.activeAbort) {
      throw new SentinelError("RUN_IN_PROGRESS", "An evaluation run is already in progress", 409);
    }
    const abortController = new AbortController();
    this.activeAbort = abortController;
    const runId = crypto.randomUUID().slice(0, 8);
    this.phase = "DISCOVERING";
    this.lastError = null;
    this.emit({ type: "snapshot", snapshot: this.getSnapshot() });

    try {
      const client = await this.connectClient(abortController.signal);
      const result = await runEvaluationPipeline({
        runId,
        client,
        config: this.config,
        store: this.store,
        riskCache: this.riskCache,
        overrideGroup: req.group,
        overrideProfile: req.profile,
        overrideAutoSwitch: req.autoSwitch,
        forceSwitch: req.forceSwitch,
        bypassCache: req.bypassCache,
        overrideTopK: req.topK,
        probeEndpoints: this.probeEndpoints,
        signal: abortController.signal,
        onProgress: (progress) => {
          this.phase = progress.phase;
          this.progress = progress;
          this.emit({ type: "progress", progress });
        },
      });

      this.evaluations = result.evaluations;
      this.lastDecision = result.decision;
      this.lastSummary = result.summary;
      this.lastRunAt = result.summary.finishedAt;
      this.controller = {
        ...this.controller,
        activeGroup: result.group,
        currentNode: result.currentNode,
      };
      this.phase = result.decision.action === "ROLLED_BACK" ? "ROLLED_BACK" : "DONE";
      if (result.decision.action === "SWITCHED" && result.decision.failoverBypass) {
        this.health = {
          lastCheckedAt: Date.now(),
          healthy: true,
          latencyMs: null,
          consecutiveFailures: 0,
          node: result.currentNode,
        };
        this.pushAlert({
          kind: "failover",
          severity: "info",
          title: "已自动 Failover 切换至健康节点",
          message: `${result.decision.fromNode} → ${result.decision.toNode}（${result.decision.reason}）`,
          group: result.decision.group,
          fromNode: result.decision.fromNode,
          toNode: result.decision.toNode,
        });
      } else if (result.decision.action === "ROLLED_BACK") {
        this.pushAlert({
          kind: "rollback",
          severity: "warning",
          title: "自动切换验证失败，已回滚",
          message: result.decision.reason,
          group: result.decision.group,
          fromNode: result.decision.fromNode,
          toNode: result.decision.toNode,
        });
      }
      const isolationCheckSkipped =
        result.summary.degradedProviders.includes("ISOLATION_CHECK_SKIPPED");
      if (result.summary.isolationDegraded || isolationCheckSkipped) {
        const probeLabel = this.config.probeGroup || result.group;
        this.pushAlert({
          kind: "isolation-degraded",
          severity: "warning",
          title: isolationCheckSkipped
            ? result.summary.isolationDegraded
              ? "Probe Group 隔离自检失败，已降级为仅初筛"
              : "Probe Group 隔离自检已跳过"
            : "Probe Group 隔离未生效，已回滚",
          message: isolationCheckSkipped
            ? result.summary.isolationDegraded
              ? `无法获取基线出口 IP，探针组 "${probeLabel}" 隔离自检不可用，已保守跳过深测。`
              : `探针组 "${probeLabel}" 缺少可对照的不同候选节点，本次跳过了隔离自检。`
            : `探测流量未经过探针组 "${probeLabel}"，请检查 Clash 分流规则或改用快照回滚模式。`,
          group: result.group,
        });
      }
      if (result.summary.degradedProviders.includes("PROBE_RESTORE_SKIPPED_NO_ORIGINAL")) {
        this.pushAlert({
          kind: "restore-failed",
          severity: "warning",
          title: "探针组缺少初始节点，未能恢复",
          message: `探针组 "${this.config.probeGroup || result.group}" 探前未选中任何节点，探测后无法自动恢复原状。`,
          group: result.group,
        });
      }
      await this.persistence.saveState?.(this.store.serialize());
      this.emit({ type: "decision", runId, decision: result.decision });
      this.emit({ type: "summary", runId, summary: result.summary });
      this.emit({ type: "snapshot", snapshot: this.getSnapshot() });
      return this.getSnapshot();
    } catch (err) {
      const raw = err instanceof Error ? err.message : String(err);
      const msg = redactSecret(raw, this.controllerSecret);
      if (abortController.signal.aborted || msg === "Cancelled") {
        this.phase = "CANCELLED";
        this.lastError = "Evaluation cancelled";
        this.emit({ type: "error", runId, message: this.lastError });
        this.emit({ type: "snapshot", snapshot: this.getSnapshot() });
        throw new SentinelError("CANCELLED", this.lastError, 499);
      }
      this.phase = "ERROR";
      this.lastError = msg;
      if (err instanceof SentinelError && err.code === "RESTORE_FAILED") {
        this.pushAlert({
          kind: "restore-failed",
          severity: "error",
          title: "探针组恢复原节点失败",
          message: msg,
          group: this.controller.activeGroup ?? undefined,
        });
      }
      this.emit({ type: "error", runId, message: this.lastError });
      this.emit({ type: "snapshot", snapshot: this.getSnapshot() });
      if (err instanceof SentinelError) {
        throw new SentinelError(err.code, msg, err.httpStatus);
      }
      throw new Error(msg);
    } finally {
      this.activeAbort = null;
    }
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.scheduler.stop();
    this.activeAbort?.abort();
    this.activeAbort = null;
    this.activeClient?.destroy?.();
    this.activeClient = null;
    this.riskCache.clear();
    this.subscribers.clear();
  }
}
