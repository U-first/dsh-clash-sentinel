import { describe, expect, it, vi } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { EventEmitter } from "node:events";
import type http from "node:http";

const effectCleanups: Array<() => void> = [];
vi.mock("react", () => ({
  default: {
    createElement: (type: unknown, props: unknown, ...children: unknown[]) => ({ type, props, children }),
    Component: class Component<P = unknown, S = unknown> {
      props: P;
      state!: S;
      constructor(props: P) {
        this.props = props;
      }
    },
  },
  useState: <T,>(init: T | (() => T)) => [typeof init === "function" ? (init as () => T)() : init, () => {}],
  useEffect: (fn: () => void | (() => void)) => {
    const cleanup = fn();
    if (typeof cleanup === "function") effectCleanups.push(cleanup);
  },
  useCallback: <T,>(fn: T) => fn,
  useMemo: <T,>(fn: () => T) => fn(),
  useRef: <T,>(val: T) => ({ current: val }),
}));
import {
  SentinelError,
  isAlwaysBlockedIp,
  isLoopbackHost,
  normalizeIpLiteral,
  parseConfigPatch,
  parseRunEvaluateRequest,
  parseSwitchNodeRequest,
  redactSecret,
  validateControllerUrl,
  validateProxyUrl,
} from "../src/shared/contracts.js";
import { EngineStateStore, ExitIpRiskCache } from "../src/engine/cache.js";
import { runEvaluationPipeline } from "../src/engine/pipeline.js";
import { SentinelService } from "../src/engine/service.js";
import { registerSentinelRoutes, type DshRouteHandler } from "../src/host/routes.js";
import { apply as applyHost, type HostContext } from "../src/host/index.js";
import type { MihomoClient } from "../src/adapters/mihomo.js";
import type { RiskProfile } from "../src/shared/models.js";

const ROOT_DIR = path.resolve(__dirname, "..");

function listSourceFiles(dir: string): string[] {
  const out: string[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...listSourceFiles(full));
    else if (/\.tsx?$/.test(entry.name)) out.push(full);
  }
  return out;
}

function extractImports(source: string): string[] {
  const results: string[] = [];
  const regex = /(?:from|import)\s+["']([^"']+)["']/g;
  let m: RegExpExecArray | null;
  while ((m = regex.exec(source)) !== null) {
    if (m[1]) results.push(m[1]);
  }
  return results;
}

describe("Architecture DAG & Zero-Dependency Invariants", () => {
  const LAYER_ALLOWED: Record<string, ReadonlySet<string>> = {
    shared: new Set(["shared"]),
    core: new Set(["shared", "core"]),
    adapters: new Set(["shared", "core", "adapters"]),
    engine: new Set(["shared", "core", "adapters", "engine"]),
    host: new Set(["shared", "core", "adapters", "engine", "host"]),
    client: new Set(["shared", "client"]),
  };

  it("enforces strict unidirectional layer boundaries and zero third-party runtime imports", () => {
    const srcRoot = path.join(ROOT_DIR, "src");
    const files = listSourceFiles(srcRoot);
    expect(files.length).toBeGreaterThanOrEqual(20);

    for (const file of files) {
      const rel = path.relative(srcRoot, file).replace(/\\/g, "/");
      const layer = rel.split("/")[0] ?? "";
      const allowed = LAYER_ALLOWED[layer];
      expect(allowed, `Unknown layer for ${rel}`).toBeDefined();

      const imports = extractImports(fs.readFileSync(file, "utf8"));
      for (const spec of imports) {
        if (spec.startsWith("node:")) {
          expect(layer === "shared" || layer === "core" || layer === "client", `${rel} must not import ${spec}`).toBe(false);
          continue;
        }
        if (spec === "react") {
          expect(layer, `Only client layer may import react (${rel})`).toBe("client");
          continue;
        }
        expect(spec.startsWith("."), `Disallowed third-party runtime import "${spec}" in ${rel}`).toBe(true);
        const resolved = path.resolve(path.dirname(file), spec);
        const targetRel = path.relative(srcRoot, resolved).replace(/\\/g, "/");
        const targetLayer = targetRel.split("/")[0] ?? "";
        expect(
          allowed?.has(targetLayer),
          `Layer violation: ${rel} (${layer}) -> ${targetRel} (${targetLayer})`,
        ).toBe(true);
      }
    }
  });

  it("keeps production bundles minified, zero-zod, and within size budgets", () => {
    const hostPath = path.join(ROOT_DIR, "lib", "index.js");
    const clientPath = path.join(ROOT_DIR, "lib", "client.js");
    expect(fs.existsSync(hostPath)).toBe(true);
    expect(fs.existsSync(clientPath)).toBe(true);

    const hostBuf = fs.readFileSync(hostPath);
    const clientBuf = fs.readFileSync(clientPath);
    expect(hostBuf.length).toBeLessThanOrEqual(80 * 1024);
    expect(clientBuf.length).toBeLessThanOrEqual(80 * 1024);
    expect(hostBuf.toString("utf8")).not.toContain("ZodError");
    expect(clientBuf.toString("utf8")).not.toContain("ZodError");
  });
});

