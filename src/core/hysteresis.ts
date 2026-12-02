/**
 * Hysteresis, cooldown, pinning, and failover-bypass switch decision logic.
 */

import type { NodeEvaluation, SwitchDecision } from "../shared/models.js";

export interface HysteresisInput {
  group: string;
  currentNode: string;
  evaluations: readonly NodeEvaluation[];
  autoSwitch: boolean;
  pinnedNode: string | null;
  hysteresisDelta: number;
  cooldownSec: number;
  forceSwitch?: boolean;
  lastSwitchAt: number | null;
  now: number;
}

function round1(n: number): number {
  return Math.round(n * 10) / 10;
}

export function selectBestCandidate(
  evaluations: readonly NodeEvaluation[],
): NodeEvaluation | null {
  const eligible = evaluations.filter((e) => e.score.eligible);
  if (eligible.length === 0) return null;
  return (
    [...eligible].sort((a, b) => {
      if (b.score.total !== a.score.total) return b.score.total - a.score.total;
      return a.latency.p95 - b.latency.p95;
    })[0] ?? null
  );
}

export function decideSwitch(input: HysteresisInput): SwitchDecision {
  const { group, currentNode, evaluations, autoSwitch, pinnedNode, now } = input;
  const currentEval = evaluations.find((e) => e.name === currentNode) ?? null;
  const fromScore = currentEval ? currentEval.score.total : null;
  const best = selectBestCandidate(evaluations);

  if (!best) {
    return {
      action: "KEPT_CURRENT",
      group,
      fromNode: currentNode,
      toNode: currentNode,
      fromScore,
      toScore: fromScore,
      scoreDelta: 0,
      reason: "No eligible candidate node passed hard gates",
      failoverBypass: false,
      timestamp: now,
    };
  }

  const toScore = best.score.total;
  const scoreDelta = fromScore === null ? toScore : round1(toScore - fromScore);

  if (best.name === currentNode) {
    return {
      action: "KEPT_CURRENT",
      group,
      fromNode: currentNode,
      toNode: best.name,
      fromScore,
      toScore,
      scoreDelta: 0,
      reason: "Current node is already the highest-scoring eligible node",
      failoverBypass: false,
      timestamp: now,
    };
  }

  if (!autoSwitch) {
    return {
      action: "RECOMMEND_ONLY",
      group,
      fromNode: currentNode,
      toNode: best.name,
      fromScore,
      toScore,
      scoreDelta,
      reason: "Auto-switch is disabled; recommending top node only",
      failoverBypass: false,
      timestamp: now,
    };
  }

  if (pinnedNode && pinnedNode === currentNode) {
    return {
      action: "SKIPPED_PINNED",
      group,
      fromNode: currentNode,
      toNode: best.name,
      fromScore,
      toScore,
      scoreDelta,
      reason: `Current node "${currentNode}" is pinned`,
      failoverBypass: false,
      timestamp: now,
    };
  }

  const failoverBypass =
    !currentEval ||
    !currentEval.score.eligible ||
    currentEval.latency.lossRate >= 0.8 ||
    currentEval.score.total < 20;

  if (!failoverBypass && !input.forceSwitch) {
    const cooldownMs = Math.max(0, input.cooldownSec) * 1000;
    if (input.lastSwitchAt !== null && now - input.lastSwitchAt < cooldownMs) {
      const remainSec = Math.ceil((cooldownMs - (now - input.lastSwitchAt)) / 1000);
      return {
        action: "SKIPPED_COOLDOWN",
        group,
        fromNode: currentNode,
        toNode: best.name,
        fromScore,
        toScore,
        scoreDelta,
        reason: `Cooldown active (${remainSec}s remaining)`,
        failoverBypass: false,
        timestamp: now,
      };
    }

    if (scoreDelta <= 0 || scoreDelta < input.hysteresisDelta) {
      return {
        action: "SKIPPED_HYSTERESIS",
        group,
        fromNode: currentNode,
        toNode: best.name,
        fromScore,
        toScore,
        scoreDelta,
        reason:
          scoreDelta <= 0
            ? `No score improvement (${scoreDelta}) over current node "${currentNode}"`
            : `Score gain ${scoreDelta} is below hysteresis threshold ${input.hysteresisDelta}`,
        failoverBypass: false,
        timestamp: now,
      };
    }
  }

  return {
    action: "SWITCHED",
    group,
    fromNode: currentNode,
    toNode: best.name,
    fromScore,
    toScore,
    scoreDelta,
    reason: failoverBypass
      ? `Failover bypass triggered; switching to ${best.name} (${toScore})`
      : `Switching to ${best.name} (+${scoreDelta} over ${currentNode})`,
    failoverBypass,
    timestamp: now,
  };
}
