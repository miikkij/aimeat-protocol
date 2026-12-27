/**
 * @file test/unit/federation-work-outbox-order.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description change-prover run of federation phase 5.4, between two servers, each with its own storage
 *   and node key; peerFetch is stubbed to call the other server's receiveWorkStep:
 *   1. A dispute `opened` step the provider's server did not take goes to the outbox; the requester then
 *      withdraws at home. The withdrawal waits behind the opening in the outbox, so the provider's copy
 *      closes and the daily settlement agrees.
 *   2. A dispute after the settlement: work a settlement took in is disputed, and a ruling gives part of
 *      the toll back. Both servers take the item out of its settlement again, and the next settlement
 *      carries the refund as a correction of the earlier one, which both agree on.
 *   3. An account's erasure clears the words it wrote in the moves waiting in the outbox, and keeps the moves.
 * @usage cd aimeat && pnpm exec vitest run test/unit/federation-work-outbox-order.test.ts
 * @version-history
 *   v1.1.1 — 2026-12-16 — Types follow the current code (check:test-types back to its baseline).
 *   v1.1.0 — 2026-12-15 — The dispute after the settlement and the erasure (questions of the same run).
 *   v1.0.0 — 2026-12-15 — Initial (change-prover run).
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import { rmSync, existsSync } from 'node:fs';

vi.mock('../../src/utils/logger.js', () => ({
  logger: { warn: vi.fn(), info: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

// HOME sorts before PROV, so HOME proposes the daily settlement.
const HOME = 'aimeat-unit-oo-a-home';
const PROV = 'aimeat-unit-oo-b-prov';
const net = { up: true, prov: null as null | { storage: unknown; config: unknown }, homeKey: '' };

vi.mock('../../src/utils/peer-fetch.js', async () => ({
  PEER_ANSWER_MAX_BYTES: 4 * 1024 * 1024,
  peerFetch: async (_url: string, init: RequestInit = {}) => {
    if (!net.up) return { ok: false, reason: 'unreachable', message: 'down' };
    const { receiveWorkStep } = await import('../../src/services/federation/work/receive.js');
    const body = JSON.parse(String(init.body)) as { step: unknown };
    const out = await receiveWorkStep(net.prov as never, { node: HOME, publicKey: net.homeKey, via: 'peer' }, body.step);
    return { ok: true, status: out.status, headers: new Headers(), text: JSON.stringify(out.body), json: out.body };
  },
}));

import { createStorage } from '../../src/storage/storage-factory.js';
import type { Storage, WorkRecord } from '../../src/storage/interface.js';
import { generateKeyPair } from '../../src/auth/keypair.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import { peerRegistry } from '../../src/services/peer/registry.js';
import type { PeerInfo } from '../../src/services/federation.js';
import { tellDisputeAcross } from '../../src/services/federation/work/dispute.js';
import { purgeOutboxFor, runWorkOutbox } from '../../src/services/federation/work/outbox.js';
import { resolveAcross } from '../../src/services/federation/work/dispute.js';
import { listWorkSettlements } from '../../src/services/federation/work/settlement.js';
import { OUTBOX_NS } from '../../src/services/federation/work/outbox.js';
import { resolveDisputeOnce } from '../../src/services/disputes-record/audit.js';
import { proposeSettlement } from '../../src/services/federation/work/settlement.js';

const HOME_DB = `./test/.fw-outbox-order-home-${process.pid}.db`;
const PROV_DB = `./test/.fw-outbox-order-prov-${process.pid}.db`;
let home: Storage; let prov: Storage;
let homeConfig: AimeatConfig; let provConfig: AimeatConfig;
const TC = 'tc-1765000000101-bbbbbbb1';
const DISPUTE = 'dispute-0123456789abcdef';

function row(side: 'requester' | 'provider', tc = TC): WorkRecord {
  const now = new Date().toISOString();
  return {
    trackingCode: tc, status: 'delivered', actionId: 'a', providerGaii: `doer@${PROV}`, requesterGaii: `alice@${HOME}`, input: { n: 1 },
    cost: { toll: 3, networkFee: 0, total: 3, inEscrow: 0 }, ttlExpiresAt: new Date(Date.now() + 3600_000).toISOString(),
    createdAt: now, updatedAt: now, federation: { side, peerNode: side === 'requester' ? PROV : HOME, via: 'peer', steps: [] },
  } as WorkRecord;
}

beforeAll(async () => {
  home = await createStorage({ provider: 'sqlite', sqlitePath: HOME_DB });
  prov = await createStorage({ provider: 'sqlite', sqlitePath: PROV_DB });
  const hk = await generateKeyPair(); const pk = await generateKeyPair();
  await home.setNodeKey(hk.publicKey, hk.privateKey);
  await prov.setNodeKey(pk.publicKey, pk.privateKey);
  net.homeKey = hk.publicKey;
  homeConfig = { ...loadConfig().config, nodeId: HOME, baseUrl: 'https://home.test' } as AimeatConfig;
  provConfig = { ...loadConfig().config, nodeId: PROV, baseUrl: 'https://prov.test' } as AimeatConfig;
  net.prov = { storage: prov, config: provConfig };
  const now = new Date().toISOString();
  peerRegistry<PeerInfo>(HOME).set(PROV, {
    nodeId: PROV, url: 'https://prov.test', publicKey: pk.publicKey, status: 'active', addedAt: now, lastSeen: now,
    shareCatalogue: false, replicateMemory: false, allowRouting: true, allowMessaging: true, allowBroadcast: false,
    allowSettlement: true, peerMode: 'federation', allowFederatedAuth: false, federationAuthScopes: [],
  } as PeerInfo);
  await home.createWork(row('requester'));
  await prov.createWork(row('provider'));
  // The two people whose balances a refund moves: the requester at home, the provider's owner on the provider's server.
  await home.createGHII({ username: 'alice', nodeId: HOME, ghii: `alice@${HOME}`, displayName: 'alice', verificationLevel: 0, ownerName: 'alice', totpEnabled: false, morselBalance: 0, loginCount: 0, createdAt: now, updatedAt: now } as never);
  await prov.createGHII({ username: 'doer', nodeId: PROV, ghii: `doer@${PROV}`, displayName: 'doer', verificationLevel: 0, ownerName: 'doer', totpEnabled: false, morselBalance: 20, loginCount: 0, createdAt: now, updatedAt: now } as never);
}, 60_000);

afterAll(async () => {
  for (const s of [home, prov]) await (s as unknown as { close?: () => void | Promise<void> }).close?.();
  for (const p of [HOME_DB, PROV_DB]) for (const s of ['', '-wal', '-shm']) if (existsSync(p + s)) { try { rmSync(p + s); } catch { /* scratch */ } }
});

