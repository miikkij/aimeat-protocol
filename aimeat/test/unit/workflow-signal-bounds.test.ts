/**
 * @file test/unit/workflow-signal-bounds.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A signal has a limit on its conditions and on its levels, and one evaluation reads one
 *   key or one key pattern once (models/workflow-signals.ts, services/workflow/signal-eval.ts).
 * @usage cd aimeat && pnpm exec vitest run test/unit/workflow-signal-bounds.test.ts
 * @version-history
 *   2026-12-26 — Initial (security review U8, F-ada593150c).
 */
import { describe, expect, it } from 'vitest';
import { SignalSchema, type Signal } from '../../src/models/workflow-signals.js';
import { evaluateSignal, type SignalEvalCtx } from '../../src/services/workflow/signal-eval.js';
import { offerSignalsRefusal, workflowSignalsRefusal } from '../../src/services/workflow/signal-limits.js';

const leaf = (glob = '*'): Signal => ({ kind: 'deterministic', key_glob: glob, op: 'count_nonempty', min: 1 });
const nested = (levels: number): Signal => { let s = leaf(); for (let i = 0; i < levels; i++) s = { all: [s] }; return s; };

function counting(): { ctx: SignalEvalCtx; lists: string[]; reads: string[] } {
  const lists: string[] = [], reads: string[] = [];
  const ctx = {
    read: async (key: string) => { reads.push(key); return { key, value: 'x' }; },
    listGlob: async (glob: string) => { lists.push(glob); return [{ key: 'a', value: 'x' }]; },
    vars: { day: 'monday' }, llm: null,
  } as unknown as SignalEvalCtx;
  return { ctx, lists, reads };
}

describe('a signal has limits', () => {
  it('too many conditions are refused, with the limit', () => {
    const groups: Signal = { all: Array.from({ length: 50 }, () => ({ all: Array.from({ length: 50 }, () => leaf()) })) };
    expect(offerSignalsRefusal('agents.worker.offers', { offers: [{ id: 'a', success_signal: groups }] }, undefined)?.message).toMatch(/200 conditions/);
  });

  it('too many levels are refused, with the limit, and a nesting no parse can read is not read', async () => {
    expect(await workflowSignalsRefusal({ steps: [{ id: 's', success_signal: nested(40) }] }, async () => [])).toMatch(/10 levels/);
    expect(SignalSchema.safeParse(nested(40)).success).toBe(true);
    expect(SignalSchema.safeParse(nested(20_000)).success).toBe(false);
  });

  it('one evaluation reads one pattern once, and one key once', async () => {
    const { ctx, lists, reads } = counting();
    const key: Signal = { kind: 'deterministic', key: 'out.{day}', op: 'exists' };
    const r = await evaluateSignal({ all: [{ any: [leaf(), leaf(), leaf('b.*')] }, { when: leaf(), then: { all: [key, key] } }] }, ctx);
    expect(r.ok).toBe(true);
    expect(lists.sort()).toEqual(['*', 'b.*']);
    expect(reads).toEqual(['out.monday']);
  });
});

describe('what keeps working', () => {
  it('an ordinary signal of many conditions is accepted', () => {
    expect(SignalSchema.safeParse({ all: Array.from({ length: 50 }, (_, i) => leaf(`k${i}.*`)) }).success).toBe(true);
    expect(SignalSchema.safeParse({ all: Array.from({ length: 4 }, () => ({ any: Array.from({ length: 50 }, () => leaf()) })) }).success).toBe(true);
    expect(SignalSchema.safeParse(nested(9)).success).toBe(true);
    expect(SignalSchema.safeParse({ when: leaf(), then: { kind: 'llm', key: 'a', ask: 'Is it good?' } }).success).toBe(true);
  });

  it('the next evaluation reads the store again', async () => {
    const { ctx, lists } = counting();
    await evaluateSignal({ all: [leaf()] }, ctx);
    await evaluateSignal({ all: [leaf()] }, ctx);
    expect(lists).toHaveLength(2);
  });
});
