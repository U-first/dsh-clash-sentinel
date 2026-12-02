/**
 * Embedded Node Ranking & Audit Log card rendered directly inside DSH Settings.
 * Replaces the separate floating slide-over drawer so there is zero overlay conflict.
 */

import React, { useCallback, useEffect, useRef, useState } from "react";
import type {
  NodeEvaluation,
  RunSummary,
  SentinelSnapshot,
  SwitchDecision,
} from "../shared/models.js";
import { sentinelApi } from "./api.js";

export interface SentinelNodesCardProps {
  snapshot: SentinelSnapshot | null;
  busy: boolean;
  runAction: <T>(fn: () => Promise<T>) => Promise<T | null>;
  onNotice?: (text: string) => void;
}

type NodeFilterMode = "all" | "deep" | "eligible";

function formatRiskBadge(ev: NodeEvaluation): string {
  if (!ev.risk) return "未深探";
  const parts: string[] = [];
  if (ev.risk.ippureScore !== null) parts.push(`风险 ${ev.risk.ippureScore}%`);
  if (ev.risk.ipType !== "unknown") {
    parts.push(
      ev.risk.ipType === "residential" ? "住宅" : ev.risk.ipType === "isp" ? "ISP" : "机房",
    );
  }
  if (ev.risk.ipSource !== "unknown") {
    parts.push(ev.risk.ipSource === "native" ? "原生" : "广播");
  }
  return parts.length > 0 ? parts.join(" · ") : ev.risk.exitIp || "已降级";
}

function formatAiBadge(ev: NodeEvaluation): { text: string; tone: "" | "cs-pill-ok" | "cs-pill-warn" | "cs-pill-err" } {
  if (!ev.ai) return { text: "-", tone: "" };
  const entries = Object.entries(ev.ai.targets);
  if (entries.length === 0) return { text: "-", tone: "" };
  const ok = entries.filter(([, r]) => r.reachable && !r.cfChallenged && !r.regionBlocked).length;
  const tone = ok === entries.length ? "cs-pill-ok" : ok > 0 ? "cs-pill-warn" : "cs-pill-err";
  return { text: `${ok}/${entries.length} 直通`, tone };
}

function resolveProbeCoverage(ev: NodeEvaluation): {
  riskProbed: boolean;
  aiProbed: boolean;
  badgeText: string | null;
  badgeClass: string;
} {
  const riskProbed = ev.riskProbed ?? Boolean(ev.risk && (ev.risk.exitIp || ev.risk.ippureScore !== null));
  const aiProbed =
    ev.aiProbed ??
    Boolean(
      ev.ai &&
        Object.values(ev.ai.targets).some(
          (t) => !t.error && t.statusCode !== null && t.statusCode < 500,
        ),
    );
  if (!riskProbed && !aiProbed) {
    return {
      riskProbed,
      aiProbed,
      badgeText: ev.deepProbed === false || (!ev.risk && !ev.ai) ? "仅初筛" : null,
      badgeClass: "cs-badge",
    };
  }
  if (riskProbed && !aiProbed) {
    return { riskProbed, aiProbed, badgeText: "AI 未测", badgeClass: "cs-badge cs-pill-warn" };
  }
  if (!riskProbed && aiProbed) {
    return { riskProbed, aiProbed, badgeText: "风控未测", badgeClass: "cs-badge cs-pill-warn" };
  }
  return { riskProbed, aiProbed, badgeText: null, badgeClass: "cs-badge" };
}