describe('the outbox and a later dispute move', () => {
  it('a withdrawn dispute stays closed on the provider\'s server after the outbox delivers the earlier `opened`', async () => {
    const deps = { storage: home, config: homeConfig };
    // POST /v1/work/:tc/dispute at home (routes/disputes.ts): the dispute is made here, then the other server is told, resend on.
    const now = new Date().toISOString();
    await home.transitionWorkStatus(TC, ['delivered'], 'disputed', now);
    await home.createDispute({ id: DISPUTE, trackingCode: TC, status: 'open', openedBy: `alice@${HOME}`, reason: 'wrong', createdAt: now, updatedAt: now } as never);
    net.up = false;
    const opened = await tellDisputeAcross(deps, (await home.getWork(TC))!, 'opened', { dispute_id: DISPUTE, reason: 'wrong' }, { resend: true });
    expect(opened.ok).toBe(false);
    // POST /v1/work/:tc/withdraw at home: resolved here, then the other server is told, resend on.
    net.up = true;
    expect(await resolveDisputeOnce(home, DISPUTE, TC, async () => true)).toBe('resolved');
    const withdrawn = await tellDisputeAcross(deps, (await home.getWork(TC))!, 'withdrawn', { dispute_id: DISPUTE }, { resend: true });
    // The provider's server holds no dispute yet, so it refuses `withdrawn` with a 404, which the outbox does not keep.
    expect(withdrawn.ok).toBe(false);
    // The outbox job's next round.
    await runWorkOutbox(deps);
    const provDispute = await prov.getDisputeByTrackingCode(TC);
    expect.soft(provDispute?.status ?? 'none', 'the dispute on the provider\'s server after the requester withdrew it at home').not.toBe('open');
    expect.soft((await prov.getWork(TC))?.status, 'the provider\'s row after the requester withdrew at home').not.toBe('disputed');
    // The consequence for the daily settlement: home lists the item as finished, the provider's server holds it disputed.
    expect.soft(await proposeSettlement(deps, PROV), 'the daily settlement of the item').toBe('settled');
  });
});

