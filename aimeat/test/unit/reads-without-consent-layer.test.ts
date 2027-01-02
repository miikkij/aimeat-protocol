/**
 * @file test/unit/reads-without-consent-layer.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description With the consent layer off (consent.enabled = false) the read decision still opens a file
 *   and a record to the readers their visibility names: the account whose agent stored it, the members of
 *   the group, the readers of the workspace and the accounts of the node. Only what a consent would open
 *   stays closed, and everybody else gets the answer of a missing one (Core DATA-13, AUTHZ-15, AUTHZ-16).
 *   In-memory SQLite, the real file route and the real record read.
 *
 *   FAIL FIRST, 2027-01-02: the reads named "red" failed on the code before the fix.
 * @usage cd aimeat && pnpm exec vitest run test/unit/reads-without-consent-layer.test.ts
 * @version-history
 *   v1.0.0 — 2027-01-02 — Initial.
 */
import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import express from 'express';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import type { Storage } from '../../src/storage/interface.js';
import { setWithheldState } from '../../src/storage/withheld-state.js';
import { resolveIdentity, setThisNodeId } from '../../src/utils/gaii.js';
import { generateKeyPair } from '../../src/auth/keypair.js';
import { initNodeKeys, getNodeCryptoKeys } from '../../src/auth/jwt.js';
import { initDownloadTokenKeys } from '../../src/services/stored-files/download-token.js';
import { storageFilesRouter } from '../../src/routes/storage-files.js';
import { authorizeRead } from '../../src/services/access-guard.js';
import { readStoredRecord } from '../../src/services/memory/record-read.js';
import { flushConsentAudit, initConsentAuditBuffer } from '../../src/services/consent-audit/audit-buffer.js';

const NODE = 'no-consent-node';
const AT = '2026-06-01T00:00:00.000Z';
const ORG = 'org-1';
const WS = 'ws-1';
const ghii = (name: string): string => `${name}@${NODE}`;
const AGENT = `helper#alice@${NODE}`;

let storage: Storage;
let config: AimeatConfig;
let server: http.Server;
let base = '';

const person = (name: string) => ({ sub: name, owner: name, roles: ['owner'], scopes: ['*'] });
const agent = (sub: string, scopes: string[]) => ({ sub, owner: sub.split('#')[1]!.split('@')[0]!, roles: ['agent'], scopes });
const READERS: Record<string, unknown> = {
  alice: person('alice'), bob: person('bob'), dave: person('dave'),
  helper: agent(AGENT, ['storage:read']), 'helper-no-word': agent(AGENT, ['task:read']),
  stranger: agent(`probe#dave@${NODE}`, ['*']),
};

async function put(owner: string, key: string, visibility: string, more: Record<string, unknown> = {}): Promise<void> {
  await storage.createStorageFile({
    ownerGaii: owner, key, mimeType: 'image/png', size: 7, data: Buffer.from('PICTURE'), visibility, createdAt: AT, ...more,
  } as never);
}
const status = async (owner: string, key: string, who?: string): Promise<number> =>
  (await fetch(`${base}/v1/pub/${encodeURIComponent(owner)}/${key}`, { headers: who ? { 'x-as': who } : {} })).status;

const shareWithFriends = (pattern: string) => storage.createGroupShare({
  id: `s-${pattern}`, ownerGaii: ghii('alice'), keyPattern: pattern, groupId: 'g-1', createdAt: AT, createdBy: ghii('alice'),
} as never);

beforeAll(async () => {
  setThisNodeId(NODE);
  const kp = await generateKeyPair();
  await initNodeKeys(kp.publicKey, kp.privateKey);
  const keys = getNodeCryptoKeys();
  initDownloadTokenKeys(keys.privateKey, keys.publicKey);
});

