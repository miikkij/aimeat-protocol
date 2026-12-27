/**
 * @file test/unit/network-lasting-withdrawal.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A withdrawal with the choice "only with a new code" (Jouni, 2026-12-23): the server does
 *   not come back by an open role, a handover, a person's own-node code or a code made before; a code
 *   the operator makes afterwards that names it admits it and clears the choice. Beside it the default
 *   withdrawal and a server that left by itself, which keep working as before.
 * @usage cd aimeat && pnpm exec vitest run test/unit/network-lasting-withdrawal.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-23 — Initial (security review portion 47).
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import { rmSync, existsSync } from 'node:fs';

vi.mock('../../src/utils/logger.js', () => ({
  logger: { warn: vi.fn(), info: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

import { createStorage } from '../../src/storage/storage-factory.js';
import type { Storage } from '../../src/storage/interface.js';
import { generateKeyPair } from '../../src/auth/keypair.js';
import { initNodeKeys } from '../../src/auth/jwt.js';
import { createNetwork, getHubNetwork, issueCredential, isLiveMember, publishRoles, renewCredential } from '../../src/services/federation/network/store.js';
import { admitToNetwork, newCodeRefusal, openJoinInvite } from '../../src/services/federation/network/admission.js';
import { networkStatus, revokeOp, type NetworkDeps } from '../../src/services/federation-admin/network-operations.js';
import { defaultRoles } from '../../src/services/federation/network/documents.js';

const SQLITE_PATH = `./test/.network-lasting-${process.pid}.db`;
const roles = defaultRoles();
const openRole = roles[0]!.id;
let storage: Storage;
let deps: NetworkDeps;
const config = { nodeId: 'aimeat-unit-last-hub', baseUrl: 'https://hub.test', federationTimeoutMs: 100 };

beforeAll(async () => {
  storage = await createStorage({ provider: 'sqlite', sqlitePath: SQLITE_PATH });
  const kp = await generateKeyPair();
  await storage.setNodeKey(kp.publicKey, kp.privateKey);
  await initNodeKeys(kp.publicKey, kp.privateKey);
  deps = { storage, config, peers: new Map() } as never;
}, 60_000);
afterAll(async () => {
  await (storage as unknown as { close?: () => void | Promise<void> }).close?.();
  for (const s of ['', '-wal', '-shm']) if (existsSync(SQLITE_PATH + s)) { try { rmSync(SQLITE_PATH + s); } catch { /* scratch */ } }
});

let n = 0;
const bob = { nodeId: 'aimeat-bob', nodeUrl: 'https://bob.test', publicKey: 'kb' };
const pause = () => new Promise(r => { setTimeout(r, 5); });
/** A network whose first role is open, with bob in it. */
async function network(): Promise<string> {
  const id = `last-${++n}`;
  await createNetwork(storage, config, { id, name: id, createdBy: 'alice', roles: roles.map((r, i) => (i === 0 ? { ...r, join: 'open' } : r)) as never });
  await issueCredential(storage, config, id, { ...bob, role: openRole });
  return id;
}
const live = async (id: string) => (await getHubNetwork(storage, id))!.members.filter(m => m.nodeId === bob.nodeId && isLiveMember(m)).length;
const openJoin = async (id: string, who = bob) => {
  const invite = await openJoinInvite(storage, id);
  if (!invite.ok) throw new Error(invite.code);
  return admitToNetwork(storage, config, invite.invite, who);
};
/** An operator's code of this moment; `nodeId` when it names a server. */
const code = (id: string, nodeId?: string) => ({ network: id, role: openRole, createdAt: new Date().toISOString(), ...(nodeId ? { nodeId } : {}) });
const barred = { ok: false, status: 403, code: 'MEMBER_WITHDRAWN' };