describe("Zero-Dep Strict Contracts & SSRF Guards", () => {
  it("validates strict payloads and rejects unknown keys with SentinelError(400)", () => {
    const cfg = parseConfigPatch({ profile: "ai-guard", topK: 10, autoSwitch: false });
    expect(cfg).toEqual({ profile: "ai-guard", topK: 10, autoSwitch: false });

    expect(() => parseConfigPatch({ unknownKey: 123 })).toThrow(SentinelError);
    try {
      parseConfigPatch({ topK: 999 });
      expect.unreachable("should throw");
    } catch (err) {
      expect(err).toBeInstanceOf(SentinelError);
      expect((err as SentinelError).code).toBe("VALIDATION_ERROR");
      expect((err as SentinelError).httpStatus).toBe(400);
    }

    expect(() => parseRunEvaluateRequest({ profile: "hacked" })).toThrow(SentinelError);
    expect(() => parseSwitchNodeRequest({ node: "   " })).toThrow(SentinelError);
  });

  it("canonicalizes loopback host forms (short, decimal, IPv4-mapped IPv6)", () => {
    expect(validateControllerUrl("http://127.0.0.1:9097/", false)).toEqual({
      ok: true,
      normalized: "http://127.0.0.1:9097",
    });
    expect(normalizeIpLiteral("127.1")).toBe("127.0.0.1");
    expect(normalizeIpLiteral("2130706433")).toBe("127.0.0.1");
    expect(normalizeIpLiteral("[::ffff:127.0.0.1]")).toBe("127.0.0.1");
    expect(normalizeIpLiteral("[::ffff:7f00:1]")).toBe("127.0.0.1");
    expect(isLoopbackHost("127.1")).toBe(true);
    expect(isLoopbackHost("2130706433")).toBe(true);
    expect(isLoopbackHost("[::ffff:127.0.0.1]")).toBe(true);
  });

  it("blocks always-forbidden SSRF ranges even when allowRemoteController=true", () => {
    for (const bad of [
      "0.0.0.0",
      "169.254.169.254",
      "[::ffff:169.254.169.254]",
      "[::ffff:a9fe:a9fe]",
      "[fe80::1]",
      "[::]",
      "224.0.0.1",
    ]) {
      expect(isAlwaysBlockedIp(bad), `${bad} should be always blocked`).toBe(true);
      expect(validateControllerUrl(`http://${bad}:9097`, true).ok, `${bad} controller`).toBe(false);
      expect(validateProxyUrl(`http://${bad}:7897`, true).ok, `${bad} proxy`).toBe(false);
    }
  });

  it("gates RFC1918 LAN endpoints behind allowRemoteController and rejects non-http schemes", () => {
    expect(validateControllerUrl("http://192.168.1.2:9097", false).ok).toBe(false);
    expect(validateControllerUrl("http://192.168.1.2:9097", true).ok).toBe(true);
    expect(validateProxyUrl("http://127.0.0.1:7897", false)).toEqual({
      ok: true,
      normalized: "http://127.0.0.1:7897",
    });
    expect(validateProxyUrl("http://10.0.0.5:7897", false).ok).toBe(false);
    expect(validateProxyUrl("http://10.0.0.5:7897", true).ok).toBe(true);
    expect(validateProxyUrl("socks5://127.0.0.1:7897", false).ok).toBe(false);
  });

  it("redacts Bearer/Basic tokens, URL credentials, and sensitive query parameters", () => {
    expect(redactSecret("Bearer my-token-123")).toBe("Bearer ***");
    expect(redactSecret("Authorization: Basic dXNlcjpwYXNz")).toBe("Authorization: Basic ***");
    expect(redactSecret("proxy http://alice:s3cr3t@1.2.3.4:9090/test")).toBe(
      "proxy http://***:***@1.2.3.4:9090/test",
    );
    expect(redactSecret("https://host/path?token=abc123&api_key=xyz789&sig=s1&sign=s2&ok=1")).toBe(
      "https://host/path?token=***&api_key=***&sig=***&sign=***&ok=1",
    );
    expect(
      redactSecret(
        "https://s3.example/obj?password=hunter2&pwd=p1&Signature=sig99&X-Amz-Credential=AKIA/2026&keep=1",
      ),
    ).toBe(
      "https://s3.example/obj?password=***&pwd=***&Signature=***&X-Amz-Credential=***&keep=1",
    );
  });
});

