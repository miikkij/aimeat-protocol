/**
 * @file test/unit/workflow-list-label.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The classification label of the record a fan-out step reads its list from (`for_each.from_key`)
 *   is asked twice: when the step reads the list, for the principal the run acts for (security review portion
 *   39, coherence C3), and when the run is shown, for whoever reads it (C4). A run holds the list's items in its
 *   branches, in the keys they complete and in the variables of the child runs they start, and a step's failure
 *   message can quote a record the step read.
 *
 *   USE KEPT: a run the owner started, an agent the label does not limit, and every run on a node without
 *   classification read and show the list as before.
 * @usage cd aimeat && pnpm exec vitest run test/unit/workflow-list-label.test.ts
 * @version-history
 *   v1.0.0 -- 2026-12-23 -- Initial.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

const asked = vi.hoisted(() => ({ prompts: [] as string[] }));
vi.mock('../../src/services/ai/completion.js', async importOriginal => ({
  ...await importOriginal<typeof import('../../src/services/ai/completion.js')>(),
  completeForOwner: async (_s: unknown, _c: unknown, _p: string, o: unknown) => {
    asked.prompts.push(JSON.stringify(o));
    return { content: 'written', model: 'stub/model', usage: { costUsd: 0.01, totalTokens: 1 } };
  },
}));
vi.mock('../../src/services/notify.js', () => ({ notify: vi.fn(async () => undefined) }));
import { workflowUnit, aiStep, until } from '../helpers/workflow-engine-unit.js';
import { getRun, listRuns } from '../../src/services/workflow/store.js';
import { appendRunLog } from '../../src/services/workflow/internal/run-log.js';
import { readRunLog } from '../../src/services/workflow/run-log-export.js';
import { saveRun } from '../../src/services/workflow-authority/run-store.js';
import { startChild,type ChildDeps } from '../../src/services/workflow/internal/engine-child.js';
import { memoryTarget } from '../../src/services/classification/labels.js';
import { readerForAgent, readerFor } from '../../src/services/classification/reader.js';
import type { AgentRecord } from '../../src/storage/interface.js';
import type { WorkflowRun, WorkflowRunStep, WorkflowSaver, WorkflowStep } from '../../src/models/workflow-schemas.js';

/** A whole node id: an agent's clearance is found by its identity, which a node id without a hyphen does not make. */
const NODE = 'unit-node';
const ALICE = `alice@${NODE}`;
const BOT = `bot#alice@${NODE}`;
const LIST = 'customers.list';
const OWNER_RUN: WorkflowSaver = { kind: 'owner', id: ALICE };
const BOT_RUN: WorkflowSaver = { kind: 'agent', id: BOT };
type Unit = ReturnType<typeof workflowUnit>;

beforeEach(() => { asked.prompts.length = 0; });

/** A node whose record `customers.list` has a label above the clearance of alice's agent `bot`. `labels` off: a node without classification. */
async function node(labels = true): Promise<Unit> {
  const w = workflowUnit({ config: { nodeId: NODE, classificationMode: labels ? 'all' : 'off', agentClearanceDefault: '', baseUrl: 'https://node.example.test' } as never });
  const at = new Date().toISOString();
  await w.storage.createAgent({
    name: 'bot', owner: 'alice', gaii: BOT, capabilities: [], publicKey: 'pk', trustScore: 0, morselBalance: 0,
    createdAt: at, lastSeen: at, defaultScopes: ['*', 'memory:read-as-owner'], clearance: 'sisainen',
  } as AgentRecord);
  await w.put(LIST, ['Erin Smith', 'Dave Jones']);
  await w.put('open.list', ['Erin Smith', 'Dave Jones']);
  const t = memoryTarget(ALICE, LIST);
  await w.storage.putContentLabel({
    ...t, id: `row-${t.key}`, ownerGaii: null, label: 'luottamuksellinen', source: 'human', locked: true,
    suggestion: null, justification: null, humanSaid: null, history: [], setBy: ALICE, updatedAt: at,
  });
  return w;
}

