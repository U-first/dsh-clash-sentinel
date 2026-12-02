/**
 * Cordis Client plugin entry for dsh-clash-sentinel.
 * Registers sidebar.footer.action (1-click evaluate toggle), shell.overlay (failover toasts),
 * settings.section (+ icon, including embedded node ranking & audit log),
 * plugins.bundle.config, and tool.call.toolview cards.
 */

import React, { useEffect } from "react";
import {
  PACKAGE_ID,
  TOOL_EVALUATE_NAME,
  TOOL_STATUS_NAME,
  TOOL_SWITCH_NAME,
} from "../shared/presets.js";
import {
  disposeSentinelClientStore,
  sentinelApi,
  useSentinelSnapshot,
} from "./api.js";
import { ShieldSignalIcon } from "./icons.js";
import { SentinelSettingsIcon, SentinelSettingsSection } from "./settings.js";
import { ensureSentinelStyles, removeSentinelStyles } from "./styles.js";
import { SentinelToastStack } from "./toast.js";
import {
  EvaluateToolView,
  StatusToolView,
  SwitchToolView,
  type ToolViewProps,
} from "./toolviews.js";

const SIDEBAR_SLOT = "sidebar.footer.action";
const OVERLAY_SLOT = "shell.overlay";
const SETTINGS_SLOT = "settings.section";
const SETTINGS_ICON_SLOT = "settings.section.icon";
const BUNDLE_CONFIG_SLOT = "plugins.bundle.config";
const TOOLVIEW_SLOT = "tool.call.toolview";
const SETTINGS_ENTRY_ID = "clash-sentinel-settings";

type DisposableHandle = (() => void) | { dispose?: () => void } | void;

interface SlotsService {
  inject?: (slotName: string, callback: () => DisposableHandle) => DisposableHandle;
  register?: (
    descriptor: Record<string, unknown>,
    component: React.ComponentType<any>,
  ) => DisposableHandle;
}

export interface ClientContext {
  slots?: SlotsService;
  on?: (event: string, listener: () => void) => (() => void) | void;
}

function releaseHandle(handle: DisposableHandle): void {
  if (!handle) return;
  try {
    if (typeof handle === "function") {
      handle();
    } else if (typeof handle.dispose === "function") {
      handle.dispose();
    }
  } catch {
    // ignore teardown race
  }
}

class SentinelErrorBoundary extends React.Component<
  { children?: React.ReactNode; compact?: boolean },
  { error: string | null }
> {
  constructor(props: { children?: React.ReactNode; compact?: boolean }) {
    super(props);
    this.state = { error: null };
  }

  static getDerivedStateFromError(error: unknown): { error: string } {
    return { error: error instanceof Error ? error.message : String(error) };
  }

  render(): React.ReactNode {
    if (!this.state.error) return this.props.children ?? null;
    if (this.props.compact) return null;
    return (
      <div className="cs-banner cs-banner-err">
        Clash Sentinel UI error: {this.state.error}
      </div>
    );
  }
}

const RUNNING_PHASES = new Set([
  "DISCOVERING",
  "FAST_SCREENING",
  "DEEP_PROBING",
  "SCORING",
  "APPLYING",
  "VERIFYING",
]);

function SidebarQuickAction(): React.ReactElement {
  const { snapshot, busy, runAction } = useSentinelSnapshot();

  useEffect(() => {
    ensureSentinelStyles();
  }, []);

  const connected = Boolean(snapshot?.controller.connected);
  const running = snapshot ? RUNNING_PHASES.has(snapshot.phase) : false;
  const unhealthy = snapshot?.health?.healthy === false;
  const dotClass = running
    ? "cs-dot cs-dot-busy"
    : unhealthy
      ? "cs-dot cs-dot-off"
      : connected
        ? "cs-dot cs-dot-ok"
        : "cs-dot cs-dot-off";

  const prog = snapshot?.progress;
  const pct =
    running && prog
      ? Math.max(
          5,
          Math.min(
            99,
            Math.round(
              (((prog.stageIndex - 1) +
                (prog.total > 0 ? Math.min(1, prog.completed / prog.total) : 0)) /
                Math.max(1, prog.totalStages)) *
                100,
            ),
          ),
        )
      : null;

  const phaseText = running
    ? pct !== null
      ? `测优中 ${pct}%`
      : "测优中"
    : connected
      ? snapshot?.controller.currentNode || "已连接"
      : "未连接";

  const handleClick = () => {
    if (busy) return;
    if (running) {
      void runAction(() => sentinelApi.cancelRun());
      return;
    }
    if (!connected) {
      void runAction(() => sentinelApi.testController());
      return;
    }
    void runAction(() => sentinelApi.runEvaluate({}));
  };

  const tooltip = running
    ? "Clash Sentinel 正在测速优选 — 点击停止；在「设置 → Clash Sentinel」中查看实时排行"
    : connected
      ? `Clash Sentinel (${phaseText}) — 点击一键测速优选；完整节点排行与设置请打开「设置 → Clash Sentinel」`
      : "Clash Sentinel (未连接) — 点击重新检测本地 Clash 客户端";

  return (
    <SentinelErrorBoundary compact>
      <button
        type="button"
        className="cs-sidebar-btn"
        disabled={busy}
        title={tooltip}
        onClick={handleClick}
      >
        <span className={dotClass} />
        <ShieldSignalIcon size={15} />
        <span className="cs-sidebar-label">Clash Sentinel</span>
        <span className="cs-sidebar-phase">{phaseText}</span>
      </button>
    </SentinelErrorBoundary>
  );
}

