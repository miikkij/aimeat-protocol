/**
 * @file secret-share-maker-deactivated.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What a secret share does while its maker's account is deactivated (security review portion 98).
 *   The pickup code and the deposit link of a personal share are credentials that carry no session, so the
 *   per-request account check never sees them. They are refused while the account is deactivated and work
 *   again once it is active, because nothing is deleted and nothing is counted.
 *
 *   FAIL FIRST on the code before: the code and the deposit link opened the share as if the account were active.
 *   USE KEPT: an active maker's code and link, the same ones after reactivation, a share stored in an
 *   organism's vault, and a named person who signs in.
 * @structure in-memory SQLite · code pickup · deposit link · organism vault · named person
 * @usage node node_modules/vitest/vitest.mjs run test/unit/secret-share-maker-deactivated.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-30 — Initial (security review portion 98).
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { randomBytes } from 'node:crypto';
import { createStorage } from '../../src/storage/storage-factory.js';
import type { Storage } from '../../src/storage/interface.js';
import type { AimeatConfig } from '../../src/config.js';
import { callerFromAuth, type CallerContext } from '../../src/services/caller-context.js';
import { createShare, depositCard, depositShare, verifyDepositToken } from '../../src/services/secret-shares/service.js';
import { pickupShare, verifyShareCode } from '../../src/services/secret-shares/pickup.js';

const NODE = 'paused-node';
const config = {
  nodeId: NODE, baseUrl: 'http://localhost:40999', encryptionKey: randomBytes(32).toString('hex'), secretShareCheck: false,
} as unknown as AimeatConfig;

let storage: Storage;
let deps: { storage: Storage; config: AimeatConfig };

beforeAll(async () => {
  storage = await createStorage({ provider: 'sqlite', sqlitePath: ':memory:' });
  deps = { storage, config };
}, 60_000);
afterAll(async () => { await (storage as unknown as { close?: () => void | Promise<void> }).close?.(); });

async function account(name: string): Promise<string> {
  const ghii = `${name}@${NODE}`;
  const at = new Date().toISOString();
  await storage.createOwner({ name, displayName: name, publicKey: 'pk', roles: ['owner'], createdAt: at } as never);
  await storage.createGHII({
    username: name, nodeId: NODE, ghii, displayName: name, verificationLevel: 0,
    ownerName: name, totpEnabled: false, morselBalance: 0, loginCount: 0, createdAt: at, updatedAt: at,
  } as never);
  return ghii;
}
const person = (owner: string): CallerContext => callerFromAuth({ sub: owner, owner, roles: ['owner'], scopes: [] }, NODE, storage);
const setDeactivated = (name: string, on: boolean) => storage.updateOwner(name, { disabledAt: on ? new Date().toISOString() : null });
const from = (n: number) => `203.0.113.${n}`;

describe('a personal share whose maker is deactivated', () => {
  it('ATTACK: the pickup code opens nothing while the account is deactivated; it works before and after', async () => {
    await account('alice');
    const made = await createShare(deps, person('alice'), {
      name: 'DOOR_CODE', content: 'the-secret', recipients: { code: true }, protection: 'open', retention: 'count', max_pickups: 5,
    });
    if (!made.ok) throw new Error(made.message);
    const { share: { id }, code } = made.data;

    const before = await pickupShare(deps, null, id, { code }, from(1));
    expect(before.ok && before.data.content?.text).toBe('the-secret');

    await setDeactivated('alice', true);
    const verified = await verifyShareCode(deps, id, code!, from(1), null);
    expect(verified).toMatchObject({ ok: false, status: 403, code: 'MAKER_ACCOUNT_DISABLED' });
    expect(await pickupShare(deps, null, id, { code }, from(1))).toMatchObject({ ok: false, status: 403, code: 'MAKER_ACCOUNT_DISABLED' });
    // A wrong code hears only that it is wrong.
    expect(await verifyShareCode(deps, id, 'KARHU-0000-SUMU-VALO-KIVI', from(2), null)).toMatchObject({ ok: false, code: 'WRONG_CODE' });
    // The share waits: it is still ready, and no pickup was spent.
    expect(await storage.getSecretShare(id)).toMatchObject({ status: 'ready', pickups: 1 });

    await setDeactivated('alice', false);
    const after = await pickupShare(deps, null, id, { code }, from(1));
    expect(after.ok && after.data.content?.text).toBe('the-secret');
  });

  it('ATTACK: the deposit link takes nothing while the account is deactivated; it works after', async () => {
    await account('bob');
    const made = await createShare(deps, person('bob'), { kind: 'request', name: 'SUPPLIER_PASSWORD' });
    if (!made.ok) throw new Error(made.message);
    const { share: { id }, deposit_token: token } = made.data;
    expect((await depositCard(deps, id, token!)).ok).toBe(true);

    await setDeactivated('bob', true);
    expect(await verifyDepositToken(deps, id, token!)).toBeNull();
    expect(await depositShare(deps, null, id, { token, content: 'typed-by-the-supplier' })).toMatchObject({ ok: false, status: 403, code: 'MAKER_ACCOUNT_DISABLED' });
    // The page that opens the link says why, instead of "no such request".
    expect(await depositCard(deps, id, token!)).toMatchObject({ ok: false, status: 403, code: 'MAKER_ACCOUNT_DISABLED' });
    expect(await depositCard(deps, id, 'x'.repeat(43))).toMatchObject({ ok: false, status: 404 });
    expect(await storage.getSecretShare(id)).toMatchObject({ status: 'waiting', ciphertext: null });

    await setDeactivated('bob', false);
    expect((await verifyDepositToken(deps, id, token!))?.id).toBe(id);
    expect((await depositShare(deps, null, id, { token, content: 'typed-by-the-supplier' })).ok).toBe(true);
  });
});

describe('USE KEPT', () => {
  it('a share in an organism\'s vault opens with its code while its maker is deactivated', async () => {
    const ghii = await account('carol');
    const at = new Date().toISOString();
    await storage.createOrganism({
      id: 'org-paused', name: 'Garden club', description: 'x', type: 'project', interests: [], creatorGhii: ghii, createdBy: ghii,
      owners: [ghii], admins: [ghii], members: [ghii], agentGaiis: [], agentAccess: 'all', boardId: 'b1',
      joinPolicy: 'invite_only', maxMembers: 10, visibility: 'private',
      moderationConfig: { flagsEnabled: false, autoHideThreshold: 5, appealsEnabled: false },
      memoryNamespace: 'organism.org-paused', createdAt: at, updatedAt: at,
    } as never);
    await storage.createMembership({ id: 'm-carol', organismId: 'org-paused', ghii: 'carol', role: 'creator', status: 'active', joinedAt: at } as never);
    const made = await createShare(deps, person('carol'), {
      name: 'SHED_CODE', content: 'shed-1234', recipients: { code: true, organism: true }, organism: 'org-paused', protection: 'open', retention: 'keep',
    });
    if (!made.ok) throw new Error(made.message);
    expect((await storage.getSecretShare(made.data.share.id))?.organismId).toBe('org-paused');
    await setDeactivated('carol', true);
    const r = await pickupShare(deps, null, made.data.share.id, { code: made.data.code }, from(3));
    expect(r.ok && r.data.content?.text).toBe('shed-1234');
  });

  it('a named person who signs in still picks up what was given to them', async () => {
    await account('dave');
    await account('erin');
    const made = await createShare(deps, person('dave'), {
      name: 'HANDOVER', content: 'given-before', recipients: { people: ['erin'] }, protection: 'open', retention: 'once',
    });
    if (!made.ok) throw new Error(made.message);
    await setDeactivated('dave', true);
    const r = await pickupShare(deps, person('erin'), made.data.share.id, {}, from(4));
    expect(r.ok && r.data.content?.text).toBe('given-before');
  });
});
