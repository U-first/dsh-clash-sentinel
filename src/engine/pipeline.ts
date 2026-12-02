/**
 * Staged proxy evaluation pipeline:
 * 1. Discover & filter leaf nodes
 * 2. Fast concurrent Mihomo delay screening + parallel Top-K multi-round latency retest
 * 3. Isolated deep probing of Top-K (exit-IP Singleflight risk cache + concurrent AI reachability)
 * 4. Multi-dimensional scoring, EMA blending, and hysteresis/failover switch decision
 * 5. Optional apply + verification + rollback
 */

import type {
  AiProbeSummary,
  AiTargetId,
  AiTargetProbeResult,
  LatencyMetrics,
  NodeEvaluation,
  ProfileId,
  RiskProfile,
  RunPhase,
  RunProgress,
  RunSummary,
  SentinelConfig,
  SwitchDecision,
} from "../shared/models.js";
import { SentinelError } from "../shared/contracts.js";
import { filterProxyNodes } from "../core/filter.js";
import { computeLatencyMetrics, computeNodeScore } from "../core/scoring.js";
import { updateNodeHistory } from "../core/ema.js";
import { decideSwitch } from "../core/hysteresis.js";
import { extractGroups, pickActiveGroup, type MihomoClient } from "../adapters/mihomo.js";
import {
  createProbeIsolationSession,
  planProbeIsolation,
  type ProbeIsolationSession,
} from "../adapters/probe-isolation.js";
import {
  probeExitIp,
  probeRiskProfile,
  type RiskProviderEndpoints,
} from "../adapters/risk-providers.js";
import { probeAiTargets } from "../adapters/ai-probe.js";
import type { EngineStateStore, ExitIpRiskCache } from "./cache.js";

export interface ProbeEndpointOverrides {
  risk?: RiskProviderEndpoints;
  ai?: Partial<Record<AiTargetId, string>>;
}

export interface PipelineRunOptions {
  runId: string;
  client: MihomoClient;
  config: SentinelConfig;
  store: EngineStateStore;
  riskCache: ExitIpRiskCache;
  overrideGroup?: string;
  overrideProfile?: ProfileId;
  overrideAutoSwitch?: boolean;
  forceSwitch?: boolean;
  bypassCache?: boolean;
  overrideTopK?: number;
  probeEndpoints?: ProbeEndpointOverrides;
  signal?: AbortSignal;
  onProgress?: (progress: RunProgress) => void;
  onNodeEvaluated?: (evaluation: NodeEvaluation) => void;
}

export interface PipelineRunResult {
  group: string;
  currentNode: string;
  evaluations: NodeEvaluation[];
  decision: SwitchDecision;
  summary: RunSummary;
}

function assertNotAborted(signal?: AbortSignal): void {
  if (signal?.aborted) {
    throw new SentinelError("CANCELLED", "Cancelled", 499);
  }
}

async function mapWithConcurrency<T, R>(
  items: readonly T[],
  concurrency: number,
  signal: AbortSignal | undefined,
  worker: (item: T, index: number) => Promise<R>,
): Promise<R[]> {
  const results = new Array<R>(items.length);
  const limit = Math.max(1, Math.min(concurrency, items.length || 1));
  let nextIndex = 0;

  async function runWorker(): Promise<void> {
    while (true) {
      assertNotAborted(signal);
      const idx = nextIndex++;
      if (idx >= items.length) return;
      const item = items[idx] as T;
      results[idx] = await worker(item, idx);
    }
  }

  await Promise.all(Array.from({ length: limit }, () => runWorker()));
  return results;
}

export function sortAndRankEvaluations(
  evaluations: NodeEvaluation[],
  currentNode: string,
  pinnedNode: string | null,
): NodeEvaluation[] {
  const sorted = [...evaluations].sort((a, b) => {
    if (a.score.eligible !== b.score.eligible) return a.score.eligible ? -1 : 1;
    if (b.score.total !== a.score.total) return b.score.total - a.score.total;
    const aP95 = a.latency.p95 > 0 ? a.latency.p95 : Number.MAX_SAFE_INTEGER;
    const bP95 = b.latency.p95 > 0 ? b.latency.p95 : Number.MAX_SAFE_INTEGER;
    return aP95 - bP95;
  });
  return sorted.map((ev, idx) => ({
    ...ev,
    rank: idx + 1,
    isCurrent: ev.name === currentNode,
    isPinned: Boolean(pinnedNode && ev.name === pinnedNode),
  }));
}