function OverlayToastHost(): React.ReactElement {
  useEffect(() => {
    ensureSentinelStyles();
  }, []);

  return (
    <SentinelErrorBoundary compact>
      <SentinelToastStack />
    </SentinelErrorBoundary>
  );
}

function SettingsPanelEntry(): React.ReactElement {
  return (
    <SentinelErrorBoundary>
      <SentinelSettingsSection />
    </SentinelErrorBoundary>
  );
}

function wrapToolView(
  Component: React.ComponentType<ToolViewProps>,
): React.ComponentType<ToolViewProps> {
  return function WrappedToolView(props: ToolViewProps): React.ReactElement {
    return (
      <SentinelErrorBoundary>
        <Component {...props} />
      </SentinelErrorBoundary>
    );
  };
}

function registerSafe(
  ctx: ClientContext,
  slotName: string,
  descriptor: Record<string, unknown>,
  component: React.ComponentType<any>,
  disposers: Array<() => void>,
): void {
  const slots = ctx.slots;
  if (!slots?.register) return;
  try {
    if (typeof slots.inject === "function") {
      let innerDispose: DisposableHandle;
      const outerDispose = slots.inject(slotName, () => {
        innerDispose = slots.register?.(descriptor, component);
        return () => {
          releaseHandle(innerDispose);
          innerDispose = undefined;
        };
      });
      disposers.push(() => {
        releaseHandle(outerDispose);
        releaseHandle(innerDispose);
        innerDispose = undefined;
      });
    } else {
      const dispose = slots.register(descriptor, component);
      if (dispose) disposers.push(() => releaseHandle(dispose));
    }
  } catch (err) {
    try {
      console.error(`[${PACKAGE_ID}] Failed to register slot ${slotName}:`, err);
    } catch {
      // Never throw during client mount
    }
  }
}

export const name = PACKAGE_ID;
export const inject = ["slots"];

export function apply(ctx: ClientContext): void {
  ensureSentinelStyles();
  const disposers: Array<() => void> = [];

  registerSafe(
    ctx,
    SIDEBAR_SLOT,
    {
      name: SIDEBAR_SLOT,
      id: `${PACKAGE_ID}-capsule`,
      order: 40,
      label: () => "Clash Sentinel",
    },
    SidebarQuickAction,
    disposers,
  );

  registerSafe(
    ctx,
    OVERLAY_SLOT,
    {
      name: OVERLAY_SLOT,
      id: `${PACKAGE_ID}-overlay`,
      order: 40,
    },
    OverlayToastHost,
    disposers,
  );

  registerSafe(
    ctx,
    BUNDLE_CONFIG_SLOT,
    {
      name: BUNDLE_CONFIG_SLOT,
      key: PACKAGE_ID,
      label: () => "Clash Sentinel",
    },
    SettingsPanelEntry,
    disposers,
  );

  registerSafe(
    ctx,
    SETTINGS_ICON_SLOT,
    {
      name: SETTINGS_ICON_SLOT,
      id: SETTINGS_ENTRY_ID,
      order: 65,
      label: () => "Clash Sentinel",
    },
    SentinelSettingsIcon,
    disposers,
  );

  registerSafe(
    ctx,
    SETTINGS_SLOT,
    {
      name: SETTINGS_SLOT,
      id: SETTINGS_ENTRY_ID,
      order: 65,
      label: () => "Clash Sentinel",
    },
    SettingsPanelEntry,
    disposers,
  );

  registerSafe(
    ctx,
    TOOLVIEW_SLOT,
    { name: TOOLVIEW_SLOT, key: TOOL_EVALUATE_NAME },
    wrapToolView(EvaluateToolView),
    disposers,
  );

  registerSafe(
    ctx,
    TOOLVIEW_SLOT,
    { name: TOOLVIEW_SLOT, key: TOOL_STATUS_NAME },
    wrapToolView(StatusToolView),
    disposers,
  );

  registerSafe(
    ctx,
    TOOLVIEW_SLOT,
    { name: TOOLVIEW_SLOT, key: TOOL_SWITCH_NAME },
    wrapToolView(SwitchToolView),
    disposers,
  );

  let disposed = false;
  ctx.on?.("dispose", () => {
    if (disposed) return;
    disposed = true;
    while (disposers.length > 0) {
      const dispose = disposers.pop();
      if (dispose) releaseHandle(dispose);
    }
    disposeSentinelClientStore();
    removeSentinelStyles();
  });
}
