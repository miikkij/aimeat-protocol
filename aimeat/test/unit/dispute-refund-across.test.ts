/**
 * @file test/unit/dispute-refund-across.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A refund in a dispute about work between two servers (security review portion 43,
 *   F-77ff9de33c, F-fe2caf649e, coherence C4), each server with its own storage and node key; peerFetch is
 *   stubbed to call the other server's receiveWorkStep:
 *   - the provider's server moves its own provider's side only, and a local account whose name reads like
 *     the requester's gets nothing;
 *   - an answer that is lost after the other server moved its side does not move it twice: the dispute
 *     says that it waits, no other move ends it, and the hourly job closes it;
 *   - an accepted fault takes the share back from the provider before the requester's server is asked (Core
 *     FED-48), and gives it back in every case where that server did not make the refund;
 *   - a refund asked for by an earlier version took nothing first: a provider whose balance went away
 *     owes it, the operator and the provider are told, and the job takes it when the balance holds it;
 *   - a requester whose account went away meanwhile gives a refusal and a record, never a success;
 *   - the timeout job tells the provider's server that the dispute went to the operator.
 * @usage cd aimeat && pnpm exec vitest run test/unit/dispute-refund-across.test.ts
 * @version-history
 *   v1.1.0 — 2027-01-02 — An accepted fault takes the share back first. Two cases asserted the old order: the
 *     provider's balance while an answer is lost, and the owed refund, which now needs an older record.
 *   v1.0.0 — 2026-12-23 — Initial (security review portion 43).
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../../src/utils/logger.js', () => ({ logger: { warn: vi.fn(), info: vi.fn(), error: vi.fn(), debug: vi.fn() } }));

const HOME = 'aimeat-unit-refund-home';
const PROV = 'aimeat-unit-refund-prov';
/** `up`; `lost`: the other server takes the step and its answer does not arrive; `silent`: it may have been sent, and nobody took it; `down`: it never left. */
type Line = 'up' | 'lost' | 'silent' | 'down';
const net = { line: 'up' as Line, sides: new Map<string, { storage: unknown; config: unknown; key: string }>(), arrives: null as null | (() => Promise<void>), before: null as null | (() => Promise<void>), sent: [] as string[] };

vi.mock('../../src/utils/peer-fetch.js', async () => ({
  PEER_ANSWER_MAX_BYTES: 4 * 1024 * 1024,
  peerFetch: async (url: string, init: RequestInit = {}) => {
    if (net.line === 'down') return { ok: false, reason: 'unreachable', message: 'no connection', notSent: true };
    if (net.line === 'silent') return { ok: false, reason: 'timeout', message: 'no answer' };
    const target = url.includes('home.test') ? HOME : PROV;
    const source = target === HOME ? PROV : HOME;
    await net.arrives?.();
    const { receiveWorkStep } = await import('../../src/services/federation/work/receive.js');
    const at = net.sides.get(target)!;
    const body = JSON.parse(String(init.body)) as { step: unknown };
    const out = await receiveWorkStep({ storage: at.storage, config: at.config } as never, { node: source, publicKey: net.sides.get(source)!.key, via: 'peer' }, body.step);
    net.sent.push(`${target}:${out.status}`);
    await net.before?.();
    if (net.line === 'lost') return { ok: false, reason: 'timeout', message: 'no answer' };
    return { ok: true, status: out.status, headers: new Headers(), text: JSON.stringify(out.body), json: out.body };
  },
}));

import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import type { Storage, WorkRecord } from '../../src/storage/interface.js';
import { generateKeyPair } from '../../src/auth/keypair.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import { peerRegistry } from '../../src/services/peer/registry.js';
import type { PeerInfo } from '../../src/services/federation.js';
import { acceptFaultAcross, resolveAcross, tellDisputeAcross } from '../../src/services/federation/work/dispute.js';
import { endOpenWorkWith } from '../../src/services/federation/internal/open-work.js';
import { keepAsked } from '../../src/services/disputes-record/across-records.js';
import { runWorkOutbox } from '../../src/services/federation/work/outbox.js';
import { runDisputeTimeoutJob } from '../../src/services/core-jobs/core-jobs.js';
import { resolveDisputeOnce } from '../../src/services/disputes-record/audit.js';

