/**
 * @file test/unit/workflow-run-redaction-fields.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What a run holds of the owner's records and who is served it (services/workflow/internal/run-redaction.ts,
 *   run-holds.ts; security review portion 39, F-b27ee3f947, F-5fe89d8597): every field of a run and of its
 *   steps is on one list that says what it holds, so a new field is answered for before it is served; what a
 *   `when` condition read is redacted like a step's other checks, for a credential, for a caller that does not
 *   read as the owner and for a classified record; a person's answer, a refused answer's reason, a loop's
 *   fingerprints and an item handed to a child run are withheld from a caller that does not read as the owner.
 * @usage cd aimeat && pnpm exec vitest run test/unit/workflow-run-redaction-fields.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-23 — Initial.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { shownRun, withoutObservedValues, WITHHELD_NOT_AS_OWNER } from '../../src/services/workflow/internal/run-redaction.js';
import { RUN_HOLDS, RUN_STEP_HOLDS, RUN_LOOP_HOLDS, OBSERVED_FIELDS } from '../../src/services/workflow/internal/run-holds.js';
import { getRun } from '../../src/services/workflow/store.js';
import type { WorkflowRun, WorkflowRunStep, WorkflowDef } from '../../src/models/workflow-schemas.js';
import type { ContentReader } from '../../src/services/classification/reader.js';
import { workflowUnit, aiStep } from '../helpers/workflow-engine-unit.js';

/** The top-level field names of an interface, read from its source. */
function fieldsOf(file: string, name: string): string[] {
  const text = readFileSync(new URL(`../../src/models/${file}`, import.meta.url), 'utf8').replace(/\r/g, '');
  const from = text.indexOf(`export interface ${name} {\n`);
  const body = text.slice(from, text.indexOf('\n}', from));
  return [...body.matchAll(/^ {2}(\w+)\??:/gm)].map(m => m[1]!);
}

const step = (extra: Partial<WorkflowRunStep> = {}): WorkflowRunStep => ({ state: 'green', attempt: 0, reads: [], writes: [], ...extra });
const run = (steps: Record<string, WorkflowRunStep>, extra: Partial<WorkflowRun> = {}): WorkflowRun => ({
  runId: 'r1', workflowId: 'w1', status: 'done', mode: 'full-live', startedAt: '2026-12-23T00:00:00Z', vars: { run: 'r1', date: '2026-12-23' },
  defSnapshot: { id: 'w1', vars: [], steps: [] } as unknown as WorkflowDef, resolved: [], steps, ...extra,
});

describe('every field a run holds is answered for', () => {
  it('lists each field of a run, of a step and of a loop, and no other', () => {
    expect(Object.keys(RUN_STEP_HOLDS).sort()).toEqual(fieldsOf('workflow-schemas.ts', 'WorkflowRunStep').sort());
    expect(Object.keys(RUN_HOLDS).sort()).toEqual(fieldsOf('workflow-schemas.ts', 'WorkflowRun').sort());
    expect(Object.keys(RUN_LOOP_HOLDS).sort()).toEqual(fieldsOf('workflow-loop.ts', 'WorkflowRunLoop').sort());
  });

  it('every field named ...Observed is redacted as an observation', () => {
    const observed = fieldsOf('workflow-schemas.ts', 'WorkflowRunStep').filter(f => f.endsWith('Observed'));
    expect(observed.length).toBeGreaterThanOrEqual(3);
    expect([...OBSERVED_FIELDS].sort()).toEqual(observed.sort());
  });
});

describe('F-5fe89d8597: what a when condition read', () => {
  const leaf = { op: 'json_field', key: 'notes.private', path: 'mood', value: 'tired' };

  it('DENIAL: a credential record in a condition shows what the memory routes show of it', () => {
    const r = shownRun(run({ s: step({ state: 'not-taken', whenObserved: { op: 'json_field', key: 'openrouter.apikey', path: 'encrypted', value: 'CIPHERTEXT' } }) }));
    expect(JSON.stringify(r)).not.toContain('CIPHERTEXT');
  });

  it('DENIAL: a caller that does not read as the owner gets the condition without its value', () => {
    const r = withoutObservedValues(run({ s: step({ state: 'not-taken', whenObserved: { all: [leaf, { op: 'llm', key: 'notes.private', reason: 'it says tired' }] } }) }));
    expect(JSON.stringify(r)).not.toContain('tired');
    expect(r.steps.s!.state).toBe('not-taken');
    expect((r.steps.s!.whenObserved as { all: Array<{ key: string }> }).all[0]!.key).toBe('notes.private');
  });

  it('DENIAL: a classified record in a condition is withheld from a reader that may not see it; usage: and shown to one that may', async () => {
    const w = workflowUnit();
    await w.save('wf', [aiStep('a')]);
    const { runId } = await w.seed({ steps: [aiStep('a')], states: { a: { state: 'not-taken', whenObserved: { any: [leaf, { op: 'llm', key: 'notes.private', reason: 'it says tired' }] } } } });
    const reader = (sees: boolean) => ({ show: async (rows: unknown[]) => (sees ? rows : []) }) as unknown as ContentReader;
    expect(JSON.stringify(await getRun(w.storage, w.owner, 'wf', runId, reader(false), { asOwner: true }))).not.toContain('tired');
    const seen = await getRun(w.storage, w.owner, 'wf', runId, reader(true), { asOwner: true });
    expect(seen!.steps.a!.whenObserved).toEqual({ any: [leaf, { op: 'llm', key: 'notes.private', reason: 'it says tired' }] });
  });
});