describe("Bounded LRU & Singleflight Cache", () => {
  const makeRisk = (exitIp: string): RiskProfile => ({
    exitIp,
    asn: "AS13335",
    asOrg: "TestOrg",
    ipSource: "native",
    ipType: "residential",
    ippureScore: 10,
    botRatio: 5,
    geoConsensus: { consistent: true, primaryCountry: "JP", divergences: [] },
    confidence: 1,
    degradedProviders: [],
    cachedAt: Date.now(),
  });

  it("coalesces concurrent lookups for the same exit IP and bounds cache size with LRU", async () => {
    const cache = new ExitIpRiskCache(16);
    let loaderCalls = 0;
    const loader = async () => {
      loaderCalls += 1;
      await new Promise((r) => setTimeout(r, 20));
      return makeRisk("203.0.113.5");
    };

    const [a, b, c] = await Promise.all([
      cache.getOrCompute("203.0.113.5", 300, loader),
      cache.getOrCompute("203.0.113.5", 300, loader),
      cache.getOrCompute("203.0.113.5", 300, loader),
    ]);
    expect(loaderCalls).toBe(1);
    expect(a.fromCache).toBe(false);
    expect(b.fromCache).toBe(true);
    expect(c.fromCache).toBe(true);

    // Fill beyond maxEntries=16 while touching IP-0 to keep it hot
    for (let i = 0; i < 20; i++) {
      cache.set(makeRisk(`198.51.100.${i}`), 300);
      if (i === 5) cache.get("198.51.100.0");
    }
    expect(cache.size()).toBeLessThanOrEqual(16);
    expect(cache.get("198.51.100.1")).toBeNull();
    expect(cache.get("198.51.100.19")).not.toBeNull();
  });

  it("bounds EngineStateStore history size on setHistory and hydrate", () => {
    const store = new EngineStateStore(32);
    for (let i = 0; i < 50; i++) {
      store.setHistory({
        name: `node-${i}`,
        emaScore: 80,
        sampleCount: 1,
        consecutiveFailures: 0,
        lastSeenAt: 1000 + i,
      });
    }
    expect(store.getHistoryCount()).toBe(32);
    expect(store.getHistory("node-0")).toBeUndefined();
    expect(store.getHistory("node-49")).toBeDefined();
  });
});

