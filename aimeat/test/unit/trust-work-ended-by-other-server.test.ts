/**
 * @file test/unit/trust-work-ended-by-other-server.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What an agent's trust score (src/services/trust/trust.ts) counts of work another server asked for
 *   and that ended as `cancelled`. The rule is written in the feature list: work the agent declined, or let
 *   run past its time, lowers the score. An item the requester's server ended is neither, so it does not
 *   count (security review portion 66, F-4cc3ed8cf7). The agent's own refusal counts as before, and so does
 *   an item that ended after its time. The steps travel between two servers of one test, each with its own
 *   storage and node key (./federation-work-pair.ts).
 * @usage cd aimeat && pnpm exec vitest run test/unit/trust-work-ended-by-other-server.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-26 — Initial (security review portion 66).
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from 'vitest';

vi.mock('../../src/utils/logger.js', () => ({
  logger: { warn: vi.fn(), info: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));
vi.mock('../../src/utils/peer-fetch.js', async () => (await import('./federation-work-pair.js')).peerFetchMock());

import { closeServers, link, makeServer, net, signedStep, workRow, type Server } from './federation-work-pair.js';
import { receiveWorkStep } from '../../src/services/federation/work/receive.js';
import { tellRequesterHome } from '../../src/services/federation/work/provider.js';
import { calculateTrustScore } from '../../src/services/trust/trust.js';

let home: Server;
let prov: Server;
let agent = '';
let n = 0;
const nextTc = () => `tc-1000000000000-${(++n).toString(16).padStart(8, '0')}`;

beforeAll(async () => {
  home = await makeServer('aimeat-unit-trust-home');
  prov = await makeServer('aimeat-unit-trust-prov');
  link(home, prov);
}, 60_000);
afterAll(closeServers);
beforeEach(async () => {
  net.clear();
  agent = `helper${++n}#bob@${prov.nodeId}`;
  await prov.storage.createAgent({
    name: agent.split('#')[0], gaii: agent, owner: 'bob', publicKey: 'pk', capabilities: [], defaultScopes: ['*'], trustScore: 50, morselBalance: 0,
    createdAt: new Date(Date.now() - 60 * 86_400_000).toISOString(), lastSeen: new Date().toISOString(),
  } as never);
});

/** One item of this agent on both servers, open. */
async function openItem(ttlMs = 3_600_000): Promise<string> {
  const tc = nextTc();
  const more = { status: 'pending' as const, providerGaii: agent, ttlExpiresAt: new Date(Date.now() + ttlMs).toISOString() };
  await workRow(prov, home, 'provider', tc, more);
  await workRow(home, prov, 'requester', tc, more);
  return tc;
}
/** The requester's server ends the item, as it does when its requester's agent or account leaves. */
async function endedByHome(tc: string): Promise<void> {
  const { signed } = await signedStep(home, { step: 'status', tracking_code: tc, to_node: prov.nodeId, status: 'cancelled', reason: 'the requester left' });
  const out = await receiveWorkStep(prov.deps, { node: home.nodeId, publicKey: home.publicKey, via: 'peer' }, signed);
  expect(out.status).toBe(200);
  expect((await prov.storage.getWork(tc))?.status).toBe('cancelled');
}
/** The agent declines the item, as POST /v1/work/:tc/reject does. */
async function declinedByAgent(tc: string): Promise<void> {
  const work = (await prov.storage.getWork(tc))!;
  expect(await tellRequesterHome(prov.deps, work, { status: 'rejected' })).toEqual({ ok: true });
  expect(await prov.storage.transitionWorkStatus(tc, ['pending'], 'cancelled', new Date().toISOString())).toBeTruthy();
}
const score = async () => {
  const t = await calculateTrustScore(agent, prov.storage);
  return { failed: t.failedDeliveries, expired: t.expiredDeliveries, delivered: t.totalDeliveries, rate: t.successRate, score: t.score };
};
const delivered = () => workRow(prov, home, 'provider', nextTc(), { providerGaii: agent });

describe('work the requester\'s server ended', () => {
  it('does not lower the score, however many items it ends', async () => {
    await delivered();
    const before = await score();
    for (let i = 0; i < 5; i++) await endedByHome(await openItem());
    expect(await score()).toEqual(before);
  });

  it('does not count when the row here followed the server\'s signed refusal', async () => {
    await delivered();
    const before = await score();
    const tc = await openItem();
    await home.storage.transitionWorkStatus(tc, ['pending'], 'cancelled', new Date().toISOString());
    const told = await tellRequesterHome(prov.deps, (await prov.storage.getWork(tc))!, { status: 'accepted' });
    expect(told).toMatchObject({ ok: false, status: 409 });
    expect((await prov.storage.getWork(tc))?.status).toBe('cancelled');
    expect(await score()).toEqual(before);
  });
});

describe('what counts as before', () => {
  it('an item the agent declined', async () => {
    await delivered();
    await declinedByAgent(await openItem());
    expect(await score()).toMatchObject({ failed: 1, expired: 0, delivered: 1, rate: 0.5 });
  });

  it('an item that was past its time when the other server ended it: nobody delivered it in time', async () => {
    await delivered();
    await endedByHome(await openItem(-60_000));
    expect(await score()).toMatchObject({ failed: 0, expired: 1, rate: 0.5 });
  });

  it('an item of this server that was declined, which has no steps', async () => {
    const row = await workRow(prov, home, 'provider', nextTc(), { providerGaii: agent, status: 'cancelled', requesterGaii: `carol@${prov.nodeId}`, federation: undefined });
    expect(row.federation).toBeUndefined();
    expect((await score()).failed).toBe(1);
  });
});
