/**
 * @file test/unit/home-move-double-ask.test.ts
 * @author change-prover
 * SPDX-License-Identifier: MIT
 * @description change-prover proof (federation phase 4, 4.2): two nodes in one process, the move
 *   messages routed between their handlers. The person asks twice at once on the new home (a double
 *   press); the answers come back in the other order, so the two homes keep different requests. The
 *   person confirms on the old home and the new home refuses the move it asked for.
 * @usage cd aimeat && pnpm exec vitest run test/unit/home-move-double-ask.test.ts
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
import { confirmMoveOut, filesOfMove, moveDone, receiveMoveRequest, recordsPage } from '../../src/services/identity/move-home.js';
import { receiveMoveConfirmed, startMoveIn } from '../../src/services/identity/move-new.js';
import { getMoveIn, getMoveOut } from '../../src/services/identity-record/move-store.js';

const H = 'aimeat-prv-old2';
const N = 'aimeat-prv-new2';
const PATH_H = `./test/.prover-move-ask-h-${process.pid}.db`;
const PATH_N = `./test/.prover-move-ask-n-${process.pid}.db`;
let sh: Storage;
let sn: Storage;
const peersH = new Map<string, PeerInfo>();
const peersN = new Map<string, PeerInfo>();
const cfgH = () => ({ ...loadConfig({}).config, nodeId: H, baseUrl: 'https://old.test', federationTimeoutMs: 200 });
const cfgN = () => ({ ...loadConfig({}).config, nodeId: N, baseUrl: 'https://new.test', federationTimeoutMs: 200 });
const depsH = () => ({ storage: sh, config: cfgH(), peers: peersH });
const depsN = () => ({ storage: sn, config: cfgN(), peers: peersN });
let asked = 0;
const confirmedAnswers: unknown[] = [];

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
      if (kind === 'move-request') {
        // The old home takes the requests in the order they come; the first answer is slower back.
        const nth = ++asked;
        const out = wrap(await receiveMoveRequest(depsH(), msg) as Out);
        if (nth === 1) await new Promise(r => setTimeout(r, 100));
        return out;
      }
      if (kind === 'move-records') {
        const o = await recordsPage(depsH(), msg);
        return o.ok ? { ok: true, data: JSON.parse(JSON.stringify(o.data)) } : o;
      }
      if (kind === 'move-files') {
        const o = await filesOfMove(depsH(), msg);
        return o.ok ? { ok: true, data: JSON.parse(JSON.stringify(o.data)) } : o;
      }
      if (kind === 'move-done') return wrap(await moveDone(depsH(), msg) as Out);
    }
    if (peer.nodeId === N && kind === 'move-confirmed') {
      const out = wrap(await receiveMoveConfirmed(depsN(), msg) as Out);
      confirmedAnswers.push(out);
      return out;
    }
    return { ok: false, status: 404, code: 'NO_ROUTE', message: kind };
  };

  await provisionOwner(sh, cfgH(), { via: 'provisioning', username: 'alice', displayName: 'alice', noWelcomeBonus: true });
  await provisionOwner(sn, cfgN(), { via: 'provisioning', username: 'fxalice', displayName: 'alice', noWelcomeBonus: true });
  const personId = (await homeLogOf(sh, cfgH(), `alice@${H}`)).id;
  // alice's member account on the new home, as a federated sign-in through her home leaves it.
  await sn.updateOwner('fxalice', { managedBy: `federation:${H}` });
  await sn.updateGHII(`fxalice@${N}`, { externalIdentities: { federation: `alice@${H}`, person: personId }, morselBalance: 0 });
}, 60_000);

afterAll(async () => {
  for (const s of [sh, sn]) await (s as unknown as { close?: () => void | Promise<void> }).close?.();
  for (const p of [PATH_H, PATH_N]) for (const s of ['', '-wal', '-shm']) if (existsSync(p + s)) { try { rmSync(p + s); } catch { /* scratch */ } }
});

describe('a home move asked twice at once', () => {
  it('the move the person confirms on the old home is the one the new home takes', async () => {
    const [a, b] = await Promise.all([startMoveIn(depsN(), `fxalice@${N}`), startMoveIn(depsN(), `fxalice@${N}`)]);
    expect(a.ok && b.ok).toBe(true);
    const personId = (await homeLogOf(sh, cfgH(), `alice@${H}`)).id;
    const waiting = await getMoveOut(sh, `alice@${H}`);
    const held = await getMoveIn(sn, personId);
    // The page on the old home shows the waiting request, and the person confirms that one.
    const confirmed = await confirmMoveOut(depsH(), `alice@${H}`, { request_id: waiting!.request_id });
    expect(confirmed.ok).toBe(true);
    // The old home made the account a member account of the new home and ended its credentials.
    expect((await sh.getOwner('alice'))?.managedBy).toBe(`federation:${N}`);
    expect.soft(held!.request_id, 'the new home keeps the request the old home holds').toBe(waiting!.request_id);
    expect.soft(confirmedAnswers[0]).toEqual({ ok: true, data: { accepted: true } });
    expect.soft(confirmed.ok && confirmed.told_new_home).toBe(true);
    expect.soft((await sn.getOwner('fxalice'))?.managedBy).toBeNull();
    // The move is done: the new home is her home, so asking again is refused there.
    const again = await startMoveIn(depsN(), `fxalice@${N}`);
    expect.soft(again).toMatchObject({ ok: false, code: 'ALREADY_HOME' });
  });
});
