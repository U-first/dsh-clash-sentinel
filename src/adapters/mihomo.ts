/**
 * Mihomo / Clash External Controller client.
 * Supports Windows named pipe (Clash Verge Rev) and Keep-Alive HTTP/HTTPS transport
 * with AbortSignal cancellation, wall-clock deadlines, byte caps, and clean socket disposal.
 */

import http from "node:http";
import https from "node:https";
import { promises as fsp } from "node:fs";
import path from "node:path";
import type {
  ControllerStatus,
  ControllerTransport,
  ProxyGroupSummary,
} from "../shared/models.js";
import { SentinelError, redactSecret, validateControllerUrl } from "../shared/contracts.js";
import { DEFAULT_MIXED_PROXY_URL } from "../shared/presets.js";

export interface MihomoProxyItem {
  name: string;
  type: string;
  now?: string;
  all?: string[];
  history?: Array<{ time: string; delay: number }>;
}

export interface MihomoProxiesResponse {
  proxies: Record<string, MihomoProxyItem>;
}

export interface MihomoVersionResponse {
  version: string;
  meta?: boolean;
}

export interface ResolvedController {
  transport: "named-pipe" | "http";
  endpoint: string;
  secret?: string;
  mixedProxyUrl: string;
}

export interface DiscoverControllerOptions {
  mode: ControllerTransport;
  controllerUrl: string;
  controllerPipe: string;
  controllerSecret?: string;
  allowRemoteController: boolean;
  mixedProxyUrl: string;
}

const VERGE_DIR_NAMES = [
  "io.github.clash-verge-rev.clash-verge-rev",
  "clash-verge",
];

const MAX_CONTROLLER_BODY_BYTES = 4 * 1024 * 1024;

function getVergeConfigDirs(): string[] {
  const baseDirs: string[] = [];
  if (process.platform === "win32" && process.env.APPDATA) {
    baseDirs.push(process.env.APPDATA);
  } else if (process.platform === "darwin" && process.env.HOME) {
    baseDirs.push(path.join(process.env.HOME, "Library", "Application Support"));
  } else {
    if (process.env.XDG_CONFIG_HOME) baseDirs.push(process.env.XDG_CONFIG_HOME);
    if (process.env.HOME) baseDirs.push(path.join(process.env.HOME, ".config"));
  }
  const dirs: string[] = [];
  for (const base of baseDirs) {
    for (const dirName of VERGE_DIR_NAMES) {
      dirs.push(path.join(base, dirName));
    }
  }
  return dirs;
}

async function readConfiguredUnixSockets(): Promise<string[]> {
  const sockets: string[] = [];
  const dirs = [...getVergeConfigDirs()];
  if (process.platform !== "win32") {
    if (process.env.XDG_CONFIG_HOME) dirs.push(path.join(process.env.XDG_CONFIG_HOME, "mihomo"));
    if (process.env.HOME) dirs.push(path.join(process.env.HOME, ".config", "mihomo"));
  }
  for (const dir of new Set(dirs)) {
    for (const fileName of ["verge.yaml", "config.yaml"]) {
      try {
        const text = await fsp.readFile(path.join(dir, fileName), "utf8");
        const m = text.match(/^\s*external-controller-unix:\s*['"]?([^'"#\r\n]+)['"]?/m);
        const sock = m?.[1]?.trim();
        if (sock) sockets.push(sock);
      } catch {
        // ignore missing file
      }
    }
  }
  return sockets;
}

