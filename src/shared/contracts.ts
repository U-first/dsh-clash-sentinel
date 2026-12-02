/**
 * Zero-dependency strict runtime contracts, typed error taxonomy, and URL/secret guards.
 * Keeps both Host and Client bundles 100% free of third-party runtime libraries.
 */

import type {
  AiTargetId,
  ControllerStatus,
  ControllerTransport,
  HealthCheckState,
  NodeEvaluation,
  ProbeIsolationMode,
  ProfileId,
  RunProgress,
  RunSummary,
  ScoreWeights,
  SentinelAlert,
  SentinelConfigDisplay,
  SentinelSnapshot,
  SwitchDecision,
} from "./models.js";

export type SentinelErrorCode =
  | "VALIDATION_ERROR"
  | "RUN_IN_PROGRESS"
  | "CONTROLLER_UNAVAILABLE"
  | "ISOLATION_UNAVAILABLE"
  | "RESTORE_FAILED"
  | "CANCELLED"
  | "DISPOSED"
  | "NOT_FOUND";

export class SentinelError extends Error {
  readonly code: SentinelErrorCode;
  readonly httpStatus: number;

  constructor(code: SentinelErrorCode, message: string, httpStatus = 400) {
    super(message);
    this.name = "SentinelError";
    this.code = code;
    this.httpStatus = httpStatus;
  }
}

export interface SentinelConfigPatch {
  controllerMode?: ControllerTransport;
  controllerUrl?: string;
  controllerPipe?: string;
  allowRemoteController?: boolean;
  mixedProxyUrl?: string;
  targetGroup?: string;
  probeGroup?: string;
  isolationMode?: ProbeIsolationMode;
  profile?: ProfileId;
  customWeights?: ScoreWeights;
  autoSwitch?: boolean;
  hysteresisDelta?: number;
  cooldownSec?: number;
  topK?: number;
  fastConcurrency?: number;
  deepConcurrency?: number;
  latencyRounds?: number;
  exitIpCacheTtlSec?: number;
  aiTargets?: AiTargetId[];
  pinnedNode?: string | null;
  favoriteNodes?: string[];
  excludePatterns?: string[];
  backgroundWatchEnabled?: boolean;
  backgroundWatchIntervalSec?: number;
  backgroundFailoverEnabled?: boolean;
  healthWatchFailureThreshold?: number;
  controllerSecret?: string;
  clearControllerSecret?: boolean;
}

export interface RunEvaluateRequest {
  group?: string;
  profile?: ProfileId;
  autoSwitch?: boolean;
  forceSwitch?: boolean;
  bypassCache?: boolean;
  topK?: number;
}

export interface SwitchNodeRequest {
  group?: string;
  node: string;
  verify?: boolean;
  reason?: string;
}

export interface PinNodeRequest {
  node: string | null;
}

export type SentinelStreamEvent =
  | { type: "snapshot"; snapshot: SentinelSnapshot }
  | { type: "progress"; progress: RunProgress }
  | { type: "node_evaluated"; runId: string; evaluation: NodeEvaluation }
  | { type: "decision"; runId: string; decision: SwitchDecision }
  | { type: "summary"; runId: string; summary: RunSummary }
  | { type: "health"; health: HealthCheckState }
  | { type: "alert"; alert: SentinelAlert }
  | { type: "error"; runId: string | null; message: string }
  | { type: "heartbeat"; timestamp: number };

export interface StateApiResponse {
  ok: boolean;
  snapshot: SentinelSnapshot;
  error?: string;
}

export interface ActionApiResponse {
  ok: boolean;
  snapshot: SentinelSnapshot;
  decision?: SwitchDecision | null;
  error?: string;
}

export interface ControllerTestApiResponse {
  ok: boolean;
  controller: ControllerStatus;
  config: SentinelConfigDisplay;
  error?: string;
}

export interface AuditLogsApiResponse {
  ok: boolean;
  entries: SwitchDecision[];
  total: number;
}

