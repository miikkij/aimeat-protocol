/**
 * @file test/unit/closed-account-organism-file.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The public pictures of a closed account that its organism shows, on a node with
 *   moderation.hide_closed_content on: a member who may read the place goes on reading the file by its
 *   address, by an MCP file reference and through the guard of an AI call. Signed-out readers and
 *   accounts outside the organism get the answer of a missing file, and so does everybody for a file a
 *   moderator decided against. Real in-memory SQLite, the real route and the real services.
 *
 *   FAIL FIRST, 2026-12-28: the tests named "red" in their comment failed on the code before the fix.
 * @usage cd aimeat && pnpm exec vitest run test/unit/closed-account-organism-file.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-28 — Initial (security review portion 85, B-4, the pictures).
 */
import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import express from 'express';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import type { Storage } from '../../src/storage/interface.js';
import { setWithheldState } from '../../src/storage/withheld-state.js';
import { setThisNodeId } from '../../src/utils/gaii.js';
import { generateKeyPair } from '../../src/auth/keypair.js';
import { initNodeKeys, getNodeCryptoKeys } from '../../src/auth/jwt.js';
import { initDownloadTokenKeys } from '../../src/services/stored-files/download-token.js';
import { storageFilesRouter } from '../../src/routes/storage-files.js';
import { resolveFileRef } from '../../src/services/file-refs/file-refs.js';
import { aiFileRefusal } from '../../src/services/ai/read-viewer.js';
import { readerFor } from '../../src/services/classification/reader.js';

const NODE = 'organism-file-node';
const AT = '2026-06-01T00:00:00.000Z';
const ORG = 'org-1';
const WS = 'ws-1';
/** The key the workspace's own editor stores a picture under. */
const PICTURE = `organism.${ORG}.img.abc.png`;
/** A picture under a key of its own, bound to a workspace. */
const BOUND = 'pictures/map.png';
const OWN = 'pictures/holiday.png';
const ghii = (name: string): string => `${name}@${NODE}`;

let storage: Storage;
let config: AimeatConfig;
let server: http.Server;
let base = '';

const session = (name: string, scopes: string[] = ['*']) => ({ sub: name, owner: name, roles: ['owner'], scopes });
const close = () => setWithheldState(['alice'], []);

async function put(key: string, visibility = 'public', workspaceRef?: string): Promise<void> {
  await storage.createStorageFile({
    ownerGaii: ghii('alice'), key, mimeType: 'image/png', size: 7, data: Buffer.from('PICTURE'), visibility, ...(workspaceRef ? { workspaceRef } : {}), createdAt: AT,
  } as never);
}

