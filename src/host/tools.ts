/**
 * DSH Agent tool definitions for Clash Sentinel.
 * Uses standard JSON Schema parameters and structured output renderers
 * compatible with DSH Host `tools.register` and Client `tool.call.toolview`.
 */

import type { AiProbeSummary } from "../shared/models.js";
import {
  parseRunEvaluateRequest,
  parseSwitchNodeRequest,
} from "../shared/contracts.js";
import {
  TOOL_EVALUATE_NAME,
  TOOL_STATUS_NAME,
  TOOL_SWITCH_NAME,
} from "../shared/presets.js";
import type { SentinelService } from "../engine/service.js";

export interface DshToolOutputSpec {
  schema?: Record<string, unknown>;
  render?: (args: Record<string, unknown>, value: unknown) => Array<{ type: "text"; text: string }>;
}

export interface DshToolDefinition {
  name: string;
  description: string;
  parameters: Record<string, unknown>;
  output?: DshToolOutputSpec;
  execute: (args: Record<string, unknown>) => Promise<unknown> | unknown;
}

export interface DshToolsService {
  register?(tool: DshToolDefinition): () => void;
}

function renderJsonText(_args: Record<string, unknown>, value: unknown): Array<{ type: "text"; text: string }> {
  return [{ type: "text", text: JSON.stringify(value, null, 2) }];
}

function summarizeAiTargets(ai?: AiProbeSummary): { ok: number; total: number } | null {
  if (!ai) return null;
  const values = Object.values(ai.targets);
  if (values.length === 0) return null;
  const ok = values.filter((r) => r.reachable && !r.cfChallenged && !r.regionBlocked).length;
  return { ok, total: values.length };
}

export function registerSentinelTools(
  tools: DshToolsService | undefined,
  service: SentinelService,
): () => void {
  if (!tools || typeof tools.register !== "function") {
    return () => {};
  }
  const disposers: Array<() => void> = [];

  disposers.push(
    tools.register({
      name: TOOL_STATUS_NAME,
      description:
        "Inspect current Clash/Mihomo controller connection, active proxy group, current node, health status, and last evaluation summary.",
      parameters: {
        type: "object",
        properties: {
          refresh: {
            type: "boolean",
            description: "When true, re-discovers and refreshes the Clash/Mihomo controller status first.",
          },
        },
        additionalProperties: false,
      },
      output: {
        schema: { type: "object", additionalProperties: true },
        render: renderJsonText,
      },
      execute: async (args) => {
        if (args.refresh) {
          await service.refreshController();
        }
        const snap = service.getSnapshot();
        return {
          phase: snap.phase,
          controller: snap.controller,
          health: snap.health,
          lastDecision: snap.lastDecision,
          lastSummary: snap.lastSummary,
          topNodes: snap.evaluations.slice(0, 5).map((e) => ({
            rank: e.rank,
            name: e.name,
            score: e.score.total,
            p95Ms: e.latency.p95,
            ippureScore: e.risk?.ippureScore ?? null,
            ipType: e.risk?.ipType ?? "unknown",
            aiPass: summarizeAiTargets(e.ai),
            eligible: e.score.eligible,
          })),
        };
      },
    }),
  );

  disposers.push(
    tools.register({
      name: TOOL_EVALUATE_NAME,
      description:
        "Run Clash Sentinel staged latency, IPPure risk, and AI reachability evaluation across proxy nodes.",
      parameters: {
        type: "object",
        properties: {
          group: { type: "string", description: "Optional Clash Selector group name." },
          profile: {
            type: "string",
            enum: ["ai-guard", "low-latency", "balanced", "custom"],
            description: "Scoring profile preset.",
          },
          autoSwitch: {
            type: "boolean",
            description: "Override whether to automatically switch to the winning node after evaluation.",
          },
          topK: {
            type: "integer",
            minimum: 1,
            maximum: 50,
            description: "Number of fastest candidates to deep-probe for IP purity and AI reachability.",
          },
        },
        additionalProperties: false,
      },
      output: {
        schema: { type: "object", additionalProperties: true },
        render: renderJsonText,
      },
      execute: async (args) => {
        const req = parseRunEvaluateRequest(args);
        const snap = await service.runEvaluate(req);
        return {
          decision: snap.lastDecision,
          summary: snap.lastSummary,
          topNodes: snap.evaluations.slice(0, 8).map((e) => ({
            rank: e.rank,
            name: e.name,
            score: e.score.total,
            subScores: e.score.subScores,
            p95Ms: e.latency.p95,
            ippureScore: e.risk?.ippureScore ?? null,
            ipType: e.risk?.ipType ?? "unknown",
            aiPass: summarizeAiTargets(e.ai),
            eligible: e.score.eligible,
          })),
        };
      },
    }),
  );

  disposers.push(
    tools.register({
      name: TOOL_SWITCH_NAME,
      description:
        "Manually switch the active Clash proxy group to a specific node with optional connectivity verification and rollback.",
      parameters: {
        type: "object",
        properties: {
          group: { type: "string", description: "Optional Clash Selector group name." },
          node: { type: "string", description: "Exact target proxy node name." },
          verify: {
            type: "boolean",
            description: "Verify connectivity after switching and rollback on failure (default true).",
          },
        },
        required: ["node"],
        additionalProperties: false,
      },
      output: {
        schema: { type: "object", additionalProperties: true },
        render: renderJsonText,
      },
      execute: async (args) => {
        const req = parseSwitchNodeRequest({
          group: args.group,
          node: args.node,
          verify: args.verify ?? true,
        });
        const decision = await service.switchNode(req);
        return { decision };
      },
    }),
  );

  return () => {
    for (const dispose of disposers) {
      try {
        dispose();
      } catch {
        // ignore
      }
    }
  };
}
