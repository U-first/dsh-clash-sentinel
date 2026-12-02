/**
 * Card 2: Beginner-friendly 3-step guided setup (connection, scenario, switching).
 */

import React from "react";
import type { ProfileId, ScoreWeights, SentinelSnapshot } from "../shared/models.js";
import { PROFILE_PRESETS } from "../shared/presets.js";

export interface SentinelQuickSetupCardProps {
  snapshot: SentinelSnapshot | null;
  targetGroup: string;
  profile: ProfileId;
  customWeights: ScoreWeights;
  autoSwitch: boolean;
  bgEnabled: boolean;
  bgFailover: boolean;
  dirty: boolean;
  busy: boolean;
  onChangeTargetGroup: (val: string) => void;
  onChangeProfile: (val: ProfileId) => void;
  onChangeCustomWeights: (next: ScoreWeights) => void;
  onChangeAutoSwitch: (val: boolean) => void;
  onChangeBgEnabled: (val: boolean) => void;
  onChangeBgFailover: (val: boolean) => void;
  onTestController: () => void;
  onSave: () => void;
  onResetDefaults: () => void;
}

const SCENARIO_CARDS: Array<{
  id: ProfileId;
  title: string;
  tag?: string;
  desc: string;
  meta: string;
}> = [
  {
    id: "ai-guard",
    title: "AI 防降智优先",
    tag: "推荐",
    desc: "优先保证 Claude / ChatGPT / Gemini 无盾直通与低风险 IP，减少降智和验证码。",
    meta: "纯净度 35% · AI 连通 35% · 速度 30%",
  },
  {
    id: "balanced",
    title: "日常均衡",
    desc: "在访问速度、IP 纯净度与 AI 可达性之间取得平衡，适合日常全场景使用。",
    meta: "速度 50% · 纯净度 30% · AI 连通 20%",
  },
  {
    id: "low-latency",
    title: "极速低延迟",
    desc: "以最低延迟、低抖动与零丢包为核心，适合看视频、大文件下载和实时交互。",
    meta: "速度 75% · 纯净度 15% · AI 连通 10%",
  },
  {
    id: "custom",
    title: "自定义权重",
    desc: "根据个人偏好自由拖动滑块，分配网络性能、IP 纯净度与 AI 连通性占比。",
    meta: "自由调节三项评分权重",
  },
];

