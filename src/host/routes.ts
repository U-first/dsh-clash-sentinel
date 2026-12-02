/**
 * HTTP and SSE route handlers for dsh-clash-sentinel mounted on DSH webServer.
 * Enforces browser auth, strict payload validation, semantic HTTP status codes,
 * and zero-leak SSE stream + heartbeat teardown on hot-unplug dispose.
 */

import type http from "node:http";
import { API_PREFIX } from "../shared/presets.js";
import {
  SentinelError,
  parseConfigPatch,
  parsePinNodeRequest,
  parseRunEvaluateRequest,
  parseSwitchNodeRequest,
} from "../shared/contracts.js";
import type { SentinelService } from "../engine/service.js";

export interface BrowserAuthLike {
  isAuthenticated?: ((req: http.IncomingMessage, secure: boolean) => boolean) | boolean;
}

export interface AdmissionFacts {
  method: string;
  headers: http.IncomingMessage["headers"];
  socket: http.IncomingMessage["socket"];
  url: string;
}

export interface ConnectionServiceLike {
  browserAuth?: BrowserAuthLike;
  requestRejection?: (req: http.IncomingMessage) => number | undefined;
  admit?: (facts: AdmissionFacts) => { rejection?: number } | undefined;
}

export interface RouteRegistrationOptions {
  getConnection?: () => ConnectionServiceLike | null | undefined;
}

export interface CordisHostScopeLike {
  get?: (name: string) => unknown;
  effect?: (callback: () => (() => void) | void, label?: string) => (() => void) | void;
  on?: (event: string, listener: () => void) => (() => void) | void;
  webServer?: DshWebServer;
}

export interface DshRouteContext {
  req: http.IncomingMessage;
  res: http.ServerResponse;
  connection?: ConnectionServiceLike;
}

export type DshRouteHandler =
  | ((req: http.IncomingMessage, res: http.ServerResponse) => void | Promise<void>)
  | ((ctx: DshRouteContext) => void | Promise<void>);

export interface DshWebServer {
  protocol?: string;
  register(route: {
    kind: "exact";
    path: string;
    handler: DshRouteHandler;
  }): (() => void) | void;
}

function sendJson(res: http.ServerResponse, status: number, payload: unknown): void {
  if (res.writableEnded || res.destroyed) return;
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
    "Content-Length": Buffer.byteLength(body),
  });
  res.end(body);
}

function isAuthed(
  req: http.IncomingMessage,
  webServer: DshWebServer,
  connection?: ConnectionServiceLike | null,
): boolean {
  const auth = connection?.browserAuth;
  if (!auth) return true;
  if (typeof auth.isAuthenticated === "function") {
    const secure = webServer.protocol === "https:";
    try {
      return Boolean(auth.isAuthenticated(req, secure));
    } catch {
      return false;
    }
  }
  return auth.isAuthenticated !== false;
}

async function readJsonBody(req: http.IncomingMessage, maxBytes = 65_536): Promise<unknown> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let total = 0;
    req.on("data", (chunk: Buffer) => {
      total += chunk.length;
      if (total > maxBytes) {
        req.destroy(new SentinelError("VALIDATION_ERROR", "Request body too large", 413));
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => {
      const raw = Buffer.concat(chunks).toString("utf8").trim();
      if (!raw) {
        resolve({});
        return;
      }
      try {
        resolve(JSON.parse(raw));
      } catch {
        reject(new SentinelError("VALIDATION_ERROR", "Invalid JSON body", 400));
      }
    });
    req.on("error", reject);
  });
}

export function admissionFacts(req: http.IncomingMessage): AdmissionFacts {
  const host = req.headers?.host ?? "localhost";
  const scheme =
    (req.socket as { encrypted?: boolean } | undefined)?.encrypted === true ? "https" : "http";
  let url: string;
  try {
    url = new URL(req.url ?? "/", `${scheme}://${host}`).href;
  } catch {
    url = `${scheme}://localhost/`;
  }
  return {
    method: req.method ?? "GET",
    headers: req.headers ?? {},
    socket: req.socket,
    url,
  };
}

