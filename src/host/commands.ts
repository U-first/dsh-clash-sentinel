/**
 * DSH slash command registration for `/proxy-check`.
 * Matches @deepseek-ai/dsh-commands CommandDefinition contract.
 */

import type { NodeEvaluation, ProfileId, SentinelSnapshot } from "../shared/models.js";
import { COMMAND_PROXY_CHECK_NAME } from "../shared/presets.js";
import type { SentinelService } from "../engine/service.js";

export interface DshCommandInvocation {
  readonly commandId?: string;
  readonly agent?: unknown;
  readonly rawInput: string;
  readonly attachments?: readonly unknown[];
  readonly signal?: AbortSignal;
}

export type DshCommandResult =
  | { readonly kind: "success"; readonly text?: string }
  | { readonly kind: "error"; readonly text: string };

export interface DshCommandDefinition {
  readonly name: string;
  readonly description: string;
  readonly input?: {
    readonly hint: string;
    readonly attachments?: boolean;
  };
  readonly recordInput?: boolean;
  readonly handler: (
    invocation: DshCommandInvocation,
  ) => DshCommandResult | Promise<DshCommandResult>;
}

export interface DshCommandsService {
  register?(definition: DshCommandDefinition): () => void;
}

export type ParsedProxyCheckCommand =
  | { mode: "status" }
  | { mode: "health" }
  | { mode: "switch"; node: string; group?: string }
  | {
      mode: "evaluate";
      autoSwitch?: boolean;
      forceSwitch?: boolean;
      bypassCache?: boolean;
      profile?: ProfileId;
      group?: string;
      topK?: number;
    };

const VALID_PROFILES = new Set<ProfileId>(["ai-guard", "low-latency", "balanced", "custom"]);

function tokenizeArgs(raw: string): string[] {
  const tokens: string[] = [];
  const regex = /"([^"]*)"|'([^']*)'|(\S+)/g;
  let m: RegExpExecArray | null;
  while ((m = regex.exec(raw)) !== null) {
    tokens.push(m[1] ?? m[2] ?? m[3] ?? "");
  }
  return tokens;
}

export function parseProxyCheckArgs(rawInput: string): ParsedProxyCheckCommand {
  const tokens = tokenizeArgs(rawInput.trim());
  if (tokens.length === 0) return { mode: "evaluate" };

  const first = tokens[0]?.toLowerCase();
  if (first === "status") return { mode: "status" };
  if (first === "health") return { mode: "health" };
  if (first === "switch") {
    let group: string | undefined;
    const nodeParts: string[] = [];
    for (let i = 1; i < tokens.length; i++) {
      const tok = tokens[i] ?? "";
      if (tok.startsWith("--group=")) {
        group = tok.slice("--group=".length).trim() || undefined;
      } else if (tok === "--group" && i + 1 < tokens.length) {
        group = tokens[++i]?.trim() || undefined;
      } else {
        nodeParts.push(tok);
      }
    }
    return { mode: "switch", node: nodeParts.join(" ").trim(), group };
  }

  const parsed: Extract<ParsedProxyCheckCommand, { mode: "evaluate" }> = { mode: "evaluate" };
  for (let i = 0; i < tokens.length; i++) {
    const tok = tokens[i] ?? "";
    if (tok === "--auto") {
      parsed.autoSwitch = true;
    } else if (tok === "--no-auto") {
      parsed.autoSwitch = false;
    } else if (tok === "--force") {
      parsed.forceSwitch = true;
      parsed.autoSwitch = true;
    } else if (tok === "--no-cache") {
      parsed.bypassCache = true;
    } else if (tok.startsWith("--profile=")) {
      const val = tok.slice("--profile=".length) as ProfileId;
      if (VALID_PROFILES.has(val)) parsed.profile = val;
    } else if (tok === "--profile" && i + 1 < tokens.length) {
      const val = tokens[++i] as ProfileId;
      if (VALID_PROFILES.has(val)) parsed.profile = val;
    } else if (tok.startsWith("--group=")) {
      parsed.group = tok.slice("--group=".length).trim() || undefined;
    } else if (tok === "--group" && i + 1 < tokens.length) {
      parsed.group = tokens[++i]?.trim() || undefined;
    } else if (tok.startsWith("--top=")) {
      const n = Number(tok.slice("--top=".length));
      if (Number.isInteger(n) && n >= 1 && n <= 50) parsed.topK = n;
    } else if (tok === "--top" && i + 1 < tokens.length) {
      const n = Number(tokens[++i]);
      if (Number.isInteger(n) && n >= 1 && n <= 50) parsed.topK = n;
    }
  }
  return parsed;
}

function formatAiShort(ev: NodeEvaluation): string {
  if (!ev.ai) return "-";
  const vals = Object.values(ev.ai.targets);
  if (vals.length === 0) return "-";
  const ok = vals.filter((r) => r.reachable && !r.cfChallenged && !r.regionBlocked).length;
  return `${ok}/${vals.length}`;
}