const PROFILE_IDS = new Set<ProfileId>(["ai-guard", "low-latency", "balanced", "custom"]);
const TRANSPORTS = new Set<ControllerTransport>(["auto", "named-pipe", "http"]);
const ISOLATION_MODES = new Set<ProbeIsolationMode>(["auto", "probe-group", "snapshot-rollback"]);
const AI_TARGET_IDS = new Set<AiTargetId>(["claude", "openai", "gemini", "github"]);

function fail(message: string): never {
  throw new SentinelError("VALIDATION_ERROR", message, 400);
}

function asPlainObject(input: unknown, label: string, allowedKeys: ReadonlySet<string>): Record<string, unknown> {
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    fail(`${label} must be a JSON object`);
  }
  const obj = input as Record<string, unknown>;
  for (const key of Object.keys(obj)) {
    if (!allowedKeys.has(key)) {
      fail(`Unknown field "${key}" in ${label}`);
    }
  }
  return obj;
}

function checkEnum<T extends string>(val: unknown, allowed: ReadonlySet<T>, field: string): T {
  if (typeof val !== "string" || !allowed.has(val as T)) {
    fail(`Invalid ${field}: expected one of ${Array.from(allowed).join(", ")}`);
  }
  return val as T;
}

function checkBool(val: unknown, field: string): boolean {
  if (typeof val !== "boolean") fail(`${field} must be a boolean`);
  return val;
}

function checkString(
  val: unknown,
  field: string,
  opts: { trim?: boolean; min?: number; max: number },
): string {
  if (typeof val !== "string") fail(`${field} must be a string`);
  const out = opts.trim === false ? val : val.trim();
  if (opts.min !== undefined && out.length < opts.min) {
    fail(`${field} must be at least ${opts.min} character(s)`);
  }
  if (out.length > opts.max) {
    fail(`${field} must be at most ${opts.max} characters`);
  }
  return out;
}

function checkNumber(
  val: unknown,
  field: string,
  opts: { min: number; max: number; int?: boolean },
): number {
  if (typeof val !== "number" || !Number.isFinite(val)) {
    fail(`${field} must be a finite number`);
  }
  if (opts.int && !Number.isInteger(val)) {
    fail(`${field} must be an integer`);
  }
  if (val < opts.min || val > opts.max) {
    fail(`${field} must be between ${opts.min} and ${opts.max}`);
  }
  return val;
}

function checkScoreWeights(val: unknown): ScoreWeights {
  const obj = asPlainObject(val, "customWeights", new Set(["purity", "ai", "net"]));
  const purity = checkNumber(obj.purity, "customWeights.purity", { min: 0, max: 1 });
  const ai = checkNumber(obj.ai, "customWeights.ai", { min: 0, max: 1 });
  const net = checkNumber(obj.net, "customWeights.net", { min: 0, max: 1 });
  if (purity + ai + net <= 0) {
    fail("At least one score weight must be greater than 0");
  }
  return { purity, ai, net };
}

function checkStringArray(
  val: unknown,
  field: string,
  opts: { minItems?: number; maxItems: number; minLen: number; maxLen: number; trim?: boolean },
): string[] {
  if (!Array.isArray(val)) fail(`${field} must be an array`);
  if (opts.minItems !== undefined && val.length < opts.minItems) {
    fail(`${field} must contain at least ${opts.minItems} item(s)`);
  }
  if (val.length > opts.maxItems) {
    fail(`${field} must contain at most ${opts.maxItems} items`);
  }
  return val.map((item, idx) =>
    checkString(item, `${field}[${idx}]`, { trim: opts.trim, min: opts.minLen, max: opts.maxLen }),
  );
}

const CONFIG_PATCH_KEYS = new Set([
  "controllerMode",
  "controllerUrl",
  "controllerPipe",
  "allowRemoteController",
  "mixedProxyUrl",
  "targetGroup",
  "probeGroup",
  "isolationMode",
  "profile",
  "customWeights",
  "autoSwitch",
  "hysteresisDelta",
  "cooldownSec",
  "topK",
  "fastConcurrency",
  "deepConcurrency",
  "latencyRounds",
  "exitIpCacheTtlSec",
  "aiTargets",
  "pinnedNode",
  "favoriteNodes",
  "excludePatterns",
  "backgroundWatchEnabled",
  "backgroundWatchIntervalSec",
  "backgroundFailoverEnabled",
  "healthWatchFailureThreshold",
  "controllerSecret",
  "clearControllerSecret",
]);