const DAY = 86_400_000;
let home: Storage; let prov: Storage;
let homeConfig: AimeatConfig; let provConfig: AimeatConfig;
let n = 0;

const TOLL = 10;
const ALICE = `alice@${HOME}`;                 // asked for the work, at home
const BOB = `bob@${PROV}`;                     // did it, on the provider's server
const OP_HOME = `erin@${HOME}`; const OP_PROV = `dave@${PROV}`;

const person = (node: string, name: string, morselBalance: number) => {
  const now = new Date().toISOString();
  return { username: name, nodeId: node, ghii: `${name}@${node}`, displayName: name, verificationLevel: 0, ownerName: name, totpEnabled: false, morselBalance, loginCount: 0, createdAt: now, updatedAt: now } as never;
};
const balance = async (s: Storage, ghii: string) => (await s.getGHII(ghii))?.morselBalance ?? null;
const setBalance = async (s: Storage, ghii: string, want: number) => {
  const cur = (await balance(s, ghii)) ?? 0;
  if (cur > want) await s.debitBalance(ghii, cur - want);
  if (cur < want) await s.creditBalance(ghii, want - cur);
};
const told = async (s: Storage, ghii: string, type: string, id: string) => (await s.listMemory(ghii, { prefix: 'notif.', limit: 500 }))
  .map(m => m.value as { type: string; title: string; body: string }).filter(x => x.type === type && `${x.title} ${x.body}`.includes(id));
const events = async (s: Storage, id: string) => (await s.getDisputeAuditLog(id)).map(e => e.event);

/** One delivered work item with its dispute on both servers, `days` old. */
async function item(days = 0, status: 'open' | 'escalated' = 'open', requesterGaii = ALICE): Promise<{ tc: string; id: string }> {
  n++;
  const tc = `tc-1765000000${String(200 + n)}-ccccccc${n % 10}`;
  const id = `dispute-0123456789ab${String(1000 + n)}`;
  const at = new Date(Date.now() - days * DAY).toISOString();
  for (const [s, side] of [[home, 'requester'], [prov, 'provider']] as const) {
    await s.createWork({
      trackingCode: tc, status: 'disputed', actionId: 'a', providerGaii: `worker#bob@${PROV}`, requesterGaii, input: { n: 1 },
      cost: { toll: TOLL, networkFee: 0, total: TOLL, inEscrow: 0 }, ttlExpiresAt: at, createdAt: at, updatedAt: at,
      federation: { side, peerNode: side === 'requester' ? PROV : HOME, via: 'peer', steps: [] },
    } as unknown as WorkRecord);
    await s.createDispute({ id, trackingCode: tc, status, openedBy: requesterGaii, reason: 'wrong', createdAt: at, updatedAt: at });
  }
  return { tc, id };
}
const at = async (s: Storage, tc: string) => ({ work: (await s.getWork(tc))!, dispute: (await s.getDisputeByTrackingCode(tc))! });
const rule = async (tc: string, toRequester = 6, burned = 1) => {
  const { work, dispute } = await at(home, tc);
  return resolveAcross({ storage: home, config: homeConfig }, work, dispute, { toRequester, burned, ruling: 'split', reason: 'half', actor: OP_HOME, event: 'operator_ruled' });
};
const fault = async (tc: string) => {
  const { work, dispute } = await at(prov, tc);
  return acceptFaultAcross({ storage: prov, config: provConfig }, work, dispute, BOB);
};
const homeJob = () => runDisputeTimeoutJob(homeConfig, home);
const provJob = () => runDisputeTimeoutJob(provConfig, prov);

