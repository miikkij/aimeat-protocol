/**
 * @file test/unit/home-move-morsels.test.ts
 * @author change-prover
 * SPDX-License-Identifier: MIT
 * @description change-prover proof (federation phase 4, 4.2): two nodes in one process, the move
 *   messages routed between their handlers. The old home's hourly round sends the confirmed move
 *   again while the new home is still taking the records; the new home adds the person's morsels a
 *   second time.
 * @usage cd aimeat && pnpm exec vitest run test/unit/home-move-morsels.test.ts
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import { rmSync, existsSync } from 'node:fs';

vi.mock('../../src/utils/logger.js', () => ({
  logger: { warn: vi.fn(), info: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

const hub = vi.hoisted(() => ({ fn: null as null | ((...a: unknown[]) => Promise<unknown>) }));
vi.mock('../../src/services/identity-record/move-wire.js', async (orig) => {
  const real = await orig<typeof import('../../src/services/identity-record/move-wire.js')>();
  return { ...real, sendMove: (...a: unknown[]) => hub.fn!(...a) };
});

import { createStorage } from '../../src/storage/storage-factory.js';
import type { Storage } from '../../src/storage/interface.js';
import type { PeerInfo } from '../../src/services/federation.js';
import { loadConfig } from '../../src/config.js';
import { generateKeyPair } from '../../src/auth/keypair.js';
import { provisionOwner } from '../../src/services/owner/provisioning.js';
import { homeLogOf } from '../../src/services/identity-record/person-store.js';
import { confirmMoveOut, filesOfMove, moveDone, moveRound, receiveMoveRequest, recordsPage } from '../../src/services/identity/move-home.js';
import { receiveMoveConfirmed, startMoveIn } from '../../src/services/identity/move-new.js';
import { getMoveIn, getMoveOut } from '../../src/services/identity-record/move-store.js';

const H = 'aimeat-prv-old';
const N = 'aimeat-prv-new';
const PATH_H = `./test/.prover-move-morsels-h-${process.pid}.db`;
const PATH_N = `./test/.prover-move-morsels-n-${process.pid}.db`;
let sh: Storage;
let sn: Storage;
const peersH = new Map<string, PeerInfo>();
const peersN = new Map<string, PeerInfo>();
const cfgH = () => ({ ...loadConfig({}).config, nodeId: H, baseUrl: 'https://old.test', federationTimeoutMs: 200 });
const cfgN = () => ({ ...loadConfig({}).config, nodeId: N, baseUrl: 'https://new.test', federationTimeoutMs: 200 });
const depsH = () => ({ storage: sh, config: cfgH(), peers: peersH });
const depsN = () => ({ storage: sn, config: cfgN(), peers: peersN });
let failRecords = 0;

type Out = { ok: boolean } & Record<string, unknown>;
const wrap = (out: Out) => {
  if (!out.ok) return out;
  const data: Record<string, unknown> = { ...out };
  delete data.ok;
  return { ok: true, data: JSON.parse(JSON.stringify(data)) };
};

beforeAll(async () => {
  sh = await createStorage({ provider: 'sqlite', sqlitePath: PATH_H });
  sn = await createStorage({ provider: 'sqlite', sqlitePath: PATH_N });
  const kh = await generateKeyPair();
  const kn = await generateKeyPair();
  await sh.setNodeKey(kh.publicKey, kh.privateKey);
  await sn.setNodeKey(kn.publicKey, kn.privateKey);
  peersH.set(N, { nodeId: N, url: 'https://new.test', publicKey: kn.publicKey, status: 'active', tier: 'member' } as PeerInfo);
  peersN.set(H, { nodeId: H, url: 'https://old.test', publicKey: kh.publicKey, status: 'active', tier: 'member' } as PeerInfo);

  hub.fn = async (...a: unknown[]) => {
    const [deps, peer, kind, body] = a as [{ config: { nodeId: string } }, PeerInfo, string, Record<string, unknown>];
    const msg = { node: deps.config.nodeId, kind, body: JSON.parse(JSON.stringify({ ...body, kind })) } as never;
    if (peer.nodeId === H) {
      if (kind === 'move-request') return wrap(await receiveMoveRequest(depsH(), msg) as Out);
      if (kind === 'move-records') {
        if (failRecords > 0) { failRecords--; return { ok: false, status: 502, code: 'NODE_UNREACHABLE', message: 'down for a moment' }; }
        const o = await recordsPage(depsH(), msg);
        return o.ok ? { ok: true, data: JSON.parse(JSON.stringify(o.data)) } : o;
      }
      if (kind === 'move-files') {
        const o = await filesOfMove(depsH(), msg);
        return o.ok ? { ok: true, data: JSON.parse(JSON.stringify(o.data)) } : o;
      }
      if (kind === 'move-done') return wrap(await moveDone(depsH(), msg) as Out);
    }
    if (peer.nodeId === N && kind === 'move-confirmed') return wrap(await receiveMoveConfirmed(depsN(), msg) as Out);
    return { ok: false, status: 404, code: 'NO_ROUTE', message: kind };
  };

  await provisionOwner(sh, cfgH(), { via: 'provisioning', username: 'alice', displayName: 'alice', noWelcomeBonus: true });
  await provisionOwner(sn, cfgN(), { via: 'provisioning', username: 'fxalice', displayName: 'alice', noWelcomeBonus: true });
  const personId = (await homeLogOf(sh, cfgH(), `alice@${H}`)).id;
  // alice's member account on the new home, as a federated sign-in through her home leaves it.
  await sn.updateOwner('fxalice', { managedBy: `federation:${H}` });
  await sn.updateGHII(`fxalice@${N}`, { externalIdentities: { federation: `alice@${H}`, person: personId }, morselBalance: 0 });
  await sh.updateGHII(`alice@${H}`, { morselBalance: 100 });
  await sh.setMemory({ ownerGaii: `alice@${H}`, key: 'notes.one', value: { t: 1 }, visibility: 'private', tags: [], version: 1, createdAt: new Date().toISOString(), updatedAt: new Date().toISOString() } as never);
}, 60_000);

afterAll(async () => {
  for (const s of [sh, sn]) await (s as unknown as { close?: () => void | Promise<void> }).close?.();
  for (const p of [PATH_H, PATH_N]) for (const s of ['', '-wal', '-shm']) if (existsSync(p + s)) { try { rmSync(p + s); } catch { /* scratch */ } }
});