export function parseConfigPatch(input: unknown): SentinelConfigPatch {
  const obj = asPlainObject(input, "configPatch", CONFIG_PATCH_KEYS);
  const out: SentinelConfigPatch = {};
  if (obj.controllerMode !== undefined) out.controllerMode = checkEnum(obj.controllerMode, TRANSPORTS, "controllerMode");
  if (obj.controllerUrl !== undefined) out.controllerUrl = checkString(obj.controllerUrl, "controllerUrl", { min: 1, max: 512 });
  if (obj.controllerPipe !== undefined) out.controllerPipe = checkString(obj.controllerPipe, "controllerPipe", { max: 512 });
  if (obj.allowRemoteController !== undefined) out.allowRemoteController = checkBool(obj.allowRemoteController, "allowRemoteController");
  if (obj.mixedProxyUrl !== undefined) out.mixedProxyUrl = checkString(obj.mixedProxyUrl, "mixedProxyUrl", { min: 1, max: 512 });
  if (obj.targetGroup !== undefined) out.targetGroup = checkString(obj.targetGroup, "targetGroup", { max: 256 });
  if (obj.probeGroup !== undefined) out.probeGroup = checkString(obj.probeGroup, "probeGroup", { max: 256 });
  if (obj.isolationMode !== undefined) out.isolationMode = checkEnum(obj.isolationMode, ISOLATION_MODES, "isolationMode");
  if (obj.profile !== undefined) out.profile = checkEnum(obj.profile, PROFILE_IDS, "profile");
  if (obj.customWeights !== undefined) out.customWeights = checkScoreWeights(obj.customWeights);
  if (obj.autoSwitch !== undefined) out.autoSwitch = checkBool(obj.autoSwitch, "autoSwitch");
  if (obj.hysteresisDelta !== undefined) out.hysteresisDelta = checkNumber(obj.hysteresisDelta, "hysteresisDelta", { min: 0, max: 50 });
  if (obj.cooldownSec !== undefined) out.cooldownSec = checkNumber(obj.cooldownSec, "cooldownSec", { min: 0, max: 86_400, int: true });
  if (obj.topK !== undefined) out.topK = checkNumber(obj.topK, "topK", { min: 1, max: 50, int: true });
  if (obj.fastConcurrency !== undefined) out.fastConcurrency = checkNumber(obj.fastConcurrency, "fastConcurrency", { min: 1, max: 64, int: true });
  if (obj.deepConcurrency !== undefined) out.deepConcurrency = checkNumber(obj.deepConcurrency, "deepConcurrency", { min: 1, max: 16, int: true });
  if (obj.latencyRounds !== undefined) out.latencyRounds = checkNumber(obj.latencyRounds, "latencyRounds", { min: 1, max: 10, int: true });
  if (obj.exitIpCacheTtlSec !== undefined) out.exitIpCacheTtlSec = checkNumber(obj.exitIpCacheTtlSec, "exitIpCacheTtlSec", { min: 60, max: 86_400, int: true });
  if (obj.aiTargets !== undefined) {
    if (!Array.isArray(obj.aiTargets) || obj.aiTargets.length < 1 || obj.aiTargets.length > 4) {
      fail("aiTargets must contain between 1 and 4 targets");
    }
    out.aiTargets = Array.from(
      new Set(obj.aiTargets.map((t, idx) => checkEnum(t, AI_TARGET_IDS, `aiTargets[${idx}]`))),
    );
  }
  if (obj.pinnedNode !== undefined) {
    out.pinnedNode =
      obj.pinnedNode === null ? null : checkString(obj.pinnedNode, "pinnedNode", { min: 1, max: 256 });
  }
  if (obj.favoriteNodes !== undefined) {
    out.favoriteNodes = checkStringArray(obj.favoriteNodes, "favoriteNodes", {
      maxItems: 100,
      minLen: 1,
      maxLen: 256,
    });
  }
  if (obj.excludePatterns !== undefined) {
    out.excludePatterns = checkStringArray(obj.excludePatterns, "excludePatterns", {
      maxItems: 100,
      minLen: 1,
      maxLen: 128,
      trim: false,
    });
  }
  if (obj.backgroundWatchEnabled !== undefined) out.backgroundWatchEnabled = checkBool(obj.backgroundWatchEnabled, "backgroundWatchEnabled");
  if (obj.backgroundWatchIntervalSec !== undefined) {
    out.backgroundWatchIntervalSec = checkNumber(obj.backgroundWatchIntervalSec, "backgroundWatchIntervalSec", {
      min: 60,
      max: 86_400,
      int: true,
    });
  }
  if (obj.backgroundFailoverEnabled !== undefined) out.backgroundFailoverEnabled = checkBool(obj.backgroundFailoverEnabled, "backgroundFailoverEnabled");
  if (obj.healthWatchFailureThreshold !== undefined) {
    out.healthWatchFailureThreshold = checkNumber(obj.healthWatchFailureThreshold, "healthWatchFailureThreshold", {
      min: 1,
      max: 10,
      int: true,
    });
  }
  if (obj.controllerSecret !== undefined) {
    out.controllerSecret = checkString(obj.controllerSecret, "controllerSecret", { trim: false, max: 512 });
  }
  if (obj.clearControllerSecret !== undefined) out.clearControllerSecret = checkBool(obj.clearControllerSecret, "clearControllerSecret");
  return out;
}