beforeAll(async () => {
  home = new SqliteStorage(':memory:') as unknown as Storage;
  prov = new SqliteStorage(':memory:') as unknown as Storage;
  const hk = await generateKeyPair(); const pk = await generateKeyPair();
  await home.setNodeKey(hk.publicKey, hk.privateKey);
  await prov.setNodeKey(pk.publicKey, pk.privateKey);
  homeConfig = { ...loadConfig().config, nodeId: HOME, baseUrl: 'https://home.test' } as AimeatConfig;
  provConfig = { ...loadConfig().config, nodeId: PROV, baseUrl: 'https://prov.test' } as AimeatConfig;
  net.sides.set(HOME, { storage: home, config: homeConfig, key: hk.publicKey });
  net.sides.set(PROV, { storage: prov, config: provConfig, key: pk.publicKey });
  const now = new Date().toISOString();
  const peer = (nodeId: string, url: string, publicKey: string) => ({
    nodeId, url, publicKey, status: 'active', addedAt: now, lastSeen: now, shareCatalogue: false, replicateMemory: false, allowRouting: true,
    allowMessaging: true, allowBroadcast: false, allowSettlement: true, peerMode: 'federation', allowFederatedAuth: false, federationAuthScopes: [],
  } as PeerInfo);
  peerRegistry<PeerInfo>(HOME).set(PROV, peer(PROV, 'https://prov.test', pk.publicKey));
  peerRegistry<PeerInfo>(PROV).set(HOME, peer(HOME, 'https://home.test', hk.publicKey));
  await home.createGHII(person(HOME, 'alice', 0));
  await prov.createGHII(person(PROV, 'bob', 50));
  // Another person, whose account on the provider's server has the requester's name.
  await prov.createGHII(person(PROV, 'alice', 7));
  for (const [s, node, name] of [[home, HOME, 'erin'], [prov, PROV, 'dave']] as const) {
    await s.createOwner({ name, displayName: name, publicKey: 'x', roles: ['owner', 'operator'], createdAt: now } as never);
    await s.createGHII(person(node, name, 0));
  }
}, 60_000);

beforeEach(async () => {
  net.line = 'up'; net.arrives = null; net.before = null; net.sent.length = 0;
  await setBalance(home, ALICE, 0); await setBalance(prov, BOB, 50);
});
afterAll(() => { for (const s of [home, prov]) void (s as unknown as { close?: () => void }).close?.(); });

describe('who gets the morsels', () => {
  it('use kept: a ruling at home moves each side on its own server, and the two copies close', async () => {
    const { tc, id } = await item();
    expect((await rule(tc)).ok).toBe(true);
    expect([await balance(home, ALICE), await balance(prov, BOB)]).toEqual([6, 43]);
    for (const s of [home, prov]) {
      expect((await s.getDispute(id))?.status).toBe('resolved');
      expect((await s.getWork(tc))?.status).toBe('settled');
    }
  });

  it('a requester written with a bare name is a person of the other server: the local account of that name gets nothing', async () => {
    const { tc } = await item(0, 'open', 'alice');
    const { work } = await at(prov, tc);
    const { takeBackFromProvider } = await import('../../src/services/morsel/morsel.js');
    expect(await prov.transaction(() => takeBackFromProvider(prov, work, { toRequester: 4 }))).toBe(true);
    expect(await balance(prov, `alice@${PROV}`)).toBe(7);
    expect(await balance(prov, BOB)).toBe(46);
  });
});

