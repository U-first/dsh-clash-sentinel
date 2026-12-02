/**
 * Card 1: Runtime status overview, quick actions, live progress, and guided hints.
 */

import React from "react";
import type { SentinelSnapshot } from "../shared/models.js";

export interface SentinelStatusCardProps {
  snapshot: SentinelSnapshot | null;
  busy: boolean;
  onEvaluate: () => void;
  onCancel: () => void;
  onTestController: () => void;
  onHealthCheck: () => void;
  onSwitchRecommended: (node: string, group?: string) => void;
}

const RUNNING_PHASES = new Set([
  "DISCOVERING",
  "FAST_SCREENING",
  "DEEP_PROBING",
  "SCORING",
  "APPLYING",
  "VERIFYING",
]);

function computeProgressPct(snapshot: SentinelSnapshot | null): number {
  const prog = snapshot?.progress;
  if (!prog) return 10;
  const stageBase = Math.max(0, (prog.stageIndex - 1) / Math.max(1, prog.totalStages));
  const stageFrac = prog.total > 0 ? Math.min(1, prog.completed / prog.total) : 0;
  const pct = Math.round((stageBase + stageFrac / Math.max(1, prog.totalStages)) * 100);
  return Math.max(8, Math.min(98, pct));
}

export function SentinelStatusCard(props: SentinelStatusCardProps): React.ReactElement {
  const {
    snapshot,
    busy,
    onEvaluate,
    onCancel,
    onTestController,
    onHealthCheck,
    onSwitchRecommended,
  } = props;

  const ctrl = snapshot?.controller;
  const connected = Boolean(ctrl?.connected);
  const running = snapshot ? RUNNING_PHASES.has(snapshot.phase) : false;
  const topNode = snapshot?.evaluations?.[0] ?? null;
  const health = snapshot?.health;

  const dotClass = running
    ? "cs-dot cs-dot-busy"
    : connected
      ? "cs-dot cs-dot-ok"
      : "cs-dot cs-dot-off";

  const statusText = running
    ? "正在测速优选"
    : connected
      ? "已连接代理客户端"
      : "未检测到代理客户端";

  const canQuickSwitch =
    connected &&
    !running &&
    topNode &&
    topNode.score.eligible &&
    topNode.name !== ctrl?.currentNode;

  return (
    <section className="cs-card">
      <div className="cs-card-title">
        <span>运行状态</span>
        <div className="cs-row">
          <span className="cs-badge">
            <span className={dotClass} />
            <strong>{statusText}</strong>
          </span>
          {connected && ctrl?.mihomoVersion && (
            <span className="cs-badge">Mihomo {ctrl.mihomoVersion}</span>
          )}
          {health && health.healthy !== null && (
            <span className={`cs-badge ${health.healthy ? "cs-pill-ok" : "cs-pill-err"}`}>
              {health.healthy
                ? `当前节点健康${health.latencyMs ? ` · ${health.latencyMs}ms` : ""}`
                : `健康异常（连续失败 ${health.consecutiveFailures} 次）`}
            </span>
          )}
        </div>
      </div>

      {connected && (
        <div className="cs-row">
          {ctrl?.activeGroup && (
            <span className="cs-badge">策略组：{ctrl.activeGroup}</span>
          )}
          {ctrl?.currentNode && (
            <span className="cs-badge cs-pill-ok">当前节点：{ctrl.currentNode}</span>
          )}
          {snapshot?.lastSummary && (
            <span className="cs-badge">
              上次测速：{(snapshot.lastSummary.durationMs / 1000).toFixed(1)}s（深探{" "}
              {snapshot.lastSummary.deepProbedCount} / 共 {snapshot.lastSummary.totalNodes} 节点）
            </span>
          )}
        </div>
      )}

      <div className="cs-row">
        {running ? (
          <button
            type="button"
            className="cs-btn cs-btn-danger"
            disabled={busy}
            onClick={onCancel}
          >
            停止测速
          </button>
        ) : (
          <button
            type="button"
            className="cs-btn cs-btn-primary"
            disabled={busy || !connected}
            onClick={onEvaluate}
          >
            立即测速优选
          </button>
        )}

        {connected && !running && (
          <button
            type="button"
            className="cs-btn"
            disabled={busy}
            onClick={onHealthCheck}
          >
            检测当前节点
          </button>
        )}

        <button
          type="button"
          className="cs-btn"
          disabled={busy || running}
          onClick={onTestController}
        >
          重新检测 Clash
        </button>
      </div>

      {running && snapshot?.progress && (
        <div className="cs-field">
          <div className="cs-row" style={{ justifyContent: "space-between" }}>
            <span className="cs-helper">{snapshot.progress.message}</span>
            <span className="cs-helper">{computeProgressPct(snapshot)}%</span>
          </div>
          <div className="cs-progress">
            <div
              className="cs-progress-fill"
              style={{ width: `${computeProgressPct(snapshot)}%` }}
            />
          </div>
        </div>
      )}

      {!connected && (
        <div className="cs-banner cs-banner-warn">
          <strong>未发现正在运行的 Clash / Mihomo：</strong>
          请先打开 Clash Verge（或其他 Clash Meta 客户端）并启动代理，然后点击上方
          「重新检测 Clash」。如果你修改过外部控制器端口，可在页面最下方「高级配置」中手动填写。
        </div>
      )}

      {connected && !running && !topNode && (
        <div className="cs-banner cs-banner-ok">
          已自动识别本地 Clash 客户端，无需手动配置端口或密钥。直接点击上方
          <strong>「立即测速优选」</strong>即可评估各节点速度、IP 纯净度与 AI 防降智情况（默认只推荐，不自动打断当前连接）。
        </div>
      )}

      {connected && !running && topNode && (
        <div className="cs-banner cs-banner-ok">
          <div className="cs-header">
            <span>
              <strong>当前最优推荐：</strong>
              {topNode.name}（综合 <strong>{topNode.score.total}</strong> 分 · P95{" "}
              {topNode.latency.p95}ms
              {topNode.risk?.ippureScore !== null && topNode.risk?.ippureScore !== undefined
                ? ` · 风险 ${topNode.risk.ippureScore}%`
                : ""}
              ）
            </span>
            {canQuickSwitch && (
              <button
                type="button"
                className="cs-btn cs-btn-primary"
                disabled={busy}
                onClick={() => onSwitchRecommended(topNode.name, ctrl?.activeGroup ?? undefined)}
              >
                切换到此节点
              </button>
            )}
          </div>
        </div>
      )}
    </section>
  );
}
