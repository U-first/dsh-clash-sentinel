/**
 * Default-collapsed advanced configuration drawer for power users and troubleshooting.
 */

import React from "react";
import type { ControllerTransport, ProbeIsolationMode } from "../shared/models.js";

export interface SentinelAdvancedSectionProps {
  controllerMode: ControllerTransport;
  controllerUrl: string;
  controllerSecret: string;
  hasControllerSecret: boolean;
  mixedProxyUrl: string;
  isolationMode: ProbeIsolationMode;
  probeGroup: string;
  topK: number;
  hysteresisDelta: number;
  cooldownSec: number;
  bgIntervalSec: number;
  healthThreshold: number;
  busy: boolean;
  onChangeControllerMode: (val: ControllerTransport) => void;
  onChangeControllerUrl: (val: string) => void;
  onChangeControllerSecret: (val: string) => void;
  onChangeMixedProxyUrl: (val: string) => void;
  onChangeIsolationMode: (val: ProbeIsolationMode) => void;
  onChangeProbeGroup: (val: string) => void;
  onChangeTopK: (val: number) => void;
  onChangeHysteresisDelta: (val: number) => void;
  onChangeCooldownSec: (val: number) => void;
  onChangeBgIntervalSec: (val: number) => void;
  onChangeHealthThreshold: (val: number) => void;
  onSave: () => void;
  onClearSecret: () => void;
}

export function SentinelAdvancedSection(
  props: SentinelAdvancedSectionProps,
): React.ReactElement {
  const {
    controllerMode,
    controllerUrl,
    controllerSecret,
    hasControllerSecret,
    mixedProxyUrl,
    isolationMode,
    probeGroup,
    topK,
    hysteresisDelta,
    cooldownSec,
    bgIntervalSec,
    healthThreshold,
    busy,
    onChangeControllerMode,
    onChangeControllerUrl,
    onChangeControllerSecret,
    onChangeMixedProxyUrl,
    onChangeIsolationMode,
    onChangeProbeGroup,
    onChangeTopK,
    onChangeHysteresisDelta,
    onChangeCooldownSec,
    onChangeBgIntervalSec,
    onChangeHealthThreshold,
    onSave,
    onClearSecret,
  } = props;

  return (
    <details className="cs-collapsible">
      <summary className="cs-collapsible-summary">
        <span>高级配置与连接排障</span>
        <span className="cs-collapsible-subhint">
          控制器地址、Secret、隔离模式、Top-K 与防抖参数（绝大多数用户无需修改）
        </span>
      </summary>

      <div className="cs-collapsible-body">
        <section className="cs-card">
          <h3 className="cs-card-title">控制器连接与探测隔离</h3>
          <p className="cs-helper">
            默认「自动发现」会直接读取本机 Clash Verge 命名管道，无需开启 External Controller。注意：<code>auto</code> 在未配置独立 Probe Group 时会回退到快照回滚（深度探测期间将临时轮换当前活动组）；使用 <code>probe-group</code> 模式时需在 Clash 规则中将探测域名分流至该策略组，插件会自动执行出口 IP 自检。
          </p>

          <div className="cs-field-grid">
            <div className="cs-field">
              <label>控制器连接模式</label>
              <select
                className="cs-select"
                value={controllerMode}
                onChange={(e) => onChangeControllerMode(e.target.value as ControllerTransport)}
              >
                <option value="auto">自动发现（优先 Clash Verge 命名管道）</option>
                <option value="named-pipe">仅命名管道</option>
                <option value="http">仅 HTTP External Controller</option>
              </select>
            </div>

            <div className="cs-field">
              <label>本地 Mixed 代理地址</label>
              <input
                className="cs-input"
                value={mixedProxyUrl}
                onChange={(e) => onChangeMixedProxyUrl(e.target.value)}
                placeholder="http://127.0.0.1:7897"
              />
            </div>

            {controllerMode !== "named-pipe" && (
              <>
                <div className="cs-field">
                  <label>HTTP 控制器地址</label>
                  <input
                    className="cs-input"
                    value={controllerUrl}
                    onChange={(e) => onChangeControllerUrl(e.target.value)}
                    placeholder="http://127.0.0.1:9097"
                  />
                </div>

                <div className="cs-field">
                  <label>控制器 Secret（{hasControllerSecret ? "已保存" : "未设置"}）</label>
                  <input
                    className="cs-input"
                    type="password"
                    autoComplete="off"
                    value={controllerSecret}
                    onChange={(e) => onChangeControllerSecret(e.target.value)}
                    placeholder="留空则保持不变"
                  />
                </div>
              </>
            )}

            <div className="cs-field">
              <label>深度探测隔离模式</label>
              <select
                className="cs-select"
                value={isolationMode}
                onChange={(e) => onChangeIsolationMode(e.target.value as ProbeIsolationMode)}
              >
                <option value="auto">自动（有独立测速组时优先使用）</option>
                <option value="probe-group">独立 Probe Group（零打断）</option>
                <option value="snapshot-rollback">事务快照回滚（测完自动恢复原节点）</option>
              </select>
            </div>

            {isolationMode !== "snapshot-rollback" && (
              <div className="cs-field">
                <label>独立 Probe Group 名称（可选）</label>
                <input
                  className="cs-input"
                  value={probeGroup}
                  onChange={(e) => onChangeProbeGroup(e.target.value)}
                  placeholder="留空则自动回退到快照回滚"
                />
              </div>
            )}
          </div>
        </section>

        <section className="cs-card">
          <h3 className="cs-card-title">测速规模与防抖参数</h3>
          <p className="cs-helper">
            控制深度探测的候选数量与自动切换的保守程度，避免网络轻微波动引起频繁切换。
          </p>

          <div className="cs-field-grid">
            <div className="cs-field">
              <label>深度探测 Top-K 节点数（建议 5–15）</label>
              <input
                className="cs-input"
                type="number"
                min={1}
                max={50}
                value={topK}
                onChange={(e) => onChangeTopK(Number(e.target.value))}
              />
            </div>

            <div className="cs-field">
              <label>滞回切换阈值（0=关闭滞回，同分仍不切）</label>
              <input
                className="cs-input"
                type="number"
                min={0}
                max={50}
                value={hysteresisDelta}
                onChange={(e) => onChangeHysteresisDelta(Number(e.target.value))}
              />
            </div>

            <div className="cs-field">
              <label>自动切换冷却时间（秒）</label>
              <input
                className="cs-input"
                type="number"
                min={0}
                max={86400}
                value={cooldownSec}
                onChange={(e) => onChangeCooldownSec(Number(e.target.value))}
              />
            </div>

            <div className="cs-field">
              <label>后台健康巡检间隔（秒）</label>
              <input
                className="cs-input"
                type="number"
                min={60}
                max={86400}
                value={bgIntervalSec}
                onChange={(e) => onChangeBgIntervalSec(Number(e.target.value))}
              />
            </div>

            <div className="cs-field">
              <label>故障转移连续失败次数阈值</label>
              <input
                className="cs-input"
                type="number"
                min={1}
                max={10}
                value={healthThreshold}
                onChange={(e) => onChangeHealthThreshold(Number(e.target.value))}
              />
            </div>
          </div>

          <div className="cs-row">
            <button
              type="button"
              className="cs-btn cs-btn-primary"
              disabled={busy}
              onClick={onSave}
            >
              保存高级配置
            </button>
            {hasControllerSecret && (
              <button
                type="button"
                className="cs-btn cs-btn-danger"
                disabled={busy}
                onClick={onClearSecret}
              >
                清除已保存 Secret
              </button>
            )}
          </div>
        </section>
      </div>
    </details>
  );
}