describe('a home move carries the morsels once', () => {
  it('the old home sends the confirmed move again while the new home takes the records: the morsels arrive once', async () => {
    const started = await startMoveIn(depsN(), `fxalice@${N}`);
    expect(started.ok).toBe(true);
    const personId = (await homeLogOf(sh, cfgH(), `alice@${H}`)).id;
    // The first page of records does not come through (the old home is away for a moment).
    failRecords = 1;
    const confirmed = await confirmMoveOut(depsH(), `alice@${H}`, { request_id: (started as { move: { request_id: string } }).move.request_id });
    expect(confirmed.ok && confirmed.told_new_home).toBe(true);
    await vi.waitFor(async () => { expect(failRecords).toBe(0); });
    await new Promise(r => setTimeout(r, 50));
    expect((await getMoveIn(sn, personId))?.state).toBe('moving');
    expect((await sn.getGHII(`fxalice@${N}`))?.morselBalance).toBe(100);

    // The hourly round on the old home: the move is confirmed and not done, so it is sent again.
    await moveRound(depsH());
    await vi.waitFor(async () => { expect((await getMoveIn(sn, personId))?.state).toBe('done'); });
    expect((await getMoveOut(sh, `alice@${H}`))?.state).toBe('done');
    expect((await sh.getGHII(`alice@${H}`))?.morselBalance).toBe(0);
    // alice had 100 morsels on her old home and none on the new one.
    expect((await sn.getGHII(`fxalice@${N}`))?.morselBalance).toBe(100);
  });

  it('each home has one ledger row for it, which names the other home and the move (Core PACE-04)', async () => {
    const rows = async (s: Storage, gaii: string) => (await s.getTransactions(gaii, 50)).filter(t => t.type.startsWith('home_move'))
      .map(t => ({ type: t.type, amount: t.amount, with: t.counterpartyGaii, code: t.trackingCode }));
    const move = (await getMoveOut(sh, `alice@${H}`))!.request_id;
    expect(await rows(sh, `alice@${H}`)).toEqual([{ type: 'home_move_out', amount: -100, with: `node:${N}`, code: `home-move:${move}` }]);
    expect(await rows(sn, `fxalice@${N}`)).toEqual([{ type: 'home_move_in', amount: 100, with: `node:${H}`, code: `home-move:${move}` }]);
    // The old home hears that the move is done once more: the balance and the ledger stay as they are.
    await moveRound(depsH());
    expect(await rows(sh, `alice@${H}`)).toHaveLength(1);
    expect(await rows(sn, `fxalice@${N}`)).toHaveLength(1);
  });
});