const RUN_EVALUATE_KEYS = new Set(["group", "profile", "autoSwitch", "forceSwitch", "bypassCache", "topK"]);

export function parseRunEvaluateRequest(input: unknown): RunEvaluateRequest {
  const obj = asPlainObject(input ?? {}, "runEvaluateRequest", RUN_EVALUATE_KEYS);
  const out: RunEvaluateRequest = {};
  if (obj.group !== undefined) out.group = checkString(obj.group, "group", { min: 1, max: 256 });
  if (obj.profile !== undefined) out.profile = checkEnum(obj.profile, PROFILE_IDS, "profile");
  if (obj.autoSwitch !== undefined) out.autoSwitch = checkBool(obj.autoSwitch, "autoSwitch");
  if (obj.forceSwitch !== undefined) out.forceSwitch = checkBool(obj.forceSwitch, "forceSwitch");
  if (obj.bypassCache !== undefined) out.bypassCache = checkBool(obj.bypassCache, "bypassCache");
  if (obj.topK !== undefined) out.topK = checkNumber(obj.topK, "topK", { min: 1, max: 50, int: true });
  return out;
}

const SWITCH_NODE_KEYS = new Set(["group", "node", "verify", "reason"]);

export function parseSwitchNodeRequest(input: unknown): SwitchNodeRequest {
  const obj = asPlainObject(input, "switchNodeRequest", SWITCH_NODE_KEYS);
  const out: SwitchNodeRequest = {
    node: checkString(obj.node, "node", { min: 1, max: 256 }),
  };
  if (obj.group !== undefined) out.group = checkString(obj.group, "group", { min: 1, max: 256 });
  if (obj.verify !== undefined) out.verify = checkBool(obj.verify, "verify");
  if (obj.reason !== undefined) out.reason = checkString(obj.reason, "reason", { max: 256 });
  return out;
}

const PIN_NODE_KEYS = new Set(["node"]);

export function parsePinNodeRequest(input: unknown): PinNodeRequest {
  const obj = asPlainObject(input, "pinNodeRequest", PIN_NODE_KEYS);
  if (obj.node === null) return { node: null };
  return { node: checkString(obj.node, "node", { min: 1, max: 256 }) };
}

