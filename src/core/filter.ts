/**
 * Pure proxy node filtering utilities.
 * Removes built-in/group pseudo-nodes and info/traffic/expiry nodes.
 */

import { BUILTIN_NON_PROXY_NAMES, NON_LEAF_PROXY_TYPES } from "../shared/presets.js";

export interface FilterableNode {
  name: string;
  type?: string;
}

export interface ExcludedNode<T extends FilterableNode> {
  node: T;
  reason: string;
}

export interface FilterResult<T extends FilterableNode> {
  included: T[];
  excluded: ExcludedNode<T>[];
}

interface CompiledPattern {
  raw: string;
  test: (name: string) => boolean;
}

export function compileExcludePatterns(patterns: readonly string[]): CompiledPattern[] {
  const compiled: CompiledPattern[] = [];
  for (const raw of patterns) {
    const trimmed = raw.trim();
    if (!trimmed) continue;
    try {
      const regex = new RegExp(trimmed, "i");
      compiled.push({ raw: trimmed, test: (name) => regex.test(name) });
    } catch {
      const lower = trimmed.toLowerCase();
      compiled.push({
        raw: trimmed,
        test: (name) => name.toLowerCase().includes(lower),
      });
    }
  }
  return compiled;
}

export function isLeafProxyType(type?: string): boolean {
  if (!type) return true;
  return !NON_LEAF_PROXY_TYPES.has(type.trim().toLowerCase());
}

export function filterProxyNodes<T extends FilterableNode>(
  nodes: readonly T[],
  excludePatterns: readonly string[],
  pinnedNode?: string | null,
): FilterResult<T> {
  const compiled = compileExcludePatterns(excludePatterns);
  const included: T[] = [];
  const excluded: ExcludedNode<T>[] = [];
  const seen = new Set<string>();

  for (const node of nodes) {
    const name = node.name.trim();
    if (!name) {
      excluded.push({ node, reason: "empty-name" });
      continue;
    }
    if (seen.has(name)) {
      excluded.push({ node, reason: "duplicate-name" });
      continue;
    }
    seen.add(name);

    if (BUILTIN_NON_PROXY_NAMES.has(name.toLowerCase())) {
      excluded.push({ node, reason: "builtin-name" });
      continue;
    }
    if (!isLeafProxyType(node.type)) {
      excluded.push({ node, reason: `non-leaf-type:${node.type}` });
      continue;
    }
    if (pinnedNode && name === pinnedNode) {
      included.push(node);
      continue;
    }

    const matched = compiled.find((p) => p.test(name));
    if (matched) {
      excluded.push({ node, reason: `pattern:${matched.raw}` });
      continue;
    }

    included.push(node);
  }

  return { included, excluded };
}
