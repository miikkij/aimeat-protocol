/**
 * @file test/unit/schedule-function-instruction-hold.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A new input for a `function` schedule another agent made waits for the owner, as a new
 *   instruction for an `ai` schedule does (security review portion 40, F-b358c26174;
 *   services/schedule/instruction-hold.ts). The schedule fires as its maker, and the input names which
 *   function runs and what it gets.
 *   - refused: an editor that holds less than the maker points the schedule at another function; the
 *     fire waits, and after a "no" the schedule goes back to the input it had; an agent allows the edit
 *     only when it holds every permission the editor lacked;
 *   - kept: the owner, the maker and an agent that holds what the maker holds are asked nothing, and a
 *     change of the time or the name is asked nothing whoever makes it.
 *   The model is a mock; its last prompt says which function ran.
 * @usage cd aimeat && pnpm exec vitest run test/unit/schedule-function-instruction-hold.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-23 — Initial, with the fix.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

const model = vi.hoisted(() => ({ ran: [] as string[] }));
vi.mock('../../src/services/ai/completion.js', async (original) => ({
  ...await original<Record<string, unknown>>(),
  completeForOwner: vi.fn(async (...args: unknown[]) => {
    model.ran.push(JSON.stringify(args.slice(2)).includes('SECOND') ? 'second' : 'first');
    return { content: '{"upper":"HI"}', model: 'stub/model', usage: { costUsd: 0, totalTokens: 1 } };
  }),
}));

import { functionNode, defOf, NODE, type FunctionNode } from './ai-functions/function-node.js';
import { runFunctionScheduleJob } from '../../src/services/ai-functions/schedule-job.js';
import { createScheduleRecord, updateScheduleRecord, type ScheduleWriteCaller } from '../../src/services/schedule/write.js';
import { decidePublishRequest } from '../../src/services/publish-requests/decide.js';
import { callerFromAuth } from '../../src/services/caller-context.js';

const ALICE = `alice@${NODE}`;
const LESS = ['ai:use', 'memory:write', 'work:request'];
const MORE = [...LESS, 'workspace:write', 'organism:write'];
let n: FunctionNode;
let maker: string;
let id: string;

beforeEach(async () => {
  model.ran = [];
  n = functionNode();
  await n.account('alice');
  await n.plant('alice', defOf({ name: 'one', prompt: 'FIRST: say it.' }));
  await n.plant('alice', defOf({ name: 'two', prompt: 'SECOND: say it.' }));
  maker = await n.agent('maker', 'alice', MORE);
  const made = await createScheduleRecord({ storage: n.storage, config: n.config }, agent(maker, MORE),
    { kind: 'function', display_name: 'Daily', cron: '0 5 * * *', function: n.ref('alice', 'one'), input: { text: 'hi' }, output_key: 'daily.out' });
  if (!made.ok) throw new Error(JSON.stringify(made));
  id = made.schedule.id;
});
afterEach(() => { n.close(); });

const agent = (identity: string, scopes: string[]): ScheduleWriteCaller => ({ owner: 'alice', identity, isOwnerSession: false, scopes, roles: ['agent'] });
const person: ScheduleWriteCaller = { owner: 'alice', identity: ALICE, isOwnerSession: true, scopes: ['*'], roles: ['owner'] };
const OTHER = () => ({ function: n.ref('alice', 'two'), input: { text: 'hi' }, outputKey: 'daily.out' });
const edit = (caller: ScheduleWriteCaller, patch: Record<string, unknown> = { input: OTHER() }) =>
  updateScheduleRecord({ storage: n.storage, config: n.config, scheduler: null }, caller, id, patch);
const fire = async () => runFunctionScheduleJob(n.storage, n.config, (await n.storage.getScheduledJob(id))!);
/** The id of the question the edit filed. */
async function held(): Promise<string> {
  const out = await edit(agent(await n.agent('editor', 'alice', LESS), LESS));
  expect(out, JSON.stringify(out)).toMatchObject({ ok: true, approval_request: { request_id: expect.any(String) } });
  return (out as unknown as { approval_request: { request_id: string } }).approval_request.request_id;
}
const decide = (by: 'owner' | { gaii: string; scopes: string[] }, request: string, decision: 'approve' | 'decline') => {
  const caller = by === 'owner'
    ? callerFromAuth({ sub: 'alice', owner: 'alice', roles: ['owner'], scopes: [] } as never, NODE, n.storage)
    : callerFromAuth({ sub: by.gaii, owner: 'alice', roles: ['agent'], scopes: by.scopes } as never, NODE, n.storage);
  return decidePublishRequest({ storage: n.storage, config: n.config }, { caller }, request, decision);
};