export const ConfigPatchSchema = { parse: parseConfigPatch } as const;
export const RunEvaluateRequestSchema = { parse: parseRunEvaluateRequest } as const;
export const SwitchNodeRequestSchema = { parse: parseSwitchNodeRequest } as const;
export const PinNodeRequestSchema = { parse: parsePinNodeRequest } as const;

function ipv4ToInt(ip: string): number | null {
  const parts = ip.split(".");
  if (parts.length !== 4) return null;
  let n = 0;
  for (const p of parts) {
    if (!/^\d{1,3}$/.test(p)) return null;
    const v = Number(p);
    if (!Number.isInteger(v) || v < 0 || v > 255) return null;
    n = (n << 8) | v;
  }
  return n >>> 0;
}

function intToIpv4(n: number): string {
  return [(n >>> 24) & 255, (n >>> 16) & 255, (n >>> 8) & 255, n & 255].join(".");
}

function parseIpv4Part(part: string): number | null {
  if (/^0x[0-9a-f]+$/i.test(part)) return Number.parseInt(part, 16);
  if (/^0[0-7]+$/.test(part)) return Number.parseInt(part, 8);
  if (/^\d+$/.test(part)) return Number(part);
  return null;
}

/**
 * Pure-JS IP literal normalizer (browser-safe, zero node:* imports).
 * Canonicalizes IPv4-mapped IPv6 (decimal & WHATWG hex forms), decimal/octal/short IPv4.
 */
export function normalizeIpLiteral(host: string): string | null {
  const h = host.trim().replace(/^\[|\]$/g, "").toLowerCase();
  if (!h) return null;

  // IPv4-mapped IPv6 decimal form: ::ffff:127.0.0.1
  const mappedDec = h.match(/^::ffff:(\d{1,3}(?:\.\d{1,3}){3})$/);
  if (mappedDec?.[1]) return ipv4ToInt(mappedDec[1]) !== null ? mappedDec[1] : null;

  // IPv4-mapped IPv6 WHATWG URL hex form: ::ffff:7f00:1 or ::ffff:a9fe:a9fe
  const mappedHex = h.match(/^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/);
  if (mappedHex?.[1] && mappedHex?.[2]) {
    const hi = Number.parseInt(mappedHex[1], 16);
    const lo = Number.parseInt(mappedHex[2], 16);
    return intToIpv4(((hi << 16) | lo) >>> 0);
  }

  if (h.includes(":")) return h;

  // Single integer IPv4 (decimal / hex / octal, e.g. 2130706433)
  if (/^(?:0x[0-9a-f]+|\d+)$/i.test(h)) {
    const n = parseIpv4Part(h);
    if (n !== null && Number.isSafeInteger(n) && n >= 0 && n <= 0xffffffff) {
      return intToIpv4(n);
    }
    return null;
  }

  // Dotted IPv4 (2-4 parts, supporting shorthand like 127.1 and octal like 0177.0.0.1)
  if (/^(?:0x[0-9a-f]+|\d+)(?:\.(?:0x[0-9a-f]+|\d+)){1,3}$/i.test(h)) {
    const rawParts = h.split(".");
    const nums = rawParts.map(parseIpv4Part);
    if (nums.some((v) => v === null || !Number.isSafeInteger(v) || v < 0)) return null;
    const valid = nums as number[];
    const last = valid.pop() as number;
    const maxLast = 256 ** (4 - valid.length) - 1;
    if (valid.some((v) => v > 255) || last > maxLast) return null;
    let total = 0;
    for (let i = 0; i < valid.length; i++) {
      total = (total * 256) + (valid[i] ?? 0);
    }
    total = total * (256 ** (4 - valid.length)) + last;
    return intToIpv4(total >>> 0);
  }

  return null;
}

const ALWAYS_BLOCKED_CIDRS_V4: ReadonlyArray<[string, number]> = [
  ["0.0.0.0", 8],      // Unspecified / "this" network
  ["169.254.0.0", 16], // Link-local / Cloud metadata (IMDS)
  ["224.0.0.0", 4],    // Multicast
  ["240.0.0.0", 4],    // Reserved / Broadcast
];

