import http from "node:http";
import type { AddressInfo } from "node:net";

export interface MockNodeProfile {
  delayMs: number | null;
  exitIp: string;
  colo: string;
  countryCode: string;
  ippureStatus?: number;
  ippureScore?: number;
  isResidential?: boolean;
  isBroadcast?: boolean;
  aiBlocked?: boolean;
}

export function listenServer(server: http.Server): Promise<number> {
  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const addr = server.address() as AddressInfo;
      resolve(addr.port);
    });
  });
}

export function closeServer(server: http.Server): Promise<void> {
  return new Promise((resolve) => server.close(() => resolve()));
}

export interface MockHarnessOptions {
  unroutedProbeGroup?: boolean;
  failExitIp?: boolean;
  failAiForNodes?: readonly string[];
  aiDelayMs?: number;
}

export function createMockHarness(opts: MockHarnessOptions = {}) {
  const nodes: Record<string, MockNodeProfile> = {
    "node-best": {
      delayMs: 35,
      exitIp: "203.0.113.10",
      colo: "NRT",
      countryCode: "JP",
      ippureScore: 8,
      isResidential: true,
      isBroadcast: false,
      aiBlocked: false,
    },
    "node-shared-a": {
      delayMs: 60,
      exitIp: "198.51.100.22",
      colo: "SIN",
      countryCode: "SG",
      ippureScore: 32,
      isResidential: false,
      isBroadcast: false,
      aiBlocked: false,
    },
    "node-shared-b": {
      delayMs: 65,
      exitIp: "198.51.100.22",
      colo: "SIN",
      countryCode: "SG",
      ippureScore: 32,
      isResidential: false,
      isBroadcast: false,
      aiBlocked: false,
    },
    "node-bad": {
      delayMs: 90,
      exitIp: "192.0.2.99",
      colo: "LAX",
      countryCode: "US",
      ippureStatus: 429,
      aiBlocked: true,
    },
    "node-dead": {
      delayMs: null,
      exitIp: "192.0.2.250",
      colo: "FRA",
      countryCode: "DE",
      ippureScore: 90,
      aiBlocked: true,
    },
  };

  const groups = {
    PROXY: {
      now: "node-bad",
      all: ["node-best", "node-shared-a", "node-shared-b", "node-bad", "node-dead", "剩余流量 10GB"],
    },
    PROBE_GROUP: {
      now: "node-bad",
      all: ["node-best", "node-shared-a", "node-shared-b", "node-bad", "node-dead"],
    },
  };
  const groupMap: Record<string, { now: string; all: string[] }> = groups;

  const ippureHitsByIp = new Map<string, number>();
  const aiHitsByIp = new Map<string, number>();

  const mihomoServer = http.createServer((req, res) => {
    const url = new URL(req.url ?? "/", "http://127.0.0.1");
    if (req.method === "GET" && url.pathname === "/version") {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ version: "v1.19.33-mock", meta: true }));
      return;
    }
    if (req.method === "GET" && url.pathname === "/proxies") {
      const proxies: Record<string, unknown> = {
        PROXY: { name: "PROXY", type: "Selector", now: groups.PROXY.now, all: groups.PROXY.all },
        PROBE_GROUP: {
          name: "PROBE_GROUP",
          type: "Selector",
          now: groups.PROBE_GROUP.now,
          all: groups.PROBE_GROUP.all,
        },
        "剩余流量 10GB": { name: "剩余流量 10GB", type: "Shadowsocks" },
      };
      for (const name of Object.keys(nodes)) {
        proxies[name] = { name, type: "Vless" };
      }
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ proxies }));
      return;
    }
    const delayMatch = url.pathname.match(/^\/proxies\/([^/]+)\/delay$/);
    if (req.method === "GET" && delayMatch) {
      const name = decodeURIComponent(delayMatch[1] ?? "");
      const profile = nodes[name];
      if (!profile || profile.delayMs === null) {
        res.writeHead(504, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ message: "timeout" }));
        return;
      }
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ delay: profile.delayMs }));
      return;
    }
    const selectMatch = url.pathname.match(/^\/proxies\/([^/]+)$/);
    if (req.method === "PUT" && selectMatch) {
      const groupName = decodeURIComponent(selectMatch[1] ?? "");
      const chunks: Buffer[] = [];
      req.on("data", (c: Buffer) => chunks.push(c));
      req.on("end", () => {
        const body = JSON.parse(Buffer.concat(chunks).toString("utf8")) as { name?: string };
        const grp = groupMap[groupName];
        if (!grp || !body.name || !grp.all.includes(body.name)) {
          res.writeHead(400);
          res.end("bad group or node");
          return;
        }
        grp.now = body.name;
        res.writeHead(204);
        res.end();
      });
      return;
    }
    res.writeHead(404);
    res.end("not found");
  });

  const failAiSet = new Set(opts.failAiForNodes ?? []);
  let inFlightAi = 0;
  let maxConcurrentAi = 0;
  const proxyServer = http.createServer((req, res) => {
    const activeNodeName = opts.unroutedProbeGroup ? groups.PROXY.now : groups.PROBE_GROUP.now;
    const profile = nodes[activeNodeName] ?? nodes["node-bad"]!;
    const target = new URL(req.url ?? "http://mock.local/");
    const pathname = target.pathname;

    if (pathname === "/cf-trace") {
      if (opts.failExitIp) {
        res.writeHead(502, { "Content-Type": "text/plain" });
        res.end("exit ip probe down");
        return;
      }
      res.writeHead(200, { "Content-Type": "text/plain" });
      res.end(`ip=${profile.exitIp}\nloc=${profile.countryCode}\ncolo=${profile.colo}\n`);
      return;
    }
    if (pathname === "/ipify") {
      if (opts.failExitIp) {
        res.writeHead(502, { "Content-Type": "text/plain" });
        res.end("ipify down");
        return;
      }
      res.writeHead(200, { "Content-Type": "text/plain" });
      res.end(profile.exitIp);
      return;
    }
    if (pathname === "/ippure") {
      ippureHitsByIp.set(profile.exitIp, (ippureHitsByIp.get(profile.exitIp) ?? 0) + 1);
      if (profile.ippureStatus === 429) {
        res.writeHead(429, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ error: "rate limited" }));
        return;
      }
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(
        JSON.stringify({
          ip: profile.exitIp,
          asn: 13335,
          asOrganization: profile.isResidential ? "Home Fiber ISP" : "Cloud DC Ltd",
          countryCode: profile.countryCode,
          country: profile.countryCode,
          city: "MockCity",
          fraudScore: profile.ippureScore ?? 30,
          isResidential: profile.isResidential ?? false,
          isBroadcast: profile.isBroadcast ?? false,
        }),
      );
      return;
    }
    if (pathname === "/ipinfo") {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(
        JSON.stringify({
          ip: profile.exitIp,
          country: profile.countryCode,
          city: "MockCity",
          org: "AS13335 MockNet",
        }),
      );
      return;
    }
    if (pathname.startsWith("/ai/")) {
      aiHitsByIp.set(profile.exitIp, (aiHitsByIp.get(profile.exitIp) ?? 0) + 1);
      inFlightAi += 1;
      if (inFlightAi > maxConcurrentAi) maxConcurrentAi = inFlightAi;
      const sendAi = () => {
        inFlightAi = Math.max(0, inFlightAi - 1);
        if (failAiSet.has(activeNodeName)) {
          res.writeHead(502, { "Content-Type": "text/plain" });
          res.end("upstream transient failure");
          return;
        }
        if (profile.aiBlocked) {
          res.writeHead(403, { "cf-mitigated": "challenge", "Content-Type": "text/html" });
          res.end("<html>Just a moment... cf-chl-bypass</html>");
          return;
        }
        if (pathname.endsWith("/claude") || pathname.endsWith("/openai")) {
          res.writeHead(200, { "Content-Type": "text/plain" });
          res.end(`ip=${profile.exitIp}\nloc=${profile.countryCode}\n`);
          return;
        }
        if (pathname.endsWith("/gemini")) {
          res.writeHead(200, { "Content-Type": "text/html", server: "ESF" });
          res.end(
            '<html><head><title>Google Gemini</title><link rel="preconnect" href="https://www.gstatic.com"><script>window.WIZ_global_data={};</script></head><body>Gemini</body></html>',
          );
          return;
        }
        res.writeHead(200, { "Content-Type": "text/plain", "x-github-request-id": "mock-req-1" });
        res.end("Keep it logically awesome.");
      };
      if (opts.aiDelayMs && opts.aiDelayMs > 0) {
        setTimeout(sendAi, opts.aiDelayMs);
      } else {
        sendAi();
      }
      return;
    }
    res.writeHead(404);
    res.end("unknown mock path");
  });

  return {
    nodes,
    groups,
    ippureHitsByIp,
    aiHitsByIp,
    getMaxConcurrentAi: () => maxConcurrentAi,
    mihomoServer,
    proxyServer,
  };
}
