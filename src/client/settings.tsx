/**
 * Settings section for dsh-clash-sentinel mounted in DSH settings.section
 * and plugins.bundle.config slots.
 */

import React, { useEffect, useRef, useState } from "react";
import type {
  ControllerTransport,
  ProbeIsolationMode,
  ProfileId,
  ScoreWeights,
} from "../shared/models.js";
import { DEFAULT_CONFIG, PLUGIN_VERSION } from "../shared/presets.js";
import { sentinelApi, useSentinelSnapshot } from "./api.js";
import { ShieldSignalIcon } from "./icons.js";
import { SentinelAdvancedSection } from "./settings-advanced.js";
import { SentinelNodesCard } from "./settings-nodes.js";
import { SentinelStatusCard } from "./settings-status.js";
import { SentinelQuickSetupCard } from "./settings-wizard.js";
import { ensureSentinelStyles } from "./styles.js";

export function SentinelSettingsSection(): React.ReactElement {
  const { snapshot, error, busy, runAction } = useSentinelSnapshot();
  const cfg = snapshot?.config;

  const [targetGroup, setTargetGroup] = useState("");
  const [controllerMode, setControllerMode] = useState<ControllerTransport>("auto");
  const [controllerUrl, setControllerUrl] = useState(DEFAULT_CONFIG.controllerUrl);
  const [controllerSecret, setControllerSecret] = useState("");
  const [mixedProxyUrl, setMixedProxyUrl] = useState(DEFAULT_CONFIG.mixedProxyUrl);
  const [probeGroup, setProbeGroup] = useState("");
  const [isolationMode, setIsolationMode] = useState<ProbeIsolationMode>("auto");
  const [profile, setProfile] = useState<ProfileId>(DEFAULT_CONFIG.profile);
  const [customWeights, setCustomWeights] = useState<ScoreWeights>(DEFAULT_CONFIG.customWeights);
  const [autoSwitch, setAutoSwitch] = useState(DEFAULT_CONFIG.autoSwitch);
  const [hysteresisDelta, setHysteresisDelta] = useState(DEFAULT_CONFIG.hysteresisDelta);
  const [cooldownSec, setCooldownSec] = useState(DEFAULT_CONFIG.cooldownSec);
  const [topK, setTopK] = useState(DEFAULT_CONFIG.topK);
  const [bgEnabled, setBgEnabled] = useState(DEFAULT_CONFIG.backgroundWatchEnabled);
  const [bgIntervalSec, setBgIntervalSec] = useState(DEFAULT_CONFIG.backgroundWatchIntervalSec);
  const [bgFailover, setBgFailover] = useState(DEFAULT_CONFIG.backgroundFailoverEnabled);
  const [healthThreshold, setHealthThreshold] = useState(
    DEFAULT_CONFIG.healthWatchFailureThreshold,
  );
  const [dirty, setDirty] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const dirtyRef = useRef(false);

  useEffect(() => {
    ensureSentinelStyles();
  }, []);

  useEffect(() => {
    if (!cfg || dirtyRef.current) return;
    setTargetGroup(cfg.targetGroup);
    setControllerMode(cfg.controllerMode);
    setControllerUrl(cfg.controllerUrl);
    setMixedProxyUrl(cfg.mixedProxyUrl);
    setProbeGroup(cfg.probeGroup);
    setIsolationMode(cfg.isolationMode);
    setProfile(cfg.profile);
    setCustomWeights(cfg.customWeights);
    setAutoSwitch(cfg.autoSwitch);
    setHysteresisDelta(cfg.hysteresisDelta);
    setCooldownSec(cfg.cooldownSec);
    setTopK(cfg.topK);
    setBgEnabled(cfg.backgroundWatchEnabled);
    setBgIntervalSec(cfg.backgroundWatchIntervalSec);
    setBgFailover(cfg.backgroundFailoverEnabled);
    setHealthThreshold(cfg.healthWatchFailureThreshold);
  }, [cfg]);

  const markDirty = () => {
    dirtyRef.current = true;
    setDirty(true);
    setNotice(null);
  };

  const finiteOr = (raw: number, fallback: number, min: number): number => {
    const n = Number(raw);
    return Number.isFinite(n) && n >= min ? n : fallback;
  };

  const handleSave = async () => {
    setNotice(null);
    const res = await runAction(() =>
      sentinelApi.updateConfig({
        targetGroup,
        controllerMode,
        controllerUrl,
        ...(controllerSecret.trim() ? { controllerSecret: controllerSecret.trim() } : {}),
        mixedProxyUrl,
        probeGroup,
        isolationMode,
        profile,
        customWeights,
        autoSwitch,
        hysteresisDelta: finiteOr(hysteresisDelta, DEFAULT_CONFIG.hysteresisDelta, 0),
        cooldownSec: finiteOr(cooldownSec, DEFAULT_CONFIG.cooldownSec, 0),
        topK: finiteOr(topK, DEFAULT_CONFIG.topK, 1),
        backgroundWatchEnabled: bgEnabled,
        backgroundWatchIntervalSec: finiteOr(bgIntervalSec, DEFAULT_CONFIG.backgroundWatchIntervalSec, 60),
        backgroundFailoverEnabled: bgFailover,
        healthWatchFailureThreshold: Math.min(
          10,
          finiteOr(healthThreshold, DEFAULT_CONFIG.healthWatchFailureThreshold, 1),
        ),
      }),
    );
    if (res) {
      dirtyRef.current = false;
      setDirty(false);
      setControllerSecret("");
      setNotice("设置已保存并立即生效");
    }
  };

  const handleResetDefaults = () => {
    markDirty();
    setTargetGroup("");
    setProfile(DEFAULT_CONFIG.profile);
    setCustomWeights(DEFAULT_CONFIG.customWeights);
    setAutoSwitch(DEFAULT_CONFIG.autoSwitch);
    setBgEnabled(DEFAULT_CONFIG.backgroundWatchEnabled);
    setBgFailover(DEFAULT_CONFIG.backgroundFailoverEnabled);
    setControllerMode(DEFAULT_CONFIG.controllerMode);
    setControllerUrl(DEFAULT_CONFIG.controllerUrl);
    setMixedProxyUrl(DEFAULT_CONFIG.mixedProxyUrl);
    setIsolationMode(DEFAULT_CONFIG.isolationMode);
    setProbeGroup("");
    setTopK(DEFAULT_CONFIG.topK);
    setHysteresisDelta(DEFAULT_CONFIG.hysteresisDelta);
    setCooldownSec(DEFAULT_CONFIG.cooldownSec);
    setBgIntervalSec(DEFAULT_CONFIG.backgroundWatchIntervalSec);
    setHealthThreshold(DEFAULT_CONFIG.healthWatchFailureThreshold);
    setNotice("已填充推荐默认配置，点击「保存设置」即可生效");
  };

  const handleEvaluate = () => {
    setNotice(null);
    void runAction(() =>
      sentinelApi.runEvaluate({
        ...(targetGroup ? { group: targetGroup } : {}),
        profile,
        autoSwitch,
      }),
    );
  };

  const handleSwitchRecommended = (node: string, group?: string) => {
    setNotice(null);
    void runAction(async () => {
      const res = await sentinelApi.switchNode({
        node,
        ...(group ? { group } : {}),
        verify: true,
        reason: "Switched from settings overview",
      });
      if (res) setNotice(`已切换至推荐节点：${node}`);
      return res;
    });
  };

  return (
    <div className="cs-panel">
      <header className="cs-panel-header">
        <h2 className="cs-panel-title">
          <ShieldSignalIcon size={20} />
          <span>Clash Sentinel</span>
          <span className="cs-badge">v{PLUGIN_VERSION}</span>
        </h2>
        <p className="cs-panel-subtitle">
          自动评估 Clash / Mihomo 节点速度、IP 纯净度与 AI 防降智连通性，帮你挑出又快又稳的好节点。
        </p>
      </header>

      {error && <div className="cs-banner cs-banner-err">{error}</div>}
      {notice && <div className="cs-banner cs-banner-ok">{notice}</div>}

      <SentinelStatusCard
        snapshot={snapshot}
        busy={busy}
        onEvaluate={handleEvaluate}
        onCancel={() => void runAction(() => sentinelApi.cancelRun())}
        onTestController={() => void runAction(() => sentinelApi.testController())}
        onHealthCheck={() => void runAction(() => sentinelApi.runHealthCheck())}
        onSwitchRecommended={handleSwitchRecommended}
      />

      <SentinelNodesCard
        snapshot={snapshot}
        busy={busy}
        runAction={runAction}
        onNotice={setNotice}
      />

      <SentinelQuickSetupCard
        snapshot={snapshot}
        targetGroup={targetGroup}
        profile={profile}
        customWeights={customWeights}
        autoSwitch={autoSwitch}
        bgEnabled={bgEnabled}
        bgFailover={bgFailover}
        dirty={dirty}
        busy={busy}
        onChangeTargetGroup={(v) => {
          markDirty();
          setTargetGroup(v);
        }}
        onChangeProfile={(v) => {
          markDirty();
          setProfile(v);
        }}
        onChangeCustomWeights={(v) => {
          markDirty();
          setCustomWeights(v);
        }}
        onChangeAutoSwitch={(v) => {
          markDirty();
          setAutoSwitch(v);
        }}
        onChangeBgEnabled={(v) => {
          markDirty();
          setBgEnabled(v);
        }}
        onChangeBgFailover={(v) => {
          markDirty();
          setBgFailover(v);
        }}
        onTestController={() => void runAction(() => sentinelApi.testController())}
        onSave={() => void handleSave()}
        onResetDefaults={handleResetDefaults}
      />

      <SentinelAdvancedSection
        controllerMode={controllerMode}
        controllerUrl={controllerUrl}
        controllerSecret={controllerSecret}
        hasControllerSecret={Boolean(cfg?.hasControllerSecret)}
        mixedProxyUrl={mixedProxyUrl}
        isolationMode={isolationMode}
        probeGroup={probeGroup}
        topK={topK}
        hysteresisDelta={hysteresisDelta}
        cooldownSec={cooldownSec}
        bgIntervalSec={bgIntervalSec}
        healthThreshold={healthThreshold}
        busy={busy}
        onChangeControllerMode={(v) => {
          markDirty();
          setControllerMode(v);
        }}
        onChangeControllerUrl={(v) => {
          markDirty();
          setControllerUrl(v);
        }}
        onChangeControllerSecret={(v) => {
          markDirty();
          setControllerSecret(v);
        }}
        onChangeMixedProxyUrl={(v) => {
          markDirty();
          setMixedProxyUrl(v);
        }}
        onChangeIsolationMode={(v) => {
          markDirty();
          setIsolationMode(v);
        }}
        onChangeProbeGroup={(v) => {
          markDirty();
          setProbeGroup(v);
        }}
        onChangeTopK={(v) => {
          markDirty();
          setTopK(v);
        }}
        onChangeHysteresisDelta={(v) => {
          markDirty();
          setHysteresisDelta(v);
        }}
        onChangeCooldownSec={(v) => {
          markDirty();
          setCooldownSec(v);
        }}
        onChangeBgIntervalSec={(v) => {
          markDirty();
          setBgIntervalSec(v);
        }}
        onChangeHealthThreshold={(v) => {
          markDirty();
          setHealthThreshold(v);
        }}
        onSave={() => void handleSave()}
        onClearSecret={() =>
          void runAction(async () => {
            const res = await sentinelApi.updateConfig({ clearControllerSecret: true });
            if (res) setNotice("已清除保存的控制器 Secret");
            return res;
          })
        }
      />
    </div>
  );
}

export function SentinelSettingsIcon(): React.ReactElement {
  return <ShieldSignalIcon size={16} />;
}
