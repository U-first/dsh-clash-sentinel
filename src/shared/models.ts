/**
 * Shared domain models for dsh-clash-sentinel.
 * Zero runtime dependencies so both Host and Web Client bundles stay lean.
 */

export type RunPhase =
  | "IDLE"
  | "DISCOVERING"
  | "FAST_SCREENING"
  | "DEEP_PROBING"
  | "SCORING"
  | "APPLYING"
  | "VERIFYING"
  | "DONE"
  | "ROLLED_BACK"
  | "CANCELLED"
  | "ERROR";

export type ProfileId = "ai-guard" | "low-latency" | "balanced" | "custom";

export type ControllerTransport = "auto" | "named-pipe" | "http";

export type ProbeIsolationMode = "auto" | "probe-group" | "snapshot-rollback";

export type IpSource = "native" | "broadcast" | "unknown";

export type IpType = "residential" | "isp" | "datacenter" | "unknown";

export type AiTargetId = "claude" | "openai" | "gemini" | "github";

export interface ScoreWeights {
  purity: number;
  ai: number;
  net: number;
}

export interface LatencyMetrics {
  p50: number;
  p95: number;
  jitter: number;
  lossRate: number;
  samples: number[];
}

export interface GeoDivergence {
  provider: string;
  country: string;
  city?: string;
}

export interface GeoConsensus {
  consistent: boolean | null;
  primaryCountry: string;
  divergences: GeoDivergence[];
}

export interface RiskProfile {
  exitIp: string;
  asn: string;
  asOrg: string;
  ipSource: IpSource;
  ipType: IpType;
  /** 0-100, higher means riskier (IPPure risk score) */
  ippureScore: number | null;
  /** 0-100 (%), higher means more bot traffic */
  botRatio: number | null;
  geoConsensus: GeoConsensus;
  /** 0-1, reflects data completeness after provider degradation */
  confidence: number;
  degradedProviders: string[];
  cachedAt: number;
  fromCache?: boolean;
}

export interface AiTargetProbeResult {
  reachable: boolean;
  cfChallenged: boolean;
  regionBlocked: boolean;
  redirected?: boolean;
  statusCode: number | null;
  ttfbMs: number | null;
  error?: string;
}

export interface AiProbeSummary {
  targets: Record<AiTargetId, AiTargetProbeResult>;
}

export interface ScorePenalty {
  code: string;
  delta: number;
  label: string;
}

export interface ScoreBreakdown {
  total: number;
  instant: number;
  emaHistory: number;
  subScores: {
    net: number;
    purity: number;
    ai: number;
  };
  eligible: boolean;
  hardGateReasons: string[];
  highlights: string[];
  penalties: ScorePenalty[];
}

export interface NodeEvaluation {
  name: string;
  type: string;
  rank?: number;
  isCurrent?: boolean;
  isPinned?: boolean;
  /** true when node went through deep risk or AI probing; false when fast-screened only */
  deepProbed?: boolean;
  /** true when IP risk / purity probe succeeded */
  riskProbed?: boolean;
  /** true when at least one AI target returned a non-error HTTP response */
  aiProbed?: boolean;
  fastDelayMs: number | null;
  latency: LatencyMetrics;
  risk?: RiskProfile;
  ai?: AiProbeSummary;
  score: ScoreBreakdown;
}

export type SwitchAction =
  | "SWITCHED"
  | "KEPT_CURRENT"
  | "RECOMMEND_ONLY"
  | "ROLLED_BACK"
  | "SKIPPED_PINNED"
  | "SKIPPED_COOLDOWN"
  | "SKIPPED_HYSTERESIS";

export interface SwitchDecision {
  action: SwitchAction;
  group: string;
  fromNode: string;
  toNode: string;
  fromScore: number | null;
  toScore: number | null;
  scoreDelta: number;
  reason: string;
  failoverBypass: boolean;
  verified?: boolean;
  timestamp: number;
}

export interface RunProgress {
  runId: string;
  phase: RunPhase;
  stageIndex: number;
  totalStages: number;
  completed: number;
  total: number;
  message: string;
  startedAt: number;
  updatedAt: number;
}

export interface RunSummary {
  runId: string;
  startedAt: number;
  finishedAt: number;
  durationMs: number;
  group: string;
  profile: ProfileId;
  totalNodes: number;
  filteredOutCount: number;
  screenedCount: number;
  deepProbedCount: number;
  uniqueExitIps: number;
  exitIpCacheHits: number;
  degradedProviders: string[];
  stageDurationsMs: Partial<Record<RunPhase, number>>;
  isolationModeUsed: "probe-group" | "snapshot-rollback";
  /** true when probe-group exit-IP self-check detected unrouted traffic and degraded */
  isolationDegraded?: boolean;
}

export interface NodeHistoryRecord {
  name: string;
  emaScore: number;
  sampleCount: number;
  consecutiveFailures: number;
  lastSeenAt: number;
  lastExitIp?: string;
}

export interface ProxyGroupSummary {
  name: string;
  type: string;
  now: string;
  allCount: number;
}

export interface ControllerStatus {
  connected: boolean;
  transport: "named-pipe" | "http" | "none";
  endpoint: string;
  mihomoVersion: string | null;
  meta: boolean;
  mixedProxyUrl: string;
  groups: ProxyGroupSummary[];
  activeGroup: string | null;
  currentNode: string | null;
  error?: string;
}

export type AlertSeverity = "info" | "warning" | "error";

export interface SentinelAlert {
  id: string;
  kind: "failover" | "rollback" | "health-degraded" | "restore-failed" | "isolation-degraded" | "info";
  severity: AlertSeverity;
  title: string;
  message: string;
  group?: string;
  fromNode?: string;
  toNode?: string;
  timestamp: number;
}

export interface HealthCheckState {
  lastCheckedAt: number | null;
  healthy: boolean | null;
  latencyMs: number | null;
  consecutiveFailures: number;
  node: string | null;
  reason?: string;
}

export interface SentinelConfig {
  controllerMode: ControllerTransport;
  controllerUrl: string;
  controllerPipe: string;
  allowRemoteController: boolean;
  mixedProxyUrl: string;
  targetGroup: string;
  probeGroup: string;
  isolationMode: ProbeIsolationMode;
  profile: ProfileId;
  customWeights: ScoreWeights;
  autoSwitch: boolean;
  hysteresisDelta: number;
  cooldownSec: number;
  topK: number;
  fastConcurrency: number;
  deepConcurrency: number;
  latencyRounds: number;
  exitIpCacheTtlSec: number;
  aiTargets: AiTargetId[];
  pinnedNode: string | null;
  favoriteNodes: string[];
  excludePatterns: string[];
  backgroundWatchEnabled: boolean;
  backgroundWatchIntervalSec: number;
  backgroundFailoverEnabled: boolean;
  healthWatchFailureThreshold: number;
}

export interface SentinelConfigDisplay extends SentinelConfig {
  hasControllerSecret: boolean;
}

export interface SentinelSnapshot {
  pluginVersion: string;
  phase: RunPhase;
  progress: RunProgress | null;
  controller: ControllerStatus;
  config: SentinelConfigDisplay;
  evaluations: NodeEvaluation[];
  lastDecision: SwitchDecision | null;
  lastSummary: RunSummary | null;
  lastError: string | null;
  lastRunAt: number | null;
  auditLogCount: number;
  health: HealthCheckState;
  recentAlerts: SentinelAlert[];
}
