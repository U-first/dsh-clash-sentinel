/**
 * Lightweight AI endpoint reachability, Cloudflare challenge, and region-block prober.
 */

import type { AiProbeSummary, AiTargetId, AiTargetProbeResult } from "../shared/models.js";
import { proxyFetch } from "./proxy-fetch.js";

export interface AiProbeOptions {
  proxyUrl: string;
  targets: readonly AiTargetId[];
  timeoutMs?: number;
  concurrency?: number;
  signal?: AbortSignal;
  endpoints?: Partial<Record<AiTargetId, string>>;
}

interface TargetSpec {
  id: AiTargetId;
  url: string;
}

const TARGET_SPECS: Record<AiTargetId, TargetSpec> = {
  claude: { id: "claude", url: "https://claude.ai/cdn-cgi/trace" },
  openai: { id: "openai", url: "https://chatgpt.com/cdn-cgi/trace" },
  gemini: { id: "gemini", url: "https://gemini.google.com/" },
  github: { id: "github", url: "https://api.github.com/zen" },
};

const BLOCKED_REGIONS = new Set(["CN", "HK", "MO", "RU", "BY", "KP", "IR", "SY", "CU"]);

const TRUSTED_REDIRECT_HOSTS: Record<AiTargetId, readonly string[]> = {
  claude: ["claude.ai"],
  openai: ["chatgpt.com", "openai.com"],
  gemini: ["gemini.google.com"],
  github: ["api.github.com", "github.com"],
};

export function resolveTrustedRedirect(
  id: AiTargetId,
  baseUrl: string,
  location: string,
): string | null {
  if (!location || location.toLowerCase().includes("unsupported")) return null;
  try {
    const target = new URL(location, baseUrl);
    if (target.protocol !== "https:") return null;
    if (target.port !== "" && target.port !== "443") return null;
    const host = target.hostname.toLowerCase();
    const allowed = TRUSTED_REDIRECT_HOSTS[id];
    if (!allowed.includes(host)) return null;
    return target.toString();
  } catch {
    return null;
  }
}

function headerValue(headers: Record<string, string | string[] | undefined>, key: string): string {
  const raw = headers[key] ?? headers[key.toLowerCase()];
  if (Array.isArray(raw)) return raw.join(", ");
  return typeof raw === "string" ? raw : "";
}

function hasCfChallengeStructure(lower: string): boolean {
  return (
    lower.includes("challenge") &&
    (lower.includes("cf-chl") ||
      lower.includes("_cf_chl_opt") ||
      lower.includes("/cdn-cgi/challenge-platform") ||
      lower.includes("cf-browser-verification") ||
      lower.includes("just a moment..."))
  );
}

function isValid200Body(
  id: AiTargetId,
  headers: Record<string, string | string[] | undefined>,
  body: string,
  lower: string,
): boolean {
  const trimmed = body.trim();
  if (trimmed.length === 0) return false;
  const ct = headerValue(headers, "content-type").toLowerCase();
  if (ct.includes("application/json")) {
    return trimmed.startsWith("{") || trimmed.startsWith("[");
  }
  if (id === "claude" || id === "openai") {
    if (/(?:^|\n)ip=/.test(body) && /(?:^|\n)loc=[A-Z]{2}\b/.test(body)) return true;
    if (hasCfChallengeStructure(lower)) return true;
    return (
      lower.includes("claude.ai") ||
      lower.includes("anthropic.com") ||
      lower.includes("chatgpt.com") ||
      lower.includes("openai.com") ||
      lower.includes("cdn.oaistatic.com") ||
      (lower.includes("cloudflare") && lower.includes("cdn-cgi"))
    );
  }
  if (id === "gemini") {
    const server = headerValue(headers, "server").toLowerCase();
    const hasGoogleServer = server === "esf" || server === "sffe" || server === "gws";
    const hasGoogleStructure =
      hasGoogleServer ||
      lower.includes("gstatic.com") ||
      lower.includes("googleapis.com") ||
      lower.includes("gemini.google.com") ||
      lower.includes("bard.google.com") ||
      lower.includes("wiz_global_data") ||
      lower.includes("af_initdatakeys");
    const hasGeminiBrand =
      lower.includes("gemini") || lower.includes("bard") || lower.includes("google");
    return hasGoogleStructure && hasGeminiBrand;
  }
  if (id === "github") {
    if (headerValue(headers, "x-github-request-id")) return true;
    return !lower.includes("<html") && !lower.includes("<!doctype html");
  }
  return true;
}

