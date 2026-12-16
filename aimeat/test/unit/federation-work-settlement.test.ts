/**
 * @file test/unit/federation-work-settlement.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The parts of the daily settlement of work between two servers (federation phase 5.4,
 *   services/federation/work/settlement.ts) that the four-node journey cannot reach, with the other
 *   server answered by a stub of peerFetch that signs real acks with a key pinned on a live peer link:
 *   1. A proposal whose items differ from this server's rows settles nothing, and the difference is kept.
 *   2. A proposal that agrees is acknowledged and its items settled; the same settlement again (its ack
 *      was lost) is acknowledged again, and the same id with another body is refused.
 *   3. A proposal whose answer did not arrive waits, and the next round sends the same settlement id
 *      and body, so the other server can acknowledge again what it settled.
 *   4. A network agreement's cap per period holds a delivery of work another server asked for.
 * @usage cd aimeat && pnpm exec vitest run test/unit/federation-work-settlement.test.ts
 * @version-history
 *   v1.0.1 — 2026-12-16 — Types follow the current code (check:test-types back to its baseline).
 *   v1.0.0 — 2026-12-15 — Initial (federation phase 5.4).
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import { rmSync, existsSync } from 'node:fs';

vi.mock('../../src/utils/logger.js', () => ({
  logger: { warn: vi.fn(), info: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

const OTHER = 'aimeat-unit-ws-other';
const THIS = 'aimeat-unit-ws-this';
/** How the stubbed other server answers a settlement: with a server error, or with its signed ack. */
const other = { mode: 'ack' as 'ack' | 'fail', key: null as null | { publicKey: string; privateKey: string }, seen: [] as Array<{ id: string; tracking_code: string; items: number }> };

vi.mock('../../src/utils/peer-fetch.js', async () => {
  const wire = await import('../../src/services/federation/work/wire.js');
  return {
    PEER_ANSWER_MAX_BYTES: 4 * 1024 * 1024,
    peerFetch: async (_url: string, init: RequestInit = {}) => {
      const body = JSON.parse(String(init.body)) as { step: { text: string } };
      const step = JSON.parse(body.step.text) as { id: string; tracking_code: string; settlement?: { items: unknown[] } };
      other.seen.push({ id: step.id, tracking_code: step.tracking_code, items: step.settlement?.items.length ?? 0 });
      if (other.mode === 'fail') {
        const json = { success: false, error: { code: 'INTERNAL', message: 'down' } };
        return { ok: true, status: 500, headers: new Headers(), text: JSON.stringify(json), json };
      }
      const ack = await wire.ackFor({ getNodeKey: async () => other.key } as never, OTHER, { ...step, from_node: THIS } as never, 'settled');
      const json = { success: true, data: { settlement: step.tracking_code, ack } };
      return { ok: true, status: 200, headers: new Headers(), text: JSON.stringify(json), json };
    },
  };
});

// The agreement's terms: a period of 30 days and at most 15 morsels of work a period.
vi.mock('../../src/services/federation/work/settlement.js', async (importOriginal) => {
  const real = await importOriginal<typeof import('../../src/services/federation/work/settlement.js')>();
  return { ...real, settlementTermsOf: async () => ({ period_days: 30, cap_morsels: 15 }) };
});

import { createStorage } from '../../src/storage/storage-factory.js';
import type { Storage, WorkRecord } from '../../src/storage/interface.js';
import { generateKeyPair } from '../../src/auth/keypair.js';
import { initNodeKeys } from '../../src/auth/jwt.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import { peerRegistry } from '../../src/services/peer/registry.js';
import type { PeerInfo } from '../../src/services/federation.js';
import { WORK_STEP_KIND, type WorkStep } from '../../src/services/federation/work/wire.js';
import { listWorkSettlements, proposeSettlement, receiveSettlement } from '../../src/services/federation/work/settlement.js';
import { deliveryRoom } from '../../src/services/federation/work/provider.js';

const SQLITE_PATH = `./test/.federation-work-settlement-${process.pid}.db`;
let storage: Storage;
let config: AimeatConfig;
const deps = () => ({ storage, config });