export async function findVergeNamedPipes(): Promise<string[]> {
  if (process.platform === "win32") {
    try {
      const entries = await fsp.readdir("\\\\.\\pipe\\");
      return entries
        .filter((name) => /verge-mihomo/i.test(name))
        .sort()
        .map((name) => `\\\\.\\pipe\\${name}`);
    } catch {
      return [];
    }
  }

  // macOS / Linux Unix domain sockets used by Clash Verge Rev & Mihomo
  const home = process.env.HOME ?? "";
  const xdgRun = process.env.XDG_RUNTIME_DIR ?? "";
  const configuredSockets = await readConfiguredUnixSockets();
  const candidates = Array.from(
    new Set(
      [
        ...configuredSockets,
        "/tmp/verge/verge-mihomo.sock",
        "/tmp/mihomo.sock",
        xdgRun ? path.join(xdgRun, "verge-mihomo.sock") : "",
        home ? path.join(home, ".config", "mihomo", "mihomo.sock") : "",
        ...getVergeConfigDirs().map((dir) => path.join(dir, "verge-mihomo.sock")),
      ].filter(Boolean),
    ),
  );

  const found: string[] = [];
  for (const sockPath of candidates) {
    try {
      const st = await fsp.stat(sockPath);
      if (st.isSocket()) found.push(sockPath);
    } catch {
      // ignore missing socket
    }
  }
  return found;
}

export async function readVergeMixedPort(): Promise<number | null> {
  for (const dir of getVergeConfigDirs()) {
    const vergeYaml = path.join(dir, "verge.yaml");
    try {
      const text = await fsp.readFile(vergeYaml, "utf8");
      const m = text.match(/verge_mixed_port:\s*(\d+)/);
      if (m) {
        const port = Number(m[1]);
        if (port > 0 && port < 65536) return port;
      }
    } catch {
      // ignore missing file
    }
  }
  return null;
}

interface RawHttpResult {
  statusCode: number;
  body: string;
}

interface RequestOptions {
  body?: unknown;
  timeoutMs?: number;
  signal?: AbortSignal;
  agent?: http.Agent | https.Agent;
  maxBytes?: number;
}

function requestOverEndpoint(
  resolved: Pick<ResolvedController, "transport" | "endpoint" | "secret">,
  method: string,
  reqPath: string,
  opts: RequestOptions = {},
): Promise<RawHttpResult> {
  const timeoutMs = opts.timeoutMs ?? 5000;
  const maxBytes = opts.maxBytes ?? MAX_CONTROLLER_BODY_BYTES;

  return new Promise((resolve, reject) => {
    if (opts.signal?.aborted) {
      reject(new SentinelError("CANCELLED", "Cancelled", 499));
      return;
    }

    const payload = opts.body !== undefined ? JSON.stringify(opts.body) : undefined;
    const headers: Record<string, string> = {
      Accept: "application/json",
    };
    if (resolved.secret) {
      headers.Authorization = `Bearer ${resolved.secret}`;
    }
    if (payload !== undefined) {
      headers["Content-Type"] = "application/json";
      headers["Content-Length"] = String(Buffer.byteLength(payload));
    }

    let settled = false;
    let req: http.ClientRequest;

    const finish = (fn: () => void) => {
      if (settled) return;
      settled = true;
      clearTimeout(deadlineTimer);
      opts.signal?.removeEventListener("abort", onAbort);
      fn();
    };

    const handleRes = (res: http.IncomingMessage) => {
      const chunks: Buffer[] = [];
      let totalBytes = 0;
      res.on("data", (c: Buffer) => {
        if (settled) return;
        totalBytes += c.length;
        if (totalBytes > maxBytes) {
          res.destroy();
          req.destroy();
          finish(() => reject(new Error(`Mihomo response exceeded ${maxBytes} bytes`)));
          return;
        }
        chunks.push(c);
      });
      res.on("end", () => {
        finish(() =>
          resolve({
            statusCode: res.statusCode ?? 0,
            body: Buffer.concat(chunks).toString("utf8"),
          }),
        );
      });
      res.on("error", (err) => finish(() => reject(err)));
    };

    if (resolved.transport === "named-pipe") {
      req = http.request(
        {
          socketPath: resolved.endpoint,
          path: reqPath,
          method,
          headers,
          timeout: timeoutMs,
        },
        handleRes,
      );
    } else {
      const url = new URL(reqPath, resolved.endpoint);
      const mod = url.protocol === "https:" ? https : http;
      req = mod.request(
        url,
        { method, headers, timeout: timeoutMs, agent: opts.agent },
        handleRes,
      );
    }

    const onAbort = () => {
      req.destroy(new SentinelError("CANCELLED", "Cancelled", 499));
    };
    opts.signal?.addEventListener("abort", onAbort, { once: true });

    const deadlineTimer = setTimeout(() => {
      req.destroy(new Error(`Mihomo request deadline exceeded (${timeoutMs}ms)`));
    }, timeoutMs);
    deadlineTimer.unref?.();

    req.on("timeout", () => {
      req.destroy(new Error(`Mihomo request timeout after ${timeoutMs}ms`));
    });
    req.on("error", (err) => finish(() => reject(err)));
    if (payload !== undefined) req.write(payload);
    req.end();
  });
}

