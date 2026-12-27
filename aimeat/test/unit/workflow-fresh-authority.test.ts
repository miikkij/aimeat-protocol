/**
 * @file test/unit/workflow-fresh-authority.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What `fresh` may delete, and whose permission it takes (services/workflow/internal/fresh-clear.ts,
 *   fresh-keys.ts; security review portion 39, F-540bfd58ab, F-51baf01685): a key the workflow's own steps
 *   write is cleared under the permission that writes it, what a step's agent produced is cleared as that
 *   agent's own, any other key or pattern asks what DELETE /v1/memory/:key asks, and a `*` in a variable is a
 *   plain character. And a list or a loop condition read from a record costs the permission to read it
 *   (F-7ceb6034d2).
 * @usage cd aimeat && pnpm exec vitest run test/unit/workflow-fresh-authority.test.ts
 * @version-history
 *   v1.0.0 -- 2026-12-23 -- Initial.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

vi.mock('../../src/services/notify.js', () => ({ notify: vi.fn(async () => undefined) }));
import { functionNode, type FunctionNode } from './ai-functions/function-node.js';
import { notify } from '../../src/services/notify.js';
import { saveWorkflow, getWorkflow, defKey, type SaveResult } from '../../src/services/workflow/store.js';
import { missingStepScopes, type WorkflowCaller } from '../../src/services/workflow-authority/step-authority.js';
import { readRun } from '../../src/services/workflow-authority/run-store.js';
import type { WorkflowDef, WorkflowStep } from '../../src/models/workflow-schemas.js';

let n: FunctionNode;
let alice: string;
beforeEach(async () => { vi.mocked(notify).mockClear(); n = functionNode(); alice = await n.account('alice'); });
afterEach(() => { n.close(); });

const exists = (key: string) => ({ kind: 'deterministic', key_glob: key, op: 'exists' });
const ask = (extra: Record<string, unknown> = {}, action: Record<string, unknown> = {}) => ({
  id: 'ask', description: 'ask', required_to_function: 'none',
  action: { kind: 'human-input', question: { prompt: 'Go on?', options: [{ id: 'yes', label: 'Yes' }, { id: 'no', label: 'No' }] }, ...action }, ...extra,
});
const body = (steps: unknown[], extra: Record<string, unknown> = {}) => ({
  title: 'wf', description: 'wf', trigger: { kind: 'manual' }, vars: [], on_step_fail: 'inspect', fresh: true, steps, ...extra,
});
const owner: WorkflowCaller = { roles: ['owner'], scopes: [] };
const agentOf = (principal: string, scopes: string[]): WorkflowCaller => ({ roles: ['agent'], scopes, principal });
const save = (b: unknown, caller: WorkflowCaller, id = 'wf'): Promise<SaveResult> =>
  saveWorkflow(n.storage, n.config, alice, 'alice', id, b, caller.principal ?? alice, caller);
const start = (caller?: WorkflowCaller, extra: Record<string, unknown> = {}, id = 'wf') =>
  n.engine.startRun(alice, 'alice', id, { mode: 'full-live', ...(caller ? { caller } : {}), ...extra });
const put = async (key: string, value: unknown = 'x', who = alice): Promise<void> => {
  const at = new Date().toISOString();
  await n.storage.setMemory({ key, ownerGaii: who, value, visibility: 'private', tags: [], ttlHours: null, version: 1, createdAt: at, updatedAt: at });
};
const there = async (key: string, who = alice): Promise<boolean> => !!await n.storage.getMemory(who, key);

const READS = ['workflow:read', 'workflow:write', 'memory:read', 'memory:read-as-owner'];
const DELETES = ['memory:delete', 'memory:write-as-owner'];

describe('F-540bfd58ab: fresh asks what a delete of the same record asks', () => {
  it('DENIAL: an agent and an app that hold only the read permissions do not save it, and no record goes', async () => {
    await put('notes.private');
    const bot = await n.agent('bot', 'alice', READS);
    const b = body([ask({ success_signal: exists('*') })]);
    const byAgent = await save(b, agentOf(bot, READS));
    expect(byAgent.denied?.needed).toEqual(DELETES);
    expect(byAgent.denied?.message).toContain('fresh');
    const byApp = await save(b, { roles: ['app'], scopes: ['workflow:write', 'memory:read'], principal: alice, appGrant: 'g1' });
    expect(byApp.denied?.needed).toEqual(['memory:delete']);
    // Saved by the owner, started by the agent: the starter answers for it.
    expect((await save(b, owner)).ok).toBe(true);
    const r = await start(agentOf(bot, READS));
    expect('denied' in r ? r.denied?.needed : r).toEqual(DELETES);
    expect(await there('notes.private')).toBe(true);
  });

  it('DENIAL: a workflow saved before by an agent without the permission is stopped at its trigger, and the owner is asked', async () => {
    await put('notes.private');
    const bot = await n.agent('bot', 'alice', READS);
    expect((await save(body([ask({ success_signal: exists('notes.*') })]), owner)).ok).toBe(true);
    const rec = (await n.storage.getMemory(alice, defKey('wf')))!;
    await n.storage.setMemory({ ...rec, value: { ...(rec.value as WorkflowDef), savedBy: { kind: 'agent', id: bot } } });
    const r = await start();
    expect(r).toMatchObject({ skipped: true, refused: expect.stringContaining('"memory:delete", "memory:write-as-owner"') });
    expect(vi.mocked(notify)).toHaveBeenCalledTimes(1);
    expect(vi.mocked(notify).mock.calls[0]![2]).toMatchObject({ type: 'workflow_run_refused', actions: [{ id: 'run-as-me' }, { id: 'approve-again' }] });
    expect(await there('notes.private')).toBe(true);
  });

  it('DENIAL: a pattern leaves the records no delete by key removes, whoever starts the run', async () => {
    const kept = ['classification.policy.main', 'openrouter.apikey', 'commerce.agent-limits'];
    for (const key of kept) await put(key, { v: 1 });
    await put('notes.a');
    expect((await save(body([ask({ success_signal: exists('*') })]), owner)).ok).toBe(true);
    const r = await start(owner);
    expect('runId' in r && !r.skipped).toBe(true);
    for (const key of ['classification.policy.main', 'openrouter.apikey']) expect(await there(key), key).toBe(true);
    // The workflow's own definition is under workflows., which the workflow service alone removes.
    expect(await getWorkflow(n.storage, alice, 'wf')).not.toBeNull();
    expect(await there('notes.a')).toBe(false);
  });

  it('DENIAL: an agent that may delete still leaves the reserved keys it may not write', async () => {
    const bot = await n.agent('bot', 'alice', [...READS, ...DELETES]);
    await put('ai-usage.limits', { v: 1 });
    await put('notes.a');
    const caller = agentOf(bot, [...READS, ...DELETES]);
    expect((await save(body([ask({ success_signal: exists('*') })]), caller)).ok).toBe(true);
    await start(caller);
    expect(await there('ai-usage.limits')).toBe(true);
    expect(await there('notes.a')).toBe(false);
  });

  it('usage: the owner in person clears what the workflow checks, their agents\' and connected apps\' copies too, into the bin', async () => {
    const bot = await n.agent('bot', 'alice', []);
    await put('article.a'); await put('article.b', 'x', bot); await put('other.c');
    expect((await save(body([ask({ success_signal: exists('article.*') })]), owner)).ok).toBe(true);
    await start(owner);
    expect([await there('article.a'), await there('article.b', bot), await there('other.c')]).toEqual([false, false, true]);
    expect((await n.storage.listDeletedMemory(alice)).map(r => r.key)).toContain('article.a');
  });

  it('usage: an agent and an app that hold the permissions keep clearing by pattern', async () => {
    const all = [...READS, ...DELETES];
    const bot = await n.agent('bot', 'alice', all);
    const grant = await n.appGrant('app', 'alice', ['workflow:write', 'memory:read', 'memory:delete']);
    for (const caller of [agentOf(bot, all), { roles: ['app'], scopes: ['workflow:write', 'memory:read', 'memory:delete'], principal: alice, appGrant: grant }]) {
      await put('article.a'); await put('article.b', 'x', bot);
      expect((await save(body([ask({ success_signal: exists('article.*') })], { parallel: false }), caller)).ok).toBe(true);
      const r = await start(caller, { eachEvent: true });
      expect('runId' in r && !r.skipped).toBe(true);
      expect([await there('article.a'), await there('article.b', bot)]).toEqual([false, false]);
    }
  });

  it('usage: a key the workflow\'s own step writes is cleared with no permission beside the step\'s', async () => {
    const bot = await n.agent('bot', 'alice', READS);
    await put('answers.today', 'the answer of yesterday');
    await put('answers.other');
    const caller = agentOf(bot, READS);
    // The check the author wrote reads the same key, and a later step reads it too.
    const steps = [
      ask({ success_signal: { kind: 'deterministic', key: 'answers.today', path: 'pick', op: 'json_field' } }, { answer_to_key: 'answers.today' }),
      { ...ask({ success_signal: exists('answers.today'), after: ['ask'] }), id: 'again' },
    ];
    expect((await save(body(steps), caller)).errors ?? []).toEqual([]);
    const r = await start(caller);
    expect('runId' in r && !r.skipped).toBe(true);
    expect([await there('answers.today'), await there('answers.other')]).toEqual([false, true]);
  });
});

describe('F-540bfd58ab: what a step\'s agent produced is cleared as that agent\'s own', () => {
  const WORDS = [...READS, 'work:request'];
  const offer = (over: Record<string, unknown> = {}) => ({
    id: 'write', title: 'Write', ask: 'write', deliverable: { format: 'document', location: { key: 'news.latest' } },
    required_to_function: 'none', success_signal: exists('news.*'), ...over,
  });
  const steps = [{ id: 'write', description: 'write', agent: 'writer', offer: 'write', required_to_function: 'none', timeout_min: 10 }];
  const seed = async (writerScopes: string[]) => {
    const writer = await n.agent('writer', 'alice', writerScopes);
    const starter = await n.agent('bot', 'alice', WORDS);
    await put('agents.writer.offers', { offers: [offer()] }, writer);
    await put('news.latest', 'old', writer); await put('news.b', 'old', writer);
    await put('news.latest', 'old'); await put('news.mine', 'the owner\'s own');
    return { writer, caller: agentOf(starter, WORDS) };
  };

  it('DENIAL: an offer that names the owner\'s records does not make them the workflow\'s to delete', async () => {
    const { writer, caller } = await seed(['memory:write']);
    expect((await save(body(steps), caller)).errors ?? []).toEqual([]);
    const r = await start(caller);
    expect('runId' in r && !r.skipped).toBe(true);
    expect([await there('news.latest'), await there('news.mine')]).toEqual([true, true]);
    // usage: the agent's own earlier output goes, with no permission the workflow did not cost before.
    expect([await there('news.latest', writer), await there('news.b', writer)]).toEqual([false, false]);
    // The offer itself is no output.
    expect(await there('agents.writer.offers', writer)).toBe(true);
  });

  it('usage: the deliverable an agent writes as the owner is cleared under the permission it is written with', async () => {
    const { caller } = await seed(['memory:write', 'memory:write-as-owner']);
    expect((await save(body(steps), caller)).ok).toBe(true);
    await start(caller);
    expect([await there('news.latest'), await there('news.mine')]).toEqual([false, true]);
  });

  it('DENIAL: a check the author put over the agent\'s offer asks the permission', async () => {
    const { writer, caller } = await seed(['memory:write']);
    await put('diary.a', 'x', writer);
    const r = await save(body([{ ...steps[0], success_signal: exists('diary.*') }]), caller);
    expect(r.denied?.needed).toEqual(DELETES);
    expect(await there('diary.a', writer)).toBe(true);
  });
});

describe('F-51baf01685: a `*` in a variable is a plain character', () => {
  const vars = [{ name: 'order', type: 'string', description: 'the order' }];

  it('DENIAL: a key whose variable is a star deletes the one record of that name', async () => {
    for (const key of ['orders.1.result', 'orders.2.result', 'orders.*.result']) await put(key);
    const signal = { kind: 'deterministic', key: 'orders.{order}.result', op: 'exists' };
    expect((await save(body([ask({ success_signal: signal })], { vars }), owner)).errors ?? []).toEqual([]);
    await start(owner, { vars: { order: '*' } });
    expect([await there('orders.1.result'), await there('orders.2.result'), await there('orders.*.result')]).toEqual([true, true, false]);
  });

  it('DENIAL: beside the author\'s own star, the variable\'s star matches itself alone', async () => {
    for (const key of ['orders.1.a', 'orders.*.a', 'orders.*.b']) await put(key);
    expect((await save(body([ask({ success_signal: exists('orders.{order}.*') })], { vars }), owner)).ok).toBe(true);
    await start(owner, { vars: { order: '*' } });
    expect([await there('orders.1.a'), await there('orders.*.a'), await there('orders.*.b')]).toEqual([true, false, false]);
  });

  it('usage: a variable and the author\'s star together clear as before', async () => {
    for (const key of ['orders.7.a', 'orders.7.b', 'orders.8.a']) await put(key);
    expect((await save(body([ask({ success_signal: exists('orders.{order}.*') })], { vars }), owner)).ok).toBe(true);
    await start(owner, { vars: { order: '7' } });
    expect([await there('orders.7.a'), await there('orders.7.b'), await there('orders.8.a')]).toEqual([false, false, true]);
  });
});

describe('F-7ceb6034d2: a list and a loop condition read from a record cost the permission to read it', () => {
  const need = (def: { steps: unknown[]; loops?: unknown[] }, roles = ['agent'], mode: 'save' | 'full' | 'signals-only' = 'save') =>
    missingStepScopes(def as never, { roles, scopes: ['workflow:write'] }, mode).map(m => m.scope);
  const child = (forEach: Record<string, unknown>): Partial<WorkflowStep> => ({
    id: 'c', description: 'c', action: { kind: 'workflow', workflow: 'child', vars: { x: '{item}' } }, for_each: { as: 'item', max: 5, ...forEach },
  } as unknown as WorkflowStep);
  const loop = (extra: Record<string, unknown>) => ({ steps: [ask()], loops: [{ id: 'l', first: 'ask', last: 'ask', max: 3, ...extra }] });

  it('DENIAL: for_each.from_key asks memory:read, and memory:read-as-owner of an agent', () => {
    expect(need({ steps: [child({ from_key: 'private.list' })] })).toEqual(['memory:read', 'memory:read-as-owner']);
    expect(need({ steps: [child({ from_key: 'private.list' })] }, ['app'])).toEqual(['memory:read']);
  });

  it('DENIAL: a while condition asks the same, and the save refuses an agent without it', async () => {
    const l = loop({ kind: 'while', while: { kind: 'deterministic', key: 'private.x', path: 'a', op: 'json_field', equals: 1 } });
    expect(need(l)).toEqual(['memory:read', 'memory:read-as-owner']);
    expect(need(l, ['agent'], 'full')).toEqual(['memory:read', 'memory:read-as-owner']);
    const bot = await n.agent('bot', 'alice', ['workflow:read', 'workflow:write']);
    const r = await save({ ...body([]), ...l, fresh: false }, agentOf(bot, ['workflow:read', 'workflow:write']));
    expect(r.denied?.needed).toEqual(['memory:read', 'memory:read-as-owner']);
    expect(r.denied?.message).toContain('loop "l"');
    expect((await save({ ...body([]), ...l, fresh: false }, agentOf(bot, READS))).errors ?? []).toEqual([]);
  });

  it('usage: a list from a variable, a for loop and a check that dispatches nothing ask nothing new', () => {
    expect(need({ steps: [child({ from_var: 'list' })] })).toEqual([]);
    expect(need(loop({ kind: 'for', count: 2 }))).toEqual([]);
    expect(need({ steps: [child({ from_key: 'private.list' })] }, ['agent'], 'signals-only')).toEqual([]);
  });

  it('usage: the owner in person starts one as before', async () => {
    expect((await save(body([ask()], { fresh: false }), owner)).ok).toBe(true);
    const r = await start(owner);
    expect((await readRun(n.storage, alice, 'wf', (r as { runId: string }).runId))?.status).toBe('waiting-step');
  });
});
