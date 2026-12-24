/**
 * @file test/unit/federation-work-turns.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description One server that is slow or away does not hold back the others (security review portion 47): each server that
 *   waits in the outbox of work gets its share of every round, a delivery to a slow home does not hold a
 *   delivery to another, and the daily ceiling still holds for deliveries on their way. An account's
 *   erasure takes the person's words out of the outbox, also about finished work, and the move still goes.
 * @usage cd aimeat && pnpm exec vitest run test/unit/federation-work-turns.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-23 — Initial (F-bad6773033, F-1a18e09b81, the lead work/lifecycle.ts:261).
 */
import { describe, it, expect, beforeEach, afterAll, vi } from 'vitest';

vi.mock('../../src/utils/logger.js', () => ({ logger: { warn: vi.fn(), info: vi.fn(), error: vi.fn(), debug: vi.fn() } }));
vi.mock('../../src/utils/peer-fetch.js', async () => (await import('./federation-work-pair.js')).peerFetchMock());

import { OUTBOX_NS, enqueueMemberCopy, enqueueWorkStep, runWorkOutbox } from '../../src/services/federation/work/outbox.js';
import { forwardToHome } from '../../src/services/federation/member-account/forward-home.js';
import { deliverWork } from '../../src/services/work/lifecycle.js';
import { eraseOwner } from '../../src/services/owner/erasure.js';
import { closeServers, link, makeServer, person, net, workRow, type Server } from './federation-work-pair.js';

let n = 0;
const tc = () => `tc-1766200000${String(1000 + n++)}-abcdef12`;
let here: Server; let slow: Server; let quick: Server;
let bob: string;

beforeEach(async () => {
  await closeServers();
  const run = `${process.pid}-${n++}`;
  here = await makeServer(`aimeat-unit-tu-here-${run}`, { maxOperatorMintPerDay: 100 });
  slow = await makeServer(`aimeat-unit-tu-slow-${run}`);
  quick = await makeServer(`aimeat-unit-tu-quick-${run}`);
  link(here, slow);
  link(here, quick);
  bob = await person(here, 'bob');
}, 60_000);
afterAll(closeServers);

const waiting = () => here.storage.listMemory(OUTBOX_NS, { prefix: 'item.', limit: 5000 });
/** An item of the outbox under a key this test chooses. */
async function queued(target: Server, code: string, key: string): Promise<void> {
  const at = new Date().toISOString();
  await here.storage.setMemory({
    key: `item.${key}`, ownerGaii: OUTBOX_NS, visibility: 'private', tags: [], version: 1, createdAt: at, updatedAt: at,
    value: { id: key, kind: 'work-step', target: target.nodeId, attempts: 0, next_at: at, created_at: at, step: { step: 'rating', tracking_code: code, to_node: target.nodeId, score: 5 } },
  } as never);
}

describe('the outbox of work', () => {
  it('a server that is away with many items waiting does not keep another server\'s item out of the round', async () => {
    net.down.add(slow.nodeId);
    for (let i = 0; i < 520; i++) await queued(slow, tc(), `0-${String(i).padStart(4, '0')}`);
    const code = tc();
    await workRow(quick, here, 'provider', code);
    await workRow(here, quick, 'requester', code, { status: 'rated' });
    await queued(quick, code, 'z-last');
    const round = await runWorkOutbox(here.deps);
    expect((await quick.storage.getWork(code))?.rating?.score).toBe(5);
    expect(round).toMatchObject({ sent: 1, dropped: 0 });
    // The server that is away was tried a few times, and every item of it still waits.
    expect(net.seen.filter(s => s.to === slow.nodeId).length).toBeLessThanOrEqual(5);
    expect(await waiting()).toHaveLength(520);
  });

  it('one server gets its share of a round and the rest in the next one, in the order the moves were made', async () => {
    const codes: string[] = [];
    for (let i = 0; i < 60; i++) {
      const code = tc();
      codes.push(code);
      await workRow(quick, here, 'provider', code);
      await workRow(here, quick, 'requester', code, { status: 'rated' });
      await enqueueWorkStep(here.storage, quick.nodeId, { step: 'rating', tracking_code: code, to_node: quick.nodeId, score: 5 });
    }
    expect(await runWorkOutbox(here.deps)).toMatchObject({ sent: 50, kept: 10 });
    expect(await runWorkOutbox(here.deps)).toMatchObject({ sent: 10, kept: 0 });
    for (const c of codes) expect((await quick.storage.getWork(c))?.status).toBe('rated');
  });

  it('keeps a bounded number of messages for a home that is away', async () => {
    const copy = (i: number, home: string) => ({ account: `m-carol@${here.nodeId}`, home, message: { id: `m${i}`, senderGhii: bob, body: 'hello', createdAt: new Date().toISOString() } });
    for (let i = 0; i < 504; i++) await enqueueMemberCopy(here.storage, copy(i, `carol@${slow.nodeId}`));
    await enqueueMemberCopy(here.storage, copy(999, `carol@${quick.nodeId}`));
    const kept = (await waiting()).map(r => (r.value as { target: string }).target);
    expect(kept.filter(t => t === slow.nodeId)).toHaveLength(500);
    expect(kept.filter(t => t === quick.nodeId)).toHaveLength(1);
  });
});

