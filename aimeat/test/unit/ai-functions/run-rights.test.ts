/**
 * @file test/unit/ai-functions/run-rights.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description With whose rights an AI function runs, on each way it is started: a direct call, a
 *   background job and a schedule. The caller's own rights decide in all of them: an agent's job runs
 *   a workflow body with the permission words the agent holds, a function shared with the agent by
 *   name runs as the agent's job, and a function bound to an app runs when that app starts it.
 *   The workflow engine and the job service are the real ones; the model is a mock.
 * @usage cd aimeat && pnpm exec vitest run test/unit/ai-functions/run-rights.test.ts
 * @version-history
 *   v1.1.0 — 2026-12-23 — An agent's schedule does not store its output over a record of its owner (F-2ab1206f01).
 *   v1.0.0 — 2026-12-22 — Initial (security review portion 33, C1 and C4).
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

const model = vi.hoisted(() => ({ calls: 0 }));
vi.mock('../../../src/services/ai/completion.js', async (original) => ({
  ...await original<Record<string, unknown>>(),
  completeForOwner: vi.fn(async () => { model.calls++; return { content: '{"upper":"HI"}', model: 'stub/model', usage: { costUsd: 0, totalTokens: 1 } }; }),
}));

import { functionNode, defOf, sessionOf, refusalOf, type FunctionNode, NODE, BASE } from './function-node.js';
import { AiJobService } from '../../../src/services/ai-jobs/service.js';
import type { AiJobStartedBy } from '../../../src/services/ai-jobs/types.js';
import { runAiFunction } from '../../../src/services/ai-functions/run.js';
import { readRuns } from '../../../src/services/ai-functions/internal/trace.js';
import { runFunctionScheduleJob } from '../../../src/services/ai-functions/schedule-job.js';
import { createScheduleRecord } from '../../../src/services/schedule/write.js';
import { aiCallerOfPrincipal } from '../../../src/services/ai/caller-context.js';

const ALICE = `alice@${NODE}`;
const BOB = `bob@${NODE}`;
const APP = 'alice/shop.html';
let n: FunctionNode;
let jobs: AiJobService;

beforeEach(async () => {
  model.calls = 0;
  n = functionNode();
  await n.account('alice');
  await n.account('bob');
  jobs = new AiJobService(n.config, n.storage);
});
afterEach(() => { n.close(); });

/** A function whose body is a workflow that reads and writes alice's records. */
async function workflowFunction(name = 'shout') {
  const version = await n.workflow('alice', 'shout-wf', [{ id: 'say', action: { kind: 'ai', prompt: 'Say it.', result_to_key: 'shout.{run}' } }]);
  return n.plant('alice', defOf({ name, body: { kind: 'workflow', workflow: 'shout-wf', version, output_key: 'shout.{run}' } }));
}
const starterOf = (principal: string, scopes: string[], extra: Partial<AiJobStartedBy> = {}): AiJobStartedBy =>
  ({ principal, owner: principal.replace(/^.*#/, '').split('@')[0]!, roles: [principal.includes('#') ? 'agent' : 'owner'], scopes, ...extra });

/** Start the function as a job in `ownerGhii`'s space and read the job once it ended. */
async function jobOf(id: string, ownerGhii: string, startedBy: AiJobStartedBy) {
  const started = await jobs.startJob({ function: { id, input: { text: 'hi' } }, result_key: 'results.one' }, { ownerGhii, createdBy: startedBy.principal, startedBy });
  for (let i = 0; i < 200; i++) {
    const job = await jobs.getJob(ownerGhii, started.job_id);
    if (job && !['queued', 'running'].includes(job.state)) return job as { state: string; error?: { code: string; message: string; details?: Record<string, unknown> } };
    await new Promise(r => setTimeout(r, 25));
  }
  throw new Error('the job did not end');
}

describe('a job runs a workflow body with its starter\'s rights', () => {
  it('an agent without the words of the steps is refused as the direct call is, with the missing words and the approval address', async () => {
    const rec = await workflowFunction();
    const bot = await n.agent('bot', 'alice', ['ai:use', 'work:request']);
    const direct = await refusalOf(runAiFunction({ storage: n.storage, config: n.config },
      { session: sessionOf(bot), ai: aiCallerOfPrincipal(bot), aiAllowed: true }, rec, { text: 'hi' }));
    expect(direct).toMatchObject({ code: 'SCOPE_DENIED', details: { needed: ['memory:read', 'memory:read-as-owner'] } });

    const job = await jobOf(n.ref('alice', 'shout'), ALICE, starterOf(bot, ['ai:use', 'work:request']));
    expect(job.state).toBe('failed');
    expect(job.error).toMatchObject({ code: 'SCOPE_DENIED', details: { needed: ['memory:read', 'memory:read-as-owner'] } });
    expect(job.error!.message).toContain(BASE);
    expect(model.calls).toBe(0);
    expect(await n.storage.getMemory(ALICE, 'results.one')).toBeNull();
  });

  it('an agent that holds the words, and the owner in person, get the answer; the trace names who started it', async () => {
    await workflowFunction();
    const words = ['ai:use', 'work:request', 'memory:read', 'memory:read-as-owner'];
    const bot = await n.agent('bot', 'alice', words);
    expect(await jobOf(n.ref('alice', 'shout'), ALICE, starterOf(bot, words))).toMatchObject({ state: 'done' });
    expect((await n.storage.getMemory(ALICE, 'results.one'))?.value).toEqual({ upper: 'HI' });
    expect((await readRuns(n.storage, ALICE, 'shout')).map(r => r.caller)).toEqual([bot]);
    expect(await jobOf(n.ref('alice', 'shout'), ALICE, starterOf(ALICE, []))).toMatchObject({ state: 'done' });
  });
});

describe('a job and a schedule reach a function as the direct call does', () => {
  it('a function shared with the agent by name runs as the agent\'s job, and not as another agent\'s', async () => {
    const bot = await n.agent('bot', 'bob', ['ai:use']);
    const other = await n.agent('other', 'bob', ['ai:use']);
    await n.plant('alice', defOf({ name: 'shared', prompt: 'Say it.', visibility: { grants: [bot] } }));
    const id = n.ref('alice', 'shared');
    expect(await jobOf(id, BOB, starterOf(bot, ['ai:use']))).toMatchObject({ state: 'done' });
    expect((await n.storage.getMemory(BOB, 'results.one'))?.value).toEqual({ upper: 'HI' });
    const before = model.calls;
    expect(await refusalOf(jobOf(id, BOB, starterOf(other, ['ai:use'])))).toMatchObject({ code: 'NOT_FOUND' });
    expect(model.calls).toBe(before);
  });

  it('a private function bound to an app runs as a job of that app for the person using it, and not from another app', async () => {
    await n.plant('alice', defOf({ name: 'bound', prompt: 'Say it.', visibility: { bindings: [{ app: APP }] } }));
    const id = n.ref('alice', 'bound');
    // The job's own gate asks the person's live grant of the app before it runs.
    await n.appGrant(APP, 'bob', ['ai:use']);
    const viaApp = (app: string) => starterOf(BOB, ['ai:use'], { roles: ['app'], app });
    expect(await jobOf(id, BOB, viaApp(APP))).toMatchObject({ state: 'done' });
    const before = model.calls;
    expect(await refusalOf(jobOf(id, BOB, viaApp('alice/other.html')))).toMatchObject({ code: 'NOT_FOUND' });
    expect(await refusalOf(jobOf(id, BOB, starterOf(BOB, [])))).toMatchObject({ code: 'NOT_FOUND' });
    expect(model.calls).toBe(before);
  });

  it('a schedule made in that app is taken and fires, and one made in another app is refused', async () => {
    await n.plant('alice', defOf({ name: 'bound', prompt: 'Say it.', visibility: { bindings: [{ app: APP }] } }));
    const scopes = ['ai:use', 'memory:write', 'memory:read', 'work:request'];
    const make = async (app: string) => {
      const appGrant = await n.appGrant(app, 'bob', scopes);
      return createScheduleRecord({ storage: n.storage, config: n.config },
        { owner: 'bob', identity: BOB, isOwnerSession: false, isAgent: false, isApp: true, appGrant, scopes, roles: ['app'] } as never,
        { kind: 'function', display_name: 'Hourly', cron: '0 * * * *', function: n.ref('alice', 'bound'), input: { text: 'hi' }, output_key: `out.${app.replace(/\W/g, '')}` });
    };
    const made = await make(APP);
    expect(made, JSON.stringify(made)).toMatchObject({ ok: true });
    if (!made.ok) return;
    await runFunctionScheduleJob(n.storage, n.config, made.schedule);
    expect((await n.storage.getMemory(BOB, 'out.aliceshophtml'))?.value).toEqual({ upper: 'HI' });
    expect(await make('alice/other.html')).toMatchObject({ ok: false, code: 'NOT_FOUND' });
  });

  it('an agent\'s schedule stores its output at a new key, and not over a record of its owner', async () => {
    await n.plant('bob', defOf({ name: 'daily', prompt: 'Say it.' }));
    const scopes = ['ai:use', 'memory:write', 'work:request'];
    const bot = await n.agent('keeper', 'bob', scopes);
    const own = async (key: string) => {
      const now = new Date().toISOString();
      await n.storage.setMemory({ key, ownerGaii: BOB, value: 'mine', visibility: 'private', tags: [], ttlHours: null, version: 1, createdAt: now, updatedAt: now } as never);
    };
    const make = (output_key: string) => createScheduleRecord({ storage: n.storage, config: n.config },
      { owner: 'bob', identity: bot, isOwnerSession: false, isAgent: true, scopes, roles: ['agent'] } as never,
      { kind: 'function', display_name: 'Daily', cron: '0 5 * * *', function: n.ref('bob', 'daily'), input: { text: 'hi' }, output_key });

    await own('diary.today');
    expect(await make('diary.today')).toMatchObject({ ok: false, status: 403, code: 'SCOPE_DENIED' });

    const made = await make('daily.out');
    expect(made, JSON.stringify(made)).toMatchObject({ ok: true });
    if (!made.ok) return;
    // Twice to one key: the second output replaces the schedule's own.
    await runFunctionScheduleJob(n.storage, n.config, made.schedule);
    await runFunctionScheduleJob(n.storage, n.config, made.schedule);
    expect((await n.storage.getMemory(BOB, 'daily.out'))?.value).toEqual({ upper: 'HI' });

    await own('daily.out');
    const before = model.calls;
    await expect(runFunctionScheduleJob(n.storage, n.config, made.schedule)).rejects.toThrow(/memory:write-as-owner/);
    expect(model.calls).toBe(before);
    expect((await n.storage.getMemory(BOB, 'daily.out'))?.value).toBe('mine');
  });
});
