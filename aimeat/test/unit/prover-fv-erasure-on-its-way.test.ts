/**
 * @file test/unit/prover-fv-erasure-on-its-way.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description An account is erased while its words about finished work are on their way to another server. Expected
 *   (outbox.ts purgeOutboxFor, F-1a18e09b81): the move still arrives, and the words neither leave after the erasure nor stay here.
 */
import { describe, it, expect, beforeEach, afterAll, vi } from 'vitest';

vi.mock('../../src/utils/logger.js', () => ({ logger: { warn: vi.fn(), info: vi.fn(), error: vi.fn(), debug: vi.fn() } }));
vi.mock('../../src/utils/peer-fetch.js', async () => (await import('./federation-work-pair.js')).peerFetchMock());

import { OUTBOX_NS, enqueueWorkStep, runWorkOutbox } from '../../src/services/federation/work/outbox.js';
import { tellProviderRating } from '../../src/services/federation/work/requester.js';
import { eraseOwner } from '../../src/services/owner/erasure.js';
import { closeServers, link, makeServer, person, net, workRow, type Server } from './federation-work-pair.js';

const WORDS = 'my own words';
let n = 0;
const tc = () => `tc-1766600000${String(1000 + n++)}-abcdef12`;
let here: Server; let slow: Server; let quick: Server;
let alice: string;

beforeEach(async () => {
  await closeServers();
  const run = `${process.pid}-${n++}`;
  here = await makeServer(`aimeat-unit-ew-here-${run}`);
  slow = await makeServer(`aimeat-unit-ew-slow-${run}`);
  quick = await makeServer(`aimeat-unit-ew-quick-${run}`);
  link(here, slow);
  link(here, quick);
  alice = await person(here, 'alice', 100);
}, 60_000);
afterAll(closeServers);

/** Finished work of alice with quick, rated here. */
async function ratedWork(): Promise<string> {
  const code = tc();
  await workRow(here, quick, 'requester', code, { status: 'rated' });
  await workRow(quick, here, 'provider', code);
  return code;
}
const rating = (code: string) => ({ step: 'rating' as const, tracking_code: code, to_node: quick.nodeId, score: 5, comment: WORDS });
const asked = (s: Server, times = 1) => vi.waitFor(() => expect(net.seen.filter(x => x.to === s.nodeId).length).toBeGreaterThanOrEqual(times), { timeout: 10_000 });
const waiting = async () => JSON.stringify((await here.storage.listMemory(OUTBOX_NS, { prefix: 'item.', limit: 100 })).map(r => r.value));

describe('an erasure while words are on their way', () => {
  it('while another server is told of open work, the outbox job does not send the erased person\'s words', async () => {
    const code = await ratedWork();
    await enqueueWorkStep(here.storage, quick.nodeId, rating(code));
    const open = tc();
    await workRow(here, slow, 'requester', open, { status: 'pending' });
    await workRow(slow, here, 'provider', open, { status: 'pending' });
    const answer = net.hold(slow.nodeId);
    const erasure = eraseOwner(here.storage, here.nodeId, 'alice', here.config);
    await asked(slow);
    expect(await here.storage.getGHII(alice), 'the account is gone').toBeNull();
    await runWorkOutbox(here.deps);
    answer();
    await erasure;
    const got = (await quick.storage.getWork(code))?.rating;
    expect(got === undefined || got === null || got.comment === undefined, `the other server got: ${JSON.stringify(got)}`).toBe(true);
  });

  it('a rating whose first try fails after the erasure is kept without the words', async () => {
    const code = await ratedWork();
    const answer = net.hold(quick.nodeId);
    const told = tellProviderRating(here.deps, (await here.storage.getWork(code))!, 5, WORDS);
    await asked(quick);
    await eraseOwner(here.storage, here.nodeId, 'alice', here.config);
    net.down.add(quick.nodeId);
    answer();
    await told;
    expect(await waiting()).not.toContain(WORDS);
  });

  it('a queued rating that is being sent at the erasure is not written back on the row here', async () => {
    const code = await ratedWork();
    await enqueueWorkStep(here.storage, quick.nodeId, rating(code));
    const answer = net.hold(quick.nodeId);
    const round = runWorkOutbox(here.deps);
    await asked(quick);
    await eraseOwner(here.storage, here.nodeId, 'alice', here.config);
    answer();
    await round;
    expect(JSON.stringify(await here.storage.getWork(code))).not.toContain(WORDS);
  });

  it('the words of an agent the person removed earlier go as well', async () => {
    const now = new Date().toISOString();
    const gaii = `bot#alice@${here.nodeId}`;
    await here.storage.createAgent({ gaii, name: 'bot', publicKey: 'pk-bot', owner: 'alice', ownerGhii: alice, nodeId: here.nodeId, status: 'active', trustScore: 50, morselBalance: 0, scopes: [], capabilities: [], createdAt: now, updatedAt: now, lastSeen: now } as never);
    const code = tc();
    await workRow(here, quick, 'requester', code, { status: 'rated', requesterGaii: gaii });
    await workRow(quick, here, 'provider', code, { requesterGaii: gaii });
    await enqueueWorkStep(here.storage, quick.nodeId, rating(code));
    expect(await here.storage.deleteAgent(gaii)).toBe(true);
    await eraseOwner(here.storage, here.nodeId, 'alice', here.config);
    expect((await here.storage.getWork(code))?.requesterGaii, 'the row names nobody any more').not.toContain('alice');
    expect(await waiting()).not.toContain(WORDS);
  });
});