describe('an account\'s erasure', () => {
  it('takes the person\'s words about finished work out of the outbox, and the move still arrives', async () => {
    const alice = await person(here, 'alice');
    const code = tc();
    await workRow(here, quick, 'requester', code, { status: 'rated' });
    await workRow(quick, here, 'provider', code);
    await enqueueWorkStep(here.storage, quick.nodeId, { step: 'rating', tracking_code: code, to_node: quick.nodeId, score: 5, comment: 'my own words' });
    await eraseOwner(here.storage, here.nodeId, 'alice', here.config);
    expect((await here.storage.getWork(code))?.requesterGaii, 'the row names nobody any more').not.toBe(alice);
    expect(JSON.stringify((await waiting()).map(r => r.value))).not.toContain('my own words');
    expect(await runWorkOutbox(here.deps)).toMatchObject({ sent: 1 });
    expect((await quick.storage.getWork(code))?.rating).toEqual({ score: 5 });
    expect(JSON.stringify(await here.storage.getWork(code))).not.toContain('my own words');
  });

  it('a message for a home that is away is kept for another try, and not once the member account is erased', async () => {
    const account = await person(here, 'm-carol');
    const message = (id: string) => ({ id, senderGhii: bob, body: `hello ${id}`, createdAt: new Date().toISOString() });
    // This server has no connection to that home now.
    const home = `carol@aimeat-unit-tu-elsewhere-${n}`;
    await forwardToHome(here.deps, account, home, message('one'));
    expect(await waiting()).toHaveLength(1);
    await eraseOwner(here.storage, here.nodeId, 'm-carol', here.config);
    expect(await waiting()).toHaveLength(0);
    // A copy that was on its way at the erasure, and that the home did not take.
    await forwardToHome(here.deps, account, home, message('two'));
    expect(await waiting()).toHaveLength(0);
  });
});

describe('deliveries to several homes', () => {
  const accepted = async (home: Server, toll: number): Promise<string> => {
    const code = tc();
    const cost = { toll, networkFee: 0, total: toll, inEscrow: 0 };
    await workRow(here, home, 'provider', code, { status: 'accepted', cost });
    await workRow(home, here, 'requester', code, { status: 'accepted', cost: { ...cost, inEscrow: toll } });
    return code;
  };
  /** Until `home` was asked: its answer is the only thing the delivery waits for then. */
  const asked = (home: Server) => vi.waitFor(() => expect(net.seen.some(s => s.to === home.nodeId)).toBe(true), { timeout: 10_000 });

  it('a home that is slow to answer does not hold the delivery to another home', async () => {
    const answer = net.hold(slow.nodeId);
    const [late, soon] = [await accepted(slow, 1), await accepted(quick, 1)];
    const first = deliverWork(here.deps, bob, late, { done: 1 });
    await asked(slow);
    // The slow home has not answered yet; a delivery that waited for it would never end here.
    expect((await deliverWork(here.deps, bob, soon, { done: 2 })).ok).toBe(true);
    expect((await here.storage.getWork(late))?.status).toBe('accepted');
    answer();
    expect((await first).ok).toBe(true);
    expect((await here.storage.getGHII(bob))?.morselBalance).toBe(2);
  });

  it('a delivery on its way keeps its room under the daily ceiling, and gives it back when it fails', async () => {
    const answer = net.hold(slow.nodeId);
    const [big, other] = [await accepted(slow, 70), await accepted(quick, 40)];
    const first = deliverWork(here.deps, bob, big, { done: 1 });
    await asked(slow);
    expect(await deliverWork(here.deps, bob, other, { done: 2 })).toMatchObject({ ok: false, status: 429, code: 'QUOTA_EXCEEDED' });
    answer();
    expect((await first).ok).toBe(true);
    expect((await here.storage.getGHII(bob))?.morselBalance).toBe(70);

    const [lost, small] = [await accepted(slow, 30), await accepted(quick, 25)];
    net.down.add(slow.nodeId);
    expect((await deliverWork(here.deps, bob, lost, { done: 3 })).ok).toBe(false);
    expect((await deliverWork(here.deps, bob, small, { done: 4 })).ok).toBe(true);
  });

  it('the same work delivered twice at once is delivered and credited once', async () => {
    const answer = net.hold(slow.nodeId);
    const code = await accepted(slow, 5);
    const first = deliverWork(here.deps, bob, code, { done: 1 });
    await asked(slow);
    const second = await deliverWork(here.deps, bob, code, { done: 1 });
    answer();
    const both = [await first, second];
    expect(both.map(x => (x.ok ? 'ok' : x.code)).sort()).toEqual(['INVALID_STATE', 'ok']);
    expect((await here.storage.getGHII(bob))?.morselBalance).toBe(5);
  });
});
