/**
 * @file test/unit/ai-functions/terms-and-payer.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description On whose terms an AI function runs and what its card says of them: a caller outside the
 *   owner's side who pins an old version runs its body on the terms of today; a function that runs a
 *   workflow in its owner's name is paid by the owner, on the card, in the trace and in the quota; the
 *   card of a sold function keeps its instructions for a buyer; a version an update plan published
 *   keeps the writer and the grants' time of the version it copies.
 * @usage cd aimeat && pnpm exec vitest run test/unit/ai-functions/terms-and-payer.test.ts
 * @version-history
 *   2026-12-25 — The coordinate a sold function is listed and charged under is asserted as written.
 *   v1.0.1 — 2026-12-25 — A plan's version keeps the words the node kept for the one it copies.
 *   v1.0.0 — 2026-12-22 — Initial (security review portion 33: F-f080c77c4a, F-be45e47a3d, F-05e40bc1fa, F-9036d5c202).
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

const model = vi.hoisted(() => ({ calls: [] as Array<{ payer: string; prompt: string; system: string }> }));
vi.mock('../../../src/services/ai/completion.js', async (original) => ({
  ...await original<Record<string, unknown>>(),
  completeForOwner: vi.fn(async (_s: unknown, _c: unknown, payer: string, o: { prompt: string; systemPrompt?: string }) => {
    model.calls.push({ payer, prompt: o.prompt, system: o.systemPrompt ?? '' });
    return { content: '{"upper":"HI"}', model: 'stub/model', usage: { costUsd: 0, totalTokens: 1 } };
  }),
}));

import { functionNode, defOf, sessionOf, refusalOf, type FunctionNode, NODE } from './function-node.js';
import { runAiFunction, type RunOptions } from '../../../src/services/ai-functions/run.js';
import { readRuns } from '../../../src/services/ai-functions/internal/trace.js';
import { functionDetailFor } from '../../../src/services/ai-functions/ops.js';
import { functionRecords } from '../../../src/services/ai-functions-record/store.js';
import { functionAdmits } from '../../../src/services/ai-functions/reach.js';
import { startUpdatePlans, plansFor } from '../../../src/services/ai-functions/internal/plan.js';
import { functionCoordinate } from '../../../src/services/ai-functions-record/coordinate.js';
import { createEntitlement, revokeEntitlement } from '../../../src/services/metered/entitlements.js';
import { writeEvalSet } from '../../../src/services/evals-record/eval-sets.js';
import { aiCallerOfPrincipal } from '../../../src/services/ai/caller-context.js';
import type { AiFunctionRecord } from '../../../src/services/ai-functions-record/definition.js';

const ALICE = `alice@${NODE}`;
const BOB = `bob@${NODE}`;
const FLOOR = { recipients: 'an AI provider in the EU', countries: ['EU'], training: false, retention: 'none', personalData: [] };
let n: FunctionNode;

beforeEach(async () => { model.calls = []; n = functionNode(); await n.account('alice'); await n.account('bob'); });
afterEach(() => { n.close(); });

const run = (principal: string, rec: AiFunctionRecord, opts: RunOptions = {}, input: Record<string, unknown> = { text: 'hi' }) =>
  runAiFunction({ storage: n.storage, config: n.config }, { session: sessionOf(principal), ai: aiCallerOfPrincipal(principal), aiAllowed: true }, rec, input, opts);
const codeOf = async (p: Promise<unknown>) => (await refusalOf(p)).code;
const PIN = { version: '1.0.0' };

/** Version 1.0.0 with `was`, and 2.0.0 with `now`, public. */
async function twoVersions(was: Record<string, unknown>, now: Record<string, unknown>): Promise<AiFunctionRecord> {
  await n.plant('alice', defOf({ name: 'terms', prompt: 'OLD BODY', ...was }), { visibility: 'public' });
  return n.plant('alice', defOf({ name: 'terms', version: '2.0.0', prompt: 'NEW BODY', ...now }), { visibility: 'public' });
}

