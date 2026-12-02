import { describe, expect, it } from "vitest";
import { filterProxyNodes } from "../src/core/filter.js";
import { blendInstantAndHistory, computeEma, updateNodeHistory } from "../src/core/ema.js";
import { computeLatencyMetrics, computeNodeScore } from "../src/core/scoring.js";
import { decideSwitch } from "../src/core/hysteresis.js";
import { buildGeoConsensus, parseCfTrace } from "../src/adapters/risk-providers.js";
import { classifyAiResponse, resolveTrustedRedirect } from "../src/adapters/ai-probe.js";
import { DEFAULT_AI_TARGETS, DEFAULT_EXCLUDE_PATTERNS } from "../src/shared/presets.js";
import type { NodeEvaluation, RiskProfile } from "../src/shared/models.js";

describe("filterProxyNodes", () => {
  it("filters builtin, non-leaf, info nodes and preserves pinned node", () => {
    const res = filterProxyNodes(
      [
        { name: "DIRECT", type: "Direct" },
        { name: "自动选择", type: "URLTest" },
        { name: "剩余流量：88GB", type: "Shadowsocks" },
        { name: "官网最新地址", type: "Trojan" },
        { name: "JP-Tokyo-01", type: "Shadowsocks" },
        { name: "US-LA-02", type: "VMess" },
      ],
      DEFAULT_EXCLUDE_PATTERNS,
      "官网最新地址",
    );
    expect(res.included.map((n) => n.name)).toEqual(["官网最新地址", "JP-Tokyo-01", "US-LA-02"]);
    expect(res.excluded.length).toBe(3);
  });
});

describe("EMA and history", () => {
  it("smooths scores, avoids double failure penalty, and ramps cold-start instant weight", () => {
    expect(computeEma(80, 100, 0.5)).toBe(90);
    const h1 = updateNodeHistory(undefined, { name: "n1", instantScore: 80, failed: false, now: 1000 });
    expect(h1.emaScore).toBe(80);
    expect(h1.sampleCount).toBe(1);
    expect(h1.consecutiveFailures).toBe(0);

    // Cold-start ramp: sampleCount=1 -> w=0.9 (0.9*40 + 0.1*100 = 46)
    const coldH1 = updateNodeHistory(undefined, { name: "cold", instantScore: 100, failed: false, now: 1000 });
    expect(blendInstantAndHistory(40, coldH1).total).toBe(46);

    // 3 consecutive failures preserve emaScore & sampleCount while capping penalty at -30
    const f1 = updateNodeHistory(h1, { name: "n1", instantScore: 0, failed: true, now: 2000 });
    const f2 = updateNodeHistory(f1, { name: "n1", instantScore: 0, failed: true, now: 3000 });
    const f3 = updateNodeHistory(f2, { name: "n1", instantScore: 0, failed: true, now: 4000 });
    expect(f3.emaScore).toBe(80);
    expect(f3.sampleCount).toBe(1);
    expect(f3.consecutiveFailures).toBe(3);
    expect(blendInstantAndHistory(90, f3).total).toBe(59); // 0.9*90 + 0.1*80 - 30 = 59

    // Cold-start first failure does not poison emaScore or sampleCount, still applies -10
    const coldFail = updateNodeHistory(undefined, { name: "n2", instantScore: 0, failed: true, now: 1000 });
    expect(coldFail.sampleCount).toBe(0);
    expect(coldFail.consecutiveFailures).toBe(1);
    expect(blendInstantAndHistory(80, coldFail).total).toBe(70);
  });
});