interface DeepProbeOutcome {
  latency: LatencyMetrics;
  risk?: RiskProfile;
  ai?: AiProbeSummary;
  cacheHit: boolean;
}

function isAiTargetClean(r: AiTargetProbeResult): boolean {
  return !r.error && r.statusCode !== null && r.statusCode < 500;
}

function isAiProbeCacheable(ai: AiProbeSummary | undefined): boolean {
  if (!ai) return false;
  const results = Object.values(ai.targets);
  return results.length > 0 && results.every(isAiTargetClean);
}

async function probeSingleNodeDeep(
  nodeName: string,
  latency: LatencyMetrics,
  isolationSession: ProbeIsolationSession,
  aiByExitIp: Map<string, AiProbeSummary>,
  opts: PipelineRunOptions,
): Promise<DeepProbeOutcome> {
  const { client, config, riskCache, bypassCache, signal } = opts;
  if (latency.samples.length === 0) {
    return { latency, cacheHit: false };
  }

  assertNotAborted(signal);
  await isolationSession.selectForProbe(nodeName);
  const proxyUrl = client.resolved.mixedProxyUrl;
  const riskEndpoints = opts.probeEndpoints?.risk;
  const cf = await probeExitIp({ proxyUrl, timeoutMs: 5000, signal, endpoints: riskEndpoints });

  const riskPromise = cf.ip
    ? riskCache.getOrCompute(
        cf.ip,
        config.exitIpCacheTtlSec,
        () => probeRiskProfile({ proxyUrl, timeoutMs: 8000, signal, endpoints: riskEndpoints }, cf),
        Boolean(bypassCache),
      )
    : probeRiskProfile({ proxyUrl, timeoutMs: 8000, signal, endpoints: riskEndpoints }, cf).then(
        (profile) => {
          if (profile.exitIp) riskCache.set(profile, config.exitIpCacheTtlSec);
          return { profile, fromCache: false };
        },
      );

  const cachedAi = !bypassCache && cf.ip ? aiByExitIp.get(cf.ip) : undefined;
  const aiPromise = cachedAi
    ? Promise.resolve(cachedAi)
    : probeAiTargets({
        proxyUrl,
        targets: config.aiTargets,
        timeoutMs: 8000,
        concurrency: config.deepConcurrency,
        signal,
        endpoints: opts.probeEndpoints?.ai,
      });

  const [riskResult, ai] = await Promise.all([riskPromise, aiPromise]);
  const resolvedIp = cf.ip || riskResult.profile.exitIp;
  // Cache only clean non-error HTTP AI probe outcomes so transient failures never contaminate sibling nodes.
  if (!bypassCache && resolvedIp && !cachedAi && isAiProbeCacheable(ai)) {
    aiByExitIp.set(resolvedIp, ai);
  }

  return {
    latency,
    risk: riskResult.profile,
    ai,
    cacheHit: riskResult.fromCache,
  };
}

