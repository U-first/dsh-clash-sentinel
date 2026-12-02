/**
 * Multi-source IP purity, ASN, and geo-consensus risk profiler.
 * Primary: IPPure JSON API (my.ippure.com/v1/info); Fallback: ipapi/ipinfo.
 * Degrades gracefully without failing the whole evaluation.
 */

import type { GeoConsensus, GeoDivergence, IpSource, IpType, RiskProfile } from "../shared/models.js";
import { proxyFetch } from "./proxy-fetch.js";

export interface RiskProviderEndpoints {
  cfTraceUrl?: string;
  ipifyUrl?: string;
  ippureUrl?: string;
  ipinfoUrl?: string;
}

export interface RiskProbeOptions {
  proxyUrl: string;
  timeoutMs?: number;
  signal?: AbortSignal;
  endpoints?: RiskProviderEndpoints;
}

interface IpPurePayload {
  ip?: string;
  asn?: number | string;
  asOrganization?: string;
  countryCode?: string;
  country?: string;
  city?: string;
  isResidential?: boolean;
  isBroadcast?: boolean;
  fraudScore?: number;
  botRatio?: number;
  riskScore?: number;
}

interface IpInfoPayload {
  ip?: string;
  country?: string;
  city?: string;
  org?: string;
}

interface CfTraceInfo {
  ip: string | null;
  loc: string | null;
}

export function parseCfTrace(text: string): CfTraceInfo {
  let ip: string | null = null;
  let loc: string | null = null;
  for (const line of text.split(/\r?\n/)) {
    const idx = line.indexOf("=");
    if (idx <= 0) continue;
    const key = line.slice(0, idx).trim();
    const val = line.slice(idx + 1).trim();
    if (key === "ip" && val) ip = val;
    if (key === "loc" && val) loc = val.toUpperCase();
  }
  return { ip, loc };
}

function normalizeCountry(raw?: string | null): string {
  if (!raw) return "";
  return raw.trim().toUpperCase();
}

function parseAsnFromOrg(org?: string): { asn: string; asOrg: string } {
  if (!org) return { asn: "", asOrg: "" };
  const m = org.match(/^(AS\d+)\s*(.*)$/i);
  if (m && m[1]) {
    return { asn: m[1].toUpperCase(), asOrg: (m[2] ?? "").trim() };
  }
  return { asn: "", asOrg: org.trim() };
}

const GEO_PROVIDER_PRIORITY: Record<string, number> = {
  ippure: 3,
  ipinfo: 2,
  cloudflare: 1,
};

export function buildGeoConsensus(
  samples: Array<{ provider: string; country: string; city?: string }>,
): GeoConsensus {
  const valid = samples.filter((s) => s.country.length > 0);
  if (valid.length === 0) {
    return { consistent: null, primaryCountry: "UNKNOWN", divergences: [] };
  }
  const stats = new Map<string, { count: number; maxPriority: number }>();
  for (const s of valid) {
    const prio = GEO_PROVIDER_PRIORITY[s.provider.toLowerCase()] ?? 0;
    const prev = stats.get(s.country);
    if (prev) {
      prev.count += 1;
      if (prio > prev.maxPriority) prev.maxPriority = prio;
    } else {
      stats.set(s.country, { count: 1, maxPriority: prio });
    }
  }
  const ranked = [...stats.entries()].sort(([cA, a], [cB, b]) => {
    if (b.count !== a.count) return b.count - a.count;
    if (b.maxPriority !== a.maxPriority) return b.maxPriority - a.maxPriority;
    return cA.localeCompare(cB);
  });
  const primaryCountry = ranked[0]?.[0] ?? "UNKNOWN";
  const divergences: GeoDivergence[] = valid
    .filter((s) => s.country !== primaryCountry)
    .map((s) => ({ provider: s.provider, country: s.country, city: s.city }));

  return {
    consistent: divergences.length === 0,
    primaryCountry,
    divergences,
  };
}

export async function probeExitIp(opts: RiskProbeOptions): Promise<CfTraceInfo> {
  const timeoutMs = opts.timeoutMs ?? 5000;
  const cfTraceUrl = opts.endpoints?.cfTraceUrl ?? "https://www.cloudflare.com/cdn-cgi/trace";
  const ipifyUrl = opts.endpoints?.ipifyUrl ?? "https://api.ipify.org?format=json";
  try {
    const res = await proxyFetch(cfTraceUrl, {
      proxyUrl: opts.proxyUrl,
      timeoutMs,
      maxBytes: 4096,
      signal: opts.signal,
    });
    if (res.statusCode >= 200 && res.statusCode < 300) {
      const parsed = parseCfTrace(res.body);
      if (parsed.ip) return parsed;
    }
  } catch {
    // fall through to secondary endpoint
  }
  try {
    const res = await proxyFetch(ipifyUrl, {
      proxyUrl: opts.proxyUrl,
      timeoutMs,
      maxBytes: 2048,
      signal: opts.signal,
    });
    if (res.statusCode >= 200 && res.statusCode < 300) {
      const data = JSON.parse(res.body) as { ip?: string };
      return { ip: data.ip ?? null, loc: null };
    }
  } catch {
    // ignore
  }
  return { ip: null, loc: null };
}

