/**
 * Exponential Moving Average (EMA) and node history helpers.
 * Smooths transient spikes while preserving responsiveness to regressions.
 */

import type { NodeHistoryRecord } from "../shared/models.js";

export const DEFAULT_EMA_ALPHA = 0.35;
export const DEFAULT_INSTANT_WEIGHT = 0.7;
export const MAX_CONSECUTIVE_FAIL_PENALTY = 30;

export function clampScore(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.max(0, Math.min(100, Math.round(value * 10) / 10));
}

export function computeEma(
  previous: number | null | undefined,
  current: number,
  alpha = DEFAULT_EMA_ALPHA,
): number {
  const clampedCurrent = clampScore(current);
  if (previous === null || previous === undefined || !Number.isFinite(previous)) {
    return clampedCurrent;
  }
  const a = Math.max(0.05, Math.min(1, alpha));
  return clampScore(a * clampedCurrent + (1 - a) * previous);
}

export interface BlendedScore {
  total: number;
  emaHistory: number;
}

export function blendInstantAndHistory(
  instantScore: number,
  history: NodeHistoryRecord | null | undefined,
  instantWeight = DEFAULT_INSTANT_WEIGHT,
): BlendedScore {
  const instant = clampScore(instantScore);
  const failurePenalty = history
    ? Math.min(MAX_CONSECUTIVE_FAIL_PENALTY, Math.max(0, history.consecutiveFailures) * 10)
    : 0;
  if (!history || history.sampleCount <= 0 || !Number.isFinite(history.emaScore)) {
    return { total: clampScore(instant - failurePenalty), emaHistory: instant };
  }
  // Cold-start ramp: first 2 valid samples use higher instant weight (0.9 -> 0.8 -> 0.7)
  // so a single transient outlier does not anchor the baseline.
  const coldStartBoost = history.sampleCount < 3 ? 0.1 * (3 - history.sampleCount) : 0;
  const w = Math.max(0, Math.min(1, instantWeight + coldStartBoost));
  const emaHistory = clampScore(history.emaScore);
  const total = clampScore(w * instant + (1 - w) * emaHistory - failurePenalty);
  return { total, emaHistory };
}

export interface UpdateHistoryInput {
  name: string;
  instantScore: number;
  failed: boolean;
  now: number;
  exitIp?: string;
  alpha?: number;
}

export function updateNodeHistory(
  previous: NodeHistoryRecord | undefined,
  input: UpdateHistoryInput,
): NodeHistoryRecord {
  const alpha = input.alpha ?? DEFAULT_EMA_ALPHA;
  if (input.failed) {
    // Do not decay emaScore toward 0 on failure: consecutiveFailures already applies
    // explicit penalty in blendInstantAndHistory, avoiding double-penalization and
    // preventing cold-start first failures from poisoning the EMA baseline.
    const hasValidHistory = Boolean(
      previous && previous.sampleCount > 0 && Number.isFinite(previous.emaScore),
    );
    return {
      name: input.name,
      emaScore: hasValidHistory ? clampScore(previous!.emaScore) : 0,
      sampleCount: hasValidHistory ? previous!.sampleCount : 0,
      consecutiveFailures: (previous?.consecutiveFailures ?? 0) + 1,
      lastSeenAt: input.now,
      lastExitIp: input.exitIp ?? previous?.lastExitIp,
    };
  }

  const nextEma =
    previous && previous.sampleCount > 0
      ? computeEma(previous.emaScore, input.instantScore, alpha)
      : clampScore(input.instantScore);

  return {
    name: input.name,
    emaScore: nextEma,
    sampleCount: (previous?.sampleCount ?? 0) + 1,
    consecutiveFailures: 0,
    lastSeenAt: input.now,
    lastExitIp: input.exitIp ?? previous?.lastExitIp,
  };
}
