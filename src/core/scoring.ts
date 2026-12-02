/**
 * Multi-dimensional proxy node scoring engine (Network + IP Purity + AI Reachability).
 * Pure functions with zero I/O so unit tests can verify every edge case.
 */

import type {
  AiProbeSummary,
  AiTargetId,
  LatencyMetrics,
  NodeHistoryRecord,
  ProfileId,
  RiskProfile,
  ScoreBreakdown,
  ScorePenalty,
  ScoreWeights,
} from "../shared/models.js";
import { resolveAiHardCap, resolveWeights } from "../shared/presets.js";
import { blendInstantAndHistory, clampScore } from "./ema.js";

const CORE_AI_TARGETS = new Set<AiTargetId>(["claude", "openai", "gemini"]);

export function computeLatencyMetrics(rawSamples: readonly (number | null)[]): LatencyMetrics {
  if (rawSamples.length === 0) {
    return { p50: 0, p95: 0, jitter: 0, lossRate: 1, samples: [] };
  }
  const valid = rawSamples.filter((v): v is number => typeof v === "number" && Number.isFinite(v) && v > 0);
  const lossRate = Math.round(((rawSamples.length - valid.length) / rawSamples.length) * 1000) / 1000;
  if (valid.length === 0) {
    return { p50: 0, p95: 0, jitter: 0, lossRate: 1, samples: [] };
  }

  const sorted = [...valid].sort((a, b) => a - b);
  const percentile = (p: number): number => {
    const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil(sorted.length * p) - 1));
    return Math.round(sorted[idx] ?? 0);
  };
  const p50 = percentile(0.5);
  const p95 = percentile(0.95);

  let jitter = 0;
  if (valid.length > 1) {
    let diffSum = 0;
    for (let i = 1; i < valid.length; i++) {
      diffSum += Math.abs((valid[i] ?? 0) - (valid[i - 1] ?? 0));
    }
    jitter = Math.round(diffSum / (valid.length - 1));
  }

  return { p50, p95, jitter, lossRate, samples: valid.map((v) => Math.round(v)) };
}

export function scoreNetwork(
  latency: LatencyMetrics,
  penalties: ScorePenalty[],
  highlights: string[],
): number {
  if (latency.samples.length === 0 || latency.lossRate >= 1) {
    penalties.push({ code: "net-unreachable", delta: -100, label: "节点不可达" });
    return 0;
  }

  let base: number;
  if (latency.p95 <= 80) {
    base = 100;
    highlights.push(`极低延迟 P95 ${latency.p95}ms`);
  } else if (latency.p95 <= 250) {
    base = 100 - ((latency.p95 - 80) / 170) * 25;
  } else if (latency.p95 <= 600) {
    base = 75 - ((latency.p95 - 250) / 350) * 35;
  } else if (latency.p95 <= 1500) {
    base = 40 - ((latency.p95 - 600) / 900) * 40;
  } else {
    base = 0;
  }

  if (latency.jitter > 80) {
    const pen = Math.min(20, Math.round((latency.jitter - 80) / 10));
    base -= pen;
    penalties.push({ code: "net-jitter", delta: -pen, label: `抖动偏高 (${latency.jitter}ms)` });
  }

  if (latency.lossRate > 0) {
    const pen = Math.round(latency.lossRate * 60);
    base -= pen;
    penalties.push({
      code: "net-loss",
      delta: -pen,
      label: `丢包率 ${Math.round(latency.lossRate * 100)}%`,
    });
  }

  return clampScore(base);
}

export function scorePurity(
  risk: RiskProfile | undefined,
  penalties: ScorePenalty[],
  highlights: string[],
): number {
  if (!risk) {
    penalties.push({ code: "purity-not-probed", delta: -20, label: "仅初筛（未深测纯净度）" });
    return 30;
  }

  let base: number;
  if (risk.ippureScore !== null) {
    base = 100 - risk.ippureScore;
  } else {
    base = 42;
    penalties.push({
      code: "purity-unverified",
      delta: -15,
      label: "风险源降级（未校验）",
    });
  }
  if (risk.ippureScore !== null && risk.ippureScore <= 25) {
    highlights.push(`IPPure 低风险 (${risk.ippureScore}%)`);
  } else if (risk.ippureScore !== null && risk.ippureScore >= 70) {
    penalties.push({
      code: "purity-high-risk",
      delta: -Math.round((risk.ippureScore - 50) * 0.5),
      label: `IPPure 风险偏高 (${risk.ippureScore}%)`,
    });
  }

  if (risk.ipType === "residential") {
    base += 12;
    highlights.push("住宅 IP");
  } else if (risk.ipType === "isp") {
    base += 6;
    highlights.push("ISP IP");
  } else if (risk.ipType === "datacenter") {
    base -= 10;
    penalties.push({ code: "purity-datacenter", delta: -10, label: "机房 IP" });
  }

  if (risk.ipSource === "native") {
    base += 8;
    highlights.push("原生 IP");
  } else if (risk.ipSource === "broadcast") {
    base -= 8;
    penalties.push({ code: "purity-broadcast", delta: -8, label: "广播 IP" });
  }

  if (risk.botRatio !== null) {
    if (risk.botRatio >= 80) {
      base -= 18;
      penalties.push({
        code: "purity-high-bot",
        delta: -18,
        label: `Bot 流量过高 (${Math.round(risk.botRatio)}%)`,
      });
    } else if (risk.botRatio >= 60) {
      base -= 10;
      penalties.push({
        code: "purity-mid-bot",
        delta: -10,
        label: `Bot 流量偏高 (${Math.round(risk.botRatio)}%)`,
      });
    } else if (risk.botRatio <= 20) {
      base += 5;
      highlights.push("低 Bot 流量");
    }
  }

  if (risk.geoConsensus.consistent === false && risk.geoConsensus.divergences.length > 0) {
    base -= 8;
    penalties.push({ code: "purity-geo-drift", delta: -8, label: "多库定位分歧" });
  }

  return clampScore(base);
}