/** A row of work this server did for OTHER's requester (`side` provider) or asked of OTHER's provider. */
async function row(tc: string, toll: number, side: 'provider' | 'requester', status = 'delivered', agreement?: string): Promise<WorkRecord> {
  const now = new Date().toISOString();
  return storage.createWork({
    trackingCode: tc, status, actionId: 'a',
    providerGaii: side === 'provider' ? `doer@${THIS}` : `doer@${OTHER}`,
    requesterGaii: side === 'provider' ? `alice@${OTHER}` : `alice@${THIS}`, input: { n: 1 },
    cost: { toll, networkFee: 0, total: toll, inEscrow: 0 }, ttlExpiresAt: new Date(Date.now() + 3600_000).toISOString(),
    createdAt: now, updatedAt: now, federation: { side, peerNode: OTHER, via: 'peer', steps: [], ...(agreement ? { agreement } : {}) },
  } as WorkRecord);
}

/** A settlement step from OTHER to this server. */
function fromOther(id: string, settlement: WorkStep['settlement']): { step: WorkStep; signed: { node: string; text: string; signature: string } } {
  const step: WorkStep = { kind: WORK_STEP_KIND, step: 'settlement', id: `step-${Math.random().toString(36).slice(2)}`, tracking_code: id, from_node: OTHER, to_node: THIS, at: new Date().toISOString(), settlement };
  return { step, signed: { node: OTHER, text: JSON.stringify(step), signature: 'sig' } };
}

beforeAll(async () => {
  storage = await createStorage({ provider: 'sqlite', sqlitePath: SQLITE_PATH });
  const kp = await generateKeyPair();
  await storage.setNodeKey(kp.publicKey, kp.privateKey);
  await initNodeKeys(kp.publicKey, kp.privateKey);
  other.key = await generateKeyPair();
  config = { ...loadConfig().config, nodeId: THIS, baseUrl: 'https://this.test', maxOperatorMintPerDay: 1000 } as AimeatConfig;
  const now = new Date().toISOString();
  peerRegistry<PeerInfo>(THIS).set(OTHER, {
    nodeId: OTHER, url: 'https://other.test', publicKey: other.key.publicKey, status: 'active', addedAt: now, lastSeen: now,
    shareCatalogue: false, replicateMemory: false, allowRouting: true, allowMessaging: true, allowBroadcast: false,
    allowSettlement: true, peerMode: 'federation', allowFederatedAuth: false, federationAuthScopes: [],
  } as PeerInfo);
}, 60_000);

afterAll(async () => {
  await (storage as unknown as { close?: () => void | Promise<void> }).close?.();
  for (const s of ['', '-wal', '-shm']) if (existsSync(SQLITE_PATH + s)) { try { rmSync(SQLITE_PATH + s); } catch { /* scratch */ } }
});

describe('the answering server', () => {
  it('settles nothing when the listed items differ from its rows, and keeps the difference', async () => {
    await row('tc-1765100000001-bbbbbbb1', 10, 'provider');
    // OTHER is the requester's home: its people owe ('from'). It claims a toll of 12; this server holds 10.
    const { step, signed } = fromOther('st-2026-12-15-aaaaaaaaaaa1', { items: [{ tracking_code: 'tc-1765100000001-bbbbbbb1', owed_by: 'from', toll: 12, refunded: 0 }], net: -12 });
    const answer = await receiveSettlement(deps(), OTHER, step, signed as never);
    expect(answer.status).toBe(409);
    expect(JSON.stringify(answer.body)).toContain('SETTLEMENT_DIFFERS');
    expect((await storage.getWork('tc-1765100000001-bbbbbbb1'))?.federation?.settlement).toBeUndefined();
    const kept = await listWorkSettlements(storage, OTHER);
    expect(kept.settlements).toHaveLength(0);
    expect(kept.mismatches).toHaveLength(1);
  });

  it('acknowledges a proposal that agrees, acknowledges the same one again, and refuses the same id with another body', async () => {
    const body = { items: [{ tracking_code: 'tc-1765100000001-bbbbbbb1', owed_by: 'from' as const, toll: 10, refunded: 0 }], net: -10 };
    const first = fromOther('st-2026-12-15-aaaaaaaaaaa2', body);
    const a = await receiveSettlement(deps(), OTHER, first.step, first.signed as never);
    expect(a.status).toBe(200);
    expect((await storage.getWork('tc-1765100000001-bbbbbbb1'))?.federation?.settlement).toBe('st-2026-12-15-aaaaaaaaaaa2');
    const kept = (await listWorkSettlements(storage, OTHER)).settlements;
    expect(kept).toHaveLength(1);
    // From this server's view: OTHER owes it the toll.
    expect(kept[0]).toMatchObject({ id: 'st-2026-12-15-aaaaaaaaaaa2', proposed_by: OTHER, items: 1, net_morsels: 10 });

    const again = fromOther('st-2026-12-15-aaaaaaaaaaa2', body);
    const b = await receiveSettlement(deps(), OTHER, again.step, again.signed as never);
    expect(b.status).toBe(200);
    const ack = (b.body as { data: { ack: { text: string }; again: boolean } }).data;
    expect(ack.again).toBe(true);
    expect(JSON.parse(ack.ack.text).of).toBe(again.step.id);
    expect((await listWorkSettlements(storage, OTHER)).settlements).toHaveLength(1);

    const changed = fromOther('st-2026-12-15-aaaaaaaaaaa2', { ...body, net: -9 });
    const c = await receiveSettlement(deps(), OTHER, changed.step, changed.signed as never);
    expect(c.status).toBe(409);
  });
});

