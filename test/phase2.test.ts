import { describe, expect, it, vi } from "vitest";
import {
  createProbeIsolationSession,
  planProbeIsolation,
} from "../src/adapters/probe-isolation.js";
import { BackgroundWatchScheduler } from "../src/engine/scheduler.js";
import { SentinelService } from "../src/engine/service.js";
import { SentinelError } from "../src/shared/contracts.js";
import type { MihomoClient, MihomoProxyItem } from "../src/adapters/mihomo.js";
import type { ControllerStatus } from "../src/shared/models.js";

describe("probe isolation", () => {
  const proxies: Record<string, MihomoProxyItem> = {
    Proxy: { name: "Proxy", type: "Selector", now: "JP-01", all: ["JP-01", "US-01"] },
    PROBE_GROUP: { name: "PROBE_GROUP", type: "Selector", now: "US-01", all: ["JP-01", "US-01"] },
    AUTO_URL: { name: "AUTO_URL", type: "URLTest", now: "JP-01", all: ["JP-01", "US-01"] },
  };

  it("uses dedicated probe-group when configured and valid Selector", () => {
    const plan = planProbeIsolation(proxies, "Proxy", "PROBE_GROUP", "auto");
    expect(plan).toEqual({
      mode: "probe-group",
      probeGroup: "PROBE_GROUP",
      originalNode: "US-01",
    });
  });

  it("falls back to snapshot-rollback when probe group is non-Selector or mode forces rollback", () => {
    const nonSelector = planProbeIsolation(proxies, "Proxy", "AUTO_URL", "auto");
    expect(nonSelector).toEqual({
      mode: "snapshot-rollback",
      probeGroup: "Proxy",
      originalNode: "JP-01",
    });

    const forced = planProbeIsolation(proxies, "Proxy", "PROBE_GROUP", "snapshot-rollback");
    expect(forced.mode).toBe("snapshot-rollback");
    expect(forced.probeGroup).toBe("Proxy");
  });

  it("restores original node idempotently only after dirty selection", async () => {
    const calls: Array<[string, string]> = [];
    const mockClient = {
      selectProxy: async (group: string, node: string) => {
        calls.push([group, node]);
      },
    };
    const session = createProbeIsolationSession(mockClient, {
      mode: "snapshot-rollback",
      probeGroup: "Proxy",
      originalNode: "JP-01",
    });

    expect(await session.restore()).toBe(false);
    await session.selectForProbe("US-01");
    expect(await session.restore()).toBe(true);
    expect(await session.restore()).toBe(false);
    expect(calls).toEqual([
      ["Proxy", "US-01"],
      ["Proxy", "JP-01"],
    ]);
  });

  it("enforces strict probe-group mode and retries restore with error propagation on exhaustion", async () => {
    expect(() => planProbeIsolation(proxies, "Proxy", "", "probe-group")).toThrow(SentinelError);
    expect(() => planProbeIsolation(proxies, "Proxy", "Proxy", "probe-group")).toThrow(SentinelError);

    let attempts = 0;
    const flakyClient = {
      selectProxy: async (_g: string, node: string) => {
        if (node === "JP-01") {
          attempts += 1;
          if (attempts < 3) throw new Error("transient socket reset");
        }
      },
    };
    const s1 = createProbeIsolationSession(
      flakyClient,
      { mode: "snapshot-rollback", probeGroup: "Proxy", originalNode: "JP-01" },
      { maxRestoreAttempts: 3, restoreBackoffMs: 1 },
    );
    await s1.selectForProbe("US-01");
    expect(await s1.restore()).toBe(true);
    expect(attempts).toBe(3);

    // Exhausted retries throw RESTORE_FAILED and keep restored=false for subsequent retry
    let failCount = 0;
    const brokenClient = {
      selectProxy: async (_g: string, node: string) => {
        if (node === "JP-01") {
          failCount += 1;
          throw new Error("controller down");
        }
      },
    };
    const s2 = createProbeIsolationSession(
      brokenClient,
      { mode: "snapshot-rollback", probeGroup: "Proxy", originalNode: "JP-01" },
      { maxRestoreAttempts: 3, restoreBackoffMs: 1 },
    );
    await s2.selectForProbe("US-01");
    await expect(s2.restore()).rejects.toMatchObject({ code: "RESTORE_FAILED" });
    expect(failCount).toBe(3);
    // Calling restore() again still retries because restored was NOT prematurely set to true
    await expect(s2.restore()).rejects.toMatchObject({ code: "RESTORE_FAILED" });
    expect(failCount).toBe(6);
  });

  it("falls back to DIRECT during restore retries and uses true exponential backoff", async () => {
    const selected: string[] = [];
    const delays: number[] = [];
    const origSetTimeout = globalThis.setTimeout;
    const timeoutSpy = vi.spyOn(globalThis, "setTimeout").mockImplementation(((
      fn: (...args: unknown[]) => void,
      ms?: number,
    ) => {
      delays.push(Number(ms ?? 0));
      return origSetTimeout(fn, 0);
    }) as typeof setTimeout);
    try {
      let restoreCalls = 0;
      const client = {
        selectProxy: async (_g: string, node: string) => {
          selected.push(node);
          if (node === "JP-01") {
            restoreCalls += 1;
            if (restoreCalls < 4) throw new Error("transient controller error");
          }
        },
      };
      const session = createProbeIsolationSession(
        client,
        { mode: "probe-group", probeGroup: "PROBE_GROUP", originalNode: "JP-01" },
        { maxRestoreAttempts: 4, restoreBackoffMs: 100 },
      );
      await session.selectForProbe("US-01");
      expect(await session.restore()).toBe(true);
      // Intermediate state falls back to DIRECT after each failed restore before sleeping
      expect(selected).toEqual([
        "US-01",
        "JP-01",
        "DIRECT",
        "JP-01",
        "DIRECT",
        "JP-01",
        "DIRECT",
        "JP-01",
      ]);
      // True exponential sequence: 100ms, 200ms, 400ms (1x, 2x, 4x)
      expect(delays).toEqual([100, 200, 400]);
    } finally {
      timeoutSpy.mockRestore();
    }
  });

  it("flags skippedRestoreReason when dirty probe group has empty originalNode", async () => {
    const mockClient = { selectProxy: async () => {} };
    const session = createProbeIsolationSession(mockClient, {
      mode: "probe-group",
      probeGroup: "PROBE_GROUP",
      originalNode: "",
    });
    expect(session.skippedRestoreReason).toBeNull();
    await session.selectForProbe("US-01");
    expect(await session.restore()).toBe(false);
    expect(session.skippedRestoreReason).toBe("no-original-node");
  });
});

