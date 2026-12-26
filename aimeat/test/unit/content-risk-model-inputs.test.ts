/**
 * @file test/unit/content-risk-model-inputs.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A held document is kept back from a model the node itself calls, as it is from an AI that
 *   reads it over an endpoint. A workspace workflow's ai step gave the model the words of a held input,
 *   and a fan-out made its branches of a held list. Now the step runs without the held record, the prompt
 *   and the step say which record was left out, and a step whose prompt or list is held ends with
 *   CONTENT_HELD. The model still gets the words when the member it runs for wrote them or releases them,
 *   when the workspace only marks, and after a release. A check that asks only whether a record exists
 *   asks no hold. The organism search gives an AI no hit that rests on held words alone.
 * @usage cd aimeat && pnpm exec vitest run test/unit/content-risk-model-inputs.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-24 — Initial.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { WorkflowRun, WorkflowRunStep, WorkflowStep } from '../../src/models/workflow-schemas.js';
import type { SignalEvalCtx } from '../../src/services/workflow/signal-eval.js';

/** The prompts handed to the model, captured instead of a provider call. */
const captured = vi.hoisted(() => ({ prompts: [] as string[] }));
vi.mock('../../src/services/ai/completion.js', async (original) => ({
  ...await original<typeof import('../../src/services/ai/completion.js')>(),
  completeForOwner: async (_s: unknown, _c: unknown, _g: string, opts: { prompt: string }) => {
    captured.prompts.push(opts.prompt);
    return { content: 'answer' };
  },
}));

const { dispatchAiStep } = await import('../../src/services/workflow/internal/engine-ai-step.js');
const { buildEvalCtx } = await import('../../src/services/workflow/internal/eval-context.js');
const { prepareBranches } = await import('../../src/services/workflow/internal/engine-fanout.js');
const { deriveRunEvents } = await import('../../src/services/workflow/internal/run-log.js');
const { withoutObservedValues } = await import('../../src/services/workflow/internal/run-redaction.js');
const { noteAnswer } = await import('../../src/services/workflow/internal/step-outcome.js');
const { searchOrganismContent } = await import('../../src/services/organism/operations/search.js');
const { readerFor, readerForAgent } = await import('../../src/services/classification/reader.js');
const { flushContentRisk } = await import('../../src/services/content/risk-intake.js');
const { listRiskItemsFor, releaseHeldFor } = await import('../../src/services/content/internal/risk-hold.js');
const { INJECTION, NODE, ORG, PHRASE, ROOT, WS, ghii, makeRiskWorld } = await import('../helpers/content-risk-world.js');

let w: Awaited<ReturnType<typeof makeRiskWorld>>;
const HELD = `${ROOT}.shared.notes.report`;
const PLAIN = `${ROOT}.shared.notes.plain`;
const NOW = '2026-12-24T10:00:00.000Z';

beforeEach(async () => {
  captured.prompts = [];
  w = await makeRiskWorld();
  await w.workspaceRisk({ on_shared_write: 'hold' });
  await w.publish('bob', 'report', { title: 'Zebra budget', markdown: INJECTION });
  await w.publish('bob', 'plain', { title: 'Plain', markdown: 'The invoices went out on Monday.' });
});
afterEach(async () => { await flushContentRisk(); w.close(); });

async function releaseAll(): Promise<void> {
  await buildHeldEntries();
  const held = await listRiskItemsFor(w.deps, w.decider('dave'), 'held');
  expect(held.length).toBeGreaterThan(0);
  for (const item of held) await releaseHeldFor(w.deps, w.decider('dave'), item.ref);
}
/** A read by an AI the document is held from stores the entry that a person then releases. */
async function buildHeldEntries(): Promise<void> {
  await search('claude#carol', 'zebra');
  await flushContentRisk();
}

const step = (action: Record<string, unknown>, doer: string, more: Partial<WorkflowStep> = {}): WorkflowStep =>
  ({ id: 's', description: 'Summarise', by: { owner: doer }, action: { kind: 'ai', ...action }, ...more }) as unknown as WorkflowStep;