describe('the proposing server', () => {
  it('keeps a proposal whose answer did not arrive, and sends the same id and body in the next round', async () => {
    await row('tc-1765100000002-ccccccc2', 7, 'requester');
    other.mode = 'fail';
    other.seen = [];
    expect(await proposeSettlement(deps(), OTHER)).toBe('unreachable');
    const waiting = (await listWorkSettlements(storage, OTHER)).waiting;
    expect(waiting).toHaveLength(1);
    expect((await storage.getWork('tc-1765100000002-ccccccc2'))?.federation?.settlement).toBeUndefined();

    // Work finished meanwhile waits for the round after: the proposal stays as it was sent.
    await row('tc-1765100000003-ccccccc3', 5, 'requester');
    other.mode = 'ack';
    expect(await proposeSettlement(deps(), OTHER)).toBe('settled');
    expect(other.seen).toHaveLength(2);
    expect(other.seen[1].tracking_code).toBe(other.seen[0].tracking_code);
    expect(other.seen[1].items).toBe(other.seen[0].items);
    expect(other.seen[1].id).not.toBe(other.seen[0].id);
    expect((await storage.getWork('tc-1765100000002-ccccccc2'))?.federation?.settlement).toBe(waiting[0].id);
    expect((await storage.getWork('tc-1765100000003-ccccccc3'))?.federation?.settlement).toBeUndefined();
    const after = await listWorkSettlements(storage, OTHER);
    expect(after.waiting).toHaveLength(0);
    expect(after.settlements.find(s => s.id === waiting[0].id)).toMatchObject({ proposed_by: THIS, net_morsels: -7 });

    // The next round takes in the work finished meanwhile.
    expect(await proposeSettlement(deps(), OTHER)).toBe('settled');
    expect((await storage.getWork('tc-1765100000003-ccccccc3'))?.federation?.settlement).toBeTruthy();
  });
});

describe('the network agreement\'s cap', () => {
  it('holds a delivery of work another server asked for past the cap of the period, and lets one within it go', async () => {
    const within = await row('tc-1765100000004-ddddddd4', 10, 'provider', 'accepted', 'agr-unit-cap');
    expect(await deliveryRoom(deps(), within)).toEqual({ ok: true });
    await storage.addTransaction({
      id: 'tx-unit-cap-1', gaii: `doer@${THIS}`, type: 'federation_work_earned', amount: 10,
      counterpartyGaii: OTHER, trackingCode: within.trackingCode, timestamp: new Date().toISOString(),
    } as never);
    const past = await row('tc-1765100000005-ddddddd5', 10, 'provider', 'accepted', 'agr-unit-cap');
    const refused = await deliveryRoom(deps(), past);
    expect(refused).toMatchObject({ ok: false, status: 429, code: 'AGREEMENT_CAP', details: { cap_morsels: 15, used: 10 } });
    // Work outside any agreement is not held by it.
    const outside = await row('tc-1765100000006-ddddddd6', 10, 'provider', 'accepted');
    expect(await deliveryRoom(deps(), outside)).toEqual({ ok: true });
  });
});