describe('an answer that does not arrive', () => {
  it('a ruling whose answer is lost waits, no other move ends the dispute, and the job closes it with one refund', async () => {
    const { tc, id } = await item();
    net.line = 'lost';
    const out = await rule(tc);
    expect(out.ok).toBe(false);
    // The provider's server took it, home does not know that.
    expect([await balance(home, ALICE), await balance(prov, BOB)]).toEqual([0, 43]);
    expect((await home.getDispute(id))?.status).toBe('open');
    expect(await events(home, id)).toContain('refund_asked');
    // A withdrawal or another ruling now would leave the provider's 7 morsels nowhere.
    expect(await resolveDisputeOnce(home, id, tc, async () => true)).toBe('asked');
    net.line = 'up';
    const other = await rule(tc, 2, 0);
    expect(other).toMatchObject({ ok: false, code: 'REFUND_IN_PROGRESS' });
    await homeJob();
    expect([await balance(home, ALICE), await balance(prov, BOB)]).toEqual([6, 43]);
    expect((await home.getDispute(id))?.status).toBe('resolved');
    expect((await home.getDispute(id))?.ruling?.distribution).toEqual({ toRequester: 6, toProvider: 3, burned: 1 });
    await homeJob();
    expect([await balance(home, ALICE), await balance(prov, BOB)]).toEqual([6, 43]);
  });

  it('an accepted fault whose answer is lost is closed by the job, once', async () => {
    const { tc, id } = await item();
    net.line = 'lost';
    expect((await fault(tc)).ok).toBe(false);
    expect([await balance(home, ALICE), await balance(prov, BOB)]).toEqual([10, 40]);
    net.line = 'up';
    await provJob(); await provJob();
    expect([await balance(home, ALICE), await balance(prov, BOB)]).toEqual([10, 40]);
    expect((await prov.getDispute(id))?.status).toBe('resolved');
  });

  it('a refund that never left this server keeps no record, and the dispute goes on', async () => {
    const { tc, id } = await item();
    net.line = 'down';
    expect((await rule(tc)).ok).toBe(false);
    net.line = 'up';
    expect(await events(home, id)).not.toContain('refund_asked');
    expect(await resolveDisputeOnce(home, id, tc, async () => true)).toBe('resolved');
    expect([await balance(home, ALICE), await balance(prov, BOB)]).toEqual([0, 50]);
  });

  it('after 7 days without an answer the asking stops: the log says so and the operator hears', async () => {
    const { tc, id } = await item();
    net.line = 'silent';
    expect((await rule(tc)).ok).toBe(false);
    vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + 7.5 * DAY });
    try { await homeJob(); } finally { vi.useRealTimers(); }
    expect(await events(home, id)).toContain('refund_unanswered');
    expect(await told(home, OP_HOME, 'dispute_refund_unanswered', id)).toHaveLength(1);
    net.line = 'up';
    // The same round escalated the dispute, and that step waits in the outbox: it goes before a new ruling.
    expect(await rule(tc)).toMatchObject({ ok: false, status: 503 });
    vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + 9 * DAY });
    try { await runWorkOutbox({ storage: home, config: homeConfig }); } finally { vi.useRealTimers(); }
    expect((await prov.getDispute(id))?.status).toBe('escalated');
    expect(await rule(tc)).toMatchObject({ ok: true });
    expect([await balance(home, ALICE), await balance(prov, BOB)]).toEqual([6, 43]);
  });
});

describe('a side that cannot move', () => {
  it('a provider whose balance goes away while the requester\'s server answers has paid the refund already', async () => {
    const { tc, id } = await item();
    net.before = async () => { net.before = null; await setBalance(prov, BOB, 3); };
    expect(await fault(tc)).toMatchObject({ ok: true, refund: 10 });
    expect([await balance(home, ALICE), await balance(prov, BOB)]).toEqual([10, 3]);
    await provJob();
    expect(await balance(prov, BOB)).toBe(3);
    expect(await told(prov, OP_PROV, 'dispute_refund_owed', id)).toHaveLength(0);
  });

  it('a refund an earlier version asked for, which took nothing first: the provider owes it, and the job takes it later', async () => {
    const { tc, id } = await item();
    const asked_at = new Date().toISOString();
    await keepAsked(prov, {
      dispute_id: id, tracking_code: tc, side: 'fault', to_requester: TOLL, burned: 0, ruling: 'requester_wins',
      reason: 'The provider accepted fault.', event: 'accept_fault', asked_at, calls: [], unanswered: true,
    });
    await setBalance(prov, BOB, 3);
    await provJob();
    expect(await balance(home, ALICE)).toBe(10);
    expect(await balance(prov, BOB)).toBe(3);
    expect((await prov.getDispute(id))?.status).toBe('resolved');
    expect(await told(prov, OP_PROV, 'dispute_refund_owed', id)).toHaveLength(1);
    await provJob();
    expect(await balance(prov, BOB)).toBe(3);
    await setBalance(prov, BOB, 30);
    await provJob(); await provJob();
    expect(await balance(prov, BOB)).toBe(20);
    expect((await events(prov, id)).filter(e => e === 'refund_taken')).toHaveLength(1);
  });

  it('a requester with no account at home: nothing is asked and nothing moves', async () => {
    const { tc, id } = await item(0, 'open', `gone@${HOME}`);
    expect(await rule(tc)).toMatchObject({ ok: false, code: 'REQUESTER_GONE' });
    expect(net.sent).toEqual([]);
    expect(await balance(prov, BOB)).toBe(50);
    expect((await home.getDispute(id))?.status).toBe('open');
    // The provider accepts the fault: home refuses, so the provider keeps what it has.
    expect(await fault(tc)).toMatchObject({ ok: false, code: 'REQUESTER_GONE' });
    expect(await balance(prov, BOB)).toBe(50);
    expect((await prov.getDispute(id))?.status).toBe('open');
  });

  it('a requester whose account goes while the other server answers: a refusal, a record and a notice, not a success', async () => {
    await home.createGHII(person(HOME, 'carol', 0));
    const { tc, id } = await item(0, 'open', `carol@${HOME}`);
    net.before = async () => { net.before = null; await home.deleteGHII(`carol@${HOME}`); };
    expect(await rule(tc)).toMatchObject({ ok: false, code: 'REQUESTER_GONE' });
    const last = (await home.getDisputeAuditLog(id)).at(-1)!;
    expect(last.data).toMatchObject({ receiver_gone: true, not_returned: 6 });
    expect(await told(home, OP_HOME, 'dispute_refund_no_receiver', id)).toHaveLength(1);
  });

  it('use kept: a provider whose balance is short from the start is refused, and nothing changes', async () => {
    const { tc, id } = await item();
    await setBalance(prov, BOB, 3);
    expect(await fault(tc)).toMatchObject({ ok: false, code: 'PROVIDER_BALANCE_SHORT' });
    expect(await rule(tc)).toMatchObject({ ok: false, code: 'PROVIDER_BALANCE_SHORT' });
    expect(await balance(home, ALICE)).toBe(0);
    for (const s of [home, prov]) expect((await s.getDispute(id))?.status).toBe('open');
  });
});