export async function runEvaluationPipeline(opts: PipelineRunOptions): Promise<PipelineRunResult> {
  const { runId, client, config, store, signal } = opts;
  const startedAt = Date.now();
  const profile = opts.overrideProfile ?? config.profile;
  const topK = Math.max(1, opts.overrideTopK ?? config.topK);
  const autoSwitch = opts.forceSwitch ? true : (opts.overrideAutoSwitch ?? config.autoSwitch);
  const stageDurationsMs: Partial<Record<RunPhase, number>> = {};

  const emit = (phase: RunPhase, stageIndex: number, completed: number, total: number, message: string) => {
    opts.onProgress?.({
      runId,
      phase,
      stageIndex,
      totalStages: 5,
      completed,
      total,
      message,
      startedAt,
      updatedAt: Date.now(),
    });
  };

  assertNotAborted(signal);
  const tDiscover = Date.now();
  emit("DISCOVERING", 1, 0, 1, "正在获取 Clash 策略组与节点列表...");
  const proxiesRes = await client.getProxies(5000, signal);
  const groups = extractGroups(proxiesRes.proxies);
  const activeGroup = pickActiveGroup(groups, opts.overrideGroup || config.targetGroup);
  if (!activeGroup) {
    throw new SentinelError("NOT_FOUND", "No selectable proxy group found in Mihomo", 404);
  }

  const groupItem = proxiesRes.proxies[activeGroup.name];
  const memberNames = groupItem?.all ?? [];
  const memberItems = memberNames.map((name) => ({
    name,
    type: proxiesRes.proxies[name]?.type ?? "Unknown",
  }));
  const { included, excluded } = filterProxyNodes(memberItems, config.excludePatterns, config.pinnedNode);
  const isolationPlan = planProbeIsolation(
    proxiesRes.proxies,
    activeGroup.name,
    config.probeGroup,
    config.isolationMode,
  );
  const isolationSession = createProbeIsolationSession(client, isolationPlan);
  stageDurationsMs.DISCOVERING = Date.now() - tDiscover;

  const tFast = Date.now();
  let fastDone = 0;
  emit("FAST_SCREENING", 2, 0, included.length, `并发初筛 ${included.length} 个节点延迟...`);
  const fastResults = await mapWithConcurrency(included, config.fastConcurrency, signal, async (node) => {
    const delay = await client.testProxyDelay(node.name, undefined, undefined, signal);
    fastDone += 1;
    emit("FAST_SCREENING", 2, fastDone, included.length, `初筛延迟 ${fastDone}/${included.length}`);
    return { ...node, fastDelayMs: delay };
  });

  const reachableFast = fastResults
    .filter((r) => r.fastDelayMs !== null)
    .sort((a, b) => (a.fastDelayMs ?? 99999) - (b.fastDelayMs ?? 99999));
  const deepSet = new Set<string>(reachableFast.slice(0, topK).map((r) => r.name));
  if (included.some((n) => n.name === activeGroup.now)) deepSet.add(activeGroup.now);
  if (config.pinnedNode && included.some((n) => n.name === config.pinnedNode)) deepSet.add(config.pinnedNode);
  const deepTargets = fastResults.filter((r) => deepSet.has(r.name));

  // Stage 2B: Parallel multi-round latency retest for Top-K BEFORE touching active proxy selection.
  const latencyMap = new Map<string, LatencyMetrics>();
  const extraRounds = Math.max(0, config.latencyRounds - 1);
  if (extraRounds > 0 && deepTargets.length > 0) {
    emit(
      "FAST_SCREENING",
      2,
      included.length,
      included.length,
      `并发复测 Top-${deepTargets.length} 延迟抖动 (${config.latencyRounds} 轮)...`,
    );
    await mapWithConcurrency(deepTargets, config.fastConcurrency, signal, async (target) => {
      const samples: Array<number | null> = [target.fastDelayMs];
      for (let r = 0; r < extraRounds; r++) {
        assertNotAborted(signal);
        samples.push(await client.testProxyDelay(target.name, undefined, undefined, signal));
      }
      latencyMap.set(target.name, computeLatencyMetrics(samples));
    });
  } else {
    for (const target of deepTargets) {
      latencyMap.set(target.name, computeLatencyMetrics([target.fastDelayMs]));
    }
  }
  stageDurationsMs.FAST_SCREENING = Date.now() - tFast;

  const tDeep = Date.now();
  const deepMap = new Map<string, DeepProbeOutcome>();
  const aiByExitIp = new Map<string, AiProbeSummary>();
  const uniqueExitIps = new Set<string>();
  const degradedSet = new Set<string>();
  let exitIpCacheHits = 0;
  let isolationDegraded = false;
  try {
    // P0-3: Verify probe-group actually routes probe traffic by checking exit IP change
    // across up to 2 distinct candidates (preventing false positives on shared-exit-IP relays).
    if (isolationPlan.mode === "probe-group") {
      const candidates = deepTargets
        .filter((t) => t.fastDelayMs !== null && t.name !== activeGroup.now && t.name !== isolationPlan.originalNode)
        .concat(
          deepTargets.filter(
            (t) => t.fastDelayMs !== null && t.name !== activeGroup.now && t.name === isolationPlan.originalNode,
          ),
        );
      if (candidates.length === 0) {
        degradedSet.add("ISOLATION_CHECK_SKIPPED");
        emit(
          "DEEP_PROBING",
          3,
          0,
          deepTargets.length,
          `探针组 "${isolationPlan.probeGroup}" 缺少可对照的候选节点，已跳过隔离自检`,
        );
      } else {
        const proxyUrl = client.resolved.mixedProxyUrl;
        const riskEndpoints = opts.probeEndpoints?.risk;
        const baseline = await probeExitIp({ proxyUrl, timeoutMs: 5000, signal, endpoints: riskEndpoints });
        if (!baseline.ip) {
          isolationDegraded = true;
          degradedSet.add("ISOLATION_CHECK_SKIPPED");
          emit(
            "DEEP_PROBING",
            3,
            0,
            deepTargets.length,
            `探针组 "${isolationPlan.probeGroup}" 基线出口 IP 探测失败，隔离自检不可用，已降级为仅初筛`,
          );
        } else {
          let verifiedDifferent = false;
          for (const cand of candidates.slice(0, 2)) {
            assertNotAborted(signal);
            await isolationSession.selectForProbe(cand.name);
            const probed = await probeExitIp({ proxyUrl, timeoutMs: 5000, signal, endpoints: riskEndpoints });
            if (!probed.ip || probed.ip !== baseline.ip) {
              verifiedDifferent = true;
              break;
            }
          }
          if (!verifiedDifferent) {
            isolationDegraded = true;
            degradedSet.add("ISOLATION_NOT_EFFECTIVE");
            await isolationSession.restore();
            emit(
              "DEEP_PROBING",
              3,
              0,
              deepTargets.length,
              `探针组 "${isolationPlan.probeGroup}" 隔离未生效（出口 IP 未随切换变化），已回滚并降级为仅初筛`,
            );
          }
        }
      }
    }

    if (!isolationDegraded) {
      for (let i = 0; i < deepTargets.length; i++) {
        assertNotAborted(signal);
        const target = deepTargets[i];
        if (!target) continue;
        emit("DEEP_PROBING", 3, i, deepTargets.length, `深度探测 (${i + 1}/${deepTargets.length}): ${target.name}`);
        const latency = latencyMap.get(target.name) ?? computeLatencyMetrics([target.fastDelayMs]);
        const outcome = await probeSingleNodeDeep(target.name, latency, isolationSession, aiByExitIp, opts);
        deepMap.set(target.name, outcome);
        if (outcome.cacheHit) exitIpCacheHits += 1;
        if (outcome.risk?.exitIp) uniqueExitIps.add(outcome.risk.exitIp);
        for (const p of outcome.risk?.degradedProviders ?? []) degradedSet.add(p);
      }
    }
  } finally {
    try {
      await isolationSession.restore();
      if (isolationSession.skippedRestoreReason === "no-original-node") {
        degradedSet.add("PROBE_RESTORE_SKIPPED_NO_ORIGINAL");
        emit(
          "DEEP_PROBING",
          3,
          deepTargets.length,
          deepTargets.length,
          `探针组 "${isolationPlan.probeGroup}" 初始无选中节点，无法自动恢复至探前状态`,
        );
      }
    } catch (restoreErr) {
      degradedSet.add("PROBE_RESTORE_FAILED");
      emit(
        "ERROR",
        3,
        deepTargets.length,
        deepTargets.length,
        `探针组未能恢复原节点，请手动检查：${restoreErr instanceof Error ? restoreErr.message : String(restoreErr)}`,
      );
      throw restoreErr;
    }
  }
  stageDurationsMs.DEEP_PROBING = Date.now() - tDeep;

  const tScore = Date.now();
  emit("SCORING", 4, 0, fastResults.length, "正在计算综合评分与历史 EMA...");
  const now = Date.now();
  const rawEvaluations: NodeEvaluation[] = fastResults.map((item) => {
    const deep = deepMap.get(item.name);
    const latency = deep ? deep.latency : computeLatencyMetrics([item.fastDelayMs]);
    const prevHistory = store.getHistory(item.name);
    const score = computeNodeScore({
      latency,
      risk: deep?.risk,
      ai: deep?.ai,
      profile,
      customWeights: config.customWeights,
      aiTargets: config.aiTargets,
      history: prevHistory,
    });
    store.setHistory(
      updateNodeHistory(prevHistory, {
        name: item.name,
        instantScore: score.instant,
        failed: latency.samples.length === 0,
        now,
        exitIp: deep?.risk?.exitIp,
      }),
    );
    const riskProbed = Boolean(deep?.risk && (deep.risk.exitIp || deep.risk.ippureScore !== null));
    const aiProbed = Boolean(deep?.ai && Object.values(deep.ai.targets).some(isAiTargetClean));
    const ev: NodeEvaluation = {
      name: item.name,
      type: item.type,
      deepProbed: riskProbed || aiProbed,
      riskProbed,
      aiProbed,
      fastDelayMs: item.fastDelayMs,
      latency,
      risk: deep?.risk,
      ai: deep?.ai,
      score,
    };
    opts.onNodeEvaluated?.(ev);
    return ev;
  });

  const ranked = sortAndRankEvaluations(rawEvaluations, activeGroup.now, config.pinnedNode);
  let decision = decideSwitch({
    group: activeGroup.name,
    currentNode: activeGroup.now,
    evaluations: ranked,
    autoSwitch,
    pinnedNode: config.pinnedNode,
    hysteresisDelta: opts.forceSwitch ? 0 : config.hysteresisDelta,
    cooldownSec: opts.forceSwitch ? 0 : config.cooldownSec,
    forceSwitch: opts.forceSwitch,
    lastSwitchAt: store.getLastSwitchAt(),
    now,
  });
  stageDurationsMs.SCORING = Date.now() - tScore;

  let finalCurrentNode = activeGroup.now;
  if (decision.action === "SWITCHED") {
    const tApply = Date.now();
    emit("APPLYING", 5, 0, 2, `正在切换 ${activeGroup.name} -> ${decision.toNode}...`);
    await client.selectProxy(activeGroup.name, decision.toNode, 4000, signal);
    stageDurationsMs.APPLYING = Date.now() - tApply;

    const tVerify = Date.now();
    emit("VERIFYING", 5, 1, 2, `正在验证新节点 ${decision.toNode} 连通性...`);
    const verifyDelay = await client.testProxyDelay(decision.toNode, undefined, undefined, signal);
    if (verifyDelay === null) {
      await client.selectProxy(activeGroup.name, activeGroup.now).catch(() => {});
      decision = {
        ...decision,
        action: "ROLLED_BACK",
        verified: false,
        reason: `Verification failed on ${decision.toNode}; rolled back to ${activeGroup.now}`,
      };
    } else {
      decision = { ...decision, verified: true };
      finalCurrentNode = decision.toNode;
    }
    stageDurationsMs.VERIFYING = Date.now() - tVerify;
  }

  store.recordDecision(decision);
  const finalRanked = sortAndRankEvaluations(ranked, finalCurrentNode, config.pinnedNode);
  const finishedAt = Date.now();
  const summary: RunSummary = {
    runId,
    startedAt,
    finishedAt,
    durationMs: finishedAt - startedAt,
    group: activeGroup.name,
    profile,
    totalNodes: memberItems.length,
    filteredOutCount: excluded.length,
    screenedCount: included.length,
    deepProbedCount: deepMap.size,
    uniqueExitIps: uniqueExitIps.size,
    exitIpCacheHits,
    degradedProviders: Array.from(degradedSet),
    stageDurationsMs,
    isolationModeUsed: isolationPlan.mode,
    isolationDegraded,
  };
  emit("DONE", 5, 2, 2, "测速与风控评估完成");
  return { group: activeGroup.name, currentNode: finalCurrentNode, evaluations: finalRanked, decision, summary };
}