describe("Host Hot-Plug, SSE Teardown & HTTP Status Codes", () => {
  function createMockRes() {
    const res = new EventEmitter() as EventEmitter & {
      statusCode: number;
      headers: Record<string, unknown>;
      headersSent: boolean;
      writableEnded: boolean;
      destroyed: boolean;
      chunks: string[];
      writeHead: (code: number, headers?: Record<string, unknown>) => void;
      write: (chunk: string) => boolean;
      end: (chunk?: string) => void;
    };
    res.statusCode = 0;
    res.headers = {};
    res.headersSent = false;
    res.writableEnded = false;
    res.destroyed = false;
    res.chunks = [];
    res.writeHead = (code, headers = {}) => {
      res.statusCode = code;
      res.headers = headers;
      res.headersSent = true;
    };
    res.write = (chunk) => {
      res.chunks.push(String(chunk));
      return true;
    };
    res.end = (chunk) => {
      if (chunk) res.chunks.push(String(chunk));
      res.writableEnded = true;
    };
    return res;
  }

  function createMockReq(method: string, url: string, body?: unknown) {
    const req = new EventEmitter() as EventEmitter & {
      method: string;
      url: string;
      destroy: (err?: Error) => void;
    };
    req.method = method;
    req.url = url;
    req.destroy = (err?: Error) => {
      if (err) req.emit("error", err);
    };
    if (body !== undefined) {
      queueMicrotask(() => {
        req.emit("data", Buffer.from(JSON.stringify(body), "utf8"));
        req.emit("end");
      });
    }
    return req;
  }

  it("closes active SSE streams and clears timers cleanly on route dispose", async () => {
    const service = new SentinelService();
    const handlers = new Map<string, DshRouteHandler>();
    let unregistered = 0;

    const disposeRoutes = registerSentinelRoutes(
      {
        register: (route) => {
          handlers.set(route.path, route.handler);
          return () => {
            handlers.delete(route.path);
            unregistered += 1;
          };
        },
      },
      service,
    );

    // Open SSE stream
    const sseReq = createMockReq("GET", "/dsh-clash-sentinel/stream");
    const sseRes = createMockRes();
    const streamHandler = handlers.get("/dsh-clash-sentinel/stream")!;
    await (streamHandler as (r: http.IncomingMessage, s: http.ServerResponse) => Promise<void>)(
      sseReq as unknown as http.IncomingMessage,
      sseRes as unknown as http.ServerResponse,
    );
    expect(sseRes.statusCode).toBe(200);
    expect(sseRes.writableEnded).toBe(false);
    expect(sseRes.chunks.length).toBeGreaterThanOrEqual(1);

    // Validation error returns 400 with error code
    const badCfgReq = createMockReq("POST", "/dsh-clash-sentinel/config", { unknown: true });
    const badCfgRes = createMockRes();
    const cfgHandler = handlers.get("/dsh-clash-sentinel/config")!;
    await (cfgHandler as (r: http.IncomingMessage, s: http.ServerResponse) => Promise<void>)(
      badCfgReq as unknown as http.IncomingMessage,
      badCfgRes as unknown as http.ServerResponse,
    );
    expect(badCfgRes.statusCode).toBe(400);
    expect(JSON.parse(badCfgRes.chunks.join("")).code).toBe("VALIDATION_ERROR");

    // Hot-unplug dispose closes SSE stream & unregisters every route
    disposeRoutes();
    expect(sseRes.writableEnded).toBe(true);
    expect(handlers.size).toBe(0);
    expect(unregistered).toBeGreaterThanOrEqual(10);

    service.dispose();
    expect(service.isDisposed()).toBe(true);
  });

  it("unmounts scoped Cordis injections and tears down Host cleanly on dispose", async () => {
    const rootDisposeListeners: Array<() => void> = [];
    const scopedDisposeListeners: Array<() => void> = [];
    let routeCount = 0;
    let toolCount = 0;
    let cmdCount = 0;
    let injectDisposed = 0;

    const mockCtx: HostContext = {
      webServer: {
        register: () => {
          routeCount += 1;
          return () => {
            routeCount -= 1;
          };
        },
      },
      tools: {
        register: () => {
          toolCount += 1;
          return () => {
            toolCount -= 1;
          };
        },
      },
      commands: {
        register: () => {
          cmdCount += 1;
          return () => {
            cmdCount -= 1;
          };
        },
      },
      on: (ev, fn) => {
        if (ev === "dispose") rootDisposeListeners.push(fn);
      },
      inject: (_deps, cb) => {
        const scoped: HostContext = {
          ...mockCtx,
          on: (ev, fn) => {
            if (ev === "dispose") scopedDisposeListeners.push(fn);
          },
        };
        cb(scoped);
        return () => {
          injectDisposed += 1;
          for (const fn of scopedDisposeListeners.splice(0)) fn();
        };
      },
    };

    await applyHost(mockCtx);
    expect(routeCount).toBeGreaterThanOrEqual(10);
    expect(toolCount).toBe(3);
    expect(cmdCount).toBe(1);

    // Trigger hot-unplug dispose
    for (const fn of rootDisposeListeners) fn();
    expect(injectDisposed).toBe(4);
    expect(routeCount).toBe(0);
    expect(toolCount).toBe(0);
    expect(cmdCount).toBe(0);
  });

  it("enforces host connection.requestRejection and connection.admit on GET and POST routes", async () => {
    const service = new SentinelService();
    const handlers = new Map<string, DshRouteHandler>();
    let activeConnection: {
      requestRejection?: (req: http.IncomingMessage) => number | undefined;
      admit?: (facts: { url: string; method: string }) => { rejection?: number } | undefined;
    } = {};

    const disposeRoutes = registerSentinelRoutes(
      {
        register: (route) => {
          handlers.set(route.path, route.handler);
          return () => {
            handlers.delete(route.path);
          };
        },
      },
      service,
      undefined,
      { getConnection: () => activeConnection },
    );

    const stateHandler = handlers.get("/dsh-clash-sentinel/state") as (
      r: http.IncomingMessage,
      s: http.ServerResponse,
    ) => Promise<void>;

    // 1) requestRejection returns 401 -> refused on GET
    activeConnection = { requestRejection: () => 401 };
    const r1 = createMockRes();
    await stateHandler(createMockReq("GET", "/dsh-clash-sentinel/state") as unknown as http.IncomingMessage, r1 as unknown as http.ServerResponse);
    expect(r1.statusCode).toBe(401);

    // 2) requestRejection throws -> fails closed with 403
    activeConnection = {
      requestRejection: () => {
        throw new Error("host gate error");
      },
    };
    const r2 = createMockRes();
    await stateHandler(createMockReq("GET", "/dsh-clash-sentinel/state") as unknown as http.IncomingMessage, r2 as unknown as http.ServerResponse);
    expect(r2.statusCode).toBe(403);

    // 3) admit returns { rejection: 403 } -> refused; admit returns {} -> allowed
    let seenUrl = "";
    activeConnection = {
      admit: (facts) => {
        seenUrl = facts.url;
        return { rejection: 403 };
      },
    };
    const r3 = createMockRes();
    await stateHandler(createMockReq("GET", "/dsh-clash-sentinel/state") as unknown as http.IncomingMessage, r3 as unknown as http.ServerResponse);
    expect(r3.statusCode).toBe(403);
    expect(seenUrl).toContain("/dsh-clash-sentinel/state");

    activeConnection = { admit: () => ({}) };
    const r4 = createMockRes();
    await stateHandler(createMockReq("GET", "/dsh-clash-sentinel/state") as unknown as http.IncomingMessage, r4 as unknown as http.ServerResponse);
    expect(r4.statusCode).toBe(200);

    disposeRoutes();
    service.dispose();
  });
});