describe("scoring engine", () => {
  it("computes latency percentiles, jitter, and loss rate", () => {
    const m = computeLatencyMetrics([100, 120, null, 200]);
    expect(m.lossRate).toBe(0.25);
    expect(m.p50).toBe(120);
    expect(m.p95).toBe(200);
    expect(m.jitter).toBeGreaterThan(0);
  });

  it("applies AI hard cap when core AI target is CF-challenged under ai-guard", () => {
    const risk: RiskProfile = {
      exitIp: "1.2.3.4",
      asn: "AS13335",
      asOrg: "Example",
      ipSource: "native",
      ipType: "residential",
      ippureScore: 10,
      botRatio: 5,
      geoConsensus: { consistent: true, primaryCountry: "JP", divergences: [] },
      confidence: 1,
      degradedProviders: [],
      cachedAt: Date.now(),
    };
    const score = computeNodeScore({
      latency: computeLatencyMetrics([50, 55, 60]),
      risk,
      ai: {
        targets: {
          claude: { reachable: true, cfChallenged: true, regionBlocked: false, statusCode: 403, ttfbMs: 200 },
          openai: { reachable: true, cfChallenged: false, regionBlocked: false, statusCode: 200, ttfbMs: 180 },
          gemini: { reachable: true, cfChallenged: false, regionBlocked: false, statusCode: 200, ttfbMs: 190 },
          github: { reachable: true, cfChallenged: false, regionBlocked: false, statusCode: 200, ttfbMs: 120 },
        },
      },
      profile: "ai-guard",
      customWeights: { purity: 0.35, ai: 0.35, net: 0.3 },
      aiTargets: DEFAULT_AI_TARGETS,
    });
    expect(score.instant).toBeLessThanOrEqual(45);
    expect(score.penalties.some((p) => p.code === "ai-hard-cap")).toBe(true);
  });

  it("penalizes unprobed nodes below probed neutral nodes and scales purity conservatively by confidence", () => {
    const latency = computeLatencyMetrics([80, 85, 90]);
    const unprobed = computeNodeScore({
      latency,
      profile: "ai-guard",
      customWeights: { purity: 0.35, ai: 0.35, net: 0.3 },
      aiTargets: DEFAULT_AI_TARGETS,
    });
    expect(unprobed.subScores.purity).toBe(30);
    expect(unprobed.subScores.ai).toBe(30);
    expect(unprobed.penalties.some((p) => p.code === "purity-not-probed")).toBe(true);
    expect(unprobed.penalties.some((p) => p.code === "ai-not-probed")).toBe(true);

    const makeRisk = (ippureScore: number | null, confidence: number): RiskProfile => ({
      exitIp: "1.2.3.4",
      asn: "AS13335",
      asOrg: "Example",
      ipSource: "unknown",
      ipType: "unknown",
      ippureScore,
      botRatio: null,
      geoConsensus: { consistent: true, primaryCountry: "JP", divergences: [] },
      confidence,
      degradedProviders: [],
      cachedAt: Date.now(),
    });
    const cleanAi = {
      targets: {
        claude: { reachable: true, cfChallenged: false, regionBlocked: false, statusCode: 200, ttfbMs: 120 },
        openai: { reachable: true, cfChallenged: false, regionBlocked: false, statusCode: 200, ttfbMs: 120 },
        gemini: { reachable: true, cfChallenged: false, regionBlocked: false, statusCode: 200, ttfbMs: 120 },
        github: { reachable: true, cfChallenged: false, regionBlocked: false, statusCode: 200, ttfbMs: 120 },
      },
    };
    const neutralProbed = computeNodeScore({
      latency,
      risk: makeRisk(50, 1),
      ai: cleanAi,
      profile: "ai-guard",
      customWeights: { purity: 0.35, ai: 0.35, net: 0.3 },
      aiTargets: DEFAULT_AI_TARGETS,
    });
    expect(unprobed.total).toBeLessThan(neutralProbed.total);

    const highConf = computeNodeScore({
      latency,
      risk: makeRisk(0, 1),
      ai: cleanAi,
      profile: "ai-guard",
      customWeights: { purity: 0.35, ai: 0.35, net: 0.3 },
      aiTargets: DEFAULT_AI_TARGETS,
    });
    const lowConf = computeNodeScore({
      latency,
      risk: makeRisk(0, 0.5),
      ai: cleanAi,
      profile: "ai-guard",
      customWeights: { purity: 0.35, ai: 0.35, net: 0.3 },
      aiTargets: DEFAULT_AI_TARGETS,
    });
    expect(highConf.subScores.purity).toBe(100);
    expect(lowConf.subScores.purity).toBe(72.5);
    expect(lowConf.total).toBeLessThan(highConf.total);
    // P1-4: confidence shrinkage must be observable in penalties
    const shrinkPenalty = lowConf.penalties.find((p) => p.code === "confidence-shrink");
    expect(shrinkPenalty).toBeDefined();
    expect(shrinkPenalty?.delta).toBe(-27.5);
    expect(shrinkPenalty?.label).toContain("100→72.5");
    expect(shrinkPenalty?.label).toContain("conf=0.5");

    // Unverified low purity (42) must never be inflated upward by low confidence
    const degraded = computeNodeScore({
      latency,
      risk: makeRisk(null, 0.55),
      ai: cleanAi,
      profile: "ai-guard",
      customWeights: { purity: 0.35, ai: 0.35, net: 0.3 },
      aiTargets: DEFAULT_AI_TARGETS,
    });
    expect(degraded.subScores.purity).toBe(42);
  });
});