export function extractGroups(proxies: Record<string, MihomoProxyItem>): ProxyGroupSummary[] {
  const groups: ProxyGroupSummary[] = [];
  for (const item of Object.values(proxies)) {
    if (Array.isArray(item.all) && item.all.length > 0 && typeof item.now === "string") {
      groups.push({
        name: item.name,
        type: item.type,
        now: item.now,
        allCount: item.all.length,
      });
    }
  }
  return groups.sort((a, b) => {
    const aSel = a.type.toLowerCase() === "selector" ? 0 : 1;
    const bSel = b.type.toLowerCase() === "selector" ? 0 : 1;
    if (aSel !== bSel) return aSel - bSel;
    if (a.name === "GLOBAL") return 1;
    if (b.name === "GLOBAL") return -1;
    return b.allCount - a.allCount;
  });
}

export function pickActiveGroup(
  groups: readonly ProxyGroupSummary[],
  preferred?: string,
): ProxyGroupSummary | null {
  if (preferred) {
    const exact = groups.find((g) => g.name === preferred);
    if (exact) return exact;
  }
  const nonGlobalSelector = groups.find(
    (g) => g.type.toLowerCase() === "selector" && g.name !== "GLOBAL",
  );
  return nonGlobalSelector ?? groups[0] ?? null;
}

export class MihomoClient {
  private readonly agent: http.Agent | https.Agent | undefined;

  constructor(public readonly resolved: ResolvedController) {
    if (resolved.transport === "http") {
      const isHttps = resolved.endpoint.startsWith("https:");
      this.agent = isHttps
        ? new https.Agent({ keepAlive: true, maxSockets: 32, keepAliveMsecs: 15_000 })
        : new http.Agent({ keepAlive: true, maxSockets: 32, keepAliveMsecs: 15_000 });
    }
  }

  destroy(): void {
    this.agent?.destroy();
  }

  async getVersion(timeoutMs = 3000, signal?: AbortSignal): Promise<MihomoVersionResponse> {
    const res = await requestOverEndpoint(this.resolved, "GET", "/version", {
      timeoutMs,
      signal,
      agent: this.agent,
    });
    if (res.statusCode < 200 || res.statusCode >= 300) {
      throw new Error(`Mihomo /version failed with HTTP ${res.statusCode}`);
    }
    return JSON.parse(res.body) as MihomoVersionResponse;
  }

  async getProxies(timeoutMs = 5000, signal?: AbortSignal): Promise<MihomoProxiesResponse> {
    const res = await requestOverEndpoint(this.resolved, "GET", "/proxies", {
      timeoutMs,
      signal,
      agent: this.agent,
    });
    if (res.statusCode < 200 || res.statusCode >= 300) {
      throw new Error(`Mihomo /proxies failed with HTTP ${res.statusCode}`);
    }
    return JSON.parse(res.body) as MihomoProxiesResponse;
  }

  async selectProxy(
    group: string,
    node: string,
    timeoutMs = 4000,
    signal?: AbortSignal,
  ): Promise<void> {
    const reqPath = `/proxies/${encodeURIComponent(group)}`;
    const res = await requestOverEndpoint(this.resolved, "PUT", reqPath, {
      body: { name: node },
      timeoutMs,
      signal,
      agent: this.agent,
    });
    if (res.statusCode < 200 || res.statusCode >= 300) {
      const safeBody = redactSecret(res.body.slice(0, 256), this.resolved.secret);
      throw new Error(`Mihomo PUT ${reqPath} failed with HTTP ${res.statusCode}: ${safeBody}`);
    }
  }

