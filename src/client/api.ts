/**
 * Browser API client and ref-counted singleton SSE store for dsh-clash-sentinel.
 * Guarantees at most ONE EventSource connection across all mounted UI surfaces
 * (Sidebar, Settings, Toast overlay) and zero-leak teardown on unmount or plugin dispose.
 */

import { useCallback, useEffect, useState } from "react";
import { API_PREFIX } from "../shared/presets.js";
import type { SentinelAlert, SentinelSnapshot } from "../shared/models.js";
import type {
  ActionApiResponse,
  AuditLogsApiResponse,
  ControllerTestApiResponse,
  RunEvaluateRequest,
  SentinelConfigPatch,
  SentinelStreamEvent,
  StateApiResponse,
  SwitchNodeRequest,
} from "../shared/contracts.js";

async function postJson<T>(suffix: string, body: unknown = {}): Promise<T> {
  const res = await fetch(`${API_PREFIX}${suffix}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    credentials: "same-origin",
    body: JSON.stringify(body),
  });
  const data = (await res.json()) as T & { error?: string };
  if (!res.ok) {
    throw new Error(data.error || `Request failed with HTTP ${res.status}`);
  }
  return data;
}

export async function fetchSnapshot(): Promise<SentinelSnapshot> {
  const res = await fetch(`${API_PREFIX}/state`, { credentials: "same-origin" });
  const data = (await res.json()) as StateApiResponse;
  if (!res.ok || !data.ok) {
    throw new Error(data.error || `Failed to load state (${res.status})`);
  }
  return data.snapshot;
}

export async function fetchAuditLogs(
  limit = 50,
  signal?: AbortSignal,
): Promise<AuditLogsApiResponse> {
  const res = await fetch(`${API_PREFIX}/audit?limit=${limit}`, {
    credentials: "same-origin",
    signal,
  });
  const data = (await res.json()) as AuditLogsApiResponse & { error?: string };
  if (!res.ok || !data.ok) {
    throw new Error(data.error || `Failed to load audit logs (${res.status})`);
  }
  return data;
}

export const sentinelApi = {
  testController: () => postJson<ControllerTestApiResponse>("/controller/test"),
  updateConfig: (patch: SentinelConfigPatch) => postJson<ActionApiResponse>("/config", patch),
  runEvaluate: (req: RunEvaluateRequest = {}) => postJson<ActionApiResponse>("/evaluate", req),
  cancelRun: () => postJson<ActionApiResponse>("/cancel"),
  switchNode: (req: SwitchNodeRequest) => postJson<ActionApiResponse>("/switch", req),
  pinNode: (node: string | null) => postJson<ActionApiResponse>("/pin", { node }),
  runHealthCheck: () => postJson<ActionApiResponse>("/health-check"),
  fetchAuditLogs,
};

interface StoreState {
  snapshot: SentinelSnapshot | null;
  error: string | null;
}

type StateListener = (state: StoreState) => void;
type AlertListener = (alert: SentinelAlert) => void;

const stateListeners = new Set<StateListener>();
const alertListeners = new Set<AlertListener>();
let storeState: StoreState = { snapshot: null, error: null };
let sharedEventSource: EventSource | null = null;
let inFlightReload: Promise<void> | null = null;

function notifyState(): void {
  for (const fn of stateListeners) {
    try {
      fn(storeState);
    } catch {
      // isolate subscriber errors
    }
  }
}

function broadcastAlert(alert: SentinelAlert): void {
  for (const fn of alertListeners) {
    try {
      fn(alert);
    } catch {
      // isolate listener errors
    }
  }
}

function updateStore(patch: Partial<StoreState>): void {
  storeState = { ...storeState, ...patch };
  notifyState();
}

function handleStreamFrame(raw: string): void {
  try {
    const msg = JSON.parse(raw) as SentinelStreamEvent;
    if (msg.type === "snapshot") {
      updateStore({ snapshot: msg.snapshot, error: null });
    } else if (msg.type === "progress" && storeState.snapshot) {
      updateStore({
        snapshot: {
          ...storeState.snapshot,
          phase: msg.progress.phase,
          progress: msg.progress,
        },
      });
    } else if (msg.type === "health" && storeState.snapshot) {
      updateStore({
        snapshot: {
          ...storeState.snapshot,
          health: msg.health,
        },
      });
    } else if (msg.type === "alert") {
      broadcastAlert(msg.alert);
      if (storeState.snapshot) {
        const recentAlerts = [
          msg.alert,
          ...storeState.snapshot.recentAlerts.filter((a) => a.id !== msg.alert.id),
        ].slice(0, 20);
        updateStore({
          snapshot: { ...storeState.snapshot, recentAlerts },
        });
      }
    } else if (msg.type === "error") {
      updateStore({ error: msg.message });
    }
  } catch {
    // ignore malformed stream frame
  }
}

function ensureStreamConnected(): void {
  if (sharedEventSource || typeof EventSource === "undefined") return;
  const es = new EventSource(`${API_PREFIX}/stream`, { withCredentials: true });
  es.onmessage = (evt) => {
    handleStreamFrame(evt.data);
  };
  sharedEventSource = es;
}

function maybeCloseStream(): void {
  if (stateListeners.size === 0 && alertListeners.size === 0 && sharedEventSource) {
    sharedEventSource.close();
    sharedEventSource = null;
  }
}

function reloadSharedSnapshot(): Promise<void> {
  if (inFlightReload) return inFlightReload;
  inFlightReload = fetchSnapshot()
    .then((next) => {
      updateStore({ snapshot: next, error: null });
    })
    .catch((err) => {
      updateStore({ error: err instanceof Error ? err.message : String(err) });
    })
    .finally(() => {
      inFlightReload = null;
    });
  return inFlightReload;
}

export function subscribeSentinelAlerts(listener: AlertListener): () => void {
  alertListeners.add(listener);
  ensureStreamConnected();
  return () => {
    alertListeners.delete(listener);
    maybeCloseStream();
  };
}

export function disposeSentinelClientStore(): void {
  if (sharedEventSource) {
    sharedEventSource.close();
    sharedEventSource = null;
  }
  stateListeners.clear();
  alertListeners.clear();
  inFlightReload = null;
  storeState = { snapshot: null, error: null };
}

export function getSentinelClientStoreDebugState(): {
  hasStream: boolean;
  stateListeners: number;
  alertListeners: number;
} {
  return {
    hasStream: sharedEventSource !== null,
    stateListeners: stateListeners.size,
    alertListeners: alertListeners.size,
  };
}

export function useSentinelSnapshot() {
  const [state, setState] = useState<StoreState>(() => storeState);
  const [busy, setBusy] = useState(false);

  const reload = useCallback(() => reloadSharedSnapshot(), []);

  useEffect(() => {
    stateListeners.add(setState);
    setState(storeState);
    ensureStreamConnected();
    if (!storeState.snapshot) {
      void reloadSharedSnapshot();
    }
    return () => {
      stateListeners.delete(setState);
      maybeCloseStream();
    };
  }, []);

  const runAction = useCallback(async <T,>(fn: () => Promise<T>): Promise<T | null> => {
    setBusy(true);
    updateStore({ error: null });
    try {
      return await fn();
    } catch (err) {
      updateStore({ error: err instanceof Error ? err.message : String(err) });
      return null;
    } finally {
      setBusy(false);
    }
  }, []);

  return {
    snapshot: state.snapshot,
    error: state.error,
    busy,
    reload,
    runAction,
  };
}
