/**
 * Custom DSH `tool.call.toolview` cards for Clash Sentinel Agent Tools:
 * - clash_sentinel_evaluate
 * - clash_sentinel_status
 * - clash_sentinel_switch
 */

import React, { useEffect, useState } from "react";
import type {
  ControllerStatus,
  HealthCheckState,
  RunSummary,
  SwitchDecision,
} from "../shared/models.js";
import { ensureSentinelStyles } from "./styles.js";

export interface ToolViewContentItem {
  type?: string;
  text?: string;
}

export interface ToolViewBlock {
  callId?: string;
  kind?: string;
  argsRaw?: string;
  call?: { argsRaw?: string };
  isError?: boolean;
  error?: { name?: string; code?: string; message?: string };
  content?: readonly ToolViewContentItem[];
}

export interface ToolViewProps {
  phase?: string;
  block?: ToolViewBlock;
}

interface ParsedToolState<T> {
  state: "preparing" | "running" | "stopped" | "error" | "ok";
  rawText: string | null;
  data: T | null;
}

interface RankedNodeRow {
  rank?: number;
  name: string;
  score: number;
  p95Ms?: number;
  ippureScore?: number | null;
  ipType?: string;
  aiPass?: { ok: number; total: number } | null;
  eligible?: boolean;
}

interface EvaluateToolPayload {
  decision?: SwitchDecision | null;
  summary?: RunSummary | null;
  topNodes?: RankedNodeRow[];
}

interface StatusToolPayload {
  phase?: string;
  controller?: ControllerStatus;
  health?: HealthCheckState;
  lastDecision?: SwitchDecision | null;
  lastSummary?: RunSummary | null;
  topNodes?: RankedNodeRow[];
}

interface SwitchToolPayload {
  decision?: SwitchDecision;
}

export function extractToolBlockState<T>(props: ToolViewProps): ParsedToolState<T> {
  if (props.phase === "preparing" || !props.block) {
    return { state: "preparing", rawText: null, data: null };
  }
  const block = props.block;
  const settled = "kind" in block && block.kind !== undefined;
  const state: ParsedToolState<T>["state"] = !settled
    ? "running"
    : block.error?.code === "interrupted"
      ? "stopped"
      : block.isError
        ? "error"
        : "ok";

  let rawText: string | null = null;
  if (Array.isArray(block.content) && block.content.length > 0) {
    rawText = block.content
      .map((item) => (item.type === "text" && typeof item.text === "string" ? item.text : JSON.stringify(item)))
      .join("\n");
  } else if (block.error) {
    rawText = block.error.message || `${block.error.name ?? "Error"}: ${block.error.code ?? ""}`;
  }

  let data: T | null = null;
  if (rawText) {
    try {
      const parsed = JSON.parse(rawText);
      if (parsed && typeof parsed === "object") {
        data = parsed as T;
      }
    } catch {
      data = null;
    }
  }
  return { state, rawText, data };
}

function StatusPill({ state }: { state: ParsedToolState<unknown>["state"] }): React.ReactElement {
  const cls =
    state === "ok"
      ? "cs-badge cs-pill-ok"
      : state === "error"
        ? "cs-badge cs-pill-err"
        : "cs-badge cs-pill-warn";
  const label =
    state === "preparing"
      ? "准备中"
      : state === "running"
        ? "执行中..."
        : state === "stopped"
          ? "已中止"
          : state === "error"
            ? "失败"
            : "完成";
  return <span className={cls}>{label}</span>;
}