function formatEvaluationMarkdown(snap: SentinelSnapshot): string {
  const lines: string[] = [];
  const summary = snap.lastSummary;
  const decision = snap.lastDecision;

  lines.push(
    `### Clash Sentinel 测优报告 (${snap.controller.activeGroup ?? "-"} · ${summary?.profile ?? snap.config.profile})`,
  );
  if (decision) {
    lines.push(
      `- **决策**: \`${decision.action}\` · ${decision.fromNode || "-"} → ${decision.toNode}（${decision.reason}）`,
    );
  }
  if (summary) {
    lines.push(
      `- **耗时与漏斗**: ${(summary.durationMs / 1000).toFixed(1)}s · 总计 ${summary.totalNodes} / 初筛 ${summary.screenedCount} / 深测 ${summary.deepProbedCount} · 独立出口 IP ${summary.uniqueExitIps}（缓存命中 ${summary.exitIpCacheHits}）· 隔离模式 \`${summary.isolationModeUsed}\``,
    );
    if (summary.degradedProviders.length > 0) {
      lines.push(`- **降级数据源**: ${summary.degradedProviders.join(", ")}`);
    }
  }

  const top = snap.evaluations.slice(0, 8);
  if (top.length > 0) {
    lines.push("");
    lines.push("| # | 节点 | 总分 | P95 | IPPure风险 | 类型 | AI直通 |");
    lines.push("| --- | --- | --- | --- | --- | --- | --- |");
    for (const ev of top) {
      const tags = [ev.isCurrent ? "当前" : "", ev.isPinned ? "固定" : ""].filter(Boolean).join("/");
      const nameCol = tags ? `${ev.name} (${tags})` : ev.name;
      const riskCol =
        ev.risk?.ippureScore !== null && ev.risk?.ippureScore !== undefined
          ? `${ev.risk.ippureScore}%`
          : "-";
      const typeCol = ev.risk?.ipType ?? "-";
      lines.push(
        `| ${ev.rank ?? "-"} | ${nameCol} | ${ev.score.total} | ${ev.latency.p95 > 0 ? `${ev.latency.p95}ms` : "-"} | ${riskCol} | ${typeCol} | ${formatAiShort(ev)} |`,
      );
    }
  }
  return lines.join("\n");
}

function formatStatusMarkdown(snap: SentinelSnapshot): string {
  const c = snap.controller;
  const lines = [
    "### Clash Sentinel 状态",
    `- **控制器**: ${c.connected ? `已连接 Mihomo ${c.mihomoVersion ?? ""} (${c.transport})` : `未连接 (${c.error ?? "unknown"})`}`,
    `- **策略组 / 当前节点**: ${c.activeGroup ?? "-"} / ${c.currentNode ?? "-"}`,
    `- **配置**: 预设 \`${snap.config.profile}\` · 自动切换 \`${snap.config.autoSwitch ? "开" : "关"}\` · 后台巡检 \`${snap.config.backgroundWatchEnabled ? "开" : "关"}\` · 自动 Failover \`${snap.config.backgroundFailoverEnabled ? "开" : "关"}\``,
    `- **健康状态**: ${snap.health.healthy === null ? "未探测" : snap.health.healthy ? `健康 (${snap.health.latencyMs ?? "-"}ms)` : `异常 (${snap.health.reason ?? "连续失败"})`}`,
  ];
  if (snap.lastDecision) {
    lines.push(
      `- **最近决策**: \`${snap.lastDecision.action}\` · ${snap.lastDecision.fromNode} → ${snap.lastDecision.toNode}`,
    );
  }
  return lines.join("\n");
}

export function registerSentinelCommands(
  commands: DshCommandsService | undefined,
  service: SentinelService,
): () => void {
  if (!commands || typeof commands.register !== "function") {
    return () => {};
  }

  return commands.register({
    name: COMMAND_PROXY_CHECK_NAME,
    description:
      "Evaluate Clash/Mihomo proxy nodes for speed, IP purity, and AI reachability, inspect status, or switch nodes.",
    input: {
      hint: "[status | health | switch <node> | --auto --profile=ai-guard|low-latency|balanced --top=10]",
      attachments: false,
    },
    handler: async (invocation) => {
      try {
        const parsed = parseProxyCheckArgs(invocation.rawInput ?? "");
        if (parsed.mode === "status") {
          await service.refreshController();
          return { kind: "success", text: formatStatusMarkdown(service.getSnapshot()) };
        }
        if (parsed.mode === "health") {
          const h = await service.runHealthCheck();
          const label =
            h.healthy === null
              ? "无活跃节点"
              : h.healthy
                ? `健康 (${h.node}, ${h.latencyMs ?? "-"}ms)`
                : `异常 (${h.node ?? "-"}: ${h.reason ?? "超时"})`;
          return { kind: "success", text: `当前代理健康探测：${label}` };
        }
        if (parsed.mode === "switch") {
          if (!parsed.node) {
            return { kind: "error", text: "请指定目标节点名，例如：/proxy-check switch 日本高速01" };
          }
          const decision = await service.switchNode({
            group: parsed.group,
            node: parsed.node,
            verify: true,
          });
          return {
            kind: "success",
            text: `切换结果：\`${decision.action}\` · ${decision.fromNode || "-"} → ${decision.toNode}（${decision.reason}）`,
          };
        }

        const onAbort = () => {
          service.cancelRun();
        };
        invocation.signal?.addEventListener("abort", onAbort, { once: true });
        try {
          const snap = await service.runEvaluate({
            group: parsed.group,
            profile: parsed.profile,
            autoSwitch: parsed.autoSwitch,
            forceSwitch: parsed.forceSwitch,
            bypassCache: parsed.bypassCache,
            topK: parsed.topK,
          });
          return { kind: "success", text: formatEvaluationMarkdown(snap) };
        } finally {
          invocation.signal?.removeEventListener("abort", onAbort);
        }
      } catch (err) {
        return {
          kind: "error",
          text: err instanceof Error ? err.message : String(err),
        };
      }
    },
  });
}