const pub = (key: string, who?: string, query = '') => fetch(`${base}/v1/pub/${encodeURIComponent(ghii('alice'))}/${key}${query}`, { headers: who ? { 'x-as': who } : {} });
const status = async (key: string, who?: string) => (await pub(key, who)).status;
const byRef = async (key: string, who: string) => (await resolveFileRef(storage, config, `${ghii('alice')}/${key}`, {
  gaii: ghii(who), sub: who, owner: who, reader: readerFor({ storage, config }, session(who) as never),
})).access;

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
  config = { ...loadConfig().config, nodeId: NODE, baseUrl: 'https://node.files.test', consentEnabled: true, hideClosedContent: true } as AimeatConfig;
  for (const name of ['alice', 'bob', 'carol', 'dave', 'erin']) {
    await storage.createOwner({ name, displayName: name, publicKey: 'pk', roles: ['owner'], createdAt: AT } as never);
    await storage.createGHII({
      ghii: ghii(name), username: name, nodeId: NODE, ownerName: name, displayName: name, verificationLevel: 0, totpEnabled: false, createdAt: AT, updatedAt: AT,
    } as never);
  }
  await storage.createOrganism({
    id: ORG, name: 'Club', description: 'x', type: 'project', interests: [], creatorGhii: 'carol', createdBy: 'carol', owners: ['carol'], admins: [],
    members: ['carol', 'alice', 'bob', 'erin'], agentGaiis: [], boardId: 'b-1', joinPolicy: 'invite_only', maxMembers: 10, visibility: 'public',
    moderationConfig: { flagsEnabled: false, autoHideThreshold: 5, appealsEnabled: false }, memoryNamespace: `organism.${ORG}`, createdAt: AT, updatedAt: AT,
  } as never);
  for (const name of ['carol', 'alice', 'bob', 'erin']) {
    await storage.createMembership({ id: `m-${name}`, organismId: ORG, ghii: name, role: name === 'carol' ? 'creator' : 'member', status: 'active', joinedAt: AT } as never);
  }
  // A workspace of bob's: bob and the organism's creator read it, erin is a member who does not.
  for (const [key, value] of [
    [`organism.${ORG}.meta.workspaces`, { workspaces: [{ id: WS, name: 'Maps', createdAt: AT, createdBy: 'bob' }] }],
    [`organism.${ORG}.w.${WS}.meta.manifest`, { name: 'Maps' }],
  ] as const) {
    await storage.setMemory({ key, ownerGaii: ghii('bob'), value, visibility: 'private', tags: [], ttlHours: null, version: 1, createdAt: AT, updatedAt: AT } as never);
  }
  for (const [key, ref] of [[PICTURE], [BOUND, `${ORG}/${WS}`], [OWN]] as Array<[string, string?]>) await put(key, 'public', ref);

  const app = express();
  app.use((req, _res, next) => {
    const who = req.get('x-as');
    if (who) req.auth = (who === 'bob-app' ? { ...session('bob', ['memory:read']), sub: ghii('bob'), roles: ['app'], app: 'carol/x.html' } : session(who)) as never;
    next();
  });
  app.use(storageFilesRouter(config, storage));
  server = http.createServer(app);
  await new Promise<void>(r => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterEach(async () => {
  setWithheldState([], []);
  await new Promise(r => server.close(r));
});

describe('a public picture of a closed account in its organism', () => {
  it('is read by a member at its address, and no shared cache keeps it', async () => {
    expect(await status(PICTURE, 'bob')).toBe(200);
    close();
    // Red before the fix: 404 for each.
    for (const who of ['bob', 'erin', 'carol']) {
      const r = await pub(PICTURE, who);
      expect([who, r.status]).toEqual([who, 200]);
      expect(await r.text()).toBe('PICTURE');
      expect(r.headers.get('cache-control')).not.toBe('public, max-age=300');
    }
  });

  it('is read through an app of the member that holds no word for private files, as before the closing', async () => {
    expect(await status(PICTURE, 'bob-app')).toBe(200);
    close();
    // Red before the fix: 404.
    expect(await status(PICTURE, 'bob-app')).toBe(200);
  });

  it('is a missing one to everybody outside the organism and with no sign-in', async () => {
    close();
    for (const key of [PICTURE, BOUND, OWN]) {
      expect(await status(key)).toBe(404);
      expect(await status(key, 'dave')).toBe(404);
    }
    expect(await byRef(PICTURE, 'dave')).toBe('denied');
    await storage.updateMembership('m-bob', { status: 'removed' } as never);
    expect(await status(PICTURE, 'bob')).toBe(404);
  });

  it('is read where a workspace shows it by whoever may read that workspace, and by no other member', async () => {
    close();
    // Red before the fix: 404 and 'denied'.
    expect(await status(BOUND, 'bob')).toBe(200);
    expect(await byRef(BOUND, 'bob')).toBe('granted');
    expect(await status(BOUND, 'erin')).toBe(404);
    expect(await byRef(BOUND, 'erin')).toBe('denied');
  });

  it('is only what the organism shows: another public picture of the account stays closed to its members', async () => {
    expect(await status(OWN, 'bob')).toBe(200);
    close();
    expect(await status(OWN, 'bob')).toBe(404);
    expect(await byRef(OWN, 'bob')).toBe('denied');
  });

  it('is a missing one to the members too when a moderator decided against it', async () => {
    setWithheldState(['alice'], [{ targetType: 'file', targetId: `${ghii('alice')}::${PICTURE}` }]);
    expect(await status(PICTURE, 'bob')).toBe(404);
    expect(await byRef(PICTURE, 'bob')).toBe('denied');
  });

  it('is read by an MCP file reference, by an AI call and by the download address made for the member', async () => {
    close();
    // Red before the fix: 'denied' and a refusal.
    expect(await byRef(PICTURE, 'bob')).toBe('granted');
    const file = (await storage.getStorageFileMeta(ghii('alice'), PICTURE))!;
    const viewer = (name: string) => ({ principal: ghii(name), owner: name, readsAll: false }) as never;
    expect(await aiFileRefusal(storage, config, viewer('bob'), file)).toBeNull();
    expect(await aiFileRefusal(storage, config, viewer('dave'), file)).toMatch(/may not read it/);
    const handle = await (await pub(PICTURE, 'bob', '?mode=handle')).json() as { data: { download_url: string } };
    const address = new URL(handle.data.download_url).pathname;
    expect((await fetch(`${base}${address}`)).status).toBe(200);
  });

  it('is open to everybody again when the account opens, and the same with the setting off', async () => {
    close();
    setWithheldState([], []);
    expect(await status(PICTURE)).toBe(200);
    expect(await status(OWN, 'dave')).toBe(200);
  });
});