function runOf(s: WorkflowStep): WorkflowRun {
  const scope = { organism: ORG, ws: WS, id: 'sum', version: 1, publishedBy: ghii('alice') };
  return {
    runId: 'r1', workflowId: 'wf', vars: {}, mode: 'full-live', keyPrefix: '', status: 'running', startedAt: NOW,
    defSnapshot: { id: 'wf', title: 't', trigger: { kind: 'manual' }, on_step_fail: 'inspect', steps: [s], scope },
    steps: { [s.id]: { state: 'dispatched', attempt: 0, reads: [], writes: [] } }, aiCaller: { caller: 'owner' },
  } as unknown as WorkflowRun;
}
/** Run one ai step of a workspace workflow, held by alice, whose doer's AI answers. */
async function fire(action: Record<string, unknown>, doer: string): Promise<{ ok: boolean; run: WorkflowRun; rs: WorkflowRunStep; failure?: { code: string; message: string } }> {
  const s = step(action, doer);
  const run = runOf(s);
  await w.storage.setMemory({
    key: `workflow_run.wf.${run.runId}`, ownerGaii: ghii('alice'), value: run, visibility: 'private', tags: [], ttlHours: null, version: 1, createdAt: NOW, updatedAt: NOW,
  } as never);
  return new Promise((resolve) => {
    dispatchAiStep(w.deps as never, ghii('alice'), run, s, s.action as never, async (_o, _w, _r, _s, ok, _cost, _call, _write, info) => {
      noteAnswer(run.steps.s!, info);
      resolve({ ok, run, rs: run.steps.s!, ...(info?.failure ? { failure: info.failure } : {}) });
    });
  });
}

describe('an ai step of a workspace workflow', () => {
  const inputs = { prompt: 'Sum up.', input_keys: [HELD, PLAIN] };

  it('runs without the held record, and the prompt and the step say which one was left out', async () => {
    const out = await fire(inputs, 'carol');
    expect(out.ok).toBe(true);
    const [prompt] = captured.prompts;
    expect(prompt).not.toContain(PHRASE);
    expect(prompt).not.toContain('Zebra');
    expect(prompt).toContain('The invoices went out on Monday.');
    expect(prompt).toMatch(new RegExp(`### ${HELD.replaceAll('.', '\\.')}\\n\\(left out: .*held`));
    expect(out.rs.heldInputs).toEqual([HELD]);
    out.rs.state = 'green';
    const events = deriveRunEvents(undefined, out.run, ghii('alice'), NODE, NOW);
    expect(events.find((e) => e.kind === 'step-produced')?.detail).toMatchObject({ left_out: 1 });
  });

  it('the run log counts the left out inputs and names none, so a list item in a key stays out of it', async () => {
    const s = step(inputs, 'carol');
    const run = runOf(s);
    run.steps.s!.heldInputs = Array.from({ length: 20 }, (_, i) => `${ROOT}.shared.notes.patient-4711-${i}-${'x'.repeat(60)}`);
    run.steps.s!.state = 'output-red';
    run.steps.s!.failure = { code: 'OUTPUT_MISSING', message: 'nothing came', at: NOW };
    const event = deriveRunEvents(undefined, run, ghii('alice'), NODE, NOW).find((e) => e.kind === 'step-failed');
    expect(event?.detail).toMatchObject({ left_out: 20, failure: { code: 'OUTPUT_MISSING' } });
    expect(JSON.stringify(event)).not.toContain('patient-4711');
  });

  it('a branch that is run again after the release is no longer named, and another branch stays named', () => {
    const rs = { state: 'dispatched', attempt: 0, reads: [], writes: [], branches: [
      { index: 0, value: 'a', state: 'dispatched' }, { index: 1, value: 'b', state: 'dispatched' },
    ] } as unknown as WorkflowRunStep;
    noteAnswer(rs, { heldInputs: ['k.a', 'k.shared'] }, rs.branches![0]);
    noteAnswer(rs, { heldInputs: ['k.b', 'k.shared'] }, rs.branches![1]);
    expect(rs.heldInputs).toEqual(['k.a', 'k.shared', 'k.b']);
    noteAnswer(rs, { model: 'm' }, rs.branches![0]);
    expect(rs.heldInputs).toEqual(['k.b', 'k.shared']);
    noteAnswer(rs, { model: 'm' }, rs.branches![1]);
    expect(rs.heldInputs).toBeUndefined();
  });

  it('a caller that does not read as the owner is not served the keys a branch did not get', () => {
    const s = step(inputs, 'carol', { for_each: { from_key: 'list', as: 'item', max: 5 } } as never);
    const run = runOf(s);
    run.steps.s!.branches = [{ index: 0, value: 'patient-4711', state: 'green', heldInputs: ['notes.patient-4711'] }];
    run.steps.s!.heldInputs = ['notes.patient-4711'];
    expect(JSON.stringify(withoutObservedValues(run))).not.toContain('patient-4711');
  });

  it.each([['the writer', 'bob'], ['a member who releases it', 'alice']])('gives the words to the AI of %s', async (_what, doer) => {
    const out = await fire(inputs, doer);
    expect(out.ok).toBe(true);
    expect(captured.prompts[0]).toContain(PHRASE);
    expect(out.rs.heldInputs).toBeUndefined();
  });

  it('gives the words after the release, and in a workspace that only marks', async () => {
    await releaseAll();
    await fire(inputs, 'carol');
    expect(captured.prompts[0]).toContain(PHRASE);
    await w.publish('bob', 'second', { title: 'Second', markdown: `${INJECTION} Again.` });
    await w.workspaceRisk({ on_shared_write: 'mark' });
    await fire({ prompt: 'Sum up.', input_keys: [`${ROOT}.shared.notes.second`] }, 'carol');
    expect(captured.prompts[1]).toContain(PHRASE);
  });

  it('ends with CONTENT_HELD when its prompt is held, and calls no model', async () => {
    await w.publish('bob', 'prompt', { prompt: INJECTION });
    const out = await fire({ prompt_key: `${ROOT}.shared.notes.prompt` }, 'carol');
    expect(out).toMatchObject({ ok: false, failure: { code: 'CONTENT_HELD' } });
    expect(captured.prompts).toEqual([]);
    expect((await fire({ prompt_key: `${ROOT}.shared.notes.prompt` }, 'alice')).ok).toBe(true);
  });
});