export function classifyAiResponse(
  id: AiTargetId,
  statusCode: number,
  headers: Record<string, string | string[] | undefined>,
  body: string,
  ttfbMs: number,
): AiTargetProbeResult {
  const lower = body.slice(0, 4096).toLowerCase();
  const cfMitigated = headerValue(headers, "cf-mitigated").toLowerCase();
  const location = headerValue(headers, "location").toLowerCase();

  const cfChallenged =
    cfMitigated.includes("challenge") ||
    lower.includes("just a moment...") ||
    lower.includes("cf-challenge") ||
    lower.includes("attention required! | cloudflare") ||
    (statusCode === 403 && lower.includes("cloudflare"));

  let regionBlocked = false;
  if (statusCode === 451) {
    regionBlocked = true;
  } else if (
    lower.includes("not available in your country") ||
    lower.includes("unsupported_country") ||
    lower.includes("region not supported") ||
    location.includes("unsupported")
  ) {
    regionBlocked = true;
  }

  if ((id === "claude" || id === "openai") && statusCode === 200) {
    const m = body.match(/(?:^|\n)loc=([A-Z]{2})\b/);
    if (m && m[1] && BLOCKED_REGIONS.has(m[1])) {
      regionBlocked = true;
    }
  }

  // Reject unverified 3xx redirects: captive portals & ISP hijacks commonly 301/302 to login/ad pages.
  if (statusCode >= 300 && statusCode < 400) {
    return {
      reachable: false,
      cfChallenged,
      regionBlocked,
      redirected: true,
      statusCode,
      ttfbMs,
    };
  }

  // Guard against captive-portal / ISP 200 hijack pages returning empty or foreign HTML.
  const reachable =
    statusCode > 0 &&
    statusCode < 500 &&
    (statusCode !== 200 || isValid200Body(id, headers, body, lower));
  return {
    reachable,
    cfChallenged,
    regionBlocked,
    statusCode,
    ttfbMs,
  };
}

async function probeSingleTarget(
  id: AiTargetId,
  opts: AiProbeOptions,
): Promise<AiTargetProbeResult> {
  const spec = TARGET_SPECS[id];
  const url = opts.endpoints?.[id] ?? spec.url;
  const timeoutMs = opts.timeoutMs ?? 6000;
  try {
    const res = await proxyFetch(url, {
      proxyUrl: opts.proxyUrl,
      timeoutMs,
      maxBytes: 16_384,
      signal: opts.signal,
    });
    if (res.statusCode >= 300 && res.statusCode < 400) {
      const nextUrl = resolveTrustedRedirect(id, url, headerValue(res.headers, "location"));
      if (nextUrl && nextUrl !== url) {
        const followed = await proxyFetch(nextUrl, {
          proxyUrl: opts.proxyUrl,
          timeoutMs,
          maxBytes: 16_384,
          signal: opts.signal,
        });
        return classifyAiResponse(
          id,
          followed.statusCode,
          followed.headers,
          followed.body,
          followed.ttfbMs,
        );
      }
    }
    return classifyAiResponse(id, res.statusCode, res.headers, res.body, res.ttfbMs);
  } catch (err) {
    return {
      reachable: false,
      cfChallenged: false,
      regionBlocked: false,
      statusCode: null,
      ttfbMs: null,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

export async function probeAiTargets(opts: AiProbeOptions): Promise<AiProbeSummary> {
  const list = opts.targets.length > 0 ? opts.targets : (["claude", "openai", "gemini", "github"] as AiTargetId[]);
  // Keep at least 4-way parallelism across the 3-4 AI targets so low deepConcurrency never serializes AI probes.
  const limit = Math.min(list.length, Math.max(4, opts.concurrency ?? list.length));
  const targets = {} as Record<AiTargetId, AiTargetProbeResult>;
  let nextIdx = 0;

  async function worker(): Promise<void> {
    while (nextIdx < list.length) {
      const id = list[nextIdx++] as AiTargetId;
      targets[id] = await probeSingleTarget(id, opts);
    }
  }

  await Promise.all(Array.from({ length: limit }, () => worker()));
  return { targets };
}