describe("Stage 2B Parallel Multi-Round Latency Performance", () => {
  it("runs extra latency rounds concurrently across Top-K before entering deep probe", async () => {
    const proxies: Record<string, { name: string; type: string; now?: string; all?: string[] }> = {
      PROXY: {
        name: "PROXY",
        type: "Selector",
        now: "n1",
        all: ["n1", "n2", "n3", "n4", "n5"],
      },
    };
    for (const n of ["n1", "n2", "n3", "n4", "n5"]) {
      proxies[n] = { name: n, type: "Vless" };
    }

    let inFlightDelay = 0;
    let peakConcurrency = 0;
    const mockClient = {
      resolved: {
        transport: "http" as const,
        endpoint: "http://127.0.0.1:9097",
        mixedProxyUrl: "http://127.0.0.1:7897",
      },
      getProxies: async () => ({ proxies }),
      selectProxy: async () => {},
      testProxyDelay: async () => {
        inFlightDelay += 1;
        peakConcurrency = Math.max(peakConcurrency, inFlightDelay);
        await new Promise((r) => setTimeout(r, 35));
        inFlightDelay -= 1;
        return 42;
      },
      destroy: () => {},
    } as unknown as MihomoClient;

    const ac = new AbortController();
    // Abort right when Stage 3 starts so we isolate Stage 2A + 2B measurement
    const started = Date.now();
    await expect(
      runEvaluationPipeline({
        runId: "perf-test",
        client: mockClient,
        config: {
          controllerMode: "http",
          controllerUrl: "http://127.0.0.1:9097",
          controllerPipe: "",
          allowRemoteController: false,
          mixedProxyUrl: "http://127.0.0.1:7897",
          targetGroup: "PROXY",
          probeGroup: "",
          isolationMode: "snapshot-rollback",
          profile: "low-latency",
          customWeights: { purity: 0.15, ai: 0.1, net: 0.75 },
          autoSwitch: false,
          hysteresisDelta: 8,
          cooldownSec: 300,
          topK: 5,
          fastConcurrency: 10,
          deepConcurrency: 5,
          latencyRounds: 3,
          exitIpCacheTtlSec: 1800,
          aiTargets: ["claude"],
          pinnedNode: null,
          favoriteNodes: [],
          excludePatterns: [],
          backgroundWatchEnabled: false,
          backgroundWatchIntervalSec: 600,
          backgroundFailoverEnabled: false,
          healthWatchFailureThreshold: 2,
        },
        store: new EngineStateStore(),
        riskCache: new ExitIpRiskCache(),
        signal: ac.signal,
        onProgress: (p) => {
          if (p.phase === "DEEP_PROBING") ac.abort();
        },
      }),
    ).rejects.toThrow(/Cancelled/);

    const elapsed = Date.now() - started;
    // 5 nodes x 3 rounds in parallel (~105ms) vs serial (~525ms)
    expect(peakConcurrency).toBeGreaterThanOrEqual(4);
    expect(elapsed).toBeLessThan(320);
  });
});

