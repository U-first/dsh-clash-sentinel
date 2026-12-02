import type {
  AiTargetId,
  ProfileId,
  ScoreWeights,
  SentinelConfig,
} from "./models.js";

export const PACKAGE_ID = "dsh-clash-sentinel";
export const PLUGIN_VERSION = "0.1.0";
export const API_PREFIX = "/dsh-clash-sentinel";
export const STORAGE_DOMAIN = "dsh-clash-sentinel";
export const CREDENTIAL_KEY_SECRET = "dsh-clash-sentinel.controller-secret";
/** Default mixed-port used by Clash Verge Rev v2.x when verge.yaml is absent */
export const DEFAULT_MIXED_PORT = 7897;
export const DEFAULT_MIXED_PROXY_URL = `http://127.0.0.1:${DEFAULT_MIXED_PORT}`;

export const TOOL_EVALUATE_NAME = "clash_sentinel_evaluate";
export const TOOL_SWITCH_NAME = "clash_sentinel_switch";
export const TOOL_STATUS_NAME = "clash_sentinel_status";
export const COMMAND_PROXY_CHECK_NAME = "proxy-check";

export const DEFAULT_EXCLUDE_PATTERNS: readonly string[] = [
  "剩余流量",
  "距离下次重置",
  "套餐到期",
  "到期时间",
  "过期时间",
  "官网",
  "最新地址",
  "群组",
  "通知",
  "公告",
  "流量重置",
  "余额",
  "Traffic",
  "Expire",
  "Reset",
  "Website",
];

export const BUILTIN_NON_PROXY_NAMES: ReadonlySet<string> = new Set([
  "direct",
  "reject",
  "reject-drop",
  "pass",
  "compatible",
  "global",
]);

export const NON_LEAF_PROXY_TYPES: ReadonlySet<string> = new Set([
  "selector",
  "urltest",
  "fallback",
  "loadbalance",
  "relay",
  "direct",
  "reject",
  "reject-drop",
  "rejectdrop",
  "pass",
  "compatible",
]);

export interface ProfilePreset {
  id: Exclude<ProfileId, "custom">;
  label: string;
  labelEn: string;
  description: string;
  weights: ScoreWeights;
  aiHardCap: number | null;
}

export const PROFILE_PRESETS: Record<Exclude<ProfileId, "custom">, ProfilePreset> = {
  "ai-guard": {
    id: "ai-guard",
    label: "AI 防降智",
    labelEn: "AI Anti-Degradation",
    description: "优先保障 Claude / OpenAI / Gemini 无盾直通与高 IP 纯净度，其次兼顾延迟。",
    weights: { purity: 0.35, ai: 0.35, net: 0.3 },
    aiHardCap: 45,
  },
  "low-latency": {
    id: "low-latency",
    label: "极速低延迟",
    labelEn: "Low Latency",
    description: "优先追求最低 P95 延迟与最小抖动，适合 SSH、大文件拉取和实时交互。",
    weights: { purity: 0.15, ai: 0.1, net: 0.75 },
    aiHardCap: null,
  },
  balanced: {
    id: "balanced",
    label: "均衡日常",
    labelEn: "Balanced",
    description: "兼顾网页流畅度、基础风控纯净度与 AI 可达性。",
    weights: { purity: 0.3, ai: 0.2, net: 0.5 },
    aiHardCap: 60,
  },
};

export const DEFAULT_AI_TARGETS: AiTargetId[] = ["claude", "openai", "gemini", "github"];

export const DEFAULT_CONFIG: SentinelConfig = {
  controllerMode: "auto",
  controllerUrl: "http://127.0.0.1:9097",
  controllerPipe: "",
  allowRemoteController: false,
  mixedProxyUrl: DEFAULT_MIXED_PROXY_URL,
  targetGroup: "",
  probeGroup: "",
  isolationMode: "auto",
  profile: "ai-guard",
  customWeights: { purity: 0.35, ai: 0.35, net: 0.3 },
  autoSwitch: false,
  hysteresisDelta: 8,
  cooldownSec: 300,
  topK: 15,
  fastConcurrency: 24,
  deepConcurrency: 5,
  latencyRounds: 3,
  exitIpCacheTtlSec: 1800,
  aiTargets: [...DEFAULT_AI_TARGETS],
  pinnedNode: null,
  favoriteNodes: [],
  excludePatterns: [...DEFAULT_EXCLUDE_PATTERNS],
  backgroundWatchEnabled: false,
  backgroundWatchIntervalSec: 600,
  backgroundFailoverEnabled: false,
  healthWatchFailureThreshold: 2,
};

export function resolveWeights(config: Pick<SentinelConfig, "profile" | "customWeights">): ScoreWeights {
  const raw =
    config.profile === "custom"
      ? config.customWeights
      : PROFILE_PRESETS[config.profile].weights;
  const sum = raw.purity + raw.ai + raw.net;
  if (!Number.isFinite(sum) || sum <= 0) {
    return { ...PROFILE_PRESETS["ai-guard"].weights };
  }
  return {
    purity: raw.purity / sum,
    ai: raw.ai / sum,
    net: raw.net / sum,
  };
}

export function resolveAiHardCap(profile: ProfileId): number | null {
  if (profile === "custom") return 55;
  return PROFILE_PRESETS[profile].aiHardCap;
}