export function SentinelQuickSetupCard(
  props: SentinelQuickSetupCardProps,
): React.ReactElement {
  const {
    snapshot,
    targetGroup,
    profile,
    customWeights,
    autoSwitch,
    bgEnabled,
    bgFailover,
    dirty,
    busy,
    onChangeTargetGroup,
    onChangeProfile,
    onChangeCustomWeights,
    onChangeAutoSwitch,
    onChangeBgEnabled,
    onChangeBgFailover,
    onTestController,
    onSave,
    onResetDefaults,
  } = props;

  const ctrl = snapshot?.controller;
  const connected = Boolean(ctrl?.connected);
  const selectorGroups = (ctrl?.groups ?? []).filter((g) => g.type === "Selector");

  const netPct = Math.round(customWeights.net * 100);
  const purityPct = Math.round(customWeights.purity * 100);
  const aiPct = Math.round(customWeights.ai * 100);
  const weightTotal = netPct + purityPct + aiPct;

  const normalizeWeights = () => {
    if (weightTotal <= 0) {
      onChangeCustomWeights({ net: 0.34, purity: 0.33, ai: 0.33 });
      return;
    }
    const net = Math.round((netPct / weightTotal) * 100);
    const purity = Math.round((purityPct / weightTotal) * 100);
    const ai = Math.max(0, 100 - net - purity);
    onChangeCustomWeights({ net: net / 100, purity: purity / 100, ai: ai / 100 });
  };

  const step1State = connected ? "done" : "active";
  const step2State = connected ? "done" : "pending";
  const step3State = connected ? "done" : "pending";

  return (
    <section className="cs-card">
      <div className="cs-card-title">
        <span>快速引导与常用设置</span>
        {dirty && <span className="cs-badge cs-pill-warn">有未保存更改</span>}
      </div>

      <div className="cs-stepper">
        <div className="cs-stepper-item" data-state={step1State}>
          <span className="cs-step-num">{connected ? "✓" : "1"}</span>
          <span>连接代理</span>
        </div>
        <div className="cs-stepper-item" data-state={step2State}>
          <span className="cs-step-num">{connected ? "✓" : "2"}</span>
          <span>选择场景</span>
        </div>
        <div className="cs-stepper-item" data-state={step3State}>
          <span className="cs-step-num">{connected ? "✓" : "3"}</span>
          <span>切换策略</span>
        </div>
      </div>

      {/* Step 1: Proxy client & selector group */}
      <div className="cs-step-box" data-state={step1State}>
        <div className="cs-step-head">
          <span className="cs-step-title">
            <span className="cs-step-num">{connected ? "✓" : "1"}</span>
            代理客户端与测速策略组
          </span>
          {connected ? (
            <span className="cs-badge cs-pill-ok">
              {ctrl?.transport === "named-pipe" ? "已自动连接（命名管道）" : "已连接 HTTP 控制器"}
            </span>
          ) : (
            <button
              type="button"
              className="cs-btn"
              disabled={busy}
              onClick={onTestController}
            >
              重新检测
            </button>
          )}
        </div>

        {connected ? (
          <>
            <p className="cs-helper">
              本地代理端口：{ctrl?.mixedProxyUrl || "http://127.0.0.1:7897"}。选择希望测速的 Clash
              手动策略组（留空则自动选中主策略组）：
            </p>
            <div className="cs-field" style={{ maxWidth: 360 }}>
              <label>要测速的策略组</label>
              <select
                className="cs-select"
                value={targetGroup}
                onChange={(e) => onChangeTargetGroup(e.target.value)}
              >
                <option value="">
                  自动识别主策略组{ctrl?.activeGroup ? `（当前：${ctrl.activeGroup}）` : ""}
                </option>
                {selectorGroups.map((g) => (
                  <option key={g.name} value={g.name}>
                    {g.name}（{g.allCount} 个节点）
                  </option>
                ))}
              </select>
            </div>
          </>
        ) : (
          <p className="cs-helper">
            未检测到本地 Clash Verge / Mihomo。请先启动代理客户端，再点击右侧「重新检测」。
          </p>
        )}
      </div>

      {/* Step 2: Scenario cards */}
      <div className="cs-step-box" data-state={step2State}>
        <div className="cs-step-head">
          <span className="cs-step-title">
            <span className="cs-step-num">2</span>
            选择你的使用场景
          </span>
          <span className="cs-helper">
            当前：{profile === "custom" ? "自定义权重" : PROFILE_PRESETS[profile].label}
          </span>
        </div>

        <div className="cs-scenario-grid">
          {SCENARIO_CARDS.map((card) => (
            <button
              key={card.id}
              type="button"
              className="cs-scenario-card"
              data-selected={profile === card.id ? "true" : "false"}
              onClick={() => onChangeProfile(card.id)}
            >
              <div className="cs-scenario-head">
                <span className="cs-scenario-name">{card.title}</span>
                {card.tag && <span className="cs-badge cs-pill-ok">{card.tag}</span>}
              </div>
              <span className="cs-scenario-desc">{card.desc}</span>
              <span className="cs-scenario-meta">{card.meta}</span>
            </button>
          ))}
        </div>

        {profile === "custom" && (
          <div className="cs-weight-card">
            <div className="cs-header">
              <strong style={{ fontSize: 12 }}>自定义评分权重（当前总和 {weightTotal}%）</strong>
              <button type="button" className="cs-btn" onClick={normalizeWeights}>
                归一化至 100%
              </button>
            </div>
            <div className="cs-weight-row">
              <span>网络速度</span>
              <input
                type="range"
                min={0}
                max={100}
                value={netPct}
                onChange={(e) =>
                  onChangeCustomWeights({ ...customWeights, net: Number(e.target.value) / 100 })
                }
              />
              <strong>{netPct}%</strong>
            </div>
            <div className="cs-weight-row">
              <span>IP 纯净度</span>
              <input
                type="range"
                min={0}
                max={100}
                value={purityPct}
                onChange={(e) =>
                  onChangeCustomWeights({ ...customWeights, purity: Number(e.target.value) / 100 })
                }
              />
              <strong>{purityPct}%</strong>
            </div>
            <div className="cs-weight-row">
              <span>AI 防降智</span>
              <input
                type="range"
                min={0}
                max={100}
                value={aiPct}
                onChange={(e) =>
                  onChangeCustomWeights({ ...customWeights, ai: Number(e.target.value) / 100 })
                }
              />
              <strong>{aiPct}%</strong>
            </div>
          </div>
        )}
      </div>

      {/* Step 3: Switching & guard */}
      <div className="cs-step-box" data-state={step3State}>
        <div className="cs-step-head">
          <span className="cs-step-title">
            <span className="cs-step-num">3</span>
            切换与自动守护方式
          </span>
        </div>

        <div className="cs-switch-list">
          <label className="cs-switch-row">
            <input
              type="checkbox"
              checked={autoSwitch}
              onChange={(e) => onChangeAutoSwitch(e.target.checked)}
            />
            <span className="cs-switch-text">
              <span className="cs-switch-title">测速完成后自动切换最优节点</span>
              <span className="cs-switch-desc">
                默认关闭（安全模式：只给出排行和推荐，由你手动切换）。开启后仅在新节点明显更优且过冷却期时才自动切换。
              </span>
            </span>
          </label>

          <label className="cs-switch-row">
            <input
              type="checkbox"
              checked={bgEnabled}
              onChange={(e) => onChangeBgEnabled(e.target.checked)}
            />
            <span className="cs-switch-text">
              <span className="cs-switch-title">启用后台定时健康巡检</span>
              <span className="cs-switch-desc">
                按固定间隔在后台静默检查当前节点是否在线，不影响正常浏览或对话。
              </span>
            </span>
          </label>

          <label className="cs-switch-row">
            <input
              type="checkbox"
              checked={bgFailover}
              onChange={(e) => onChangeBgFailover(e.target.checked)}
            />
            <span className="cs-switch-text">
              <span className="cs-switch-title">节点连续失联时自动故障转移（Failover）</span>
              <span className="cs-switch-desc">
                当当前节点连续多次失联时，自动切往评分最高的备用健康节点并弹出右下角提示。
              </span>
            </span>
          </label>
        </div>
      </div>

      <div className="cs-row">
        <button
          type="button"
          className="cs-btn cs-btn-primary"
          disabled={busy}
          onClick={onSave}
        >
          保存设置
        </button>
        <button
          type="button"
          className="cs-btn"
          disabled={busy}
          onClick={onResetDefaults}
        >
          恢复推荐默认值
        </button>
      </div>
    </section>
  );
}