const fan = (from_key: string): WorkflowStep => aiStep('write', {
  for_each: { from_key, as: 'customer', max: 9 }, action: { kind: 'ai', prompt: 'Write to {customer}.', result_to_key: 'out.{customer}' },
} as never);
const reads = (key: string): WorkflowStep => aiStep('write', { action: { kind: 'ai', prompt: 'Write.', input_keys: [key], result_to_key: 'out.write' } } as never);

describe('C3: whose label the list of a fan-out is read with', () => {
  /** One run of `step` for `principal`, to its end. */
  async function run(w: Unit, step: WorkflowStep, principal: WorkflowSaver): Promise<WorkflowRun> {
    await w.seed({ steps: [step], run: { principal } });
    await w.engine.kick(ALICE, 'wf');
    expect(await until(async () => !['running', 'waiting-step'].includes((await w.read()).status))).toBe(true);
    return w.read();
  }

  it('DENIAL: a list hidden from the agent the run acts for stops the step, as the same record in input_keys does', async () => {
    for (const step of [reads(LIST), fan(LIST)]) {
      const r = await run(await node(), step, BOT_RUN);
      expect(asked.prompts).toEqual([]);
      expect(['input-red', 'output-red']).toContain(r.steps.write!.state);
      // One code, and a message that names the record and the agent whose limit it is.
      expect(r.steps.write!.failure).toMatchObject({ code: 'CLASSIFIED', message: expect.stringMatching(/bot.*customers\.list|customers\.list.*bot/s) });
      expect(JSON.stringify(r)).not.toContain('Erin Smith');
    }
  });

  it('usage: the owner\'s run reads the list, and so does the agent\'s run of a list with no label', async () => {
    for (const [key, principal] of [[LIST, OWNER_RUN], ['open.list', BOT_RUN]] as const) {
      asked.prompts.length = 0;
      const r = await run(await node(), fan(key), principal);
      expect(r.status, JSON.stringify(r.steps)).toBe('done');
      expect(asked.prompts.map(p => /Erin Smith|Dave Jones/.exec(p)?.[0]).sort()).toEqual(['Dave Jones', 'Erin Smith']);
    }
  });

  it('usage: on a node without classification the agent\'s run reads the list as before', async () => {
    expect((await run(await node(false), fan(LIST), BOT_RUN)).status).toBe('done');
    expect(asked.prompts).toHaveLength(2);
  });
});