describe('a pinned old version outside the owner\'s side', () => {
  it('counts in the quota its author sets today, and still runs the old body', async () => {
    const owner = { payers: { allowed: ['owner'] } };
    const rec = await twoVersions(owner, { ...owner, quota: { perCaller: 1, period: 'day' } });
    expect(await run(BOB, rec, PIN)).toMatchObject({ version: '1.0.0', output: { upper: 'HI' } });
    expect(model.calls[0]!.system).toContain('OLD BODY');
    expect(await codeOf(run(BOB, rec, PIN))).toBe('FUNCTION_QUOTA');
    expect(model.calls).toHaveLength(1);
  });

  it('is paid by the caller when the author no longer pays, and is not free when the function is sold now', async () => {
    const rec = await twoVersions({ payers: { allowed: ['owner'] } }, {});
    await run(BOB, rec, PIN);
    expect(model.calls.map(c => c.payer)).toEqual([BOB]);

    const sold = await twoVersions({ payers: { allowed: ['owner'] } }, { payers: { allowed: ['buyer'] }, sale: { price: 0.05 }, openness: { level: 'adjustable' } });
    const spend = { kind: 'person', roles: ['owner'], scopes: [] } as never;
    const out = refusalOf(runAiFunction({ storage: n.storage, config: n.config },
      { session: sessionOf(BOB), ai: aiCallerOfPrincipal(BOB), aiAllowed: true, spend }, sold, { text: 'hi' }, PIN));
    expect((await out).code).toBe('NO_CONTRACT');
    expect(model.calls).toHaveLength(1);
  });

  it('keeps what the author closed, and names no word the old version did not hold', async () => {
    const closed = await twoVersions({}, { payers: { allowed: ['owner'] }, openness: { level: 'closed' }, floor: FLOOR });
    const out = await run(BOB, closed, { ...PIN, dryRun: true });
    expect(out.model).toBe('hidden');
    expect(JSON.stringify(out.trace)).not.toContain('OLD BODY');

    const version = await n.workflow('alice', 'say-wf', [{ id: 'say', action: { kind: 'ai', prompt: 'Say it.', result_to_key: 'say.{run}' } }]);
    const wf = { prompt: undefined, body: { kind: 'workflow', workflow: 'say-wf', version, output_key: 'say.{run}' } };
    const as = (ownerScopes: string[]) => ({ ...wf, runAs: { allowed: ['owner'], default: 'owner', ownerScopes } });
    const narrow = await twoVersions(as(['ai:use']), as(['ai:use', 'memory:read', 'memory:read-as-owner']));
    expect(await codeOf(run(BOB, narrow, PIN))).toBe('SCOPE_DENIED');
    expect(await run(BOB, narrow)).toMatchObject({ version: '2.0.0', output: { upper: 'HI' } });
  });

  it('runs on its own terms for the owner\'s side, as before', async () => {
    const rec = await twoVersions({ payers: { allowed: ['owner'] } }, { payers: { allowed: ['owner'] }, quota: { perCaller: 1, period: 'day' } });
    for (let i = 0; i < 3; i++) expect(await run(ALICE, rec, PIN)).toMatchObject({ version: '1.0.0' });
  });
});

describe('a workflow body in the owner\'s name', () => {
  const asOwner = async (extra: Record<string, unknown> = {}) => {
    const version = await n.workflow('alice', 'say-wf', [{ id: 'say', action: { kind: 'ai', prompt: 'Say it.', result_to_key: 'say.{run}' } }]);
    return n.plant('alice', defOf({
      name: 'asowner', body: { kind: 'workflow', workflow: 'say-wf', version, output_key: 'say.{run}' },
      runAs: { allowed: ['owner'], default: 'owner', ownerScopes: ['ai:use', 'memory:read', 'memory:read-as-owner'] }, ...extra,
    }), { visibility: 'public' });
  };

  it('is paid by the owner whatever `payers` says, and the trace and the card say so', async () => {
    const rec = await asOwner();
    await run(BOB, rec);
    expect(model.calls.map(c => c.payer)).toEqual([ALICE]);
    expect((await readRuns(n.storage, ALICE, 'asowner')).map(r => ({ caller: r.caller, payer: r.payer }))).toEqual([{ caller: BOB, payer: 'owner' }]);
    const card = await functionDetailFor(n.storage, (await n.storage.getCapability(n.ref('alice', 'asowner')))!, false, BOB);
    expect(card).toMatchObject({ paid_by: 'owner' });
  });

  it('takes a quota, which holds a caller also when it asks to pay itself, and not the owner', async () => {
    const rec = await asOwner({ quota: { perCaller: 1, period: 'day' } });
    await run(BOB, rec, { payMyself: true });
    expect(await codeOf(run(BOB, rec, { payMyself: true }))).toBe('FUNCTION_QUOTA');
    expect(model.calls.map(c => c.payer)).toEqual([ALICE]);
    await run(ALICE, rec);
    await run(ALICE, rec);
    expect(model.calls).toHaveLength(3);
  });

  it('a prompt the caller pays for says so, as before', async () => {
    const rec = await n.plant('alice', defOf({ name: 'mine', prompt: 'x' }), { visibility: 'public' });
    await run(BOB, rec);
    expect((await readRuns(n.storage, ALICE, 'mine')).map(r => r.payer)).toEqual(['caller']);
    const cap = (await n.storage.getCapability(n.ref('alice', 'mine')))!;
    expect(await functionDetailFor(n.storage, cap, false, null)).toMatchObject({ paid_by: 'caller', definition: { body: { prompt: 'x' } } });
  });
});