function NodeDetailPanel({ ev }: { ev: NodeEvaluation }): React.ReactElement {
  const coverage = resolveProbeCoverage(ev);
  return (
    <div className="cs-detail-box">
      <div>
        <strong>分项得分：</strong>
        网络 {ev.score.subScores.net} · 纯净度 {ev.score.subScores.purity} · AI{" "}
        {ev.score.subScores.ai}（即时 {ev.score.instant} / 历史 EMA {ev.score.emaHistory}）
      </div>
      <div>
        <strong>延迟指标：</strong>
        P50 {ev.latency.p50}ms · P95 {ev.latency.p95}ms · 抖动 {ev.latency.jitter}ms · 丢包{" "}
        {Math.round(ev.latency.lossRate * 100)}%
      </div>
      {coverage.badgeText && (
        <div>
          <strong>探测范围：</strong>
          {coverage.badgeText === "仅初筛"
            ? "仅初筛 · 未深测（纯净度与 AI 含保守扣分，仅反映初筛延迟）"
            : coverage.badgeText === "AI 未测"
              ? "已完成 IP 风控探测，但 AI 目标探测失败或未测"
              : "已完成 AI 目标探测，但 IP 风控源降级未获结果（纯净度按未验证保守基准扣分，延迟与 AI 得分仍生效）"}
        </div>
      )}
      {ev.risk && (
        <div>
          <strong>出口与风控：</strong>
          {ev.risk.exitIp || "-"} {ev.risk.asn ? `(${ev.risk.asn} ${ev.risk.asOrg})` : ""} · 定位{" "}
          {ev.risk.geoConsensus.primaryCountry}
          {ev.risk.geoConsensus.consistent === true
            ? "（一致）"
            : ev.risk.geoConsensus.consistent === false
              ? "（存在分歧）"
              : "（未校验）"}{" "}
          · Bot {ev.risk.botRatio !== null ? `${Math.round(ev.risk.botRatio)}%` : "-"} · 置信度{" "}
          {Math.round(ev.risk.confidence * 100)}%
          {ev.risk.fromCache ? " · 命中缓存" : ""}
        </div>
      )}
      {ev.ai && (
        <div className="cs-row">
          <strong>AI 站点明细：</strong>
          {Object.entries(ev.ai.targets).map(([id, r]) => {
            const cls = !r.reachable
              ? "cs-pill-err"
              : r.regionBlocked || r.cfChallenged
                ? "cs-pill-warn"
                : "cs-pill-ok";
            return (
              <span key={id} className={`cs-badge ${cls}`}>
                {id}:{" "}
                {!r.reachable
                  ? "不可达"
                  : r.regionBlocked
                    ? "地区受限"
                    : r.cfChallenged
                      ? "验证盾"
                      : `${r.ttfbMs ?? "-"}ms`}
              </span>
            );
          })}
        </div>
      )}
      {ev.score.highlights.length > 0 && (
        <div>
          <strong>加分项：</strong>
          {ev.score.highlights.join("；")}
        </div>
      )}
      {ev.score.penalties.length > 0 && (
        <div>
          <strong>扣分项：</strong>
          {ev.score.penalties.map((p) => `${p.label} (${p.delta})`).join("；")}
        </div>
      )}
      {ev.score.hardGateReasons.length > 0 && (
        <div>
          <strong>硬门槛拦截：</strong>
          {ev.score.hardGateReasons.join("；")}
        </div>
      )}
    </div>
  );
}

function RunSummaryBar({ summary }: { summary: RunSummary }): React.ReactElement {
  const stageText = Object.entries(summary.stageDurationsMs)
    .map(([phase, ms]) => `${phase}:${ms}ms`)
    .join(" · ");
  return (
    <div className="cs-summary-grid" title={stageText}>
      <div className="cs-summary-item">
        <span>总耗时</span>
        <strong>{(summary.durationMs / 1000).toFixed(1)}s</strong>
      </div>
      <div className="cs-summary-item">
        <span>漏斗筛选</span>
        <strong>
          {summary.totalNodes} → {summary.screenedCount} → {summary.deepProbedCount}
        </strong>
      </div>
      <div className="cs-summary-item">
        <span>出口 IP / 缓存命中</span>
        <strong>
          {summary.uniqueExitIps} / {summary.exitIpCacheHits}
        </strong>
      </div>
      <div className="cs-summary-item">
        <span>隔离与降级</span>
        <strong>
          {summary.isolationModeUsed}
          {summary.degradedProviders.includes("ISOLATION_CHECK_SKIPPED")
            ? summary.isolationDegraded
              ? " · 自检失败降级"
              : " · 自检已跳过"
            : summary.isolationDegraded
              ? " · 隔离未生效"
              : ""}
          {summary.degradedProviders.length > 0
            ? ` (降级:${summary.degradedProviders.length})`
            : ""}
        </strong>
      </div>
    </div>
  );
}

