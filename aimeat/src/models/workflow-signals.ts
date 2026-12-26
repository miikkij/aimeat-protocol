/**
 * @file workflow-signals.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The signal grammar of Agent Workflows: a tree evaluated against owner memory,
 *   deterministic-first, with a sparingly-used node-OpenRouter `llm` leaf. Both an agent's offer
 *   (success_signal / required_to_function) and a workflow step build to it. Moved unchanged out of
 *   workflow-schemas.ts (max-file-lines), which re-exports every name here, so an import from either
 *   file gets the same thing.
 * @structure DeterministicSignal · LlmSignal · Signal · SIGNAL_LIMITS · SignalSchema
 * @usage import { SignalSchema, type Signal } from '../models/workflow-schemas.js';
 * @version-history
 *   2026-12-26 — A whole signal has at most 200 conditions and 10 levels (SIGNAL_LIMITS, security review U8).
 *   v1.0.0 — 2026-09-26 — Moved unchanged from workflow-schemas.ts (max-file-lines).
 */
import { z } from 'zod';

// ── Signal grammar (crew spec §3) ──────────────────────────────────────────────
// A signal is a tree evaluated against owner memory, with {var} templated from run params.
//   - deterministic leaf — no LLM (the whole happy path) over a `key` or `key_glob`
//   - llm leaf — judgment, evaluated by the node's OpenRouter, opt-in + consent-gated
//   - composite — all / any / when-then (the cheap gate guards the expensive check)

export type DeterministicSignal =
  | { kind: 'deterministic'; key?: string; key_glob?: string; op: 'exists' }
  | { kind: 'deterministic'; key?: string; key_glob?: string; op: 'nonempty' }
  | { kind: 'deterministic'; key?: string; key_glob?: string; op: 'json_valid' }
  // `path` counts the non-empty entries INSIDE one record (an object's values, or an array's
  // elements) instead of counting matching keys. Added 2026-08-09 so a pipeline can consolidate its
  // per-item keys into one record without breaking the very step that verifies it.
  | { kind: 'deterministic'; key?: string; key_glob?: string; op: 'count_nonempty'; min: number; path?: string }
  | { kind: 'deterministic'; key?: string; key_glob?: string; op: 'json_schema'; schema: Record<string, unknown> }
  | { kind: 'deterministic'; key?: string; key_glob?: string; op: 'json_field'; path: string; min?: number; equals?: unknown; nonempty?: boolean };

export type LlmSignal = { kind: 'llm'; key?: string; key_glob?: string; ask: string };

export type Signal =
  | DeterministicSignal
  | LlmSignal
  | { all: Signal[] }
  | { any: Signal[] }
  | { when: Signal; then: Signal };

// Common leaf fields — a leaf targets exactly one of key | key_glob (enforced by the evaluator).
const leafTarget = {
  key: z.string().max(400).optional(),
  key_glob: z.string().max(400).optional(),
};

const DeterministicLeafSchema = z.discriminatedUnion('op', [
  z.object({ kind: z.literal('deterministic'), ...leafTarget, op: z.literal('exists') }),
  z.object({ kind: z.literal('deterministic'), ...leafTarget, op: z.literal('nonempty') }),
  z.object({ kind: z.literal('deterministic'), ...leafTarget, op: z.literal('json_valid') }),
  z.object({ kind: z.literal('deterministic'), ...leafTarget, op: z.literal('count_nonempty'), min: z.number().int().nonnegative(), path: z.string().min(1).max(200).optional() }),
  z.object({ kind: z.literal('deterministic'), ...leafTarget, op: z.literal('json_schema'), schema: z.record(z.string(), z.unknown()) }),
  z.object({
    kind: z.literal('deterministic'), ...leafTarget, op: z.literal('json_field'),
    path: z.string().min(1).max(200),
    min: z.number().optional(),
    equals: z.unknown().optional(),
    nonempty: z.boolean().optional(),
  }),
]);

const LlmLeafSchema = z.object({
  kind: z.literal('llm'),
  ...leafTarget,
  ask: z.string().min(1).max(2000),
});

/** The size of a whole signal. Each group's own limit (50) allowed 50 to the power of the levels. */
export const SIGNAL_LIMITS = { conditions: 200, levels: 10 } as const;

/** What is too large in a signal, or null. Level by level, so a value of any depth is read without recursion. */
function signalSizeProblem(value: unknown): string | null {
  let level: unknown[] = [value];
  let conditions = 0;
  for (let depth = 1; level.length > 0; depth++) {
    if (depth > SIGNAL_LIMITS.levels) return `A signal has at most ${SIGNAL_LIMITS.levels} levels of all, any and when. Put the conditions in fewer groups.`;
    const next: unknown[] = [];
    for (const node of level) {
      const n = (node && typeof node === 'object' ? node : {}) as { all?: unknown; any?: unknown; when?: unknown; then?: unknown };
      const children = [...(Array.isArray(n.all) ? n.all : []), ...(Array.isArray(n.any) ? n.any : []), ...[n.when, n.then].filter(c => c !== undefined)];
      if (children.length === 0) conditions++;
      if (conditions + next.length + children.length > SIGNAL_LIMITS.conditions) {
        return `A signal has at most ${SIGNAL_LIMITS.conditions} conditions in all its groups. Check fewer things, or count several with one count_nonempty over a key pattern.`;
      }
      next.push(...children);
    }
    level = next;
  }
  return null;
}

/**
 * A signal, held to SIGNAL_LIMITS before its groups are read. Recursive: composites nest signals, and
 * z.lazy breaks the cycle. The cycle goes through this schema and not through an inner one, so the
 * JSON Schema the Python package is compared with keeps the grammar at its root.
 */
export const SignalSchema: z.ZodType<Signal> = z.preprocess((value, ctx) => {
  const problem = signalSizeProblem(value);
  if (problem) ctx.addIssue({ code: 'custom', message: problem });
  return value;
}, z.lazy(() =>
  z.union([
    DeterministicLeafSchema,
    LlmLeafSchema,
    z.object({ all: z.array(SignalSchema).min(1).max(50) }),
    z.object({ any: z.array(SignalSchema).min(1).max(50) }),
    z.object({ when: SignalSchema, then: SignalSchema }),
  ]),
)) as z.ZodType<Signal>;
