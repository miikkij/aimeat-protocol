/**
 * @file test/unit/workflow-paid-checks.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The checks a run pays for, and what decides a step without them (security review portion 39): a record
 *   is judged again only when it changed (F-d0051034e2), only a clear yes of the judge passes (F-a60adb26c9), the
 *   principal and the account are asked before a judge call (F-52b550b562), a hold whose work does not start goes back
 *   (F-b0ca80bb28), a preflight sends no notice (F-ba3f5a4bbc), and a workspace that requires the agent's model gets
 *   it, whichever way the output is found (F-db5fb05362, F-70a0d9df8a).
 * @usage cd aimeat && pnpm exec vitest run test/unit/workflow-paid-checks.test.ts
 * @version-history
 *   v1.0.0 -- 2026-12-23 -- Initial.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

const model = vi.hoisted(() => ({ prompts: [] as string[], answer: (() => '{"ok":true,"reason":"r"}') as (n: number) => string, costUsd: 0.01 }));
const rule = vi.hoisted(() => ({ value: 'optional' }));
vi.mock('../../src/services/ai/completion.js', async importOriginal => ({
  ...await importOriginal<typeof import('../../src/services/ai/completion.js')>(),
  prepareAiCall: async (_s: unknown, _c: unknown, _p: string, o: { model?: string }) => ({ model: o.model ?? 'paid/limited', allowFallback: false, candidates: [] }),
  completeForOwner: async (_s: unknown, _c: unknown, _p: string, o: { prompt: string }) => {
    model.prompts.push(o.prompt);
    return { content: model.answer(model.prompts.length), model: 'm', usage: { costUsd: model.costUsd } };
  },
}));
vi.mock('../../src/services/notify.js', () => ({ notify: vi.fn(async () => undefined) }));
vi.mock('../../src/services/workspace/meta.js', async importOriginal => ({
  ...await importOriginal<typeof import('../../src/services/workspace/meta.js')>(), readWorkflowAgentModelRule: async () => rule.value,
}));
import { notify } from '../../src/services/notify.js';
import { workflowUnit, agentStep, aiStep, has, llm, until, pause, NODE } from '../helpers/workflow-engine-unit.js';
import { preflightWorkflow } from '../../src/services/workflow/preflight.js';
import { writeCatalog } from '../../src/services/ai/catalog/store.js';
import type { WorkflowRun } from '../../src/models/workflow-schemas.js';

const ALICE = `alice@${NODE}`;
const BOT = `bot#${ALICE}`;
const approved = { llm: { approved: true } } as never;
const sent = (minutes = 1) => ({ state: 'dispatched' as const, startedAt: new Date(Date.now() - minutes * 60_000).toISOString() });
type Unit = ReturnType<typeof workflowUnit>;
const account = async (w: Unit, extra: Record<string, unknown> = {}) => {
  await w.storage.createOwner({ name: 'alice', publicKey: 'pk', createdAt: '2026-01-01T00:00:00.000Z', roles: ['owner'] } as never);
  await w.storage.updateOwner('alice', extra as never);
};
const FULL = ['memory:read', 'memory:read-as-owner', 'memory:write', 'memory:write-as-owner', 'work:request', 'ai:use'];
const OFF = { disabledAt: '2026-12-22T00:00:00.000Z' };
const agent = (w: Unit, scopes: string[]) => w.storage.createAgent({
  name: 'bot', owner: 'alice', gaii: BOT, publicKey: 'pk-bot', trustScore: 50, morselBalance: 0, capabilities: [], defaultScopes: scopes,
  createdAt: '2026-01-02T00:00:00.000Z', lastSeen: '2026-01-02T00:00:00.000Z', registeredBy: 'alice',
} as never);
const asBot = { principal: { kind: 'agent', id: BOT } } as unknown as Partial<WorkflowRun>;

beforeEach(() => { model.prompts = []; model.answer = () => '{"ok":true,"reason":"r"}'; model.costUsd = 0.01; rule.value = 'optional'; vi.mocked(notify).mockClear(); });

describe('F-d0051034e2: a record is judged once per version', () => {
  it('DENIAL: the watchdog asks the model about an unchanged record once, and again when the record changes', async () => {
    const w = workflowUnit();
    model.answer = () => '{"ok":false,"reason":"too short"}';
    await w.put('text', 'short');
    await w.seed({ steps: [agentStep('s', { success_signal: llm('text') })], states: { s: sent() }, def: approved });
    for (let i = 0; i < 4; i++) await w.engine.sweep();
    expect(model.prompts).toHaveLength(1);
    expect((await w.read()).steps.s!.state).toBe('dispatched');
    model.answer = () => '{"ok":true,"reason":"good"}';
    await w.put('text', 'a longer text');
    await w.engine.sweep();
    expect(model.prompts).toHaveLength(2);
    expect((await w.read()).status).toBe('done');
  });

  it('usage: another question about the same record, and the same question about another record, are asked', async () => {
    const w = workflowUnit();
    model.answer = () => '{"ok":false,"reason":"no"}';
    await w.put('one', 'x'); await w.put('two', 'x');
    await w.seed({ steps: [agentStep('s', { success_signal: { any: [llm('one'), llm('one', 'Is it long?'), llm('two')] } as never })], states: { s: sent() }, def: approved });
    await w.engine.sweep(); await w.engine.sweep();
    expect(model.prompts).toHaveLength(3);
  });
});

describe('F-a60adb26c9: only a clear yes passes', () => {
  const judged = async (answer: (n: number) => string, def: unknown = approved, text: unknown = 'the text') => {
    const w = workflowUnit();
    model.answer = answer;
    await w.put('text', text);
    await w.seed({ steps: [agentStep('s', { success_signal: llm('text') })], states: { s: sent() }, def: def as never });
    await w.engine.sweep();
    return (await w.read()).steps.s!;
  };
  it.each([
    ['no JSON', 'Certainly, here is what I think of it.'], ['ok as text', '{"ok":"false","reason":"r"}'], ['ok 0', '{"ok":0}'], ['ok null', '{"ok":null}'], ['no ok', '{"reason":"r"}'],
  ])('DENIAL: an answer with %s passes nothing', async (_what, answer) => {
    const s = await judged(() => answer);
    expect(s.state).toBe('dispatched');
    expect(model.prompts).toHaveLength(2);
  });

  it('usage: an unreadable answer is asked for once more, and a clear yes then passes', async () => {
    expect((await judged(n => (n === 1 ? 'hm' : 'Here: {"ok":true,"reason":"good"}'))).state).toBe('green');
    expect(model.prompts).toHaveLength(2);
  });

  it('usage: a first question that takes the run past its cap is not repeated, and the check passes by the cap\'s rule', async () => {
    const s = await judged(() => 'hm', { ...(approved as object), maxCostUsd: 0.005 });
    expect(model.prompts).toHaveLength(1);
    expect(s.state).toBe('green');
    expect(s.judged).toBeUndefined();
  });

  it('usage: a node whose model is not there, and a workflow with no consent, pass as documented', async () => {
    expect((await judged(() => { throw new Error('no key'); })).state).toBe('green');
    model.prompts = [];
    expect((await judged(() => '{"ok":false}', {})).state).toBe('green');
    expect(model.prompts).toHaveLength(0);
  });

  it('DENIAL: the text is sent as data apart from the question, and a verdict on a cut text says it was cut', async () => {
    const s = await judged(() => '{"ok":true,"reason":"good"}', approved, 'a'.repeat(25_000));
    expect(JSON.stringify(s.outputObserved)).toMatch(/20000 of 25000 characters/);
    expect(model.prompts[0]).toMatch(/Is it good\?/);
    expect(model.prompts[0]).toMatch(/data/i);
  });
});

describe('F-52b550b562: who a judge call is made for', () => {
  const seeded = async (scopes: string[], owner: Record<string, unknown> = {}) => {
    const w = workflowUnit();
    await account(w, owner); await agent(w, scopes);
    await w.put('text', 'the text');
    await w.seed({ steps: [agentStep('s', { when: llm('text') })], def: approved, run: asBot });
    await w.engine.sweep();
    return w;
  };
  it('DENIAL: a run whose agent lost ai:use asks no judge, and ends refused with the reason', async () => {
    const w = await seeded(FULL.filter(s => s !== 'ai:use'));
    expect(model.prompts).toHaveLength(0);
    const run = await w.read();
    expect(run.status).toBe('refused');
    expect(run.reason).toContain('ai:use');
  });

  it('DENIAL: a deactivated account\'s run asks no judge and keeps waiting; it goes on after the reactivation', async () => {
    const w = await seeded(FULL, OFF);
    expect(model.prompts).toHaveLength(0);
    expect((await w.read()).steps.s!.state).toBe('pending');
    await w.storage.updateOwner('alice', { disabledAt: null } as never);
    await w.engine.sweep();
    expect(model.prompts).toHaveLength(1);
  });

  it('usage: an agent that holds the word has its checks judged', async () => {
    await seeded(FULL);
    expect(model.prompts).toHaveLength(1);
  });
});

describe('F-b0ca80bb28: a hold whose work does not start goes back', () => {
  const root = { runId: 'root', workflowId: 'root', holderGhii: ALICE };
  const tree = async (scopes: string[], owner: Record<string, unknown> = {}) => {
    const w = workflowUnit();
    await account(w, owner); await agent(w, scopes);
    await w.seed({ workflowId: 'root', runId: 'root', steps: [agentStep('kid')], states: { kid: sent(0) }, def: { maxCostUsd: 1 } as never });
    await w.seed({ workflowId: 'kid', runId: 'kid', steps: [aiStep('a')], states: { a: { estimateUsd: 0.4 } }, run: { ...asBot, parent: { ...root, stepId: 'kid', call: 0, depth: 1, root } } as never });
    return w;
  };
  const holds = async (w: Unit) => Object.keys(((await w.read('root', 'root')) as WorkflowRun & { treeLedger?: { holds: object } }).treeLedger?.holds ?? {});

  it('DENIAL: a sub-workflow run refused before its paid step leaves no hold in the tree, nor does one that waits for its account', async () => {
    const w = await tree(FULL.filter(s => s !== 'ai:use'));
    await w.engine.sweep();
    expect((await w.read('kid', 'kid')).status).toBe('refused');
    expect(await holds(w)).toEqual([]);
    const off = await tree(FULL, OFF);
    await off.engine.sweep();
    expect((await off.read('kid', 'kid')).steps.a!.state).toBe('pending');
    expect(await holds(off)).toEqual([]);
    expect(model.prompts).toHaveLength(0);
  });

  it('usage: a paid step of a sub-workflow is held, asked and settled in the tree', async () => {
    const w = await tree(FULL);
    await w.engine.sweep();
    expect(await until(async () => (await w.read('kid', 'kid')).status === 'done')).toBe(true);
    await pause(20);
    const ledger = ((await w.read('root', 'root')) as WorkflowRun & { treeLedger?: { holds: object; spentUsd: number } }).treeLedger!;
    expect(ledger.holds).toEqual({});
    expect(ledger.spentUsd).toBeCloseTo(0.01, 9);
  });
});

describe('F-ba3f5a4bbc: a preflight tells nobody', () => {
  it('DENIAL: a judge call that does not fit the limit is not asked, and no notice goes out for a run that does not exist', async () => {
    const w = workflowUnit();
    const caps = { textIn: true, imageIn: false, fileIn: false, audioIn: false, videoIn: false, textOut: true, imageOut: false, audioOut: false, tools: false, reasoning: false, structuredOutput: false, embeddings: false, speech: false, transcription: false };
    await writeCatalog(w.storage, w.config, [{ type: 'openrouter', id: 'paid/limited', name: 'p', limits: { output: 16000 }, price: { inPerMtok: 1, outPerMtok: 10 }, status: 'active', sources: ['models.dev'], seenAt: '2026-12-09T00:00:00.000Z', caps }] as never,
      { snapshot: 'catalog@2026-12-09', refreshedAt: '2026-12-09T00:00:00.000Z', origin: 'refresh', sources: {}, sizes: {} } as never);
    await w.put('openrouter.settings', { model: 'paid/limited' });
    await w.put('out.b', 'the text');
    expect(await w.save('wf', [aiStep('a'), aiStep('b', { after: ['a'], success_signal: llm('out.b') })], {
      llm: { approved: true }, maxCostUsd: 0.001, loops: [{ id: 'l', kind: 'while', first: 'a', last: 'b', max: 2, while: { kind: 'deterministic', key: 'go', op: 'exists' } }],
    })).toMatchObject({ ok: true });
    vi.mocked(notify).mockClear();
    const p = await preflightWorkflow({ storage: w.storage, config: w.config, engine: w.engine }, w.owner, 'alice', 'wf', {}, { roles: ['owner'], scopes: [] });
    expect(p.ok).toBe(true);
    expect(model.prompts).toHaveLength(0);
    await pause(20);
    expect(vi.mocked(notify)).not.toHaveBeenCalled();
  });
});

describe('F-db5fb05362, F-70a0d9df8a: a workspace that requires the agent\'s model', () => {
  const scope = { organism: 'org-1', ws: 'ws-1', id: 'wf', version: 1, publishedBy: ALICE };
  const OUT = 'organism.org-1.w.ws-1.texts.one';
  const task = (id: string, extra: Record<string, unknown> = {}) => ({
    id, agentGaii: BOT, ownerGaii: ALICE, title: 't', description: 'd', rules: [], verification: { userExpects: '', technicalChecks: [] }, todos: [], status: 'in-progress',
    scope: [{ name: 'workflow-run', value: 'wf/r1', description: 's' }, { name: 'workflow-holder', value: ALICE, description: '' }],
    createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(), ...extra,
  });
  const branch = (index: number) => ({ index, item: `i${index}`, state: 'dispatched', startedAt: new Date().toISOString(), taskIds: [`t${index}`] });
  const shapes = {
    'an agent step': { step: agentStep('s', { success_signal: has(OUT) }), state: { ...sent(), taskIds: ['t0'] } },
    'a branch of a fan-out': {
      step: agentStep('s', { success_signal: has(OUT), for_each: { from_var: 'list', as: 'x', max: 2 } } as never),
      state: { ...sent(), taskIds: ['t0'], branches: [branch(0)] },
    },
  } as const;
  const found = async (shape: keyof typeof shapes, minutes = 1) => {
    const w = workflowUnit();
    await w.storage.createAgentTask(task('t0') as never);
    await w.put(`${OUT}.latest`, { text: 'done' });
    const { step, state } = shapes[shape];
    const startedAt = sent(minutes).startedAt;
    await w.seed({ steps: [step], vars: { list: 'i0' }, def: { scope } as never, states: { s: { ...state, startedAt, ...('branches' in state ? { branches: state.branches.map(b => ({ ...b, startedAt })) } : {}) } as never } });
    await w.engine.sweep();
    return w;
  };
  const end = async (w: Unit, telemetry?: Record<string, unknown>) => {
    const t = await w.storage.updateAgentTask('t0', { status: 'done', ...(telemetry ? { telemetry } : {}) } as never);
    await w.engine.onTaskTerminal(t!, 'done');
    return (await w.read()).steps.s!;
  };

  it.each(Object.keys(shapes) as Array<keyof typeof shapes>)('DENIAL: %s with its output there and no model told waits for its task, which then has to tell it', async shape => {
    rule.value = 'required';
    const w = await found(shape);
    expect((await w.read()).steps.s!.state).toBe('dispatched');
    const s = await end(w);
    expect(s.state).toBe('output-red');
    expect(JSON.stringify(s)).toContain('AGENT_MODEL_REQUIRED');
  });

  it.each(Object.keys(shapes) as Array<keyof typeof shapes>)('usage: %s is green when its task ends and names the model', async shape => {
    rule.value = 'required';
    const w = await found(shape);
    expect((await end(w, { model: 'some/model' })).state).toBe('green');
  });

  it.each(Object.keys(shapes) as Array<keyof typeof shapes>)('DENIAL: %s whose task never ends says at its time limit that the model was not told', async shape => {
    rule.value = 'required';
    const s = (await (await found(shape, 120)).read()).steps.s!;
    expect(s.state).not.toBe('green');
    expect(JSON.stringify(s)).toContain('AGENT_MODEL_REQUIRED');
  });

  it.each(Object.keys(shapes) as Array<keyof typeof shapes>)('usage: %s in a workspace that does not require it is found by the watchdog as before', async shape => {
    expect((await (await found(shape)).read()).steps.s!.state).toBe('green');
  });
});