describe("BackgroundWatchScheduler", () => {
  it("runs periodic ticks, skips when busy, and supports live reconfigure & stop", () => {
    vi.useFakeTimers();
    try {
      let busy = false;
      let ticks = 0;
      const scheduler = new BackgroundWatchScheduler({
        isBusy: () => busy,
        onTick: () => {
          ticks += 1;
        },
      });

      scheduler.configure(true, 60);
      expect(scheduler.isRunning()).toBe(true);
      vi.advanceTimersByTime(60_000);
      expect(ticks).toBe(1);

      busy = true;
      vi.advanceTimersByTime(60_000);
      expect(ticks).toBe(1);

      busy = false;
      scheduler.configure(true, 120);
      expect(scheduler.getIntervalSec()).toBe(120);
      vi.advanceTimersByTime(60_000);
      expect(ticks).toBe(1);
      vi.advanceTimersByTime(60_000);
      expect(ticks).toBe(2);

      scheduler.stop();
      expect(scheduler.isRunning()).toBe(false);
      vi.advanceTimersByTime(240_000);
      expect(ticks).toBe(2);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("SentinelService manual switch & rollback integration", () => {
  it("verifies switched node, rolls back on failure, and records audit log", async () => {
    const selectCalls: Array<[string, string]> = [];
    let delayResult: number | null = 95;
    const mockClient = {
      resolved: {
        transport: "http" as const,
        endpoint: "http://127.0.0.1:9097",
        mixedProxyUrl: "http://127.0.0.1:7897",
      },
      selectProxy: async (group: string, node: string) => {
        selectCalls.push([group, node]);
      },
      testProxyDelay: async () => delayResult,
    } as unknown as MihomoClient;

    const status: ControllerStatus = {
      connected: true,
      transport: "http",
      endpoint: "http://127.0.0.1:9097",
      mihomoVersion: "v1.19.33",
      meta: true,
      mixedProxyUrl: "http://127.0.0.1:7897",
      groups: [{ name: "Proxy", type: "Selector", now: "JP-01", allCount: 2 }],
      activeGroup: "Proxy",
      currentNode: "JP-01",
    };

    const service = new SentinelService({
      discoverControllerFn: async () => ({ client: mockClient, status }),
    });

    const okDecision = await service.switchNode({ node: "US-01", verify: true });
    expect(okDecision.action).toBe("SWITCHED");
    expect(okDecision.verified).toBe(true);

    status.currentNode = "US-01";
    delayResult = null;
    const rollbackDecision = await service.switchNode({ node: "BAD-01", verify: true });
    expect(rollbackDecision.action).toBe("ROLLED_BACK");
    expect(rollbackDecision.verified).toBe(false);

    const audit = service.getAuditLog(10);
    expect(audit.total).toBe(2);
    expect(audit.entries[0]?.action).toBe("ROLLED_BACK");
    expect(audit.entries[1]?.action).toBe("SWITCHED");
    expect(selectCalls).toEqual([
      ["Proxy", "US-01"],
      ["Proxy", "BAD-01"],
      ["Proxy", "US-01"],
    ]);

    service.dispose();
  });
});