export function SentinelNodesCard(props: SentinelNodesCardProps): React.ReactElement {
  const { snapshot, busy, runAction, onNotice } = props;
  const [activeTab, setActiveTab] = useState<"nodes" | "audit">("nodes");
  const [filterMode, setFilterMode] = useState<NodeFilterMode>("all");
  const [searchText, setSearchText] = useState("");
  const [expandedNode, setExpandedNode] = useState<string | null>(null);
  const [auditEntries, setAuditEntries] = useState<SwitchDecision[]>([]);
  const [auditLoading, setAuditLoading] = useState(false);

  const evaluations = snapshot?.evaluations ?? [];
  const deepCount = evaluations.filter((e) => e.deepProbed ?? Boolean(e.risk || e.ai)).length;
  const eligibleCount = evaluations.filter((e) => e.score.eligible).length;

  const auditAbortRef = useRef<AbortController | null>(null);

  const loadAudit = useCallback(() => {
    auditAbortRef.current?.abort();
    const controller = new AbortController();
    auditAbortRef.current = controller;
    setAuditLoading(true);
    void sentinelApi
      .fetchAuditLogs(50, controller.signal)
      .then((res) => {
        if (!controller.signal.aborted) setAuditEntries(res.entries);
      })
      .catch((err) => {
        if (controller.signal.aborted || (err instanceof Error && err.name === "AbortError")) {
          return;
        }
        // top banner handles connection errors
      })
      .finally(() => {
        if (auditAbortRef.current === controller) {
          auditAbortRef.current = null;
          setAuditLoading(false);
        }
      });
  }, []);

  useEffect(() => {
    if (activeTab !== "audit") {
      auditAbortRef.current?.abort();
      auditAbortRef.current = null;
      return;
    }
    loadAudit();
    return () => {
      auditAbortRef.current?.abort();
      auditAbortRef.current = null;
    };
  }, [activeTab, snapshot?.auditLogCount, loadAudit]);

  const query = searchText.trim().toLowerCase();
  const visibleNodes = evaluations.filter((ev) => {
    if (filterMode === "deep" && !(ev.deepProbed ?? Boolean(ev.risk || ev.ai))) return false;
    if (filterMode === "eligible" && !ev.score.eligible) return false;
    if (!query) return true;
    const haystack = [
      ev.name,
      ev.risk?.exitIp ?? "",
      ev.risk?.asOrg ?? "",
      ev.risk?.geoConsensus.primaryCountry ?? "",
    ]
      .join(" ")
      .toLowerCase();
    return haystack.includes(query);
  });

  const activeGroup = snapshot?.controller.activeGroup ?? undefined;

  return (
    <section className="cs-card">
      <div className="cs-card-title">
        <span>节点排行与审计</span>
        <div className="cs-tabs-inline">
          <button
            type="button"
            className={`cs-tab ${activeTab === "nodes" ? "cs-tab-active" : ""}`}
            onClick={() => setActiveTab("nodes")}
          >
            节点排行 ({evaluations.length})
          </button>
          <button
            type="button"
            className={`cs-tab ${activeTab === "audit" ? "cs-tab-active" : ""}`}
            onClick={() => setActiveTab("audit")}
          >
            审计日志 ({snapshot?.auditLogCount ?? 0})
          </button>
        </div>
      </div>

      {snapshot?.lastDecision && (
        <div className="cs-banner">
          <strong>最近决策：</strong>
          <span className="cs-badge">{snapshot.lastDecision.action}</span>{" "}
          {snapshot.lastDecision.fromNode || "-"} → {snapshot.lastDecision.toNode}（
          {snapshot.lastDecision.reason}）
        </div>
      )}

      {snapshot?.lastSummary && <RunSummaryBar summary={snapshot.lastSummary} />}

      {activeTab === "nodes" ? (
        <>
          {evaluations.length > 0 && (
            <div className="cs-filter-bar">
              <div className="cs-row">
                <button
                  type="button"
                  className="cs-chip"
                  data-selected={filterMode === "all" ? "true" : "false"}
                  onClick={() => setFilterMode("all")}
                >
                  全部 ({evaluations.length})
                </button>
                <button
                  type="button"
                  className="cs-chip"
                  data-selected={filterMode === "deep" ? "true" : "false"}
                  onClick={() => setFilterMode("deep")}
                >
                  仅深度探测 ({deepCount})
                </button>
                <button
                  type="button"
                  className="cs-chip"
                  data-selected={filterMode === "eligible" ? "true" : "false"}
                  onClick={() => setFilterMode("eligible")}
                >
                  仅达标 ({eligibleCount})
                </button>
              </div>
              <input
                type="search"
                className="cs-input cs-search-input"
                placeholder="筛选节点名 / IP / 国家..."
                value={searchText}
                onChange={(e) => setSearchText(e.target.value)}
              />
            </div>
          )}

          {evaluations.length === 0 ? (
            <div className="cs-empty-box">
              暂无测速结果。点击上方<strong>「立即测速优选」</strong>后，各节点速度、IP
              纯净度与 AI 防降智排行将直接展示在这里。
            </div>
          ) : (
            <div className="cs-table-wrap cs-table-wrap-inline">
              <table className="cs-table">
                <thead>
                  <tr>
                    <th>#</th>
                    <th>节点</th>
                    <th>总分</th>
                    <th>P95</th>
                    <th>IP 风控</th>
                    <th>AI 连通</th>
                    <th>操作</th>
                  </tr>
                </thead>
                <tbody>
                  {visibleNodes.map((ev) => {
                    const isExpanded = expandedNode === ev.name;
                    const aiBadge = formatAiBadge(ev);
                    const coverage = resolveProbeCoverage(ev);
                    return (
                      <React.Fragment key={ev.name}>
                        <tr>
                          <td>{ev.rank ?? "-"}</td>
                          <td>
                            <div className="cs-node-name">{ev.name}</div>
                            <div className="cs-node-tags">
                              {ev.isCurrent && <span className="cs-badge cs-pill-ok">当前</span>}
                              {ev.isPinned && <span className="cs-badge cs-pill-warn">固定</span>}
                              {coverage.badgeText && (
                                <span className={coverage.badgeClass}>{coverage.badgeText}</span>
                              )}
                              {!ev.score.eligible && (
                                <span className="cs-badge cs-pill-err">不达标</span>
                              )}
                            </div>
                          </td>
                          <td>
                            <strong>{ev.score.total}</strong>
                          </td>
                          <td>{ev.latency.p95 > 0 ? `${ev.latency.p95}ms` : "-"}</td>
                          <td>{formatRiskBadge(ev)}</td>
                          <td>
                            {aiBadge.tone ? (
                              <span className={`cs-badge ${aiBadge.tone}`}>{aiBadge.text}</span>
                            ) : (
                              aiBadge.text
                            )}
                          </td>
                          <td>
                            <div className="cs-table-actions">
                              <button
                                type="button"
                                className="cs-btn cs-btn-sm"
                                onClick={() => setExpandedNode(isExpanded ? null : ev.name)}
                              >
                                {isExpanded ? "收起" : "详情"}
                              </button>
                              <button
                                type="button"
                                className="cs-btn cs-btn-sm"
                                disabled={busy || ev.isCurrent}
                                onClick={() =>
                                  void runAction(async () => {
                                    const res = await sentinelApi.switchNode({
                                      node: ev.name,
                                      ...(activeGroup ? { group: activeGroup } : {}),
                                      verify: true,
                                    });
                                    if (res) onNotice?.(`已切换至节点：${ev.name}`);
                                    return res;
                                  })
                                }
                              >
                                切换
                              </button>
                              <button
                                type="button"
                                className="cs-btn cs-btn-sm"
                                disabled={busy}
                                onClick={() =>
                                  void runAction(async () => {
                                    const nextPin = ev.isPinned ? null : ev.name;
                                    const res = await sentinelApi.pinNode(nextPin);
                                    if (res) {
                                      onNotice?.(
                                        nextPin
                                          ? `已固定节点：${nextPin}`
                                          : `已解除节点固定：${ev.name}`,
                                      );
                                    }
                                    return res;
                                  })
                                }
                              >
                                {ev.isPinned ? "解固" : "固定"}
                              </button>
                            </div>
                          </td>
                        </tr>
                        {isExpanded && (
                          <tr>
                            <td colSpan={7} style={{ padding: 0 }}>
                              <NodeDetailPanel ev={ev} />
                            </td>
                          </tr>
                        )}
                      </React.Fragment>
                    );
                  })}
                  {visibleNodes.length === 0 && (
                    <tr>
                      <td colSpan={7} style={{ textAlign: "center", opacity: 0.7, padding: 20 }}>
                        当前筛选条件下无匹配节点
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
          )}
        </>
      ) : (
        <>
          <div className="cs-row" style={{ justifyContent: "space-between" }}>
            <span className="cs-helper">记录最近 50 条节点切换、自动故障转移与回滚决策。</span>
            <button
              type="button"
              className="cs-btn cs-btn-sm"
              disabled={auditLoading}
              onClick={loadAudit}
            >
              {auditLoading ? "刷新中..." : "刷新日志"}
            </button>
          </div>
          <div className="cs-table-wrap cs-table-wrap-inline">
            <table className="cs-table">
              <thead>
                <tr>
                  <th>时间</th>
                  <th>动作</th>
                  <th>策略组</th>
                  <th>节点变更</th>
                  <th>分差</th>
                  <th>原因</th>
                </tr>
              </thead>
              <tbody>
                {auditEntries.map((entry, idx) => (
                  <tr key={`${entry.timestamp}-${idx}`}>
                    <td>{new Date(entry.timestamp).toLocaleTimeString()}</td>
                    <td>
                      <span className="cs-badge">{entry.action}</span>
                    </td>
                    <td>{entry.group}</td>
                    <td>
                      {entry.fromNode || "-"} → {entry.toNode}
                    </td>
                    <td>{entry.scoreDelta >= 0 ? `+${entry.scoreDelta}` : entry.scoreDelta}</td>
                    <td>{entry.reason}</td>
                  </tr>
                ))}
                {!auditLoading && auditEntries.length === 0 && (
                  <tr>
                    <td colSpan={6} style={{ textAlign: "center", opacity: 0.7, padding: 20 }}>
                      暂无切换与决策审计记录
                    </td>
                  </tr>
                )}
                {auditLoading && (
                  <tr>
                    <td colSpan={6} style={{ textAlign: "center", opacity: 0.7, padding: 20 }}>
                      正在加载审计日志...
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </>
      )}
    </section>
  );
}
