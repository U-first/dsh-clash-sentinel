/**
 * Floating alert toast stack rendered in DSH shell.overlay for automatic
 * Failover, Rollback, and node health degradation notifications.
 */

import React, { useEffect, useState } from "react";
import type { SentinelAlert } from "../shared/models.js";
import { subscribeSentinelAlerts } from "./api.js";
import { ensureSentinelStyles } from "./styles.js";

const TOAST_TTL_MS = 8_000;
const MAX_VISIBLE_TOASTS = 3;

export function SentinelToastStack(): React.ReactElement | null {
  const [items, setItems] = useState<SentinelAlert[]>([]);

  useEffect(() => {
    ensureSentinelStyles();
    const timers = new Map<string, ReturnType<typeof setTimeout>>();

    const unsub = subscribeSentinelAlerts((alert) => {
      setItems((prev) =>
        [alert, ...prev.filter((a) => a.id !== alert.id)].slice(0, MAX_VISIBLE_TOASTS),
      );
      const existing = timers.get(alert.id);
      if (existing) clearTimeout(existing);
      const t = setTimeout(() => {
        timers.delete(alert.id);
        setItems((prev) => prev.filter((a) => a.id !== alert.id));
      }, TOAST_TTL_MS);
      timers.set(alert.id, t);
    });

    return () => {
      unsub();
      for (const t of timers.values()) clearTimeout(t);
      timers.clear();
    };
  }, []);

  if (items.length === 0) return null;

  return (
    <div className="cs-toast-stack" role="status" aria-live="polite">
      {items.map((alert) => (
        <div key={alert.id} className={`cs-toast cs-toast-${alert.severity}`}>
          <div className="cs-header">
            <strong>{alert.title}</strong>
            <button
              type="button"
              className="cs-btn cs-btn-sm"
              onClick={() => setItems((prev) => prev.filter((a) => a.id !== alert.id))}
            >
              ×
            </button>
          </div>
          <div>{alert.message}</div>
          <div className="cs-helper">可在「设置 → Clash Sentinel」查看完整排行与审计日志</div>
        </div>
      ))}
    </div>
  );
}