describe("hysteresis switch decisions", () => {
  const makeEval = (name: string, total: number, eligible = true, lossRate = 0): NodeEvaluation => ({
    name,
    type: "Shadowsocks",
    fastDelayMs: 80,
    latency: { p50: 80, p95: 90, jitter: 5, lossRate, samples: lossRate < 1 ? [80, 90] : [] },
    score: {
      total,
      instant: total,
      emaHistory: total,
      subScores: { net: total, purity: total, ai: total },
      eligible,
      hardGateReasons: eligible ? [] : ["blocked"],
      highlights: [],
      penalties: [],
    },
  });

  it("recommends only when autoSwitch is false", () => {
    const d = decideSwitch({
      group: "Proxy",
      currentNode: "A",
      evaluations: [makeEval("B", 92), makeEval("A", 70)],
      autoSwitch: false,
      pinnedNode: null,
      hysteresisDelta: 8,
      cooldownSec: 300,
      lastSwitchAt: null,
      now: 10_000,
    });
    expect(d.action).toBe("RECOMMEND_ONLY");
    expect(d.toNode).toBe("B");
  });

  it("respects hysteresis delta and bypasses on failover", () => {
    const skipped = decideSwitch({
      group: "Proxy",
      currentNode: "A",
      evaluations: [makeEval("B", 85), makeEval("A", 80)],
      autoSwitch: true,
      pinnedNode: null,
      hysteresisDelta: 8,
      cooldownSec: 300,
      lastSwitchAt: null,
      now: 10_000,
    });
    expect(skipped.action).toBe("SKIPPED_HYSTERESIS");

    const failover = decideSwitch({
      group: "Proxy",
      currentNode: "A",
      evaluations: [makeEval("B", 85), makeEval("A", 10, false, 1)],
      autoSwitch: true,
      pinnedNode: null,
      hysteresisDelta: 8,
      cooldownSec: 300,
      lastSwitchAt: 9_000,
      now: 10_000,
    });
    expect(failover.action).toBe("SWITCHED");
    expect(failover.failoverBypass).toBe(true);

    // Ineligible current node switches even with scoreDelta=1 and another node pinned
    const ineligibleSmallDelta = decideSwitch({
      group: "Proxy",
      currentNode: "A",
      evaluations: [makeEval("B", 61, true, 0), makeEval("A", 60, false, 0)],
      autoSwitch: true,
      pinnedNode: "Other",
      hysteresisDelta: 8,
      cooldownSec: 300,
      lastSwitchAt: 9_500,
      now: 10_000,
    });
    expect(ineligibleSmallDelta.action).toBe("SWITCHED");
    expect(ineligibleSmallDelta.failoverBypass).toBe(true);
  });

  it("prevents equal-score tie-break flapping at hysteresisDelta=0 unless forceSwitch is true", () => {
    const nodeA = { ...makeEval("A", 82), latency: { p50: 80, p95: 90, jitter: 5, lossRate: 0, samples: [80, 90] } };
    const nodeB = { ...makeEval("B", 82), latency: { p50: 60, p95: 65, jitter: 3, lossRate: 0, samples: [60, 65] } };

    // Equal score (scoreDelta=0) must NOT flap even with hysteresisDelta=0 and cooldownSec=0
    const tied = decideSwitch({
      group: "Proxy",
      currentNode: "A",
      evaluations: [nodeB, nodeA],
      autoSwitch: true,
      pinnedNode: null,
      hysteresisDelta: 0,
      cooldownSec: 0,
      lastSwitchAt: null,
      now: 10_000,
    });
    expect(tied.action).toBe("SKIPPED_HYSTERESIS");

    // Strict positive improvement switches immediately when hysteresisDelta=0
    const improved = decideSwitch({
      group: "Proxy",
      currentNode: "A",
      evaluations: [makeEval("B", 82.5), nodeA],
      autoSwitch: true,
      pinnedNode: null,
      hysteresisDelta: 0,
      cooldownSec: 0,
      lastSwitchAt: null,
      now: 10_000,
    });
    expect(improved.action).toBe("SWITCHED");

    // Explicit forceSwitch still switches to the better-P95 tied candidate
    const forced = decideSwitch({
      group: "Proxy",
      currentNode: "A",
      evaluations: [nodeB, nodeA],
      autoSwitch: true,
      pinnedNode: null,
      hysteresisDelta: 0,
      cooldownSec: 0,
      forceSwitch: true,
      lastSwitchAt: null,
      now: 10_000,
    });
    expect(forced.action).toBe("SWITCHED");
    expect(forced.toNode).toBe("B");
  });
});