describe("Client Singleton SSE Store & Zero-Residue Teardown", () => {
  it("shares a single EventSource across multiple subscribers and cleans DOM + slots on dispose", async () => {
    const createdStreams: Array<{ closed: boolean; onmessage: ((e: { data: string }) => void) | null }> = [];
    const origEventSource = globalThis.EventSource;
    const origDocument = globalThis.document;

    class MockEventSource {
      closed = false;
      onmessage: ((e: { data: string }) => void) | null = null;
      constructor(_url: string, _init?: unknown) {
        createdStreams.push(this);
      }
      close() {
        this.closed = true;
      }
    }

    const styleElements = new Map<string, { id: string; textContent: string; parentNode: unknown }>();
    const fakeHead = {
      appendChild: (el: { id: string; textContent: string; parentNode: unknown }) => {
        el.parentNode = fakeHead;
        styleElements.set(el.id, el);
      },
      removeChild: (el: { id: string }) => {
        styleElements.delete(el.id);
      },
    };
    const fakeDoc = {
      head: fakeHead,
      getElementById: (id: string) => styleElements.get(id) ?? null,
      createElement: () => ({ id: "", textContent: "", parentNode: null }),
    };

    const origFetch = globalThis.fetch;
    try {
      (globalThis as unknown as { EventSource: unknown }).EventSource = MockEventSource;
      (globalThis as unknown as { document: unknown }).document = fakeDoc;
      (globalThis as unknown as { fetch: unknown }).fetch = async () => ({
        ok: true,
        status: 200,
        json: async () => ({ ok: true, snapshot: { phase: "IDLE", evaluations: [], recentAlerts: [] } }),
      });
      effectCleanups.length = 0;

      const apiMod = await import("../src/client/api.js");
      const clientMod = await import("../src/client/index.js");

      let activeSlots = 0;
      let injectDisposed = 0;
      const disposeHandlers: Array<() => void> = [];
      clientMod.apply({
        slots: {
          inject: (_slot, cb) => {
            const inner = cb();
            return () => {
              injectDisposed += 1;
              if (typeof inner === "function") inner();
            };
          },
          register: () => {
            activeSlots += 1;
            return () => {
              activeSlots -= 1;
            };
          },
        },
        on: (ev, fn) => {
          if (ev === "dispose") disposeHandlers.push(fn);
        },
      });
      expect(activeSlots).toBe(8);
      expect(styleElements.has("dsh-clash-sentinel-styles")).toBe(true);

      const receivedA: string[] = [];
      const receivedB: string[] = [];
      const unsubA = apiMod.subscribeSentinelAlerts((a) => receivedA.push(a.id));
      const unsubB = apiMod.subscribeSentinelAlerts((a) => receivedB.push(a.id));
      // Also mount useSentinelSnapshot() to exercise real stateListeners ref-counting via useEffect
      apiMod.useSentinelSnapshot();

      // Exactly ONE shared EventSource opened across alert + snapshot subscribers!
      expect(createdStreams.length).toBe(1);
      expect(apiMod.getSentinelClientStoreDebugState()).toEqual({
        hasStream: true,
        stateListeners: 1,
        alertListeners: 2,
      });

      createdStreams[0]?.onmessage?.({
        data: JSON.stringify({
          type: "alert",
          alert: { id: "a1", kind: "failover", severity: "info", title: "t", message: "m", timestamp: 1 },
        }),
      });
      expect(receivedA).toEqual(["a1"]);
      expect(receivedB).toEqual(["a1"]);

      unsubA();
      unsubB();
      // Still open because stateListener from useSentinelSnapshot is mounted!
      expect(createdStreams[0]?.closed).toBe(false);
      // Unmount useSentinelSnapshot effect -> last listener gone -> EventSource closes
      while (effectCleanups.length > 0) effectCleanups.pop()?.();
      expect(createdStreams[0]?.closed).toBe(true);
      expect(apiMod.getSentinelClientStoreDebugState()).toEqual({
        hasStream: false,
        stateListeners: 0,
        alertListeners: 0,
      });

      // Re-subscribe and verify full client plugin dispose tears down slots + SSE + styles
      apiMod.subscribeSentinelAlerts(() => {});
      expect(createdStreams.length).toBe(2);
      for (const fn of disposeHandlers) fn();
      expect(injectDisposed).toBe(8);
      expect(activeSlots).toBe(0);
      expect(createdStreams[1]?.closed).toBe(true);
      expect(styleElements.has("dsh-clash-sentinel-styles")).toBe(false);
      expect(apiMod.getSentinelClientStoreDebugState().hasStream).toBe(false);
    } finally {
      (globalThis as unknown as { EventSource: unknown }).EventSource = origEventSource;
      (globalThis as unknown as { document: unknown }).document = origDocument;
      (globalThis as unknown as { fetch: unknown }).fetch = origFetch;
      effectCleanups.length = 0;
      vi.restoreAllMocks();
    }
  });
});
