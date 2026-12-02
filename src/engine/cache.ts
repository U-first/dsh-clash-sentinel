/**
 * Bounded LRU + Singleflight caches for exit-IP risk profiles,
 * bounded node EMA history, and switch audit logs.
 */

import type { NodeHistoryRecord, RiskProfile, SwitchDecision } from "../shared/models.js";

export interface PersistedEngineState {
  history: Record<string, NodeHistoryRecord>;
  auditLog: SwitchDecision[];
  lastSwitchAt: number | null;
}

export const MAX_AUDIT_ENTRIES = 200;
export const MAX_EXIT_IP_CACHE_ENTRIES = 512;
export const MAX_HISTORY_ENTRIES = 500;

export class ExitIpRiskCache {
  private readonly entries = new Map<string, { profile: RiskProfile; expiresAt: number }>();
  private readonly inFlight = new Map<string, Promise<RiskProfile>>();
  private readonly maxEntries: number;

  constructor(maxEntries = MAX_EXIT_IP_CACHE_ENTRIES) {
    this.maxEntries = Math.max(16, maxEntries);
  }

  get(exitIp: string, now = Date.now()): RiskProfile | null {
    if (!exitIp) return null;
    const entry = this.entries.get(exitIp);
    if (!entry) return null;
    if (entry.expiresAt <= now) {
      this.entries.delete(exitIp);
      return null;
    }
    // Refresh LRU recency by moving to Map tail
    this.entries.delete(exitIp);
    this.entries.set(exitIp, entry);
    return { ...entry.profile, fromCache: true };
  }

  set(profile: RiskProfile, ttlSec: number, now = Date.now()): void {
    if (!profile.exitIp) return;
    const ttlMs = Math.max(60, ttlSec) * 1000;
    this.entries.delete(profile.exitIp);
    this.entries.set(profile.exitIp, {
      profile: { ...profile, cachedAt: now, fromCache: false },
      expiresAt: now + ttlMs,
    });
    if (this.entries.size > this.maxEntries) {
      this.evict(now);
    }
  }

  /**
   * Singleflight cache lookup: coalesces concurrent lookups for the same exitIp.
   */
  async getOrCompute(
    exitIp: string,
    ttlSec: number,
    loader: () => Promise<RiskProfile>,
    bypassCache = false,
  ): Promise<{ profile: RiskProfile; fromCache: boolean }> {
    if (!bypassCache && exitIp) {
      const cached = this.get(exitIp);
      if (cached) {
        return { profile: cached, fromCache: true };
      }
      const pending = this.inFlight.get(exitIp);
      if (pending) {
        const resolved = await pending;
        return { profile: { ...resolved, fromCache: true }, fromCache: true };
      }
    }

    const promise = loader().then((profile) => {
      if (profile.exitIp) {
        this.set(profile, ttlSec);
      }
      return profile;
    });

    if (exitIp) {
      this.inFlight.set(exitIp, promise);
    }
    try {
      const profile = await promise;
      return { profile, fromCache: false };
    } finally {
      if (exitIp && this.inFlight.get(exitIp) === promise) {
        this.inFlight.delete(exitIp);
      }
    }
  }

  private evict(now: number): void {
    for (const [ip, entry] of this.entries) {
      if (entry.expiresAt <= now) {
        this.entries.delete(ip);
      }
    }
    while (this.entries.size > this.maxEntries) {
      const oldestKey = this.entries.keys().next().value;
      if (oldestKey === undefined) break;
      this.entries.delete(oldestKey);
    }
  }

  clear(): void {
    this.entries.clear();
    this.inFlight.clear();
  }

  size(now = Date.now()): number {
    for (const [ip, entry] of this.entries) {
      if (entry.expiresAt <= now) this.entries.delete(ip);
    }
    return this.entries.size;
  }
}

export class EngineStateStore {
  private readonly history = new Map<string, NodeHistoryRecord>();
  private auditLog: SwitchDecision[] = [];
  private lastSwitchAt: number | null = null;
  private readonly maxHistoryEntries: number;

  constructor(maxHistoryEntries = MAX_HISTORY_ENTRIES) {
    this.maxHistoryEntries = Math.max(32, maxHistoryEntries);
  }

  hydrate(state?: Partial<PersistedEngineState> | null): void {
    this.history.clear();
    if (state?.history) {
      const records = Object.values(state.history).sort((a, b) => a.lastSeenAt - b.lastSeenAt);
      const bounded = records.slice(-this.maxHistoryEntries);
      for (const rec of bounded) {
        if (rec?.name) this.history.set(rec.name, rec);
      }
    }
    this.auditLog = Array.isArray(state?.auditLog)
      ? state.auditLog.slice(-MAX_AUDIT_ENTRIES)
      : [];
    this.lastSwitchAt = typeof state?.lastSwitchAt === "number" ? state.lastSwitchAt : null;
  }

  serialize(): PersistedEngineState {
    const history: Record<string, NodeHistoryRecord> = {};
    for (const [name, rec] of this.history) {
      history[name] = rec;
    }
    return {
      history,
      auditLog: [...this.auditLog],
      lastSwitchAt: this.lastSwitchAt,
    };
  }

  getHistory(name: string): NodeHistoryRecord | undefined {
    return this.history.get(name);
  }

  setHistory(record: NodeHistoryRecord): void {
    this.history.delete(record.name);
    this.history.set(record.name, record);
    while (this.history.size > this.maxHistoryEntries) {
      const oldestKey = this.history.keys().next().value;
      if (oldestKey === undefined) break;
      this.history.delete(oldestKey);
    }
  }

  getHistoryCount(): number {
    return this.history.size;
  }

  recordDecision(decision: SwitchDecision): void {
    this.auditLog.push(decision);
    if (this.auditLog.length > MAX_AUDIT_ENTRIES) {
      this.auditLog.splice(0, this.auditLog.length - MAX_AUDIT_ENTRIES);
    }
    if (decision.action === "SWITCHED") {
      this.lastSwitchAt = decision.timestamp;
    }
  }

  getAuditLog(limit = 50): SwitchDecision[] {
    return this.auditLog.slice(-Math.max(1, limit)).reverse();
  }

  getAuditCount(): number {
    return this.auditLog.length;
  }

  getLastSwitchAt(): number | null {
    return this.lastSwitchAt;
  }
}
