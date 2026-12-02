/**
 * Lightweight HTTP/HTTPS fetch over an HTTP CONNECT proxy (Clash mixed-port).
 * Zero runtime dependencies; measures TTFB and enforces wall-clock deadlines,
 * AbortSignal cancellation, TLS error containment, and strict response byte caps.
 */

import http from "node:http";
import https from "node:https";
import tls from "node:tls";
import type { Socket } from "node:net";
import { DEFAULT_MIXED_PORT } from "../shared/presets.js";

export interface ProxyFetchOptions {
  proxyUrl: string;
  method?: "GET" | "HEAD";
  headers?: Record<string, string>;
  timeoutMs?: number;
  maxBytes?: number;
  signal?: AbortSignal;
}

export interface ProxyFetchResponse {
  statusCode: number;
  headers: Record<string, string | string[] | undefined>;
  body: string;
  ttfbMs: number;
  totalMs: number;
}

const DEFAULT_UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

function openConnectTunnel(
  proxy: URL,
  targetHost: string,
  targetPort: number,
  timeoutMs: number,
  signal?: AbortSignal,
): Promise<Socket> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new Error("Aborted"));
      return;
    }
    const authority = `${targetHost}:${targetPort}`;
    const req = http.request({
      host: proxy.hostname,
      port: Number(proxy.port) || DEFAULT_MIXED_PORT,
      method: "CONNECT",
      path: authority,
      headers: { Host: authority },
      timeout: timeoutMs,
    });

    let settled = false;
    const finish = (fn: () => void) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      signal?.removeEventListener("abort", onAbort);
      fn();
    };

    const onAbort = () => {
      req.destroy(new Error("Aborted"));
    };
    signal?.addEventListener("abort", onAbort, { once: true });

    const timer = setTimeout(() => {
      req.destroy(new Error(`Proxy CONNECT deadline exceeded (${timeoutMs}ms)`));
    }, timeoutMs);
    timer.unref?.();

    req.on("connect", (res, socket) => {
      finish(() => {
        if (res.statusCode !== 200) {
          socket.destroy();
          reject(new Error(`Proxy CONNECT rejected with HTTP ${res.statusCode ?? 0}`));
          return;
        }
        resolve(socket);
      });
    });
    req.on("timeout", () => {
      req.destroy(new Error(`Proxy CONNECT timeout after ${timeoutMs}ms`));
    });
    req.on("error", (err) => finish(() => reject(err)));
    req.end();
  });
}

export async function proxyFetch(
  targetUrl: string,
  opts: ProxyFetchOptions,
): Promise<ProxyFetchResponse> {
  const target = new URL(targetUrl);
  const proxy = new URL(opts.proxyUrl);
  const timeoutMs = Math.max(500, opts.timeoutMs ?? 8000);
  const maxBytes = opts.maxBytes ?? 131_072;
  const method = opts.method ?? "GET";
  const startedAt = Date.now();

  const headers: Record<string, string> = {
    "User-Agent": DEFAULT_UA,
    Accept: "*/*",
    "Accept-Encoding": "identity",
    Connection: "close",
    ...opts.headers,
  };

  const isHttps = target.protocol === "https:";
  let tunnelSocket: Socket | null = null;
  if (isHttps) {
    const port = Number(target.port) || 443;
    tunnelSocket = await openConnectTunnel(proxy, target.hostname, port, timeoutMs, opts.signal);
  }

  return new Promise<ProxyFetchResponse>((resolve, reject) => {
    if (opts.signal?.aborted) {
      tunnelSocket?.destroy();
      reject(new Error("Aborted"));
      return;
    }

    const remainMs = Math.max(300, timeoutMs - (Date.now() - startedAt));
    let settled = false;
    let tlsSocket: tls.TLSSocket | null = null;
    let req: http.ClientRequest | null = null;

    const cleanupSockets = () => {
      if (tlsSocket && !tlsSocket.destroyed) tlsSocket.destroy();
      if (tunnelSocket && !tunnelSocket.destroyed) tunnelSocket.destroy();
    };

    const finish = (fn: () => void) => {
      if (settled) return;
      settled = true;
      clearTimeout(deadlineTimer);
      opts.signal?.removeEventListener("abort", onAbort);
      cleanupSockets();
      fn();
    };

    const handleRes = (res: http.IncomingMessage) => {
      const ttfbMs = Math.max(1, Date.now() - startedAt);
      const chunks: Buffer[] = [];
      let totalBytes = 0;

      const done = () => {
        finish(() =>
          resolve({
            statusCode: res.statusCode ?? 0,
            headers: res.headers,
            body: Buffer.concat(chunks).toString("utf8"),
            ttfbMs,
            totalMs: Math.max(1, Date.now() - startedAt),
          }),
        );
      };

      res.on("data", (chunk: Buffer) => {
        if (settled) return;
        const remain = maxBytes - totalBytes;
        if (remain > 0) {
          const slice = chunk.length > remain ? chunk.subarray(0, remain) : chunk;
          chunks.push(slice);
          totalBytes += slice.length;
        }
        if (totalBytes >= maxBytes) {
          done();
          res.destroy();
          req?.destroy();
        }
      });
      res.on("end", done);
      res.on("error", (err) => finish(() => reject(err)));
    };

    if (isHttps && tunnelSocket) {
      tlsSocket = tls.connect({
        socket: tunnelSocket,
        servername: target.hostname,
        rejectUnauthorized: true,
      });
      tlsSocket.on("error", (err) => finish(() => reject(err)));
      req = https.request(
        {
          hostname: target.hostname,
          port: Number(target.port) || 443,
          path: `${target.pathname}${target.search}`,
          method,
          headers,
          maxHeaderSize: 65_536,
          createConnection: () => tlsSocket!,
          timeout: remainMs,
        },
        handleRes,
      );
    } else {
      req = http.request(
        {
          host: proxy.hostname,
          port: Number(proxy.port) || DEFAULT_MIXED_PORT,
          path: target.toString(),
          method,
          headers: { ...headers, Host: target.host },
          maxHeaderSize: 65_536,
          timeout: remainMs,
        },
        handleRes,
      );
    }

    const onAbort = () => {
      req?.destroy(new Error("Aborted"));
      finish(() => reject(new Error("Aborted")));
    };
    opts.signal?.addEventListener("abort", onAbort, { once: true });

    const deadlineTimer = setTimeout(() => {
      req?.destroy(new Error(`Request deadline exceeded (${timeoutMs}ms)`));
      finish(() => reject(new Error(`Request deadline exceeded (${timeoutMs}ms)`)));
    }, remainMs);
    deadlineTimer.unref?.();

    req.on("timeout", () => {
      req?.destroy(new Error(`Request timeout after ${timeoutMs}ms`));
    });
    req.on("error", (err) => finish(() => reject(err)));
    req.end();
  });
}