  async testProxyDelay(
    node: string,
    testUrl = "https://www.gstatic.com/generate_204",
    timeoutMs = 5000,
    signal?: AbortSignal,
  ): Promise<number | null> {
    const q = new URLSearchParams({ timeout: String(timeoutMs), url: testUrl });
    const reqPath = `/proxies/${encodeURIComponent(node)}/delay?${q.toString()}`;
    try {
      const res = await requestOverEndpoint(this.resolved, "GET", reqPath, {
        timeoutMs: timeoutMs + 1500,
        signal,
        agent: this.agent,
        maxBytes: 65_536,
      });
      if (res.statusCode < 200 || res.statusCode >= 300) return null;
      const parsed = JSON.parse(res.body) as { delay?: number };
      return typeof parsed.delay === "number" && parsed.delay > 0 ? parsed.delay : null;
    } catch {
      return null;
    }
  }

  async getStatus(preferredGroup?: string, signal?: AbortSignal): Promise<ControllerStatus> {
    const [ver, proxiesRes] = await Promise.all([
      this.getVersion(3000, signal),
      this.getProxies(5000, signal),
    ]);
    const groups = extractGroups(proxiesRes.proxies);
    const active = pickActiveGroup(groups, preferredGroup);
    return {
      connected: true,
      transport: this.resolved.transport,
      endpoint: this.resolved.endpoint,
      mihomoVersion: ver.version ?? null,
      meta: Boolean(ver.meta),
      mixedProxyUrl: this.resolved.mixedProxyUrl,
      groups,
      activeGroup: active?.name ?? null,
      currentNode: active?.now ?? null,
    };
  }
}

export function createDisconnectedStatus(
  mixedProxyUrl: string,
  error: string,
): ControllerStatus {
  return {
    connected: false,
    transport: "none",
    endpoint: "",
    mihomoVersion: null,
    meta: false,
    mixedProxyUrl,
    groups: [],
    activeGroup: null,
    currentNode: null,
    error,
  };
}

export async function discoverController(
  opts: DiscoverControllerOptions,
  preferredGroup?: string,
  signal?: AbortSignal,
): Promise<{ client: MihomoClient; status: ControllerStatus }> {
  const [detectedPort, discoveredPipes] = await Promise.all([
    opts.mixedProxyUrl.trim() ? Promise.resolve(null) : readVergeMixedPort(),
    opts.mode === "named-pipe" || opts.mode === "auto" ? findVergeNamedPipes() : Promise.resolve([]),
  ]);

  const mixedProxyUrl =
    opts.mixedProxyUrl.trim() ||
    (detectedPort ? `http://127.0.0.1:${detectedPort}` : DEFAULT_MIXED_PROXY_URL);

  const candidates: ResolvedController[] = [];
  const errors: string[] = [];

  if (opts.mode === "named-pipe" || opts.mode === "auto") {
    const pipes = new Set<string>();
    if (opts.controllerPipe.trim()) pipes.add(opts.controllerPipe.trim());
    for (const p of discoveredPipes) pipes.add(p);
    for (const pipe of pipes) {
      candidates.push({
        transport: "named-pipe",
        endpoint: pipe,
        secret: opts.controllerSecret,
        mixedProxyUrl,
      });
    }
  }

  if (opts.mode === "http" || opts.mode === "auto") {
    const check = validateControllerUrl(opts.controllerUrl, opts.allowRemoteController);
    if (check.ok) {
      candidates.push({
        transport: "http",
        endpoint: check.normalized,
        secret: opts.controllerSecret,
        mixedProxyUrl,
      });
    } else {
      errors.push(check.error);
    }
  }

  for (const cand of candidates) {
    const client = new MihomoClient(cand);
    try {
      const status = await client.getStatus(preferredGroup, signal);
      return { client, status };
    } catch (err) {
      client.destroy();
      const msg = err instanceof Error ? err.message : String(err);
      errors.push(`${cand.transport}(${cand.endpoint}): ${msg}`);
    }
  }

  throw new SentinelError(
    "CONTROLLER_UNAVAILABLE",
    errors.length > 0
      ? `Unable to connect to Clash/Mihomo controller: ${errors.join("; ")}`
      : "No Clash/Mihomo controller endpoints discovered",
    503,
  );
}
