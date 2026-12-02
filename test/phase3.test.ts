import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

vi.mock("react", () => {
  class Component {
    props: unknown;
    state: unknown;
    constructor(props: unknown) {
      this.props = props;
    }
  }
  const reactStub = {
    Component,
    Fragment: Symbol.for("react.fragment"),
    createElement: () => null,
    useEffect: () => {},
    useState: (initial: unknown) => [initial, () => {}],
    useCallback: (fn: unknown) => fn,
  };
  return { default: reactStub, ...reactStub };
});

import { SentinelService } from "../src/engine/service.js";
import { probeAiTargets } from "../src/adapters/ai-probe.js";
import type { SentinelStreamEvent } from "../src/shared/contracts.js";
import {
  parseProxyCheckArgs,
  registerSentinelCommands,
  type DshCommandDefinition,
} from "../src/host/commands.js";
import { registerSentinelTools, type DshToolDefinition } from "../src/host/tools.js";
import { extractToolBlockState } from "../src/client/toolviews.js";
import { apply as applyClient } from "../src/client/index.js";
import {
  COMMAND_PROXY_CHECK_NAME,
  TOOL_EVALUATE_NAME,
  TOOL_STATUS_NAME,
  TOOL_SWITCH_NAME,
} from "../src/shared/presets.js";
import { closeServer, createMockHarness, listenServer } from "./mock-harness.js";