beforeEach(async () => {
  setThisNodeId(NODE);
  setWithheldState([], []);
  storage = new SqliteStorage(':memory:') as unknown as Storage;
  config = { ...loadConfig().config, nodeId: NODE, baseUrl: 'https://node.files.test', consentEnabled: false, hideClosedContent: true } as AimeatConfig;
  for (const name of ['alice', 'bob', 'dave']) {
    await storage.createOwner({ name, displayName: name, publicKey: 'pk', roles: ['owner'], createdAt: AT } as never);
    await storage.createGHII({
      ghii: ghii(name), username: name, nodeId: NODE, ownerName: name, displayName: name, verificationLevel: 0, totpEnabled: false, createdAt: AT, updatedAt: AT,
    } as never);
  }
  await storage.createOrganism({
    id: ORG, name: 'Club', description: 'x', type: 'project', interests: [], creatorGhii: 'bob', createdBy: 'bob', owners: ['bob'], admins: [],
    members: ['bob', 'alice'], agentGaiis: [], boardId: 'b-1', joinPolicy: 'invite_only', maxMembers: 10, visibility: 'private',
    moderationConfig: { flagsEnabled: false, autoHideThreshold: 5, appealsEnabled: false }, memoryNamespace: `organism.${ORG}`, createdAt: AT, updatedAt: AT,
  } as never);
  for (const name of ['bob', 'alice']) {
    await storage.createMembership({ id: `m-${name}`, organismId: ORG, ghii: name, role: name === 'bob' ? 'creator' : 'member', status: 'active', joinedAt: AT } as never);
  }
  await storage.setMemory({
    key: `organism.${ORG}.w.${WS}.meta.manifest`, ownerGaii: ghii('bob'), value: { name: 'Maps' }, visibility: 'private', tags: [], ttlHours: null, version: 1, createdAt: AT, updatedAt: AT,
  } as never);
  await storage.createSharingGroup({
    id: 'g-1', name: 'Friends', ownerGaii: ghii('alice'), members: [{ identifier: ghii('bob'), type: 'ghii', addedAt: AT, addedBy: ghii('alice') }],
    defaultPermissions: { read: true, write: false }, createdAt: AT, updatedAt: AT,
  } as never);
  await put(AGENT, 'made.png', 'private');
  await put(ghii('alice'), 'owner.png', 'owner');
  await put(ghii('alice'), 'private.png', 'private');
  await put(ghii('alice'), 'group.png', 'group', { groupId: 'g-1' });
  await put(ghii('alice'), 'work.png', 'workspace', { workspaceRef: `${ORG}/${WS}` });
  await put(ghii('alice'), 'members.png', 'members');

  const app = express();
  app.use((req, _res, next) => { const who = req.get('x-as'); if (who) req.auth = READERS[who] as never; next(); });
  app.use(storageFilesRouter(config, storage));
  server = http.createServer(app);
  await new Promise<void>(r => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterEach(async () => {
  setWithheldState([], []);
  await new Promise(r => server.close(r));
});

describe('a file with the consent layer off', () => {
  it('is read by the readers its visibility names', async () => {
    // Red before the fix: 404 for each.
    expect(await status(AGENT, 'made.png', 'alice')).toBe(200);
    expect(await status(ghii('alice'), 'private.png', 'alice')).toBe(200);
    expect(await status(ghii('alice'), 'owner.png', 'helper')).toBe(200);
    expect(await status(ghii('alice'), 'group.png', 'bob')).toBe(200);
    expect(await status(ghii('alice'), 'work.png', 'bob')).toBe(200);
    expect(await status(ghii('alice'), 'members.png', 'dave')).toBe(200);
  });

  it('is a missing one to everybody else', async () => {
    for (const key of ['owner.png', 'private.png', 'group.png', 'work.png', 'nothing.png']) {
      for (const who of [undefined, 'dave', 'stranger']) expect([key, who, await status(ghii('alice'), key, who)]).toEqual([key, who, 404]);
    }
    expect(await status(ghii('alice'), 'members.png')).toBe(404);
    expect(await status(AGENT, 'made.png', 'bob')).toBe(404);
    // An agent does not read its owner's private file, and the group does not read it either.
    expect(await status(ghii('alice'), 'private.png', 'helper')).toBe(404);
    expect(await status(ghii('alice'), 'private.png', 'bob')).toBe(404);
  });

  it('still asks an agent for the word storage:read', async () => {
    expect(await status(ghii('alice'), 'owner.png', 'helper-no-word')).toBe(403);
  });

  it('of a closed account is a missing one, as before', async () => {
    setWithheldState(['alice'], []);
    expect(await status(ghii('alice'), 'members.png', 'dave')).toBe(404);
  });

  it('of a closed account is still read by the group it was shared with by name', async () => {
    await shareWithFriends('storage:members.png');
    setWithheldState(['alice'], []);
    // Red before the fix: 404, while the same share opened the account's private files.
    expect(await status(ghii('alice'), 'members.png', 'bob')).toBe(200);
    expect(await status(ghii('alice'), 'members.png', 'dave')).toBe(404);
  });
});

describe('a memory record with the consent layer off', () => {
  const read = async (who: string, key: string): Promise<boolean> => {
    const stored = await storage.getMemory(ghii('alice'), key);
    const d = await readStoredRecord({ storage, config }, { auth: READERS[who] as never, accessorGaii: resolveIdentity(READERS[who] as never, NODE), hasReadWord: () => true }, stored!);
    return d.ok;
  };
  const write = (key: string, visibility: string, more: Record<string, unknown> = {}) => storage.setMemory({
    key, ownerGaii: ghii('alice'), value: 'v', visibility, tags: [], ttlHours: null, version: 1, createdAt: AT, updatedAt: AT, ...more,
  } as never);

  it('is read by the readers its visibility names, and by nobody else', async () => {
    await write('a.group', 'group', { groupId: 'g-1' });
    await write('a.work', 'workspace', { workspaceRef: `${ORG}/${WS}` });
    await write('a.owner', 'owner');
    await write('a.private', 'private');
    // Red before the fix: nobody but the owner read the first three.
    expect([await read('bob', 'a.group'), await read('bob', 'a.work'), await read('helper', 'a.owner')]).toEqual([true, true, true]);
    for (const key of ['a.group', 'a.work', 'a.owner', 'a.private']) for (const who of ['dave', 'stranger']) expect([key, who, await read(who, key)]).toEqual([key, who, false]);
    expect([await read('bob', 'a.private'), await read('helper', 'a.private')]).toEqual([false, false]);
  });

  it('of a closed account is a missing one, as before', async () => {
    await write('a.members', 'members');
    expect(await read('dave', 'a.members')).toBe(true);
    setWithheldState(['alice'], []);
    expect(await read('dave', 'a.members')).toBe(false);
    // A share by name opens it, as it opens the account's private records. Red before the fix.
    await write('a.public', 'public');
    await shareWithFriends('a.public');
    expect([await read('bob', 'a.public'), await read('dave', 'a.public')]).toEqual([true, false]);
  });

  it('writes an audit row for each refused read and none for an allowed one (AUTHZ-13)', async () => {
    initConsentAuditBuffer(storage);
    await flushConsentAudit();
    await write('b.group', 'group', { groupId: 'g-1' });
    await write('b.private', 'private');
    await read('bob', 'b.group');
    await read('dave', 'b.group');
    await read('dave', 'b.private');
    await flushConsentAudit();
    // The buffer is the process's own: rows of the tests above may be in it too.
    const rows = (await storage.listConsentAudit(ghii('alice'))).filter(r => r.memoryKey.startsWith('b.'));
    // Red before the fix: no row for either refusal.
    expect(rows.map(r => [r.accessorGaii, r.memoryKey, r.allowed]).sort()).toEqual([
      [ghii('dave'), 'b.group', false], [ghii('dave'), 'b.private', false],
    ]);
  });
});

describe('the read decision with the consent layer off', () => {
  const decide = (who: string, visibility: string, more: Record<string, unknown> = {}) => authorizeRead(storage, config, {
    ownerGaii: ghii('alice'), accessorGaii: resolveIdentity(READERS[who] as never, NODE), resourceKey: 'notes.a', visibility,
    accessorSub: (READERS[who] as { sub: string }).sub, accessorOwner: (READERS[who] as { owner: string }).owner, action: 'read', ...more,
  });

  it('opens a record to its group and its owner\'s agents, and no consent opens one', async () => {
    await storage.createConsent({
      id: 'c-1', ownerGaii: ghii('alice'), dataPattern: 'notes.*', recipient: ghii('dave'),
      purpose: 'research', scope: 'local', expires: null, status: 'active', grantedAt: AT, revokedAt: null,
    });
    // The consent is one that opens the record while the layer is on.
    config.consentEnabled = true;
    expect(await decide('dave', 'private')).toMatchObject({ allowed: true, reason: 'consent_granted' });
    config.consentEnabled = false;
    expect(await decide('bob', 'group', { groupId: 'g-1' })).toMatchObject({ allowed: true, reason: 'group_member' });
    expect(await decide('helper', 'owner')).toMatchObject({ allowed: true, reason: 'same_owner' });
    expect(await decide('dave', 'group', { groupId: 'g-1' })).toMatchObject({ allowed: false });
    expect(await decide('dave', 'owner')).toMatchObject({ allowed: false, reason: 'consent_disabled' });
    expect(await decide('dave', 'private')).toMatchObject({ allowed: false, reason: 'consent_disabled' });
  });
});