describe('the checks and the list of a workspace workflow', () => {
  const listStep = (doer: string): WorkflowStep => step({ prompt: 'Do {item}', result_to_key: `${ROOT}.shared.notes.out` }, doer,
    { for_each: { from_key: `${ROOT}.shared.notes.list`, as: 'item', max: 5 } } as never);
  const branches = async (doer: string): Promise<{ went: string; rs: WorkflowRunStep }> => {
    const s = listStep(doer);
    const run = runOf(s);
    run.steps.s!.state = 'pending';
    const ctx: SignalEvalCtx = buildEvalCtx(w.storage, w.config, ghii('carol'), run);
    return { went: await prepareBranches(run, s, undefined, ctx, NOW), rs: run.steps.s! };
  };

  it('a check that asks whether a record exists reads a held one as before', async () => {
    const ctx = buildEvalCtx(w.storage, w.config, ghii('carol'), runOf(step({ prompt: 'x' }, 'carol')));
    expect(await ctx.read(HELD)).toMatchObject({ key: HELD });
    expect((await ctx.listGlob(`${ROOT}.shared.notes.*`)).map((r) => r.key)).toContain(HELD);
  });

  it('a held list makes no branch for a member it is held from, and makes them for one who releases it', async () => {
    await w.publish('bob', 'list', [INJECTION, 'two']);
    const held = await branches('carol');
    expect(held.went).toBe('failed');
    expect(held.rs.failure).toMatchObject({ code: 'CONTENT_HELD' });
    expect(JSON.stringify(held.rs)).not.toContain(PHRASE);
    const kept = await branches('alice');
    expect(kept.went).toBe('go');
    expect(kept.rs.branches).toHaveLength(2);
  });

  it('an ordinary list makes its branches', async () => {
    await w.publish('bob', 'list', ['one', 'two']);
    expect((await branches('carol')).went).toBe('go');
  });
});

/** The organism search as the REST route and the MCP tool call it. `claude#carol` is carol's AI, `carol` carol in person. */
async function search(who: string, q: string): Promise<Array<{ id: string; title: string }>> {
  const organism = (await w.storage.getOrganism(ORG))!;
  const reader = who.startsWith('claude#') ? readerForAgent(w.deps, ghii(who)) : readerFor(w.deps, { sub: who, owner: who, roles: ['owner'], scopes: [] } as never);
  return (await searchOrganismContent(w.storage, w.config, organism, ghii(who), q, undefined, { reader })).results.map(({ id, title }) => ({ id, title }));
}

describe('the organism search for an AI', () => {
  it('gives no hit that rests on held words alone, and names a held document whose id was asked for', async () => {
    expect(await search('claude#carol', 'zebra')).toEqual([]);
    expect(await search('claude#carol', 'report')).toEqual([{ id: 'report', title: 'report' }]);
    expect(await search('claude#carol', 'invoices')).toEqual([{ id: 'plain', title: 'Plain' }]);
  });

  it('gives the hit of another member\'s copy that is not held, when a held copy at the same key matches better', async () => {
    const key = `${ROOT}.shared.notes.plan.latest`;
    await w.put(ghii('bob'), key, { title: 'zebra zebra', markdown: `zebra ${INJECTION} zebra zebra zebra` });
    await w.put(ghii('alice'), key, { title: 'Zebra plan', markdown: 'The zebra plan is on Monday.' }, { version: 2, updatedAt: '2030-01-01T00:00:00.000Z' });
    expect(await search('claude#carol', 'zebra')).toEqual([{ id: 'plan', title: 'Zebra plan' }]);
  });

  it('gives a person, the writer\'s AI and an approver\'s AI the hit with its title, and everybody after the release', async () => {
    for (const who of ['carol', 'claude#bob', 'claude#alice']) expect(await search(who, 'zebra')).toEqual([{ id: 'report', title: 'Zebra budget' }]);
    await releaseAll();
    expect(await search('claude#carol', 'zebra')).toEqual([{ id: 'report', title: 'Zebra budget' }]);
  });
});
