/**
 * @file src/services/workflow/blueprint.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The blueprint of a workflow: its steps as nodes with the keys each reads and writes, its
 *   `after` edges, and its loops with the block each repeats. Derived from the resolved offers along the
 *   step order, not hand-authored. GET /v1/workflows/:id/blueprint answers it. Moved out of store.ts
 *   unchanged (max-file-lines) when the loops joined it; it imports store.ts, so store.ts does not re-export it.
 * @structure BlueprintNode · BlueprintLoop · Blueprint · buildBlueprint
 * @usage import { buildBlueprint } from '../services/workflow/blueprint.js';
 * @version-history
 *   v1.2.0 -- 2026-12-08 -- A node shows its step's `join` (any or count) and its fan-out as `forEach` (landing L4).
 *   v1.1.0 -- 2026-12-08 -- `loops`: each loop's id, kind, first and last step, max and the steps of its
 *     block (workflow pipelines plan, landing L3). Absent when the workflow has no loop.
 *   v1.0.0 -- 2026-12-08 -- Moved from store.ts, unchanged.
 */
import { collectSignalKeys, type ResolvedStep } from './store.js';
import { loopBlocks } from './loop-validation.js';
import type { WorkflowDef } from '../../models/workflow-schemas.js';

export interface BlueprintNode {
  stepId: string;
  agents: string[];
  offerId: string;
  reads: string[];   // key templates the input gate (required_to_function) checks
  writes: string[];  // key templates the output check (success_signal) + deliverable.location touch
  /** The step starts when some of its predecessors produced (`any` or `count`), and what happens to the rest. */
  join?: { mode: string; count?: number; rest?: string };
  /** A fan-out step: where its list comes from, its branch variable, the most branches and its join over them. */
  forEach?: { from_key?: string; from_var?: string; path?: string; as: string; max: number; join?: { mode: string; count?: number; rest?: string } };
}
/** A loop of the workflow and the steps of the block it repeats, in definition order. */
export interface BlueprintLoop { id: string; kind: 'for' | 'while'; first: string; last: string; max: number; count?: number | string; block: string[] }
export interface Blueprint {
  workflowId: string;
  nodes: BlueprintNode[];
  edges: Array<{ from: string; to: string }>;  // dependency edges (after: from → to)
  loops?: BlueprintLoop[];
}

/**
 * Compose the steps into one structural blueprint, derived from the resolved offers along the step
 * order. Shows the input→output flow and the exact memory keys each step touches (as templates).
 */
export function buildBlueprint(def: WorkflowDef, resolved: ResolvedStep[]): Blueprint {
  const byId = new Map(resolved.map(r => [r.stepId, r]));
  const nodes: BlueprintNode[] = def.steps.map(step => {
    const r = byId.get(step.id);
    const writes = new Set<string>(collectSignalKeys(r?.success_signal));
    if (r?.deliverableKey) writes.add(r.deliverableKey);
    const stepAgents = Array.isArray(step.agent) ? step.agent : (step.agent ? [step.agent] : []);
    return {
      stepId: step.id,
      agents: r?.agents ?? stepAgents,
      offerId: step.offer ?? (step.action && step.action.kind !== 'agent' ? step.action.kind : ''),
      reads: [...new Set([...collectSignalKeys(r?.required_to_function), ...collectSignalKeys(r?.when)])],
      writes: [...writes],
      ...(step.join && step.join.mode !== 'all' ? { join: step.join } : {}),
      ...(step.for_each ? { forEach: step.for_each } : {}),
    };
  });
  const edges: Array<{ from: string; to: string }> = [];
  for (const step of def.steps) for (const dep of step.after ?? []) edges.push({ from: dep, to: step.id });
  if (!def.loops?.length) return { workflowId: def.id, nodes, edges };
  const blocks = loopBlocks(def);
  const loops = def.loops.map(l => ({
    id: l.id, kind: l.kind, first: l.first, last: l.last, max: l.max ?? 1,
    ...(l.count !== undefined ? { count: l.count } : {}), block: blocks.get(l.id) ?? [],
  }));
  return { workflowId: def.id, nodes, edges, loops };
}
