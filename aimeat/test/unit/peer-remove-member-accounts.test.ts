/**
 * @file test/unit/peer-remove-member-accounts.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Removing a server says how many member accounts its people have here, and closes them in
 *   the same step when the operator asks for it (Jouni, 2026-12-23; F-cd8a81649a). Without that choice they stay as
 *   they are. The closing is the operator's own closing of an account: the access tokens end, nothing is
 *   deleted, and the operator can open the account again.
 * @usage cd aimeat && pnpm exec vitest run test/unit/peer-remove-member-accounts.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-23 — Initial (security review portion 46).
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import { randomUUID } from 'node:crypto';
import { rmSync, existsSync } from 'node:fs';

vi.mock('../../src/utils/logger.js', () => ({
  logger: { warn: vi.fn(), info: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

import { createStorage } from '../../src/storage/storage-factory.js';
import type { Storage } from '../../src/storage/interface.js';
import type { PeerInfo } from '../../src/services/federation.js';
import { generateKeyPair } from '../../src/auth/keypair.js';
import { initNodeKeys } from '../../src/auth/jwt.js';
import { hashToken } from '../../src/services/owner/session.js';
import { removePeerAndMemberships } from '../../src/services/federation-admin/peer-remove-networks.js';
import { reactivateOwnerByOperator } from '../../src/services/owner/lifecycle.js';

const SQLITE_PATH = `./test/.peer-remove-accounts-${process.pid}.db`;
const NODE = 'aimeat-unit-rm-accounts';
const config = { nodeId: NODE, baseUrl: 'https://hub.test', federationTimeoutMs: 100, depeeringGracePeriodHours: 72 };
const OPERATOR = { by: 'opal', actorGaii: `opal@${NODE}` };
let storage: Storage;
let n = 0;

beforeAll(async () => {
  storage = await createStorage({ provider: 'sqlite', sqlitePath: SQLITE_PATH });
  const kp = await generateKeyPair();
  await storage.setNodeKey(kp.publicKey, kp.privateKey);
  await initNodeKeys(kp.publicKey, kp.privateKey);
}, 60_000);
afterAll(async () => {
  await (storage as unknown as { close?: () => void | Promise<void> }).close?.();
  for (const s of ['', '-wal', '-shm']) if (existsSync(SQLITE_PATH + s)) { try { rmSync(SQLITE_PATH + s); } catch { /* scratch */ } }
});

async function account(name: string, managedBy: string | null): Promise<string> {
  await storage.createOwner({ name, displayName: name, publicKey: 'pk', roles: ['owner'], createdAt: new Date().toISOString() });
  if (managedBy) await storage.updateOwner(name, { managedBy });
  await storage.createPat({
    id: randomUUID(), tokenHash: hashToken('aimeat_pat_' + randomUUID()), label: 'probe', owner: name, scopes: [], grantOwner: true,
    grantOperator: false, readOwnerData: false, gaii: `${name}@${NODE}`, createdAt: new Date().toISOString(),
    expiresAt: null, lastUsedAt: null, revoked: false, parentId: null,
  });
  return name;
}

/** A peer whose people have two open accounts here and one closed before, beside accounts it does not manage. */
async function setup() {
  const nodeId = `aimeat-bob-${++n}`;
  const other = `aimeat-carol-${n}`;
  const a = await account(`fx-a${n}`, `federation:${nodeId}`);
  const b = await account(`fx-b${n}`, `federation:${nodeId}`);
  const closed = await account(`fx-c${n}`, `federation:${nodeId}`);
  await storage.updateOwner(closed, { disabledAt: '2026-12-01T00:00:00.000Z', disabledBy: `federation:${nodeId}` });
  const others = await account(`fx-d${n}`, `federation:${other}`);
  const local = await account(`dave${n}`, null);
  const peer = { nodeId, url: 'https://bob.test', publicKey: `k-${nodeId}`, status: 'active', addedAt: new Date().toISOString(), lastSeen: new Date().toISOString(), tier: 'member' } as unknown as PeerInfo;
  await storage.saveFederationPeer(peer);
  const peers = new Map([[nodeId, peer]]);
  return { nodeId, a, b, closed, others, local, peers, deps: { config, storage, peers } as never };
}
const open = async (name: string) => !(await storage.getOwner(name))!.disabledAt;
const tokens = async (name: string) => (await storage.listPats(name)).length;

describe('removing a server whose people have member accounts here', () => {
  for (const emergency of [false, true]) {
    const how = emergency ? 'at once' : 'with grace';

    it(`says how many there are, and closes none by itself (${how})`, async () => {
      const { nodeId, a, b, deps } = await setup();
      const out = await removePeerAndMemberships(deps, nodeId, { emergency });
      expect(out).toMatchObject({ ok: true, body: { member_accounts_open: 2, member_accounts_closed: 0 } });
      expect((out as { body: Record<string, unknown> }).body.member_accounts_note).toContain('2 member accounts');
      expect([await open(a), await open(b)]).toEqual([true, true]);
      expect(await tokens(a)).toBe(1);
    });

    it(`closes them when asked, and nobody else's account (${how})`, async () => {
      const { nodeId, a, b, closed, others, local, peers, deps } = await setup();
      const out = await removePeerAndMemberships(deps, nodeId, { emergency, closeMemberAccounts: OPERATOR });
      expect(out).toMatchObject({ ok: true, body: { member_accounts_open: 0, member_accounts_closed: 2 } });
      expect((out as { body: Record<string, unknown> }).body.member_accounts_note).toBeUndefined();
      expect([await open(a), await open(b), await open(others), await open(local)]).toEqual([false, false, true, true]);
      expect([await tokens(a), await tokens(b), await tokens(others), await tokens(local)]).toEqual([0, 0, 1, 1]);
      expect((await storage.getOwner(a))!.disabledBy).toBe('opal');
      // The one its home had closed before stays as that closing left it.
      expect((await storage.getOwner(closed))!.disabledBy).toBe(`federation:${nodeId}`);
      expect(peers.get(nodeId)?.status).toBe(emergency ? undefined : 'depeering');
    });
  }

  it('a closed account is kept, and the operator opens it again', async () => {
    const { nodeId, a, deps } = await setup();
    await removePeerAndMemberships(deps, nodeId, { emergency: true, closeMemberAccounts: OPERATOR });
    expect(await storage.getOwner(a)).toBeTruthy();
    await reactivateOwnerByOperator(storage, a, OPERATOR.by, { config: config as never, actorGaii: OPERATOR.actorGaii });
    expect(await open(a)).toBe(true);
  });

  it('a server this node does not hold closes no account', async () => {
    const { nodeId, a, peers, deps } = await setup();
    peers.delete(nodeId);
    expect(await removePeerAndMemberships(deps, nodeId, { emergency: true, closeMemberAccounts: OPERATOR })).toMatchObject({ ok: false, status: 404 });
    expect(await open(a)).toBe(true);
  });

  it('the account of the operator who asks stays open', async () => {
    const { nodeId, a, b, deps } = await setup();
    const out = await removePeerAndMemberships(deps, nodeId, { emergency: true, closeMemberAccounts: { by: a, actorGaii: `${a}@${NODE}` } });
    expect(out).toMatchObject({ ok: true, body: { member_accounts_closed: 1, member_accounts_open: 1 } });
    expect([await open(a), await open(b)]).toEqual([true, false]);
  });
});
