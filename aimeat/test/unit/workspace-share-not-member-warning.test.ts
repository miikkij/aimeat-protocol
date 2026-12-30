/**
 * @file test/unit/workspace-share-not-member-warning.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Sharing a record or a file with a workspace the writer's account cannot read
 *   (services/place/workspace-share-warning.ts): the write is stored as asked, and its answer names the
 *   workspace with NOT_IN_WORKSPACE. A workspace of others and one that does not exist are answered with
 *   the same words. A member's own share, and a rewrite that changes nothing about it, carry no warning.
 * @usage cd aimeat && pnpm exec vitest run test/unit/workspace-share-not-member-warning.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-30 — Initial (security review, finding f-portionm1-workspace-ref-no-membership).
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import type { OrganismMembershipRecord, OrganismRecord, Storage } from '../../src/storage/interface.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import { setThisNodeId } from '../../src/utils/gaii.js';
import { authorizeRead } from '../../src/services/access-guard.js';
import { writeMemoryRecord } from '../../src/services/memory/write.js';
import { changeStorageFileVisibility, writeStorageFile } from '../../src/services/stored-files/write.js';

const NODE = 'aimeat-workspace-share-warning';
const ghii = (name: string) => `${name}@${NODE}`;
const at = '2026-12-30T10:00:00.000Z';
const HERE = 'o1/ws1';
const NOWHERE = 'o1/ws-none';
const CODE = 'NOT_IN_WORKSPACE';

let storage: Storage;
let config: AimeatConfig;

beforeAll(async () => {
  setThisNodeId(NODE);
  storage = new SqliteStorage(':memory:') as unknown as Storage;
  config = { ...loadConfig({}).config, nodeId: NODE, consentEnabled: true } as AimeatConfig;
  for (const name of ['alice', 'carol', 'bob']) {
    await storage.createOwner({ name, displayName: name, publicKey: 'pk', roles: ['owner'], createdAt: at } as never);
    await storage.createGHII({ username: name, nodeId: NODE, ghii: ghii(name), displayName: name, ownerName: name, verificationLevel: 0, totpEnabled: false, createdAt: at, updatedAt: at } as never);
  }
  // alice made the organism and its workspace; carol is a member of it; bob is not.
  await storage.createOrganism({
    id: 'o1', name: 'Org', description: 'x', type: 'project', interests: [], creatorGhii: ghii('alice'), createdBy: ghii('alice'), owners: [ghii('alice')],
    admins: [ghii('alice')], members: [ghii('alice')], agentGaiis: [], boardId: 'b1', joinPolicy: 'invite_only', maxMembers: 10, visibility: 'private',
    moderationConfig: { flagsEnabled: false, autoHideThreshold: 5, appealsEnabled: false }, memoryNamespace: 'organism.o1', createdAt: at, updatedAt: at,
  } as OrganismRecord);
  for (const [name, role] of [['alice', 'creator'], ['carol', 'member']] as const) {
    await storage.createMembership({ id: `m-${name}`, organismId: 'o1', ghii: name, role, status: 'active', joinedAt: at } as OrganismMembershipRecord);
  }
  await storage.setMemory({
    key: 'organism.o1.w.ws1.meta.manifest', ownerGaii: ghii('alice'), value: { title: 'Plans' }, visibility: 'members', tags: [], ttlHours: null, version: 1, createdAt: at, updatedAt: at,
  } as never);
});
afterAll(() => { setThisNodeId(null); });

const record = (name: string, key: string, workspaceRef: string | undefined, principal = ghii(name)) => writeMemoryRecord({ storage, config },
  { principal, targetGaii: ghii(name), scopes: ['*'], roles: ['owner'] },
  { key, value: { v: 1 }, tags: [], ttlHours: null, pipeline: 'test', visibility: 'workspace', ...(workspaceRef ? { workspaceRef } : {}) });
const file = (name: string, key: string, workspaceRef: string) => writeStorageFile({ storage, config }, ghii(name),
  { key, data: Buffer.from('a report'), mimeType: 'text/plain', visibility: 'workspace', workspaceRef });
const warned = (out: { ok: boolean; warnings?: Array<{ code: string; message: string }> }) => {
  expect(out.ok, JSON.stringify(out)).toBe(true);
  return (out.warnings ?? []).filter(w => w.code === CODE);
};

describe('a record shared with a workspace', () => {
  it('FAILURE: of others, it is stored and the answer names the workspace', async () => {
    const [warning] = warned(await record('bob', 'notes.offer', HERE));
    expect(warning?.message).toContain(HERE);
    expect(await storage.getMemory(ghii('bob'), 'notes.offer')).toMatchObject({ visibility: 'workspace', workspaceRef: HERE });
  });

  it('FAILURE: one that does not exist is answered with the same words', async () => {
    const [of] = warned(await record('bob', 'notes.of', HERE));
    const [none] = warned(await record('bob', 'notes.none', NOWHERE));
    expect(none?.message).toContain(NOWHERE);
    expect(none?.message).toBe(of?.message.replaceAll(HERE, NOWHERE));
  });

  it('FAILURE: only the workspaces the account cannot read are named', async () => {
    const [warning] = warned(await record('alice', 'notes.two', `${HERE} ${NOWHERE}`));
    expect(warning?.message).toContain(NOWHERE);
    expect(warning?.message).not.toContain(HERE);
  });

  it('USE KEPT: a member reads what was sent into the workspace from outside', async () => {
    await record('bob', 'notes.sent', HERE);
    const read = await authorizeRead(storage, config, {
      ownerGaii: ghii('bob'), accessorGaii: ghii('alice'), accessorSub: 'alice', accessorOwner: 'alice', resourceKey: 'notes.sent', visibility: 'workspace', workspaceRef: HERE, action: 'read',
    });
    expect(read.allowed).toBe(true);
  });

  it('USE KEPT: a member shares with no warning, and so does the member\'s agent', async () => {
    expect(warned(await record('carol', 'notes.mine', HERE))).toEqual([]);
    expect(warned(await record('alice', 'notes.agent', HERE, `claude#${ghii('alice')}`))).toEqual([]);
  });

  it('USE KEPT: a rewrite that keeps the share is not warned about again', async () => {
    expect(warned(await record('bob', 'notes.again', HERE))).toHaveLength(1);
    expect(warned(await record('bob', 'notes.again', undefined))).toEqual([]);
    expect(warned(await record('bob', 'notes.again', HERE))).toEqual([]);
  });
});

describe('a file shared with a workspace', () => {
  it('FAILURE: of others, it is stored and the answer names the workspace', async () => {
    const [warning] = warned(await file('bob', 'offer.txt', HERE));
    expect(warning?.message).toContain(HERE);
    expect(await storage.getStorageFileMeta(ghii('bob'), 'offer.txt')).toMatchObject({ visibility: 'workspace', workspaceRef: HERE });
  });

  it('FAILURE: a file that is given the level afterwards is warned about too', async () => {
    await writeStorageFile({ storage, config }, ghii('bob'), { key: 'later.txt', data: Buffer.from('x'), mimeType: 'text/plain', visibility: 'private' });
    expect(warned(await changeStorageFileVisibility({ storage, config }, ghii('bob'), 'later.txt', 'workspace', { workspaceRef: HERE }))).toHaveLength(1);
    expect((await storage.getStorageFileMeta(ghii('bob'), 'later.txt'))?.visibility).toBe('workspace');
  });

  it('USE KEPT: a member shares with no warning', async () => {
    expect(warned(await file('carol', 'mine.txt', HERE))).toEqual([]);
  });
});