describe('withdraw, "only with a new code"', () => {
  it('ATTACK: the server does not come back by the open role, a handover, or a code that does not name it', async () => {
    const id = await network();
    const before = code(id, bob.nodeId);
    await pause();
    expect(await revokeOp(deps, { network: id, nodeId: bob.nodeId, rejoin: 'new_code' })).toMatchObject({ ok: true, revoked: 1, rejoin: 'new_code' });
    expect(await openJoin(id)).toMatchObject(barred);
    // A handover made after the withdrawal, which the plain rule would let through.
    await expect(issueCredential(storage, config, id, { ...bob, role: openRole }, { sameKeyOnly: true, handoverAt: new Date(Date.now() + 60_000).toISOString() }))
      .rejects.toMatchObject({ status: 403, code: 'MEMBER_WITHDRAWN' });
    expect(await admitToNetwork(storage, config, code(id), bob)).toMatchObject(barred);
    expect(await admitToNetwork(storage, config, code(id, 'aimeat-carol'), bob)).toMatchObject(barred);
    expect(await admitToNetwork(storage, config, before, bob)).toMatchObject(barred);
    expect(await live(id)).toBe(0);
  });

  it('ATTACK: nor under another node id with the same key, nor by a renewal', async () => {
    const id = await network();
    await revokeOp(deps, { network: id, nodeId: bob.nodeId, rejoin: 'new_code' });
    expect(await openJoin(id, { ...bob, nodeId: 'aimeat-bob-two' })).toMatchObject(barred);
    await expect(renewCredential(storage, config, id, bob.nodeId, bob.publicKey)).rejects.toMatchObject({ code: 'NOT_A_MEMBER' });
  });

  it('a code made afterwards that names the server admits it and clears the choice', async () => {
    const id = await network();
    await revokeOp(deps, { network: id, nodeId: bob.nodeId, rejoin: 'new_code' });
    expect(await admitToNetwork(storage, config, code(id, bob.nodeId), bob)).toMatchObject({ ok: true });
    expect(await live(id)).toBe(1);
    // Withdrawn again without the choice, it may come back by the open role as before.
    await revokeOp(deps, { network: id, nodeId: bob.nodeId });
    expect(await openJoin(id)).toMatchObject({ ok: true });
  });

  it('the status lists who needs a new code, and the choice outlives a publish of the rules', async () => {
    const id = await network();
    await revokeOp(deps, { network: id, nodeId: bob.nodeId, rejoin: 'new_code' });
    await publishRoles(storage, config, id, roles.map((r, i) => (i === 0 ? { ...r, join: 'open' as const } : r)));
    expect(await openJoin(id)).toMatchObject(barred);
    const shown = async () => (await networkStatus(deps)).hub.find(h => h.id === id)!.needs_new_code;
    expect(await shown()).toEqual([{ node_id: bob.nodeId, role: openRole, withdrawn_at: expect.any(String) }]);
    await admitToNetwork(storage, config, code(id, bob.nodeId), bob);
    expect(await shown()).toEqual([]);
  });

  it('a server that left just before the operator acted can still be held to a new code', async () => {
    const id = await network();
    await revokeOp(deps, { network: id, nodeId: bob.nodeId });
    const version = (await getHubNetwork(storage, id))!.revocationsVersion;
    expect(await revokeOp(deps, { network: id, nodeId: bob.nodeId, rejoin: 'new_code' })).toMatchObject({ ok: true, revoked: 0, rejoin: 'new_code' });
    expect((await getHubNetwork(storage, id))!.revocationsVersion).toBe(version);
    expect(await openJoin(id)).toMatchObject(barred);
    expect(await revokeOp(deps, { network: id, nodeId: 'aimeat-never', rejoin: 'new_code' })).toMatchObject({ ok: false, status: 404, code: 'NOT_A_MEMBER' });
  });

  it('the check before a code is spent answers the same as the write', async () => {
    const id = await network();
    expect(await newCodeRefusal(storage, id, bob)).toBeNull();
    await revokeOp(deps, { network: id, nodeId: bob.nodeId, rejoin: 'new_code' });
    expect(await newCodeRefusal(storage, id, bob)).toMatchObject(barred);
    expect(await newCodeRefusal(storage, id, bob, code(id))).toMatchObject(barred);
    expect(await newCodeRefusal(storage, id, bob, code(id, bob.nodeId))).toBeNull();
    expect(await newCodeRefusal(storage, id, { nodeId: 'aimeat-carol', publicKey: 'kc' })).toBeNull();
  });
});

describe('withdraw, "may come back without a code" (the default)', () => {
  it('the open role and any code of the operator let the server back, as before', async () => {
    const id = await network();
    expect(await revokeOp(deps, { network: id, nodeId: bob.nodeId })).toMatchObject({ ok: true, revoked: 1, rejoin: 'any' });
    expect(await openJoin(id)).toMatchObject({ ok: true });
    await revokeOp(deps, { network: id, nodeId: bob.nodeId, rejoin: 'any' });
    expect(await admitToNetwork(storage, config, { network: id, role: openRole }, bob)).toMatchObject({ ok: true });
    expect(await revokeOp(deps, { network: id, nodeId: 'aimeat-never' })).toMatchObject({ ok: false, status: 404, code: 'NOT_A_MEMBER' });
  });

  it('a value the choice does not have is refused, and nothing is withdrawn', async () => {
    const id = await network();
    expect(await revokeOp(deps, { network: id, nodeId: bob.nodeId, rejoin: 'never' as never })).toMatchObject({ ok: false, status: 400, code: 'VALIDATION_ERROR' });
    expect(await live(id)).toBe(1);
  });
});