describe('the card of a sold function', () => {
  it('shows the instructions to the owner\'s side and to a buyer with a contract, and to nobody else', async () => {
    await n.plant('alice', defOf({ name: 'sold', prompt: 'THE CRAFT', payers: { allowed: ['buyer'] }, sale: { price: 0.05 }, openness: { level: 'adjustable' } }), { visibility: 'public' });
    const cap = (await n.storage.getCapability(n.ref('alice', 'sold')))!;
    const card = async (ownersSide: boolean, reader: string | null) => JSON.stringify(await functionDetailFor(n.storage, cap, ownersSide, reader));
    expect(await card(false, null)).not.toContain('THE CRAFT');
    expect(await card(false, BOB)).not.toContain('THE CRAFT');
    expect(await card(false, BOB)).toContain('"price":0.05');
    expect(await card(true, ALICE)).toContain('THE CRAFT');
    const coord = functionCoordinate('alice', 'sold');
    expect(coord).toEqual({ ext: 'aifn:alice/sold', action: 'run' });
    await createEntitlement(n.storage, { consumerGaii: BOB, providerGhii: ALICE, ...coord, unit: 'money', pricePerCall: 50_000, currency: 'EUR', contractRef: 'c-1', createdBy: BOB });
    expect(await card(false, BOB)).toContain('THE CRAFT');
    expect(await card(false, `carol@${NODE}`)).not.toContain('THE CRAFT');
    await revokeEntitlement(n.storage, BOB, coord.ext, coord.action);
    expect(await card(false, BOB)).not.toContain('THE CRAFT');
  });
});

describe('a version an update plan published', () => {
  it('keeps the writer of the version it copies and the time its grants were given', async () => {
    const bot = await n.agent('bot', 'alice', ['ai:use', 'work:request', 'memory:read', 'memory:read-as-owner']);
    await n.plant('alice', defOf({ name: 'inner', prompt: 'x' }));
    await n.plant('alice', defOf({ name: 'inner', version: '1.1.0', prompt: 'x' }));
    const inner = n.ref('alice', 'inner');
    const version = await n.workflow('alice', 'call-wf', [{ id: 'call', action: { kind: 'function', function: inner, version: '1.0.0', input: { text: 'hi' }, result_to_key: 'call.{run}' } }]);
    await n.plant('alice', defOf({
      name: 'outer', body: { kind: 'workflow', workflow: 'call-wf', version, output_key: 'call.{run}' }, calls: [{ function: inner, version: '1.0.0' }],
      visibility: { grants: [BOB] },
    }), { publishedBy: bot });
    // The grant was given to the account that held the name bob then; the account of today came after it.
    const records = functionRecords(n.storage);
    const given = new Date(Date.now() - 3_600_000).toISOString();
    const before = (await records.get(ALICE, 'outer')) as AiFunctionRecord;
    // Words the node kept for the version (caller-words-keep.ts): the plan's version has the same body.
    const keptWords = [{ word: 'storage:write', writerHeld: false }];
    await records.put(ALICE, 'outer', { ...before, versions: before.versions.map(v => ({ ...v, publishedAt: given, keptWords })) });
    const row = async () => (await n.storage.getCapability(n.ref('alice', 'outer')))!;
    expect(await functionAdmits(n.storage, await row(), { identity: BOB }, 'invoke')).toBeNull();

    await writeEvalSet(n.storage, ALICE, { kind: 'function', name: 'outer' }, [{ id: 'one', prompt: '{"text":"hi"}', expect: [{ kind: 'contains', value: 'HI' }] }] as never, 1, ALICE);
    await startUpdatePlans({ storage: n.storage, config: n.config }, { principal: ALICE, ownerGhii: ALICE, aiAllowed: true }, inner, '1.1.0');
    for (let i = 0; i < 200 && (await plansFor(n.storage, ALICE, 'outer'))[0]?.status === 'running'; i++) await new Promise(r => setTimeout(r, 25));
    expect((await plansFor(n.storage, ALICE, 'outer'))[0]).toMatchObject({ status: 'moved', published: '1.0.1' });

    const after = (await records.get(ALICE, 'outer')) as AiFunctionRecord;
    expect(after.current).toBe('1.0.1');
    expect(after.versions[0]!.def.calls).toEqual([{ function: inner, version: '1.1.0' }]);
    expect(await functionAdmits(n.storage, await row(), { identity: BOB }, 'invoke')).toBeNull();
    expect(after.versions[0]!.publishedBy).toBe(bot);
    expect(after.versions[0]!.keptWords).toEqual(keptWords);
  });
});