describe('a dispute after the settlement', () => {
  it('both servers take the item out of its settlement, and the next settlement carries the refund as a correction', async () => {
    const TC2 = 'tc-1765000000102-bbbbbbb2';
    const D2 = 'dispute-0123456789abcd02';
    const deps = { storage: home, config: homeConfig };
    await home.createWork(row('requester', TC2));
    await prov.createWork(row('provider', TC2));
    expect(await proposeSettlement(deps, PROV)).toBe('settled');
    const first = (await home.getWork(TC2))?.federation?.settlement;
    expect(first).toBeTruthy();
    expect((await prov.getWork(TC2))?.federation?.settlement).toBe(first);

    // Disputed after it was settled, and ruled at home: 2 of the toll of 3 back to the requester.
    const now = new Date().toISOString();
    await home.transitionWorkStatus(TC2, ['delivered'], 'disputed', now);
    await home.createDispute({ id: D2, trackingCode: TC2, status: 'open', openedBy: `alice@${HOME}`, reason: 'half', createdAt: now, updatedAt: now } as never);
    expect((await tellDisputeAcross(deps, (await home.getWork(TC2))!, 'opened', { dispute_id: D2, reason: 'half' }, { resend: true })).ok).toBe(true);
    const ruled = await resolveAcross(deps, (await home.getWork(TC2))!, (await home.getDispute(D2))!, { toRequester: 2, burned: 0, ruling: 'split', reason: 'half', actor: `op@${HOME}`, event: 'ruled' });
    expect(ruled.ok).toBe(true);
    for (const s of [home, prov]) {
      const f = (await s.getWork(TC2))?.federation;
      expect(f?.settlement, 'taken out of its settlement').toBeUndefined();
      expect(f?.settledBefore).toBe(first);
    }

    expect(await proposeSettlement(deps, PROV)).toBe('settled');
    const second = (await home.getWork(TC2))?.federation?.settlement;
    expect(second).toBeTruthy();
    expect(second).not.toBe(first);
    expect((await prov.getWork(TC2))?.federation?.settlement).toBe(second);
    const atHome = (await listWorkSettlements(home, PROV)).settlements.find(x => x.id === second);
    const atProv = (await listWorkSettlements(prov, HOME)).settlements.find(x => x.id === second);
    // The correction counts only the refund, the other way: the provider's server owes home 2 back.
    expect(atHome).toMatchObject({ items: 1, net_morsels: 2 });
    expect(atProv).toMatchObject({ items: 1, net_morsels: -2 });
  });
});

describe('an account\'s erasure', () => {
  it('clears the words the account wrote in the moves waiting in the outbox, and keeps the moves', async () => {
    const TC3 = 'tc-1765000000103-bbbbbbb3';
    const deps = { storage: home, config: homeConfig };
    await home.createWork(row('requester', TC3));
    await prov.createWork(row('provider', TC3));
    net.up = false;
    const now = new Date().toISOString();
    await home.transitionWorkStatus(TC3, ['delivered'], 'disputed', now);
    await home.createDispute({ id: 'dispute-0123456789abcd03', trackingCode: TC3, status: 'open', openedBy: `alice@${HOME}`, reason: 'my private words', createdAt: now, updatedAt: now } as never);
    await tellDisputeAcross(deps, (await home.getWork(TC3))!, 'opened', { dispute_id: 'dispute-0123456789abcd03', reason: 'my private words' }, { resend: true });
    const queued = async () => (await home.listMemory(OUTBOX_NS, { prefix: 'item.', limit: 50 })).map(r => (r.value as { step?: { tracking_code: string; event?: string; reason?: string } }).step).filter(st => st?.tracking_code === TC3);
    expect((await queued())[0]?.reason).toBe('my private words');
    expect(await purgeOutboxFor(home, [`alice@${HOME}`])).toBeGreaterThan(0);
    const after = await queued();
    expect(after).toHaveLength(1);
    expect(after[0]?.event).toBe('opened');
    expect(after[0]?.reason).toBeUndefined();
    net.up = true;
  });
});