describe('an accepted fault takes the share back first (Core FED-48)', () => {
  const refundLines = async (tc: string): Promise<number[]> =>
    (await prov.getTransactions(BOB, 500)).filter(t => t.type === 'dispute_refund' && t.trackingCode === tc).map(t => t.amount).sort((a, b) => a - b);

  it('the share has left the provider when the step reaches the requester\'s server, and it leaves once', async () => {
    const { tc, id } = await item();
    const seen: unknown[] = [];
    net.arrives = async () => { seen.push([await balance(home, ALICE), await balance(prov, BOB)]); };
    expect(await fault(tc)).toMatchObject({ ok: true, refund: 10 });
    expect(seen).toEqual([[0, 40]]);
    expect([await balance(home, ALICE), await balance(prov, BOB)]).toEqual([10, 40]);
    expect(await refundLines(tc)).toEqual([-10]);
    for (const s of [home, prov]) expect((await s.getDispute(id))?.status).toBe('resolved');
  });

  it('a step that never left this server, and a refusal there, give the share back', async () => {
    const down = await item();
    net.line = 'down';
    expect((await fault(down.tc)).ok).toBe(false);
    expect(await balance(prov, BOB)).toBe(50);
    expect(await refundLines(down.tc)).toEqual([-10, 10]);
    net.line = 'up';
    const gone = await item(0, 'open', `gone@${HOME}`);
    expect(await fault(gone.tc)).toMatchObject({ ok: false, code: 'REQUESTER_GONE' });
    expect(await balance(prov, BOB)).toBe(50);
    expect(await refundLines(gone.tc)).toEqual([-10, 10]);
    // The dispute goes on, and the same move works when it can.
    expect(await fault(down.tc)).toMatchObject({ ok: true });
    expect(await balance(prov, BOB)).toBe(40);
  });

  it('accepted again while the answer is not known, the share is not taken twice, whatever the balance holds', async () => {
    const { tc } = await item();
    net.line = 'silent';
    expect((await fault(tc)).ok).toBe(false);
    await setBalance(prov, BOB, 3);
    expect((await fault(tc)).ok).toBe(false);
    net.line = 'up';
    expect(await fault(tc)).toMatchObject({ ok: true });
    expect([await balance(home, ALICE), await balance(prov, BOB)]).toEqual([10, 3]);
    expect(await refundLines(tc)).toEqual([-10]);
  });

  it('the requester\'s server ends the dispute without this refund: withdrawn gives the share back, a ruling takes only its own', async () => {
    const one = await item(); const two = await item();
    net.line = 'silent';
    expect((await fault(one.tc)).ok).toBe(false);
    expect((await fault(two.tc)).ok).toBe(false);
    expect(await balance(prov, BOB)).toBe(30);
    net.line = 'up';
    const w = await at(home, one.tc);
    expect(await tellDisputeAcross({ storage: home, config: homeConfig }, w.work, 'withdrawn', { dispute_id: one.id })).toMatchObject({ ok: true });
    expect(await balance(prov, BOB)).toBe(40);
    expect(await refundLines(one.tc)).toEqual([-10, 10]);
    expect(await rule(two.tc)).toMatchObject({ ok: true });
    expect([await balance(home, ALICE), await balance(prov, BOB)]).toEqual([6, 43]);
    await provJob();
    expect(await balance(prov, BOB)).toBe(43);
  });

  it('a ruling the provider can pay only with the share that was taken: it is given back first', async () => {
    const { tc } = await item();
    net.line = 'silent';
    expect((await fault(tc)).ok).toBe(false);
    await setBalance(prov, BOB, 0);
    net.line = 'up';
    expect(await rule(tc)).toMatchObject({ ok: true });
    expect([await balance(home, ALICE), await balance(prov, BOB)]).toEqual([6, 3]);
  });

  it('after 7 days without an answer the asking stops and the share stays out; a later acceptance asks again', async () => {
    const { tc, id } = await item();
    net.line = 'silent';
    expect((await fault(tc)).ok).toBe(false);
    vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + 7.5 * DAY });
    try { await provJob(); await provJob(); } finally { vi.useRealTimers(); }
    expect((await events(prov, id)).filter(e => e === 'refund_unanswered')).toHaveLength(1);
    expect(await told(prov, OP_PROV, 'dispute_refund_unanswered', id)).toHaveLength(1);
    // Given back now, the requester could have it on the other server and the provider here.
    expect(await balance(prov, BOB)).toBe(40);
    net.line = 'up';
    await provJob();
    expect(net.sent).toEqual([]);
    expect(await fault(tc)).toMatchObject({ ok: true });
    expect([await balance(home, ALICE), await balance(prov, BOB)]).toEqual([10, 40]);
  });

  it('the other server is removed in an emergency: the share that was taken comes back (Core FED-15)', async () => {
    const { tc, id } = await item();
    net.line = 'silent';
    expect((await fault(tc)).ok).toBe(false);
    await endOpenWorkWith(prov, HOME);
    expect(await balance(prov, BOB)).toBe(50);
    await endOpenWorkWith(prov, HOME); await provJob();
    expect(await balance(prov, BOB)).toBe(50);
    expect((await prov.getDispute(id))?.status).toBe('open');
  });
});