describe('F-b27ee3f947: the copies of the owner\'s values outside the observations', () => {
  const answered = run({
    ask: step({
      failure: { code: 'ACCESS_DENIED', message: 'x', at: 't' },
      human: {
        question: { prompt: 'Go on?', options: [{ id: 'yes', label: 'Yes' }] }, askedAt: 't', answeredAt: 't2', previousFailure: 'SCHEMA: "divorce" is not allowed',
        answer: { picks: ['yes'], pick: 'yes', other: 'because of the divorce', by: 'alice@n1' },
      },
    }),
  }, { loops: { l: { round: 2, status: 'ended', endReason: 'no-progress', prints: { ask: 'a'.repeat(64), b: null } } } });

  it('DENIAL: the person\'s answer, a refused answer\'s reason and a loop\'s fingerprints are withheld', () => {
    const r = withoutObservedValues(answered);
    const text = JSON.stringify(r);
    for (const secret of ['divorce', 'a'.repeat(64), '"pick":"yes"', '["yes"]']) expect(text, secret).not.toContain(secret);
    // What happened stays: the question, when it was asked and answered, by whom, and the loop's round.
    expect(r.steps.ask!.human).toMatchObject({ question: { prompt: 'Go on?' }, askedAt: 't', answeredAt: 't2', answer: { by: 'alice@n1' } });
    expect(r.loops!.l).toMatchObject({ round: 2, status: 'ended', endReason: 'no-progress' });
  });

  const child = (parent: Partial<NonNullable<WorkflowRun['parent']>>): WorkflowRun => run({
    write: step({ reads: ['orders.Erin Smith'], writes: ['out.Erin Smith.1'], previousWrites: ['out.Erin Smith.1'], outputObserved: { op: 'exists', key: 'out.Erin Smith.1', exists: true } }),
    ask: step({ human: { question: { prompt: 'Send to Erin Smith?', options: [] }, askedAt: 't' } }),
  }, {
    vars: { customer: 'Erin Smith', lang: 'fi', run: 'r1', date: '2026-12-23' },
    defSnapshot: {
      id: 'w1', vars: [{ name: 'customer', type: 'string', description: 'c' }, { name: 'lang', type: 'string', description: 'l', default: 'fi' }],
      steps: [
        { id: 'write', description: 'w', action: { kind: 'ai', prompt: 'p', input_keys: ['orders.{customer}'], result_to_key: 'out.{customer}.1' } },
        { id: 'ask', description: 'a', action: { kind: 'human-input', question: { prompt: 'Send to {customer}?', options: [] } } },
      ],
    } as unknown as WorkflowDef,
    parent: { runId: 'p', workflowId: 'pw', holderGhii: 'alice@n1', stepId: 'each', call: 0, depth: 1, root: { runId: 'p', workflowId: 'pw', holderGhii: 'alice@n1' }, ...parent },
  });

  it('DENIAL: a child run of a list\'s item shows the item in no field, and keeps the names of its variables', () => {
    for (const parent of [{ branch: 0 }, { depth: 2 }]) {
      const r = withoutObservedValues(child(parent));
      expect(JSON.stringify(r)).not.toContain('Erin Smith');
      expect(r.vars).toEqual({ customer: WITHHELD_NOT_AS_OWNER, lang: 'fi', run: 'r1', date: '2026-12-23' });
      expect(r.steps.write).toMatchObject({ reads: ['orders.{customer}'], writes: ['out.{customer}.1'], outputObserved: { key: 'out.{customer}.1', exists: true } });
      expect(r.steps.ask!.human!.question.prompt).toBe('Send to {customer}?');
    }
  });

  it('usage: a child run with no list above it, and a run nobody started from another, keep their variables', () => {
    const one = child({});
    expect(withoutObservedValues(one).vars).toEqual(one.vars);
    const top = { ...one, parent: undefined };
    expect(withoutObservedValues(top).vars).toEqual(one.vars);
  });

  it('usage: the owner\'s own view is the run as recorded', () => {
    expect(shownRun(answered)).toEqual(answered);
    expect(shownRun(child({ branch: 0 }))).toEqual(child({ branch: 0 }));
  });
});