describe('an editor that holds less than the maker', () => {
  it('DENIAL: its new function does not run before the owner allows it, and runs after', async () => {
    const request = await held();
    expect(await fire()).toMatchObject({ skipped: true, skipReason: expect.stringContaining('Waiting for the owner') });
    expect(model.ran).toEqual([]);

    expect(await decide('owner', request, 'approve')).toMatchObject({ ok: true });
    expect(await fire()).toEqual({ reads: [], writes: ['daily.out'] });
    expect(model.ran).toEqual(['second']);
  });

  it('DENIAL: not allowed, the schedule goes back to the function it had', async () => {
    const request = await held();
    expect(await decide('owner', request, 'decline')).toMatchObject({ ok: true });
    await fire();
    expect(model.ran).toEqual(['first']);
    expect((await n.storage.getScheduledJob(id))?.input).toMatchObject({ function: n.ref('alice', 'one') });
  });

  it('DENIAL: an agent with only one of the missing permissions cannot allow it; one with all of them can', async () => {
    const request = await held();
    const some = [...LESS, 'workspace:write'];
    const half = await n.agent('half', 'alice', some);
    expect(await decide({ gaii: half, scopes: some }, request, 'approve')).toMatchObject({ ok: false, status: 403 });
    expect(await fire()).toMatchObject({ skipped: true });
    expect(model.ran).toEqual([]);

    const whole = await n.agent('whole', 'alice', MORE);
    expect(await decide({ gaii: whole, scopes: MORE }, request, 'approve')).toMatchObject({ ok: true });
    await fire();
    expect(model.ran).toEqual(['second']);
  });

  it('KEPT: it changes the time and the name, and the schedule runs as before', async () => {
    const editor = agent(await n.agent('editor', 'alice', LESS), LESS);
    const out = await edit(editor, { cron: '0 6 * * *', display_name: 'Morning' });
    expect(out).toMatchObject({ ok: true, schedule: { cron: '0 6 * * *', displayName: 'Morning' } });
    expect(out).not.toHaveProperty('approval_request');
    await fire();
    expect(model.ran).toEqual(['first']);
  });
});

describe('KEPT: who is asked nothing', () => {
  it.each([
    ['the owner', async () => person],
    ['the maker', async () => agent(maker, MORE)],
    ['an agent that holds what the maker holds', async () => agent(await n.agent('peer', 'alice', MORE), MORE)],
  ])('%s changes the function and the next fire runs it', async (_who, caller) => {
    const out = await edit(await caller());
    expect(out).toMatchObject({ ok: true });
    expect(out).not.toHaveProperty('approval_request');
    await fire();
    expect(model.ran).toEqual(['second']);
  });

  it('a schedule the owner made needs no question: no agent edits it at all, as before', async () => {
    const made = await createScheduleRecord({ storage: n.storage, config: n.config }, person,
      { kind: 'function', display_name: 'Mine', cron: '0 5 * * *', function: n.ref('alice', 'one'), input: { text: 'hi' }, output_key: 'mine.out' });
    if (!made.ok) throw new Error(JSON.stringify(made));
    id = made.schedule.id;
    const out = await edit(agent(await n.agent('editor', 'alice', LESS), LESS), { input: { ...OTHER(), outputKey: 'mine.out' } });
    expect(out).toMatchObject({ ok: false, status: 403, code: 'FORBIDDEN', message: 'Not allowed to edit this schedule' });
    expect((await n.storage.getScheduledJob(id))?.input).toMatchObject({ function: n.ref('alice', 'one') });
  });
});