describe('the timeout job and the other server', () => {
  it('tells the provider\'s server that the dispute went to the operator, and that person is told there', async () => {
    const { tc, id } = await item(8);
    await homeJob();
    expect((await home.getDispute(id))?.status).toBe('escalated');
    expect((await prov.getDispute(id))?.status).toBe('escalated');
    expect((await prov.getWork(tc))?.status).toBe('escalated');
    expect(await told(prov, BOB, 'dispute_escalated', tc)).toHaveLength(1);
  });

  it('the copy on the provider\'s server is not escalated or refunded by that server\'s own clock', async () => {
    const { tc, id } = await item(40, 'escalated');
    await provJob();
    expect((await prov.getDispute(id))?.status).toBe('escalated');
    expect(await balance(prov, BOB)).toBe(50);
    // Closed at home, so that the next test's job has one dispute to settle.
    expect(await resolveDisputeOnce(home, id, tc, async () => true)).toBe('resolved');
  });

  it('use kept: a dispute of 30 days is refunded through the provider\'s server', async () => {
    const { tc, id } = await item(31, 'escalated');
    await homeJob();
    expect([await balance(home, ALICE), await balance(prov, BOB)]).toEqual([10, 40]);
    for (const s of [home, prov]) expect((await s.getDispute(id))?.status).toBe('resolved');
    expect((await home.getWork(tc))?.status).toBe('settled');
  });
});