function abortableDelay(ms: number, signal?: AbortSignal): Promise<void> {
  if (signal?.aborted) return Promise.resolve();
  return new Promise((resolve) => {
    const onAbort = () => {
      clearTimeout(timer);
      resolve();
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    timer.unref?.();
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

async function fetchJson<T>(
  url: string,
  opts: RiskProbeOptions,
  retryTransient = false,
  extraHeaders?: Record<string, string>,
): Promise<T | null> {
  const attempts = retryTransient ? 2 : 1;
  for (let i = 0; i < attempts; i++) {
    if (opts.signal?.aborted) return null;
    try {
      const res = await proxyFetch(url, {
        proxyUrl: opts.proxyUrl,
        headers: { Accept: "application/json, text/plain, */*", ...extraHeaders },
        timeoutMs: opts.timeoutMs ?? 8000,
        maxBytes: 32_768,
        signal: opts.signal,
      });
      if (res.statusCode >= 200 && res.statusCode < 300) {
        return JSON.parse(res.body) as T;
      }
      if (res.statusCode === 429 || (res.statusCode >= 400 && res.statusCode < 500)) {
        return null;
      }
    } catch {
      // retry transient network errors when enabled
    }
    if (i + 1 < attempts && !opts.signal?.aborted) {
      await abortableDelay(250, opts.signal);
    }
  }
  return null;
}

function formatAsn(raw?: number | string): string {
  if (raw === undefined || raw === null || raw === "") return "";
  const s = String(raw).trim().toUpperCase();
  return s.startsWith("AS") ? s : `AS${s}`;
}

export async function probeRiskProfile(
  opts: RiskProbeOptions,
  preDetected?: CfTraceInfo,
): Promise<RiskProfile> {
  const ippureUrl = opts.endpoints?.ippureUrl ?? "https://my.ippure.com/v1/info";
  const ipinfoUrl = opts.endpoints?.ipinfoUrl ?? "https://ipinfo.io/json";
  const [cf, ippure, ipinfo] = await Promise.all([
    preDetected?.ip ? Promise.resolve(preDetected) : probeExitIp(opts),
    fetchJson<IpPurePayload>(ippureUrl, opts, true),
    fetchJson<IpInfoPayload>(ipinfoUrl, opts, false, { "User-Agent": "curl/8.7.1" }),
  ]);

  const degradedProviders: string[] = [];
  if (!ippure) degradedProviders.push("ippure");
  if (!ipinfo) degradedProviders.push("ipinfo");
  if (!cf.ip) degradedProviders.push("cloudflare-trace");

  const fallbackOrg = parseAsnFromOrg(ipinfo?.org);
  const asn = formatAsn(ippure?.asn) || fallbackOrg.asn;
  const asOrg = ippure?.asOrganization?.trim() || fallbackOrg.asOrg;
  const exitIp = ippure?.ip || cf.ip || ipinfo?.ip || "";

  let ipType: IpType = "unknown";
  if (typeof ippure?.isResidential === "boolean") {
    ipType = ippure.isResidential ? "residential" : "datacenter";
  }

  let ipSource: IpSource = "unknown";
  if (typeof ippure?.isBroadcast === "boolean") {
    ipSource = ippure.isBroadcast ? "broadcast" : "native";
  }

  const ippureScore =
    typeof ippure?.fraudScore === "number"
      ? ippure.fraudScore
      : typeof ippure?.riskScore === "number"
        ? ippure.riskScore
        : null;
  const botRatio = typeof ippure?.botRatio === "number" ? ippure.botRatio : null;

  const geoSamples: Array<{ provider: string; country: string; city?: string }> = [];
  if (cf.loc) geoSamples.push({ provider: "Cloudflare", country: normalizeCountry(cf.loc) });
  const ippureCountry = normalizeCountry(ippure?.countryCode || ippure?.country);
  if (ippureCountry) {
    geoSamples.push({ provider: "IPPure", country: ippureCountry, city: ippure?.city });
  }
  const ipinfoCountry = normalizeCountry(ipinfo?.country);
  if (ipinfoCountry) {
    geoSamples.push({ provider: "IPInfo", country: ipinfoCountry, city: ipinfo?.city });
  }

  let confidence = 1;
  if (!ippure) confidence -= 0.45;
  if (!ipinfo) confidence -= 0.2;
  if (!cf.ip) confidence -= 0.15;
  confidence = Math.max(0.1, Math.round(confidence * 100) / 100);

  return {
    exitIp,
    asn,
    asOrg,
    ipSource,
    ipType,
    ippureScore,
    botRatio,
    geoConsensus: buildGeoConsensus(geoSamples),
    confidence,
    degradedProviders,
    cachedAt: Date.now(),
    fromCache: false,
  };
}