export function scoreAi(
  ai: AiProbeSummary | undefined,
  activeTargets: readonly AiTargetId[],
  penalties: ScorePenalty[],
  highlights: string[],
): number {
  if (!ai) {
    penalties.push({ code: "ai-not-probed", delta: -20, label: "仅初筛（未深测 AI）" });
    return 30;
  }
  const targetIds = activeTargets.length > 0 ? activeTargets : (Object.keys(ai.targets) as AiTargetId[]);
  let weightedSum = 0;
  let totalWeight = 0;
  let coreChecked = 0;
  let coreClean = 0;

  for (const id of targetIds) {
    const res = ai.targets[id];
    if (!res) continue;
    const weight = CORE_AI_TARGETS.has(id) ? 1 : 0.5;
    let targetScore = 100;

    if (!res.reachable) {
      targetScore = 0;
      penalties.push({ code: `ai-down-${id}`, delta: -30, label: `${id} 不可达` });
    } else if (res.regionBlocked) {
      targetScore = 10;
      penalties.push({ code: `ai-region-${id}`, delta: -25, label: `${id} 地区受限` });
    } else if (res.cfChallenged) {
      targetScore = 35;
      penalties.push({ code: `ai-cf-${id}`, delta: -20, label: `${id} 触发验证盾` });
    } else {
      if (res.ttfbMs !== null && res.ttfbMs > 1200) {
        targetScore -= Math.min(20, Math.round((res.ttfbMs - 1200) / 100));
      }
      if (CORE_AI_TARGETS.has(id)) coreClean += 1;
    }

    if (CORE_AI_TARGETS.has(id)) coreChecked += 1;
    weightedSum += clampScore(targetScore) * weight;
    totalWeight += weight;
  }

  if (coreChecked > 0 && coreClean === coreChecked) {
    highlights.push("AI 主流站点无盾直通");
  }

  if (totalWeight === 0) return 50;
  return clampScore(weightedSum / totalWeight);
}

export interface ComputeScoreInput {
  latency: LatencyMetrics;
  risk?: RiskProfile;
  ai?: AiProbeSummary;
  profile: ProfileId;
  customWeights: ScoreWeights;
  aiTargets: readonly AiTargetId[];
  history?: NodeHistoryRecord | null;
}

export function computeNodeScore(input: ComputeScoreInput): ScoreBreakdown {
  const penalties: ScorePenalty[] = [];
  const highlights: string[] = [];
  const hardGateReasons: string[] = [];

  const net = scoreNetwork(input.latency, penalties, highlights);
  const purity = scorePurity(input.risk, penalties, highlights);
  const ai = scoreAi(input.ai, input.aiTargets, penalties, highlights);

  if (input.latency.samples.length === 0 || input.latency.lossRate >= 0.8) {
    hardGateReasons.push("高丢包或节点不可达");
  }
  if (input.risk?.ippureScore !== null && input.risk?.ippureScore !== undefined && input.risk.ippureScore >= 85) {
    hardGateReasons.push(`IPPure 风险过高 (${input.risk.ippureScore}%)`);
  }

  let anyCoreBlocked = false;
  if (input.ai) {
    const coreIds = input.aiTargets.filter((id) => CORE_AI_TARGETS.has(id));
    let corePresent = 0;
    let coreDead = 0;
    for (const id of coreIds) {
      const res = input.ai.targets[id];
      if (!res) continue;
      corePresent += 1;
      if (!res.reachable || res.regionBlocked) coreDead += 1;
      if (res.regionBlocked || res.cfChallenged) anyCoreBlocked = true;
    }
    if (input.profile === "ai-guard" && corePresent > 0 && coreDead === corePresent) {
      hardGateReasons.push("AI 核心站点全部不可用");
    }
  }

  const weights = resolveWeights({
    profile: input.profile,
    customWeights: input.customWeights,
  });
  // Conservatively discount purity optimism above 45 when risk providers degraded;
  // never inflate a low/unverified purity score upward.
  const purityConfidence = input.risk ? Math.max(0, Math.min(1, input.risk.confidence)) : 1;
  const purityEffective =
    purity > 45 ? clampScore(45 + (purity - 45) * purityConfidence) : purity;
  if (input.risk && purityEffective < purity) {
    const shrinkDelta = Math.round((purityEffective - purity) * 10) / 10;
    const confLabel = Math.round(purityConfidence * 100) / 100;
    penalties.push({
      code: "confidence-shrink",
      delta: shrinkDelta,
      label: `风控置信度折减 (${purity}→${purityEffective}, conf=${confLabel})`,
    });
  }
  let instant = clampScore(net * weights.net + purityEffective * weights.purity + ai * weights.ai);

  const aiHardCap = resolveAiHardCap(input.profile);
  if (aiHardCap !== null && anyCoreBlocked && instant > aiHardCap) {
    penalties.push({
      code: "ai-hard-cap",
      delta: Math.round((aiHardCap - instant) * 10) / 10,
      label: `AI 受限封顶 (${aiHardCap})`,
    });
    instant = aiHardCap;
  }

  const { total, emaHistory } = blendInstantAndHistory(instant, input.history);

  return {
    total,
    instant,
    emaHistory,
    subScores: { net, purity: purityEffective, ai },
    eligible: hardGateReasons.length === 0,
    hardGateReasons,
    highlights,
    penalties,
  };
}