function NodeMiniTable({ nodes }: { nodes: RankedNodeRow[] }): React.ReactElement {
  return (
    <table className="cs-table">
      <thead>
        <tr>
          <th>#</th>
          <th>节点</th>
          <th>总分</th>
          <th>P95</th>
          <th>风险</th>
          <th>AI</th>
        </tr>
      </thead>
      <tbody>
        {nodes.map((n) => (
          <tr key={n.name}>
            <td>{n.rank ?? "-"}</td>
            <td>
              <strong>{n.name}</strong>
              {n.eligible === false && <span className="cs-badge">不达标</span>}
            </td>
            <td>
              <strong>{n.score}</strong>
            </td>
            <td>{n.p95Ms && n.p95Ms > 0 ? `${n.p95Ms}ms` : "-"}</td>
            <td>
              {n.ippureScore !== null && n.ippureScore !== undefined
                ? `${n.ippureScore}%${n.ipType && n.ipType !== "unknown" ? ` · ${n.ipType}` : ""}`
                : n.ipType && n.ipType !== "unknown"
                  ? n.ipType
                  : "-"}
            </td>
            <td>{n.aiPass ? `${n.aiPass.ok}/${n.aiPass.total}` : "-"}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

export function EvaluateToolView(props: ToolViewProps): React.ReactElement {
  const [expanded, setExpanded] = useState(true);
  useEffect(() => {
    ensureSentinelStyles();
  }, []);

  const parsed = extractToolBlockState<EvaluateToolPayload>(props);
  const decision = parsed.data?.decision;
  const summary = parsed.data?.summary;
  const topNodes = parsed.data?.topNodes ?? [];

  return (
    <div className="cs-toolcard" data-tool="clash_sentinel_evaluate" data-state={parsed.state}>
      <div className="cs-toolcard-head" onClick={() => setExpanded((v) => !v)}>
        <div className="cs-row">
          <strong>🛡️ Clash Sentinel · 代理节点测优</strong>
          <StatusPill state={parsed.state} />
          {summary && <span className="cs-badge">{summary.group} · {summary.profile}</span>}
        </div>
        <span>{expanded ? "▾" : "▸"}</span>
      </div>
      {expanded && (
        <div className="cs-toolcard-body">
          {parsed.state === "running" || parsed.state === "preparing" ? (
            <div>正在执行延迟初筛、IPPure 风控探测与 AI 站点可达性评估...</div>
          ) : parsed.state === "error" ? (
            <div className="cs-banner cs-banner-err">{parsed.rawText || "评估失败"}</div>
          ) : (
            <>
              {decision && (
                <div className="cs-banner">
                  <strong>{decision.action}</strong> · {decision.fromNode || "-"} →{" "}
                  <strong>{decision.toNode}</strong>（{decision.reason}）
                </div>
              )}
              {summary && (
                <div className="cs-row" style={{ fontSize: 11, opacity: 0.85 }}>
                  <span>耗时 {(summary.durationMs / 1000).toFixed(1)}s</span>
                  <span>· 深测 {summary.deepProbedCount}/{summary.screenedCount}</span>
                  <span>· 独立出口 IP {summary.uniqueExitIps}（缓存命中 {summary.exitIpCacheHits}）</span>
                  <span>· 隔离 {summary.isolationModeUsed}</span>
                </div>
              )}
              {topNodes.length > 0 && <NodeMiniTable nodes={topNodes.slice(0, 5)} />}
            </>
          )}
        </div>
      )}
    </div>
  );
}

export function StatusToolView(props: ToolViewProps): React.ReactElement {
  const [expanded, setExpanded] = useState(true);
  useEffect(() => {
    ensureSentinelStyles();
  }, []);

  const parsed = extractToolBlockState<StatusToolPayload>(props);
  const ctrl = parsed.data?.controller;
  const health = parsed.data?.health;
  const topNodes = parsed.data?.topNodes ?? [];

  return (
    <div className="cs-toolcard" data-tool="clash_sentinel_status" data-state={parsed.state}>
      <div className="cs-toolcard-head" onClick={() => setExpanded((v) => !v)}>
        <div className="cs-row">
          <strong>🛡️ Clash Sentinel · 状态检查</strong>
          <StatusPill state={parsed.state} />
          {ctrl?.connected && <span className="cs-badge">{ctrl.currentNode ?? ctrl.activeGroup}</span>}
        </div>
        <span>{expanded ? "▾" : "▸"}</span>
      </div>
      {expanded && (
        <div className="cs-toolcard-body">
          {parsed.state === "running" || parsed.state === "preparing" ? (
            <div>正在读取 Mihomo 控制器与节点评估状态...</div>
          ) : parsed.state === "error" ? (
            <div className="cs-banner cs-banner-err">{parsed.rawText || "读取状态失败"}</div>
          ) : (
            <>
              <div className="cs-banner">
                {ctrl?.connected ? (
                  <>
                    Mihomo <strong>{ctrl.mihomoVersion ?? ""}</strong> ({ctrl.transport}) · 策略组{" "}
                    <strong>{ctrl.activeGroup ?? "-"}</strong> · 当前节点{" "}
                    <strong>{ctrl.currentNode ?? "-"}</strong>
                  </>
                ) : (
                  <>未连接控制器：{ctrl?.error ?? "请启动 Clash Verge"}</>
                )}
              </div>
              {health && health.healthy !== null && (
                <div style={{ fontSize: 11, opacity: 0.85 }}>
                  健康巡检：{health.healthy ? `正常 (${health.latencyMs ?? "-"}ms)` : `异常 (${health.reason ?? "连续失败"})`}
                </div>
              )}
              {topNodes.length > 0 && <NodeMiniTable nodes={topNodes} />}
            </>
          )}
        </div>
      )}
    </div>
  );
}

export function SwitchToolView(props: ToolViewProps): React.ReactElement {
  useEffect(() => {
    ensureSentinelStyles();
  }, []);

  const parsed = extractToolBlockState<SwitchToolPayload>(props);
  const decision = parsed.data?.decision;

  return (
    <div className="cs-toolcard" data-tool="clash_sentinel_switch" data-state={parsed.state}>
      <div className="cs-toolcard-head">
        <div className="cs-row">
          <strong>🛡️ Clash Sentinel · 节点切换</strong>
          <StatusPill state={parsed.state} />
          {decision && <span className="cs-badge">{decision.action}</span>}
        </div>
      </div>
      <div className="cs-toolcard-body">
        {parsed.state === "running" || parsed.state === "preparing" ? (
          <div>正在切换代理节点并验证连通性...</div>
        ) : parsed.state === "error" ? (
          <div className="cs-banner cs-banner-err">{parsed.rawText || "切换失败"}</div>
        ) : decision ? (
          <div>
            策略组 <strong>{decision.group}</strong>：{decision.fromNode || "-"} →{" "}
            <strong>{decision.toNode}</strong>（{decision.reason}）
            {decision.verified !== undefined && (
              <span className="cs-badge" style={{ marginLeft: 6 }}>
                {decision.verified ? "已验证连通" : "验证失败已回滚"}
              </span>
            )}
          </div>
        ) : (
          <div>{parsed.rawText || "已完成"}</div>
        )}
      </div>
    </div>
  );
}