describe("Phase 3 end-to-end integration & DSH synergy", () => {
  const harness = createMockHarness();
  let mihomoPort = 0;
  let proxyPort = 0;
  let service: SentinelService;

  beforeAll(async () => {
    mihomoPort = await listenServer(harness.mihomoServer);
    proxyPort = await listenServer(harness.proxyServer);
    service = new SentinelService({
      config: {
        controllerMode: "http",
        controllerUrl: `http://127.0.0.1:${mihomoPort}`,
        mixedProxyUrl: `http://127.0.0.1:${proxyPort}`,
        targetGroup: "PROXY",
        probeGroup: "PROBE_GROUP",
        isolationMode: "probe-group",
        profile: "ai-guard",
        autoSwitch: false,
        topK: 10,
        latencyRounds: 2,
        cooldownSec: 0,
        hysteresisDelta: 5,
        backgroundFailoverEnabled: true,
        healthWatchFailureThreshold: 2,
      },
      probeEndpoints: {
        risk: {
          cfTraceUrl: "http://mock.local/cf-trace",
          ippureUrl: "http://mock.local/ippure",
          ipinfoUrl: "http://mock.local/ipinfo",
        },
        ai: {
          claude: "http://mock.local/ai/claude",
          openai: "http://mock.local/ai/openai",
          gemini: "http://mock.local/ai/gemini",
          github: "http://mock.local/ai/github",
        },
      },
    });
  });

  afterAll(async () => {
    service.dispose();
    await closeServer(harness.mihomoServer);
    await closeServer(harness.proxyServer);
  });

  it("runs full funnel evaluation with probe-group isolation, exit-IP dedup, and IPPure 429 degradation", async () => {
    const snap = await service.runEvaluate({ profile: "ai-guard", autoSwitch: false });

    expect(snap.phase).toBe("DONE");
    expect(snap.lastSummary?.isolationModeUsed).toBe("probe-group");
    expect(snap.lastSummary?.isolationDegraded).toBe(false);
    expect(snap.lastSummary?.totalNodes).toBe(6);
    expect(snap.lastSummary?.filteredOutCount).toBe(1);
    expect(snap.lastSummary?.screenedCount).toBe(5);
    expect(snap.lastSummary?.deepProbedCount).toBe(4);
    expect(snap.lastSummary?.uniqueExitIps).toBe(3);
    expect(snap.lastSummary?.exitIpCacheHits).toBeGreaterThanOrEqual(1);
    expect(snap.lastSummary?.degradedProviders).toContain("ippure");

    // P1-5: getSnapshot returns a fresh shallow copy of evaluations (no internal reference leak)
    const snapCopy = service.getSnapshot();
    expect(snapCopy.evaluations).not.toBe(snap.evaluations);
    snapCopy.evaluations.pop();
    expect(service.getSnapshot().evaluations).toHaveLength(snap.evaluations.length);

    // Shared exit IP 198.51.100.22 hits IPPure once and AI targets (4) once across node-shared-a & node-shared-b
    expect(harness.ippureHitsByIp.get("198.51.100.22")).toBe(1);
    expect(harness.aiHitsByIp.get("198.51.100.22")).toBe(4);

    // Ranking, deepProbed/riskProbed/aiProbed markers, ai-guard hard cap, degraded risk confidence, and unreachable disqualification
    expect(snap.evaluations[0]?.name).toBe("node-best");
    expect(snap.evaluations[0]?.deepProbed).toBe(true);
    expect(snap.evaluations[0]?.riskProbed).toBe(true);
    expect(snap.evaluations[0]?.aiProbed).toBe(true);
    expect(snap.evaluations[0]?.score.eligible).toBe(true);
    const badEval = snap.evaluations.find((e) => e.name === "node-bad");
    expect(badEval?.deepProbed).toBe(true);
    expect(badEval?.score.total).toBeLessThanOrEqual(45);
    expect(badEval?.score.penalties.some((p) => p.code === "ai-hard-cap")).toBe(true);
    expect(badEval?.risk?.degradedProviders).toContain("ippure");
    expect(badEval?.risk?.confidence).toBeLessThan(0.8);
    const deadEval = snap.evaluations.find((e) => e.name === "node-dead");
    expect(deadEval?.deepProbed).toBe(false);
    expect(deadEval?.score.eligible).toBe(false);

    // AutoSwitch is OFF -> RECOMMEND_ONLY and PROXY group untouched
    expect(snap.lastDecision?.action).toBe("RECOMMEND_ONLY");
    expect(harness.groups.PROXY.now).toBe("node-bad");
  });

  it("triggers automatic failover and emits SSE alerts after consecutive health probe failures", async () => {
    const events: SentinelStreamEvent[] = [];
    const unsub = service.subscribe((e) => events.push(e));

    harness.nodes["node-bad"]!.delayMs = null;

    const first = await service.runHealthCheck();
    expect(first.healthy).toBe(false);
    expect(first.consecutiveFailures).toBe(1);
    expect(harness.groups.PROXY.now).toBe("node-bad");

    const second = await service.runHealthCheck();
    expect(second.healthy).toBe(true);
    expect(harness.groups.PROXY.now).toBe("node-best");

    const alertKinds = events
      .filter((e): e is Extract<SentinelStreamEvent, { type: "alert" }> => e.type === "alert")
      .map((e) => e.alert.kind);
    expect(alertKinds).toContain("health-degraded");
    expect(alertKinds).toContain("failover");

    unsub();
    harness.nodes["node-bad"]!.delayMs = 90;
  });

  it("rolls back and emits rollback alert when post-switch verification fails", async () => {
    const events: SentinelStreamEvent[] = [];
    const unsub = service.subscribe((e) => events.push(e));

    const decision = await service.switchNode({
      group: "PROXY",
      node: "node-dead",
      verify: true,
    });
    expect(decision.action).toBe("ROLLED_BACK");
    expect(harness.groups.PROXY.now).toBe("node-best");

    const rollbackAlerts = events.filter(
      (e): e is Extract<SentinelStreamEvent, { type: "alert" }> =>
        e.type === "alert" && e.alert.kind === "rollback",
    );
    expect(rollbackAlerts.length).toBeGreaterThanOrEqual(1);
    unsub();
  });

  it("parses and executes /proxy-check slash command", async () => {
    expect(parseProxyCheckArgs("status")).toEqual({ mode: "status" });
    expect(parseProxyCheckArgs("health")).toEqual({ mode: "health" });
    expect(parseProxyCheckArgs('switch "node-best" --group=PROXY')).toEqual({
      mode: "switch",
      node: "node-best",
      group: "PROXY",
    });
    expect(parseProxyCheckArgs("--auto --profile=low-latency --top=5 --no-cache")).toEqual({
      mode: "evaluate",
      autoSwitch: true,
      profile: "low-latency",
      topK: 5,
      bypassCache: true,
    });

    const registered: DshCommandDefinition[] = [];
    const dispose = registerSentinelCommands(
      {
        register: (def) => {
          registered.push(def);
          return () => {};
        },
      },
      service,
    );

    expect(registered).toHaveLength(1);
    const cmd = registered[0]!;
    expect(cmd.name).toBe(COMMAND_PROXY_CHECK_NAME);

    const statusRes = await cmd.handler({ rawInput: "status" });
    expect(statusRes.kind).toBe("success");
    expect(statusRes.text).toContain("node-best");

    const healthRes = await cmd.handler({ rawInput: "health" });
    expect(healthRes.kind).toBe("success");
    expect(healthRes.text).toContain("健康");

    const evalRes = await cmd.handler({ rawInput: "--top=4" });
    expect(evalRes.kind).toBe("success");
    expect(evalRes.text).toContain("Clash Sentinel 测优报告");
    expect(evalRes.text).toContain("node-best");

    dispose();
  });

  it("registers JSON-schema Agent tools, parses toolview blocks, and registers DSH client slots", async () => {
    const tools = new Map<string, DshToolDefinition>();
    const disposeTools = registerSentinelTools(
      {
        register: (def) => {
          tools.set(def.name, def);
          return () => tools.delete(def.name);
        },
      },
      service,
    );

    expect(tools.has(TOOL_STATUS_NAME)).toBe(true);
    expect(tools.has(TOOL_EVALUATE_NAME)).toBe(true);
    expect(tools.has(TOOL_SWITCH_NAME)).toBe(true);

    const statusDef = tools.get(TOOL_STATUS_NAME)!;
    const rawValue = await statusDef.execute({ refresh: false });
    const content = statusDef.output?.render?.({}, rawValue) ?? [];
    expect(content[0]?.type).toBe("text");

    const parsed = extractToolBlockState<{ controller?: { currentNode?: string } }>({
      phase: "settled",
      block: { kind: "result", content, isError: false },
    });
    expect(parsed.state).toBe("ok");
    expect(parsed.data?.controller?.currentNode).toBe("node-best");

    // Exercise clash_sentinel_evaluate & clash_sentinel_switch (success + rollback + validation error)
    const evalDef = tools.get(TOOL_EVALUATE_NAME)!;
    const evalVal = (await evalDef.execute({ topK: 4, autoSwitch: false })) as {
      topNodes?: Array<{ name: string }>;
    };
    expect(evalVal.topNodes?.[0]?.name).toBe("node-best");

    const switchDef = tools.get(TOOL_SWITCH_NAME)!;
    const switchOk = (await switchDef.execute({
      group: "PROXY",
      node: "node-shared-a",
      verify: true,
    })) as { decision?: { action: string } };
    expect(switchOk.decision?.action).toBe("SWITCHED");

    const switchRollback = (await switchDef.execute({
      group: "PROXY",
      node: "node-dead",
      verify: true,
    })) as { decision?: { action: string } };
    expect(switchRollback.decision?.action).toBe("ROLLED_BACK");

    await expect(switchDef.execute({ node: "   " })).rejects.toThrow();
    // Restore back to node-best
    await switchDef.execute({ group: "PROXY", node: "node-best", verify: true });

    const registeredDescriptors: Record<string, unknown>[] = [];
    applyClient({
      slots: {
        inject: (_slotName, cb) => {
          cb();
        },
        register: (descriptor) => {
          registeredDescriptors.push(descriptor);
          return () => {};
        },
      },
    });

    const toolViewKeys = registeredDescriptors
      .filter((d) => d.name === "tool.call.toolview")
      .map((d) => d.key);
    expect(toolViewKeys).toEqual(
      expect.arrayContaining([TOOL_EVALUATE_NAME, TOOL_STATUS_NAME, TOOL_SWITCH_NAME]),
    );
    expect(registeredDescriptors.some((d) => d.name === "sidebar.footer.action")).toBe(true);
    expect(registeredDescriptors.some((d) => d.name === "shell.overlay")).toBe(true);
    expect(registeredDescriptors.some((d) => d.name === "settings.section")).toBe(true);
    expect(registeredDescriptors.some((d) => d.name === "plugins.bundle.config")).toBe(true);

    disposeTools();
  });

  it("prevents negative AI caching across shared exit IPs, honors bypassCache, and marks partial AI failures", async () => {
    const h = createMockHarness({ failAiForNodes: ["node-shared-a"] });
    const mPort = await listenServer(h.mihomoServer);
    const pPort = await listenServer(h.proxyServer);
    const svc = new SentinelService({
      config: {
        controllerMode: "http",
        controllerUrl: `http://127.0.0.1:${mPort}`,
        mixedProxyUrl: `http://127.0.0.1:${pPort}`,
        targetGroup: "PROXY",
        probeGroup: "PROBE_GROUP",
        isolationMode: "probe-group",
        profile: "ai-guard",
        autoSwitch: false,
        topK: 10,
        latencyRounds: 1,
      },
      probeEndpoints: {
        risk: {
          cfTraceUrl: "http://mock.local/cf-trace",
          ippureUrl: "http://mock.local/ippure",
          ipinfoUrl: "http://mock.local/ipinfo",
        },
        ai: {
          claude: "http://mock.local/ai/claude",
          openai: "http://mock.local/ai/openai",
          gemini: "http://mock.local/ai/gemini",
          github: "http://mock.local/ai/github",
        },
      },
    });
    try {
      const snap = await svc.runEvaluate({ autoSwitch: false });
      const sharedA = snap.evaluations.find((e) => e.name === "node-shared-a");
      const sharedB = snap.evaluations.find((e) => e.name === "node-shared-b");
      // P0-1: node-shared-a's 502 failure is NOT cached, so sibling node-shared-b probes AI independently (4 + 4 = 8 hits)
      expect(h.aiHitsByIp.get("198.51.100.22")).toBe(8);
      // P1-3: node-shared-a has riskProbed=true, aiProbed=false; node-shared-b has both true
      expect(sharedA?.riskProbed).toBe(true);
      expect(sharedA?.aiProbed).toBe(false);
      expect(sharedB?.riskProbed).toBe(true);
      expect(sharedB?.aiProbed).toBe(true);

      // P0-1: bypassCache bypasses BOTH riskCache and aiByExitIp
      const ippureBefore = h.ippureHitsByIp.get("198.51.100.22") ?? 0;
      const aiBefore = h.aiHitsByIp.get("198.51.100.22") ?? 0;
      await svc.runEvaluate({ autoSwitch: false, bypassCache: true });
      expect(h.ippureHitsByIp.get("198.51.100.22")).toBeGreaterThan(ippureBefore);
      expect(h.aiHitsByIp.get("198.51.100.22")).toBe(aiBefore + 8);
    } finally {
      svc.dispose();
      await closeServer(h.mihomoServer);
      await closeServer(h.proxyServer);
    }
  });

  it("detects unrouted probe-group via exit-IP self-check, rolls back, and flags isolationDegraded", async () => {
    const h = createMockHarness({ unroutedProbeGroup: true });
    const mPort = await listenServer(h.mihomoServer);
    const pPort = await listenServer(h.proxyServer);
    const svc = new SentinelService({
      config: {
        controllerMode: "http",
        controllerUrl: `http://127.0.0.1:${mPort}`,
        mixedProxyUrl: `http://127.0.0.1:${pPort}`,
        targetGroup: "PROXY",
        probeGroup: "PROBE_GROUP",
        isolationMode: "probe-group",
        profile: "ai-guard",
        autoSwitch: false,
        topK: 10,
        latencyRounds: 1,
      },
      probeEndpoints: {
        risk: {
          cfTraceUrl: "http://mock.local/cf-trace",
          ippureUrl: "http://mock.local/ippure",
          ipinfoUrl: "http://mock.local/ipinfo",
        },
        ai: {
          claude: "http://mock.local/ai/claude",
          openai: "http://mock.local/ai/openai",
          gemini: "http://mock.local/ai/gemini",
          github: "http://mock.local/ai/github",
        },
      },
    });
    const alerts: SentinelStreamEvent[] = [];
    const unsub = svc.subscribe((e) => {
      if (e.type === "alert") alerts.push(e);
    });
    try {
      const snap = await svc.runEvaluate({ autoSwitch: false });
      expect(snap.lastSummary?.isolationDegraded).toBe(true);
      expect(snap.lastSummary?.degradedProviders).toContain("ISOLATION_NOT_EFFECTIVE");
      expect(snap.lastSummary?.deepProbedCount).toBe(0);
      expect(h.groups.PROBE_GROUP.now).toBe("node-bad");
      expect(
        alerts.some((e) => e.type === "alert" && e.alert.kind === "isolation-degraded"),
      ).toBe(true);
    } finally {
      unsub();
      svc.dispose();
      await closeServer(h.mihomoServer);
      await closeServer(h.proxyServer);
    }
  });

  it("keeps 4-way AI target parallelism even when deepConcurrency is 1", async () => {
    const h = createMockHarness({ aiDelayMs: 60 });
    h.groups.PROBE_GROUP.now = "node-best";
    const pPort = await listenServer(h.proxyServer);
    try {
      const res = await probeAiTargets({
        proxyUrl: `http://127.0.0.1:${pPort}`,
        targets: ["claude", "openai", "gemini", "github"],
        concurrency: 1,
        endpoints: {
          claude: "http://mock.local/ai/claude",
          openai: "http://mock.local/ai/openai",
          gemini: "http://mock.local/ai/gemini",
          github: "http://mock.local/ai/github",
        },
      });
      expect(res.targets.claude.reachable).toBe(true);
      expect(res.targets.gemini.reachable).toBe(true);
      expect(res.targets.github.reachable).toBe(true);
      // Verify real concurrent in-flight execution instead of brittle wall-clock thresholds
      expect(h.getMaxConcurrentAi()).toBeGreaterThanOrEqual(3);
    } finally {
      await closeServer(h.proxyServer);
    }
  });

  it("degrades and alerts when probe-group baseline exit-IP providers all fail", async () => {
    const h = createMockHarness({ failExitIp: true });
    const mPort = await listenServer(h.mihomoServer);
    const pPort = await listenServer(h.proxyServer);
    const svc = new SentinelService({
      config: {
        controllerMode: "http",
        controllerUrl: `http://127.0.0.1:${mPort}`,
        mixedProxyUrl: `http://127.0.0.1:${pPort}`,
        targetGroup: "PROXY",
        probeGroup: "PROBE_GROUP",
        isolationMode: "probe-group",
        profile: "ai-guard",
        autoSwitch: false,
        topK: 4,
        latencyRounds: 1,
      },
      probeEndpoints: {
        risk: {
          cfTraceUrl: "http://mock.local/cf-trace",
          ipifyUrl: "http://mock.local/ipify",
          ippureUrl: "http://mock.local/ippure",
          ipinfoUrl: "http://mock.local/ipinfo",
        },
        ai: {
          claude: "http://mock.local/ai/claude",
          openai: "http://mock.local/ai/openai",
          gemini: "http://mock.local/ai/gemini",
          github: "http://mock.local/ai/github",
        },
      },
    });
    const alerts: SentinelStreamEvent[] = [];
    const unsub = svc.subscribe((e) => {
      if (e.type === "alert") alerts.push(e);
    });
    try {
      const snap = await svc.runEvaluate({ autoSwitch: false });
      expect(snap.lastSummary?.isolationDegraded).toBe(true);
      expect(snap.lastSummary?.degradedProviders).toContain("ISOLATION_CHECK_SKIPPED");
      expect(snap.lastSummary?.deepProbedCount).toBe(0);
      expect(
        alerts.some((e) => e.type === "alert" && e.alert.kind === "isolation-degraded"),
      ).toBe(true);
    } finally {
      unsub();
      svc.dispose();
      await closeServer(h.mihomoServer);
      await closeServer(h.proxyServer);
    }
  });

  it("marks ISOLATION_CHECK_SKIPPED and alerts when probe-group has no distinct candidates", async () => {
    const h = createMockHarness();
    h.groups.PROXY.now = "node-best";
    const mPort = await listenServer(h.mihomoServer);
    const pPort = await listenServer(h.proxyServer);
    const svc = new SentinelService({
      config: {
        controllerMode: "http",
        controllerUrl: `http://127.0.0.1:${mPort}`,
        mixedProxyUrl: `http://127.0.0.1:${pPort}`,
        targetGroup: "PROXY",
        probeGroup: "PROBE_GROUP",
        isolationMode: "probe-group",
        profile: "ai-guard",
        autoSwitch: false,
        topK: 1,
        latencyRounds: 1,
      },
      probeEndpoints: {
        risk: {
          cfTraceUrl: "http://mock.local/cf-trace",
          ipifyUrl: "http://mock.local/ipify",
          ippureUrl: "http://mock.local/ippure",
          ipinfoUrl: "http://mock.local/ipinfo",
        },
        ai: {
          claude: "http://mock.local/ai/claude",
          openai: "http://mock.local/ai/openai",
          gemini: "http://mock.local/ai/gemini",
          github: "http://mock.local/ai/github",
        },
      },
    });
    const alerts: SentinelStreamEvent[] = [];
    const unsub = svc.subscribe((e) => {
      if (e.type === "alert") alerts.push(e);
    });
    try {
      const snap = await svc.runEvaluate({ autoSwitch: false });
      expect(snap.lastSummary?.degradedProviders).toContain("ISOLATION_CHECK_SKIPPED");
      expect(
        alerts.some((e) => e.type === "alert" && e.alert.kind === "isolation-degraded"),
      ).toBe(true);
    } finally {
      unsub();
      svc.dispose();
      await closeServer(h.mihomoServer);
      await closeServer(h.proxyServer);
    }
  });

  it("flags PROBE_RESTORE_SKIPPED_NO_ORIGINAL and warns when probe group starts with empty now", async () => {
    const h = createMockHarness();
    h.groups.PROBE_GROUP.now = "";
    const mPort = await listenServer(h.mihomoServer);
    const pPort = await listenServer(h.proxyServer);
    const svc = new SentinelService({
      config: {
        controllerMode: "http",
        controllerUrl: `http://127.0.0.1:${mPort}`,
        mixedProxyUrl: `http://127.0.0.1:${pPort}`,
        targetGroup: "PROXY",
        probeGroup: "PROBE_GROUP",
        isolationMode: "probe-group",
        profile: "ai-guard",
        autoSwitch: false,
        topK: 2,
        latencyRounds: 1,
      },
      probeEndpoints: {
        risk: {
          cfTraceUrl: "http://mock.local/cf-trace",
          ipifyUrl: "http://mock.local/ipify",
          ippureUrl: "http://mock.local/ippure",
          ipinfoUrl: "http://mock.local/ipinfo",
        },
        ai: {
          claude: "http://mock.local/ai/claude",
          openai: "http://mock.local/ai/openai",
          gemini: "http://mock.local/ai/gemini",
          github: "http://mock.local/ai/github",
        },
      },
    });
    const alerts: SentinelStreamEvent[] = [];
    const unsub = svc.subscribe((e) => {
      if (e.type === "alert") alerts.push(e);
    });
    try {
      const snap = await svc.runEvaluate({ autoSwitch: false });
      expect(snap.lastSummary?.degradedProviders).toContain("PROBE_RESTORE_SKIPPED_NO_ORIGINAL");
      expect(
        alerts.some(
          (e) => e.type === "alert" && e.alert.kind === "restore-failed" && e.alert.severity === "warning",
        ),
      ).toBe(true);
    } finally {
      unsub();
      svc.dispose();
      await closeServer(h.mihomoServer);
      await closeServer(h.proxyServer);
    }
  });
});