function matchIpv4Cidr(ipInt: number, baseIp: string, bits: number): boolean {
  const baseInt = ipv4ToInt(baseIp);
  if (baseInt === null) return false;
  const mask = bits === 0 ? 0 : (~0 << (32 - bits)) >>> 0;
  return (ipInt & mask) === (baseInt & mask);
}

export function isLoopbackHost(host: string): boolean {
  const raw = host.trim().replace(/^\[|\]$/g, "").toLowerCase();
  if (raw === "localhost") return true;
  const normalized = normalizeIpLiteral(raw);
  if (!normalized) return false;
  if (normalized === "::1") return true;
  const n = ipv4ToInt(normalized);
  return n !== null && matchIpv4Cidr(n, "127.0.0.0", 8);
}

/**
 * Always-forbidden SSRF ranges even when allowRemoteController is enabled
 * (unspecified, link-local / cloud metadata, multicast, reserved).
 * RFC1918 LAN ranges (10/8, 172.16/12, 192.168/16) remain allowed ONLY when
 * allowRemoteController is explicitly true so Clash side-routers/NAS work.
 */
export function isAlwaysBlockedIp(host: string): boolean {
  const normalized = normalizeIpLiteral(host);
  if (!normalized) return false;
  if (normalized.includes(":")) {
    if (normalized === "::" || normalized === "0:0:0:0:0:0:0:0") return true;
    if (/^fe[89ab][0-9a-f]?:/.test(normalized)) return true; // fe80::/10 link-local
    if (normalized === "fd00:ec2::254") return true;         // AWS IPv6 IMDS
    if (/^ff[0-9a-f]{2}:/.test(normalized)) return true;     // multicast
    return false;
  }
  const n = ipv4ToInt(normalized);
  if (n === null) return false;
  return ALWAYS_BLOCKED_CIDRS_V4.some(([base, bits]) => matchIpv4Cidr(n, base, bits));
}

function validateHostGuard(
  host: string,
  allowRemote: boolean,
  kind: "controller" | "proxy",
): string | null {
  if (isAlwaysBlockedIp(host)) {
    return `Host "${host}" targets a forbidden network range (unspecified/link-local/metadata)`;
  }
  if (!allowRemote && !isLoopbackHost(host)) {
    return `Remote ${kind} host "${host}" is blocked unless allowRemoteController is enabled`;
  }
  return null;
}

export function validateControllerUrl(
  rawUrl: string,
  allowRemote: boolean,
): { ok: true; normalized: string } | { ok: false; error: string } {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return { ok: false, error: "Invalid controller URL format" };
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    return { ok: false, error: "Controller URL must use http:// or https://" };
  }
  const err = validateHostGuard(parsed.hostname.toLowerCase(), allowRemote, "controller");
  if (err) return { ok: false, error: err };
  return { ok: true, normalized: parsed.origin + parsed.pathname.replace(/\/+$/, "") };
}

export function validateProxyUrl(
  rawUrl: string,
  allowRemote: boolean,
): { ok: true; normalized: string } | { ok: false; error: string } {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return { ok: false, error: "Invalid mixed proxy URL format" };
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    return { ok: false, error: "Mixed proxy URL must use http:// or https://" };
  }
  const err = validateHostGuard(parsed.hostname.toLowerCase(), allowRemote, "proxy");
  if (err) return { ok: false, error: err };
  return { ok: true, normalized: parsed.origin };
}

export function redactSecret(text: string, secret?: string | null): string {
  let out = text
    .replace(/((?:Bearer|Basic)\s+)[^\s"'`,;]+/gi, "$1***")
    .replace(/(\/\/)[^/\s:@]+:[^/\s@]+@/g, "$1***:***@")
    .replace(
      /([?&](?:token|api_?key|key|secret|access_token|password|pwd|sig|sign|signature|x-amz-credential|x-amz-signature|x-amz-security-token)=)[^\s&"'`,;]+/gi,
      "$1***",
    );
  if (secret && secret.length >= 4) {
    out = out.split(secret).join("***");
  }
  return out;
}