describe("adapter parsers", () => {
  it("parses Cloudflare trace, empty geo consensus, and deterministic tie-breaks", () => {
    const cf = parseCfTrace("fl=12f\nip=38.143.181.29\nloc=JP\n");
    expect(cf).toEqual({ ip: "38.143.181.29", loc: "JP" });

    expect(buildGeoConsensus([])).toEqual({
      consistent: null,
      primaryCountry: "UNKNOWN",
      divergences: [],
    });

    // Deterministic tie-break: IPPure beats Cloudflare regardless of input order
    const tieA = buildGeoConsensus([
      { provider: "Cloudflare", country: "US" },
      { provider: "IPPure", country: "JP" },
    ]);
    const tieB = buildGeoConsensus([
      { provider: "IPPure", country: "JP" },
      { provider: "Cloudflare", country: "US" },
    ]);
    expect(tieA.primaryCountry).toBe("JP");
    expect(tieB.primaryCountry).toBe("JP");

    const geo = buildGeoConsensus([
      { provider: "Cloudflare", country: "JP" },
      { provider: "IPPure", country: "JP" },
      { provider: "Bilibili", country: "US" },
    ]);
    expect(geo.consistent).toBe(false);
    expect(geo.primaryCountry).toBe("JP");
    expect(geo.divergences).toHaveLength(1);
  });

  it("classifies AI responses for region block, CF challenge, and 200 hijack pages", () => {
    const blocked = classifyAiResponse("claude", 200, {}, "ip=1.1.1.1\nloc=HK\n", 120);
    expect(blocked.reachable).toBe(true);
    expect(blocked.regionBlocked).toBe(true);

    const challenged = classifyAiResponse(
      "openai",
      403,
      { "cf-mitigated": "challenge" },
      "<title>Just a moment...</title>",
      150,
    );
    expect(challenged.cfChallenged).toBe(true);

    // 200 captive-portal / empty hijack pages must be marked unreachable
    expect(classifyAiResponse("claude", 200, { "content-type": "text/html" }, "<html><body>WiFi Login</body></html>", 50).reachable).toBe(false);
    expect(classifyAiResponse("gemini", 200, { "content-type": "text/html" }, "", 50).reachable).toBe(false);
    expect(classifyAiResponse("github", 200, { "content-type": "text/html" }, "<html>Portal</html>", 50).reachable).toBe(false);
    // P0-2: 3xx portal redirects must NOT bypass 200 content verification
    const redirectHijack = classifyAiResponse(
      "claude",
      302,
      { location: "http://captive.portal.local/login" },
      "",
      40,
    );
    expect(redirectHijack.reachable).toBe(false);
    expect(redirectHijack.redirected).toBe(true);
    // Real endpoints + JSON API endpoints remain reachable
    expect(classifyAiResponse("claude", 200, { "content-type": "text/plain" }, "ip=1.2.3.4\nloc=JP\n", 80).reachable).toBe(true);
    expect(classifyAiResponse("github", 200, { "content-type": "text/plain" }, "Keep it logically awesome.", 80).reachable).toBe(true);
    expect(classifyAiResponse("gemini", 200, { "content-type": "application/json" }, '{"ok":true}', 80).reachable).toBe(true);
    // Reject bare "challenge" or bare "gemini"/"google" keywords without structural markers
    expect(
      classifyAiResponse(
        "claude",
        200,
        { "content-type": "text/html" },
        "<html><body>Security challenge: enter WiFi passcode</body></html>",
        50,
      ).reachable,
    ).toBe(false);
    expect(
      classifyAiResponse(
        "gemini",
        200,
        { "content-type": "text/html" },
        "<html><body>Sign in to captive portal to access Google Gemini</body></html>",
        50,
      ).reachable,
    ).toBe(false);
    expect(
      classifyAiResponse(
        "gemini",
        200,
        { "content-type": "application/json" },
        "<html>not json</html>",
        50,
      ).reachable,
    ).toBe(false);
    // Genuine Cloudflare challenge HTML and structural Gemini HTML remain valid
    const realCf200 = classifyAiResponse(
      "openai",
      200,
      { "content-type": "text/html" },
      '<html><title>Just a moment...</title><script src="/cdn-cgi/challenge-platform/h/b/orchestrate/chl_page/v1"></script></html>',
      90,
    );
    expect(realCf200.reachable).toBe(true);
    expect(realCf200.cfChallenged).toBe(true);
    expect(
      classifyAiResponse(
        "gemini",
        200,
        { "content-type": "text/html", server: "ESF" },
        '<html><head><link href="https://www.gstatic.com/og/_/js/"><title>Google Gemini</title></head></html>',
        85,
      ).reachable,
    ).toBe(true);
  });

  it("enforces HTTPS port 443 and host whitelist on trusted redirects", () => {
    expect(resolveTrustedRedirect("claude", "https://claude.ai/cdn-cgi/trace", "https://claude.ai:8443/trace")).toBeNull();
    expect(resolveTrustedRedirect("claude", "https://claude.ai/cdn-cgi/trace", "http://claude.ai/trace")).toBeNull();
    expect(resolveTrustedRedirect("claude", "https://claude.ai/cdn-cgi/trace", "https://evil.example/trace")).toBeNull();
    expect(resolveTrustedRedirect("claude", "https://claude.ai/cdn-cgi/trace", "https://claude.ai:443/trace")).toBe(
      "https://claude.ai/trace",
    );
    expect(resolveTrustedRedirect("openai", "https://chatgpt.com/", "https://openai.com/status")).toBe(
      "https://openai.com/status",
    );
  });
});