function checkHostAdmission(
  req: http.IncomingMessage,
  webServer: DshWebServer,
  connection: ConnectionServiceLike | null | undefined,
  method: "GET" | "POST",
): number | undefined {
  if (typeof connection?.requestRejection === "function") {
    try {
      const status = connection.requestRejection(req);
      return typeof status === "number" ? status : undefined;
    } catch {
      return 403;
    }
  }
  if (typeof connection?.admit === "function") {
    try {
      const answer = connection.admit(admissionFacts(req));
      if (typeof answer?.rejection === "number") return answer.rejection;
      return answer === undefined ? 403 : undefined;
    } catch {
      return 403;
    }
  }
  if (method === "POST" && !isAuthed(req, webServer, connection)) {
    return 401;
  }
  return undefined;
}

function resolveConnection(
  scope?: CordisHostScopeLike,
  options?: RouteRegistrationOptions,
): ConnectionServiceLike | null {
  try {
    const viaGate = options?.getConnection?.();
    if (viaGate) return viaGate;
  } catch {
    // fall through to scope lookup
  }
  try {
    const conn = scope?.get?.("connection") as ConnectionServiceLike | undefined;
    return conn ?? null;
  } catch {
    return null;
  }
}

export function registerSentinelRoutes(
  webServer: DshWebServer,
  service: SentinelService,
  scope?: CordisHostScopeLike,
  options?: RouteRegistrationOptions,
): () => void {
  const disposers: Array<() => void> = [];
  const activeStreams = new Set<() => void>();

  const registerExact = (
    suffix: string,
    method: "GET" | "POST",
    handler: (ctx: DshRouteContext) => Promise<void> | void,
  ) => {
    const fullPath = `${API_PREFIX}${suffix}`;
    const wrapped = async (
      arg1: http.IncomingMessage | DshRouteContext,
      arg2?: http.ServerResponse,
    ) => {
      const ctx: DshRouteContext =
        arg2 !== undefined
          ? {
              req: arg1 as http.IncomingMessage,
              res: arg2,
              connection: resolveConnection(scope, options) ?? undefined,
            }
          : {
              ...(arg1 as DshRouteContext),
              connection:
                (arg1 as DshRouteContext).connection ?? resolveConnection(scope, options) ?? undefined,
            };

      const rejection = checkHostAdmission(ctx.req, webServer, ctx.connection, method);
      if (rejection !== undefined) {
        const error =
          rejection === 401
            ? "Authentication required"
            : rejection === 503
              ? "Host authentication service unavailable"
              : "Request refused by host admission gate";
        sendJson(ctx.res, rejection, { ok: false, error });
        return;
      }
      if (ctx.req.method?.toUpperCase() !== method) {
        sendJson(ctx.res, 405, { ok: false, error: `Method ${ctx.req.method} not allowed` });
        return;
      }
      try {
        await handler(ctx);
      } catch (err) {
        const status = err instanceof SentinelError ? err.httpStatus : 400;
        const errorCode = err instanceof SentinelError ? err.code : undefined;
        const msg = err instanceof Error ? err.message : String(err);
        if (!ctx.res.headersSent) {
          sendJson(ctx.res, status, {
            ok: false,
            error: msg,
            ...(errorCode ? { code: errorCode } : {}),
            snapshot: service.getSnapshot(),
          });
        }
      }
    };

    const doRegister = () =>
      webServer.register({
        kind: "exact",
        path: fullPath,
        handler: wrapped as DshRouteHandler,
      });

    const dispose =
      typeof scope?.effect === "function"
        ? scope.effect(doRegister, `route:${fullPath}`)
        : doRegister();
    if (typeof dispose === "function") {
      disposers.push(dispose);
    }
  };

  registerExact("/state", "GET", (ctx) => {
    sendJson(ctx.res, 200, { ok: true, snapshot: service.getSnapshot() });
  });

  registerExact("/audit", "GET", (ctx) => {
    const url = new URL(ctx.req.url ?? "/", "http://127.0.0.1");
    const limit = Math.min(200, Math.max(1, Number(url.searchParams.get("limit")) || 50));
    const { entries, total } = service.getAuditLog(limit);
    sendJson(ctx.res, 200, { ok: true, entries, total });
  });

  registerExact("/stream", "GET", (ctx) => {
    if (service.isDisposed()) {
      sendJson(ctx.res, 503, { ok: false, code: "DISPOSED", error: "Service disposed" });
      return;
    }
    ctx.res.writeHead(200, {
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "no-cache, no-transform",
      Connection: "keep-alive",
      "X-Accel-Buffering": "no",
    });

    let closed = false;
    const sendEvent = (data: unknown) => {
      if (closed || ctx.res.writableEnded || ctx.res.destroyed) return;
      try {
        ctx.res.write(`data: ${JSON.stringify(data)}\n\n`);
      } catch {
        closeStream();
      }
    };

    const unsub = service.subscribe((ev) => sendEvent(ev));
    const hb = setInterval(() => {
      sendEvent({ type: "heartbeat", timestamp: Date.now() });
    }, 20_000);
    hb.unref?.();

    const closeStream = () => {
      if (closed) return;
      closed = true;
      activeStreams.delete(closeStream);
      clearInterval(hb);
      unsub();
      if (!ctx.res.writableEnded && !ctx.res.destroyed) {
        try {
          ctx.res.end();
        } catch {
          // ignore close race
        }
      }
    };

    activeStreams.add(closeStream);
    ctx.req.on("close", closeStream);
    ctx.res.on("close", closeStream);
    sendEvent({ type: "snapshot", snapshot: service.getSnapshot() });
  });

  registerExact("/controller/test", "POST", async (ctx) => {
    const controller = await service.refreshController();
    const snapshot = service.getSnapshot();
    sendJson(ctx.res, 200, {
      ok: controller.connected,
      controller,
      config: snapshot.config,
      error: controller.error,
    });
  });

  registerExact("/config", "POST", async (ctx) => {
    const body = await readJsonBody(ctx.req);
    const parsed = parseConfigPatch(body);
    await service.updateConfig(parsed);
    sendJson(ctx.res, 200, { ok: true, snapshot: service.getSnapshot() });
  });

  registerExact("/evaluate", "POST", async (ctx) => {
    const body = await readJsonBody(ctx.req);
    const parsed = parseRunEvaluateRequest(body);
    if (service.isRunning()) {
      throw new SentinelError("RUN_IN_PROGRESS", "An evaluation run is already in progress", 409);
    }
    void service.runEvaluate(parsed).catch(() => {
      // Errors are emitted on SSE stream and recorded in snapshot.lastError
    });
    sendJson(ctx.res, 202, { ok: true, snapshot: service.getSnapshot() });
  });

  registerExact("/cancel", "POST", (ctx) => {
    service.cancelRun();
    sendJson(ctx.res, 200, { ok: true, snapshot: service.getSnapshot() });
  });

  registerExact("/switch", "POST", async (ctx) => {
    const body = await readJsonBody(ctx.req);
    const parsed = parseSwitchNodeRequest(body);
    const decision = await service.switchNode(parsed);
    sendJson(ctx.res, 200, {
      ok: decision.action !== "ROLLED_BACK",
      decision,
      snapshot: service.getSnapshot(),
    });
  });

  registerExact("/pin", "POST", async (ctx) => {
    const body = await readJsonBody(ctx.req);
    const parsed = parsePinNodeRequest(body);
    const snapshot = await service.pinNode(parsed.node);
    sendJson(ctx.res, 200, { ok: true, snapshot });
  });

  registerExact("/health-check", "POST", async (ctx) => {
    const health = await service.runHealthCheck();
    sendJson(ctx.res, 200, { ok: true, health, snapshot: service.getSnapshot() });
  });

  let disposed = false;
  return () => {
    if (disposed) return;
    disposed = true;
    for (const closeStream of Array.from(activeStreams)) {
      closeStream();
    }
    activeStreams.clear();
    for (const dispose of disposers) {
      try {
        dispose();
      } catch {
        // ignore
      }
    }
    disposers.length = 0;
  };
}