describe('C4: who a run shows the items of the list to', () => {
  const branches = [{ index: 0, value: 'Erin Smith', state: 'green' as const }, { index: 1, value: 'Dave Jones', state: 'failed' as const, failure: { code: 'AI_STEP_FAILED', message: 'no answer about Dave Jones', at: 't' } }];
  const done: Partial<WorkflowRunStep> = { state: 'output-red', branches, reads: ['x'], writes: ['out.Erin Smith'], failure: { code: 'JOIN_UNREACHABLE', message: 'Dave Jones failed', at: 't' } as never };
  /** What each reader is shown of the run: alice's agent, and alice. */
  const views = async (w: Unit, wf = 'wf', id = 'r1') => {
    const deps = { storage: w.storage, config: w.config };
    const bot = () => readerForAgent(deps, BOT, ['*']);
    const alice = () => readerFor(deps, { sub: 'alice', owner: 'alice', roles: ['owner'], scopes: [] } as never);
    return {
      bot: (await getRun(w.storage, ALICE, wf, id, bot(), { asOwner: true }))!, botList: (await listRuns(w.storage, ALICE, wf, { reader: bot(), asOwner: true }))[0]!,
      alice: (await getRun(w.storage, ALICE, wf, id, alice(), { asOwner: true }))!,
    };
  };
  const names = /Erin Smith|Dave Jones/;

  it('DENIAL: a reader the label hides the list from gets no item, in the run and in the list of runs', async () => {
    const w = await node();
    await w.seed({ steps: [fan(LIST), aiStep('after')], states: { write: done, after: { state: 'green', writes: ['out.after'] } } });
    const v = await views(w);
    for (const shown of [v.bot, v.botList]) {
      expect(JSON.stringify(shown)).not.toMatch(names);
      // What happened stays: the states, the codes and the other step.
      expect(shown.steps.write).toMatchObject({ state: 'output-red', failure: { code: 'JOIN_UNREACHABLE' }, branches: [{ index: 0, state: 'green' }, { index: 1, state: 'failed', failure: { code: 'AI_STEP_FAILED' } }], writes: ['out.{customer}'] });
      expect(shown.steps.after).toMatchObject({ state: 'green', writes: ['out.after'] });
    }
  });

  it('usage: the owner, an agent whose list has no label, and a node without classification see every item', async () => {
    const labelled = await node();
    await labelled.seed({ steps: [fan(LIST)], states: { write: done } });
    expect((await views(labelled)).alice.steps.write).toEqual(expect.objectContaining({ branches, writes: ['out.Erin Smith'], failure: done.failure }));
    for (const [labels, key] of [[true, 'open.list'], [false, LIST]] as const) {
      const w = await node(labels);
      await w.seed({ steps: [fan(key)], states: { write: done } });
      const v = await views(w);
      for (const shown of [v.bot, v.botList]) expect(shown.steps.write).toEqual(expect.objectContaining({ branches, failure: done.failure }));
    }
  });

  /** A parent whose step starts a child for each customer, and the child of the first one, stored as the engine stores them. */
  async function family(w: Unit, key: string, how: 'now' | 'before'): Promise<void> {
    const each = { ...fan(key), id: 'each', action: { kind: 'workflow', workflow: 'child', vars: { customer: '{customer}' } } } as WorkflowStep;
    const child = [aiStep('letter', { action: { kind: 'ai', prompt: 'Write to {customer}.', result_to_key: 'out.{customer}' } } as never)];
    await w.save('child', child, { vars: [{ name: 'customer', type: 'string', description: 'c' }] });
    const parent = await w.seed({ workflowId: 'parent', runId: 'p1', steps: [each], states: { each: { state: 'dispatched', branches: [{ index: 0, value: 'Erin Smith', state: 'pending' }] } } });
    let ref: WorkflowRun['parent'];
    const deps = { storage: w.storage, config: w.config, childEnded: () => undefined, startRun: async (_g: string, _n: string, _w: string, o: { child?: { parent: WorkflowRun['parent'] } }) => { ref = o.child!.parent; return { runId: 'c1' }; } } as unknown as ChildDeps;
    await startChild(deps, ALICE, parent, each, 0);
    expect(ref).toMatchObject({ runId: 'p1', stepId: 'each', branch: 0 });
    // A child run stored before a run kept the list its item came from.
    if (how === 'before') delete (ref as { lists?: unknown }).lists;
    await w.seed({
      workflowId: 'child', runId: 'c1', steps: child, vars: { customer: 'Erin Smith', run: 'c1' }, run: { parent: ref },
      def: { vars: [{ name: 'customer', type: 'string', description: 'c' }] } as never, states: { letter: { state: 'green', writes: ['out.Erin Smith'] } },
    });
  }

  for (const how of ['now', 'before'] as const) {
    it(`DENIAL: a child run of a hidden list's item shows the item to nobody the label hides the list from (${how === 'now' ? 'a run started now' : 'a run stored before'})`, async () => {
      const w = await node();
      await family(w, LIST, how);
      const v = await views(w, 'child', 'c1');
      for (const shown of [v.bot, v.botList]) {
        expect(JSON.stringify(shown)).not.toMatch(names);
        expect(shown.steps.letter).toMatchObject({ state: 'green', writes: ['out.{customer}'] });
      }
      expect(v.alice.vars.customer).toBe('Erin Smith');
    });
  }

  it('usage: a child run of a list with no label shows its item to the agent', async () => {
    const w = await node();
    await family(w, 'open.list', 'now');
    expect((await views(w, 'child', 'c1')).bot.vars.customer).toBe('Erin Smith');
  });

  it('DENIAL: a failure message of a step that read a hidden record is withheld, and its code stays; usage: any other step\'s message is shown', async () => {
    const w = await node();
    const failure = (id: string) => ({ code: 'AI_STEP_FAILED', message: `${id}: the provider refused "Erin Smith"`, at: 't' });
    await w.seed({
      steps: [reads(LIST), { ...reads('open.list'), id: 'other' }],
      states: { write: { state: 'output-red', failure: failure('write') as never }, other: { state: 'output-red', failure: failure('other') as never } },
    });
    const v = await views(w);
    for (const shown of [v.bot, v.botList]) {
      expect(shown.steps.write!.failure).toMatchObject({ code: 'AI_STEP_FAILED', at: 't' });
      expect(shown.steps.write!.failure!.message).not.toMatch(names);
      expect(shown.steps.other!.failure).toEqual(failure('other'));
    }
    expect(v.alice.steps.write!.failure).toEqual(failure('write'));
  });

  it('DENIAL: the run\'s log withholds that message from the same reader, also of an attempt a later one replaced, and no hash confirms it; usage: the owner reads the log whole', async () => {
    const w = await node();
    const said = (id: string) => ({ code: 'AI_STEP_FAILED', message: `${id}: the provider refused "Erin Smith"`, at: 't' });
    const run = await w.seed({ steps: [{ ...reads('open.list'), id: 'other' }, reads(LIST)], run: { status: 'running' } });
    const log = async (fn: () => void) => { fn(); await appendRunLog(w, ALICE, run); await saveRun(w.storage, ALICE, run); };
    await log(() => { run.steps.other = { ...run.steps.other!, state: 'output-red', endedAt: 't', failure: said('other') as never }; });
    await log(() => { run.steps.write = { ...run.steps.write!, state: 'output-red', endedAt: 't', failure: said('write') as never }; });
    // Done again by hand: the step's own failure is gone, and the log keeps it.
    await log(() => { run.steps.write = { state: 'green', attempt: 1, reads: [], writes: [], endedAt: 't2' } as WorkflowRunStep; run.status = 'done'; run.endedAt = 't3'; });
    const deps = { storage: w.storage, config: w.config };
    const read = async (reader: ReturnType<typeof readerForAgent>) => (await readRunLog(w.storage, ALICE, 'wf', 'r1', { asOwner: true, reader }))!;
    const bot = await read(readerForAgent(deps, BOT, ['*']));
    const alice = await read(readerFor(deps, { sub: 'alice', owner: 'alice', roles: ['owner'], scopes: [] } as never));
    const failures = (l: typeof bot) => l.events.filter(e => e.kind === 'step-failed').map(e => (e.detail as { failure: { code: string; message: string } }).failure);
    expect(failures(alice).map(f => f.message)).toEqual([said('other').message, said('write').message]);
    expect(failures(bot).map(f => f.code)).toEqual(['AI_STEP_FAILED', 'AI_STEP_FAILED']);
    expect(failures(bot)[0]!.message).toBe(said('other').message);
    expect(failures(bot)[1]!.message).not.toMatch(names);
    expect(bot.chain).toEqual({ ok: true, broken_at: null });
    const at = bot.events.findIndex(e => e.kind === 'step-failed' && e.step_id === 'write');
    expect(bot.events.slice(at).map(e => e.hash)).toEqual(bot.events.slice(at).map(() => 'withheld'));
    expect(bot.events.slice(0, at)).toEqual(alice.events.slice(0, at));
    expect(alice.events.every(e => /^[0-9a-f]{64}$/.test(String(e.hash)))).toBe(true);
  });

  it('usage: the agent whose step was refused for the label is told so', async () => {
    const w = await node();
    const failure = { code: 'CLASSIFIED', message: '"customers.list" is hidden from bot, which this run acts for', at: 't' };
    await w.seed({ steps: [fan(LIST)], states: { write: { state: 'input-red', reads: [LIST], failure: failure as never } } });
    expect((await views(w)).bot.steps.write!.failure).toEqual(failure);
  });
});
