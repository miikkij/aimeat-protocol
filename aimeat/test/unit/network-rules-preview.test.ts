/**
 * @file test/unit/network-rules-preview.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Publishing a network's rules after looking at the difference (Jouni, 2026-12-23): the
 *   preview says what is added, removed and changed, field by field and in words; a publish that names
 *   its digest signs exactly that or answers the new difference; a publish without one works until its
 *   removal release and says so.
 * @usage cd aimeat && pnpm exec vitest run test/unit/network-rules-preview.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-23 — Initial (security review portion 47).
 */
import { describe, it, expect, beforeAll, afterAll, afterEach, vi } from 'vitest';
import { rmSync, existsSync } from 'node:fs';

vi.mock('../../src/utils/logger.js', async (original) => ({
  ...await original<typeof import('../../src/utils/logger.js')>(),
  logger: { warn: vi.fn(), info: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));
let version = '4.10.0';
vi.mock('../../src/utils/version.js', async (original) => ({
  ...await original<typeof import('../../src/utils/version.js')>(), getSoftwareVersion: () => version,
}));

import { createStorage } from '../../src/storage/storage-factory.js';
import type { Storage } from '../../src/storage/interface.js';
import { generateKeyPair } from '../../src/auth/keypair.js';
import { initNodeKeys } from '../../src/auth/jwt.js';
import { getHubNetwork, issueCredential, publishRoles } from '../../src/services/federation/network/store.js';
import { createNetworkOp, previewRulesOp, publishRolesOp, publishRulesOp, type NetworkDeps } from '../../src/services/federation-admin/network-operations.js';
import { writeRoleRows } from '../../src/services/federation-admin/internal/roles-organism.js';
import { defaultRoles, type NetworkRole } from '../../src/services/federation/network/documents.js';
import { PUBLISH_WITHOUT_DIGEST_REMOVED_IN } from '../../src/config/federation.js';

const SQLITE_PATH = `./test/.network-preview-${process.pid}.db`;
let storage: Storage;
let deps: NetworkDeps;

beforeAll(async () => {
  storage = await createStorage({ provider: 'sqlite', sqlitePath: SQLITE_PATH });
  const kp = await generateKeyPair();
  await storage.setNodeKey(kp.publicKey, kp.privateKey);
  await initNodeKeys(kp.publicKey, kp.privateKey);
  const createdAt = new Date().toISOString();
  await storage.createOwner({ name: 'alice', displayName: 'alice', publicKey: 'pk', roles: ['owner'], createdAt });
  await storage.createGHII({ ghii: 'alice@aimeat-unit-prev-hub', username: 'alice', nodeId: 'aimeat-unit-prev-hub', ownerName: 'alice', displayName: 'alice',
    verificationLevel: 0, totpEnabled: false, createdAt, updatedAt: createdAt });
  deps = { storage, config: { nodeId: 'aimeat-unit-prev-hub', baseUrl: 'https://hub.test', federationTimeoutMs: 100 }, peers: new Map() } as never;
}, 60_000);
afterEach(() => { version = '4.10.0'; });
afterAll(async () => {
  await (storage as unknown as { close?: () => void | Promise<void> }).close?.();
  for (const s of ['', '-wal', '-shm']) if (existsSync(SQLITE_PATH + s)) { try { rmSync(SQLITE_PATH + s); } catch { /* scratch */ } }
});

let n = 0;
async function network(): Promise<string> {
  const id = `prev-${++n}`;
  const made = await createNetworkOp(deps, { id, name: id, createdBy: 'alice', roles: defaultRoles() });
  if (!made.ok) throw new Error(made.message);
  return id;
}
/** Write the role rows, as an administrator edits them in the workspace. */
async function edit(id: string, change: (roles: NetworkRole[]) => NetworkRole[]): Promise<void> {
  const net = (await getHubNetwork(storage, id))!;
  await writeRoleRows(deps, { organismId: net.organismId!, wsId: net.rolesWorkspace!, owner: 'alice', roles: change(structuredClone(net.roles)) });
}
const preview = async (id: string) => {
  const out = await previewRulesOp(deps, { network: id });
  if (!out.ok) throw new Error(out.message);
  return out;
};
const published = async (id: string) => (await getHubNetwork(storage, id))!;

describe('the difference before a publish', () => {
  it('says nothing changes right after the network is made, and writes nothing', async () => {
    const id = await network();
    expect(await preview(id)).toMatchObject({ network: id, rules_version: 1, next_version: 2, changes: [], digest: expect.stringMatching(/^[0-9a-f]{64}$/) });
    expect((await published(id)).rulesVersion).toBe(1);
  });

  it('names each role added, removed and changed, field by field, in words, with the servers it reaches', async () => {
    const id = await network();
    await issueCredential(storage, deps.config, id, { nodeId: 'aimeat-bob', nodeUrl: 'https://bob.test', publicKey: 'kb', role: 'asiakas' });
    await edit(id, roles => [
      ...roles.filter(r => r.id !== 'asiakas').map(r => (r.id === 'lahettilas'
        ? { ...r, join: 'open' as const, ttl_days: 30, flags: { ...r.flags, shareCatalogue: true } } : r)),
      { id: 'vieras', name: 'Guest', tier: 'contact', ttl_days: 3, connects_to: [], flags: { allowMessaging: true } },
    ]);
    const { changes } = await preview(id);
    const by = Object.fromEntries(changes.map(c => [c.role, c]));
    expect(Object.keys(by).sort()).toEqual(['asiakas', 'lahettilas', 'vieras']);
    expect(by['asiakas']).toMatchObject({ change: 'removed', members: 1 });
    expect(by['asiakas']!.text).toMatch(/1 server/);
    expect(by['vieras']).toMatchObject({ change: 'added', members: 0 });
    expect(by['lahettilas']).toMatchObject({ change: 'changed' });
    expect(by['lahettilas']!.fields).toEqual([
      { field: 'ttl_days', from: 7, to: 30 }, { field: 'flags.shareCatalogue', from: false, to: true }, { field: 'join', from: null, to: 'open' },
    ]);
    expect(by['lahettilas']!.text).toContain('any server may join without a code');
  });

  it('a switch left out and a switch that is off are the same', async () => {
    const id = await network();
    await edit(id, roles => roles.map(r => (r.id === 'lahettilas' ? { ...r, flags: { ...r.flags, allowSettlement: false } } : r)));
    expect((await preview(id)).changes).toEqual([]);
  });

  it('refuses rows that cannot be published, as the publish does', async () => {
    const id = await network();
    await edit(id, roles => roles.map(r => (r.id === 'lahettilas' ? { ...r, connects_to: ['nobody'] } : r)));
    expect(await previewRulesOp(deps, { network: id })).toMatchObject({ ok: false, status: 400, code: 'VALIDATION_ERROR' });
    expect(await previewRulesOp(deps, { network: 'no-such' })).toMatchObject({ ok: false, status: 404, code: 'NETWORK_NOT_FOUND' });
  });
});

describe('a publish that names the digest', () => {
  it('publishes what the preview showed', async () => {
    const id = await network();
    await edit(id, roles => roles.map(r => (r.id === 'lahettilas' ? { ...r, ttl_days: 9 } : r)));
    const seen = await preview(id);
    const out = await publishRulesOp(deps, { network: id, digest: seen.digest });
    expect(out).toMatchObject({ ok: true, network: { rules_version: 2 }, changes: seen.changes });
    expect(out).not.toHaveProperty('deprecated');
    expect((await published(id)).roles.find(r => r.id === 'lahettilas')?.ttl_days).toBe(9);
    expect((await preview(id)).changes).toEqual([]);
  });

  it('ATTACK: rows changed after the look are not published; the answer has the new difference', async () => {
    const id = await network();
    const seen = await preview(id);
    await edit(id, roles => roles.map(r => (r.id === 'lahettilas' ? { ...r, join: 'open' as const } : r)));
    const out = await publishRulesOp(deps, { network: id, digest: seen.digest });
    expect(out).toMatchObject({ ok: false, status: 409, code: 'RULES_CHANGED', details: { changes: [{ role: 'lahettilas', fields: [{ field: 'join', from: null, to: 'open' }] }] } });
    expect((out as { message: string }).message).toContain('any server may join without a code');
    expect((await published(id)).rulesVersion).toBe(1);
    const again = (out as unknown as { details: { digest: string } }).details.digest;
    expect(await publishRulesOp(deps, { network: id, digest: again })).toMatchObject({ ok: true, network: { rules_version: 2 } });
  });

  it('ATTACK: nor when other rules were published after the look', async () => {
    const id = await network();
    await edit(id, roles => roles.map(r => (r.id === 'lahettilas' ? { ...r, ttl_days: 9 } : r)));
    const seen = await preview(id);
    await publishRoles(storage, deps.config, id, defaultRoles());
    expect(await publishRulesOp(deps, { network: id, digest: seen.digest })).toMatchObject({ ok: false, status: 409, code: 'RULES_CHANGED', details: { rules_version: 2 } });
    // The conditional write itself holds to the version, whatever was read before it.
    await expect(publishRoles(storage, deps.config, id, defaultRoles(), 1)).rejects.toMatchObject({ status: 409, code: 'RULES_CHANGED' });
    expect((await published(id)).rulesVersion).toBe(2);
  });
});

describe('a publish without a digest', () => {
  it('publishes as before and says when it stops', async () => {
    const id = await network();
    await edit(id, roles => roles.map(r => (r.id === 'lahettilas' ? { ...r, ttl_days: 9 } : r)));
    expect(await publishRulesOp(deps, { network: id })).toMatchObject({
      ok: true, network: { rules_version: 2 }, changes: [{ role: 'lahettilas' }], deprecated: { removed_in: PUBLISH_WITHOUT_DIGEST_REMOVED_IN },
    });
  });

  it('is refused from the removal release, and nothing is published', async () => {
    const id = await network();
    version = PUBLISH_WITHOUT_DIGEST_REMOVED_IN;
    expect(await publishRulesOp(deps, { network: id })).toMatchObject({ ok: false, status: 400, code: 'DIGEST_REQUIRED' });
    expect((await published(id)).rulesVersion).toBe(1);
  });

  it('roles sent in the call itself need no digest', async () => {
    const id = await network();
    version = PUBLISH_WITHOUT_DIGEST_REMOVED_IN;
    expect(await publishRolesOp(deps, { network: id, roles: defaultRoles() })).toMatchObject({ ok: true, network: { rules_version: 2 } });
  });
});
