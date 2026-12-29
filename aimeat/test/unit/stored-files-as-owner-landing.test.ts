/**
 * @file test/unit/stored-files-as-owner-landing.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What an agent's upload under its owner's name (owner_scope) does when the bytes land,
 *   through the real routes with real tokens on SQLite, and an S3 service in this process for the
 *   direct upload (test/helpers/fake-s3.ts):
 *     - storage:write-as-owner is asked again at PUT /v1/upload/{token} and at its /complete: with the
 *       word taken away nothing is written under the owner; the agent's own upload, the owner's own and
 *       an app grant's go on;
 *     - a replaced file keeps its visibility, group and workspace links when the upload names no
 *       visibility, read when the bytes land; a named one is applied; a new file takes the default; a
 *       public file's new bytes wait for the owner as they do when public is named;
 *     - the owner has one notice when the agent replaced a file its classification hides from the agent,
 *       on every path, and none when the agent may read it or stored a new file.
 * @usage cd aimeat && pnpm exec vitest run test/unit/stored-files-as-owner-landing.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-30 — Initial.
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import express from 'express';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { generateKeyPair as generateUploadKeys } from 'jose';
import { initUploadTokenKeys } from '../../src/services/upload/token.js';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import type { Storage, StorageFileRecord } from '../../src/storage/interface.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import { generateKeyPair } from '../../src/auth/keypair.js';
import { initNodeKeys, initRevocationStorage, issueJWT } from '../../src/auth/jwt.js';
import { initSessionAuth } from '../../src/auth/middleware.js';
import { initStats } from '../../src/services/stats.js';
import { setThisNodeId } from '../../src/utils/gaii.js';
import { requestIdMiddleware } from '../../src/middleware/request-id.js';
import { storageFilesRouter } from '../../src/routes/storage-files.js';
import { uploadRouter } from '../../src/routes/upload.js';
import { fileTarget, setLabel, type LabelActor } from '../../src/services/classification/labels.js';
import { installFileStores } from '../../src/services/file-store/file-store-resolver.js';
import { NOTIF_PREFIX } from '../../src/services/notify.js';
import { startFakeS3, type FakeS3 } from '../helpers/fake-s3.js';
import { hideFromAiOnNode, HIDDEN_LABEL } from './classification-fixtures.js';

const NODE = 'aimeat-unit-asowner-001';
const ALICE = `alice@${NODE}`;
const BOT = `bot#${ALICE}`;
const WORD = 'storage:write-as-owner';
const SCOPES = ['storage:read', 'storage:write', WORD];
const KEY = 'cv.txt';
const BUCKET = 'node-files';
const actor: LabelActor = { principal: ALICE, ownerGhii: ALICE, ownerName: 'alice', kind: 'human' };

type Body = Record<string, any>;
let storage: Storage;
let config: AimeatConfig;
let server: http.Server;
let s3: FakeS3;
let base = '';
let alice = '';
let bot = '';
let app = '';

const now = (): string => new Date().toISOString();
const listen = (s: http.Server): Promise<number> => new Promise(r => { s.listen(0, '127.0.0.1', () => r((s.address() as AddressInfo).port)); });

beforeAll(async () => {
  const probe = http.createServer();
  const port = await listen(probe);
  await new Promise<void>(r => { probe.close(() => r()); });
  s3 = await startFakeS3({ port, buckets: [BUCKET], accessKeyId: 'id', secretAccessKey: 'secret' });
});
afterAll(async () => { await s3.close(); });

async function token(sub: string, roles: string[], scopes: string[], sessionId: string): Promise<string> {
  await storage.createSession({ sessionId, gaii: sub, owner: 'alice', issuedAt: now(), expiresAt: new Date(Date.now() + 3_600_000).toISOString() });
  return issueJWT({ sub, owner: 'alice', node: NODE, roles, scopes } as never, 3600, sessionId);
}

beforeEach(async () => {
  setThisNodeId(null);
  storage = new SqliteStorage(':memory:') as unknown as Storage;
  config = {
    ...loadConfig().config, nodeId: NODE, baseUrl: 'https://node.test', classificationMode: 'all',
    fileStore: 's3', fileStoreS3Endpoint: s3.url, fileStoreS3Bucket: BUCKET, fileStoreS3Region: 'us-east-1',
    fileStoreS3AccessKeyId: 'id', fileStoreS3SecretAccessKey: 'secret', fileStoreMinMb: 1 / 1024, fileStoreKinds: [],
  } as AimeatConfig;
  installFileStores(storage, config);
  const keys = await generateKeyPair();
  await initNodeKeys(keys.publicKey, keys.privateKey);
  const upload = await generateUploadKeys('EdDSA', { extractable: true });
  initUploadTokenKeys(upload.privateKey as CryptoKey, upload.publicKey as CryptoKey);
  initSessionAuth(storage, config);
  initRevocationStorage(storage, NODE);
  await initStats();
  const made = new Date(Date.now() - 60_000).toISOString();
  await storage.createOwner({ name: 'alice', displayName: 'alice', publicKey: 'pk-alice', roles: ['owner'], createdAt: made } as never);
  await storage.createGHII({ username: 'alice', nodeId: NODE, ghii: ALICE, displayName: 'alice', ownerName: 'alice', verificationLevel: 0, totpEnabled: false, createdAt: made, updatedAt: made } as never);
  await storage.createAgent({ name: 'bot', owner: 'alice', gaii: BOT, publicKey: 'pk-bot', trustScore: 50, morselBalance: 0, capabilities: [], defaultScopes: SCOPES, createdAt: made, lastSeen: made } as never);
  await hideFromAiOnNode(storage, NODE);
  alice = await token('alice', ['owner'], [], 's-alice');
  bot = await token(BOT, ['agent'], SCOPES, 's-bot');
  app = await token(ALICE, ['app'], ['storage:write'], 's-app');
  const web = express();
  web.use(requestIdMiddleware());
  // The upload routes read the raw body themselves; JSON is parsed for the rest, as the node does it.
  web.use(uploadRouter(config, storage));
  web.use(express.json({ limit: '1mb' }));
  web.use(storageFilesRouter(config, storage));
  server = http.createServer(web);
  base = `http://127.0.0.1:${await listen(server)}`;
});
afterEach(async () => {
  await new Promise<void>(r => { server.close(() => r()); });
});

const here = (url: string): string => url.replace(config.baseUrl, base);
async function post(as: string, body: Body): Promise<{ status: number; body: Body }> {
  const r = await fetch(`${base}/v1/storage`, { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${as}` }, body: JSON.stringify(body) });
  return { status: r.status, body: await r.json() as Body };
}
const b64 = (s: string): string => Buffer.from(s).toString('base64');

/** A file of alice's own, written straight to the store. */
async function plant(over: Partial<StorageFileRecord> = {}, text = 'secret of alice'): Promise<void> {
  const data = Buffer.from(text);
  await storage.createStorageFile({ key: KEY, ownerGaii: ALICE, visibility: 'private', mimeType: 'text/plain', size: data.length, data, federate: false, createdAt: now(), ...over } as StorageFileRecord);
}
const file = async (owner = ALICE): Promise<StorageFileRecord | null> => storage.getStorageFile(owner, KEY);
const takeWordAway = () => storage.updateAgent(BOT, { defaultScopes: ['storage:read', 'storage:write'] });
const notices = async (): Promise<Body[]> =>
  (await storage.listMemory(ALICE, { prefix: NOTIF_PREFIX })).map(r => r.value as Body).filter(n => String(n.type).startsWith('unread_'));

/** Ask for an upload address; `land` sends the bytes, at once or later. */
async function mint(as: string, over: Body = {}): Promise<{ land: (text: string) => Promise<{ status: number; body: Body }> }> {
  const m = await post(as, { key: KEY, mode: 'presigned', mime_type: 'text/plain', ...over });
  expect(m.status, JSON.stringify(m.body)).toBe(200);
  const d = m.body.data as Body;
  return { land: async (text) => {
    const put = await fetch(here(d.upload_url), { method: 'PUT', headers: d.upload_headers ?? { 'Content-Type': 'text/plain' }, body: text });
    if (!d.complete_url) return { status: put.status, body: await put.json() as Body };
    expect(put.status).toBe(200);
    const done = await fetch(here(d.complete_url), { method: 'POST' });
    return { status: done.status, body: await done.json() as Body };
  } };
}

/** Each way an agent's bytes reach its owner's file. */
const PATHS: Array<[string, (over?: Body) => Promise<{ status: number }>]> = [
  ['inline', (over = {}) => post(bot, { key: KEY, data: b64('new bytes'), mime_type: 'text/plain', owner_scope: true, ...over })],
  ['raw body', async (over = {}) => {
    const q = new URLSearchParams({ key: KEY, owner_scope: 'true', ...over });
    const r = await fetch(`${base}/v1/storage?${q}`, { method: 'POST', headers: { 'Content-Type': 'text/plain', Authorization: `Bearer ${bot}` }, body: 'new bytes' });
    return { status: r.status };
  }],
  ['presigned', async (over = {}) => (await mint(bot, { owner_scope: true, ...over })).land('new bytes')],
  ['direct', async (over = {}) => (await mint(bot, { owner_scope: true, direct: true, ...over })).land('new bytes')],
];

describe('storage:write-as-owner is asked when the bytes land', () => {
  it.each([['presigned', {}], ['direct', { direct: true }]])('%s: taken away after the mint, nothing lands under the owner', async (_name, over) => {
    await plant();
    const url = await mint(bot, { owner_scope: true, ...over });
    await takeWordAway();
    const out = await url.land('written without the permission');
    expect(out.status, JSON.stringify(out.body)).toBe(401);
    expect(out.body.message).toContain(WORD);
    expect((await file())!.data.toString()).toBe('secret of alice');
  });

  it.each([['presigned', {}], ['direct', { direct: true }]])('%s: held, the file lands; the agent\'s own upload needs storage:write only', async (_name, over) => {
    expect((await (await mint(bot, { owner_scope: true, ...over })).land('kept')).status).toBe(200);
    expect((await file())!.data.toString()).toBe('kept');
    const own = await mint(bot, over);
    await takeWordAway();
    expect((await own.land('own')).status).toBe(200);
    expect((await file(BOT))!.data.toString()).toBe('own');
  });

  it('the owner in person and an app grant are not asked', async () => {
    for (const who of [alice, app]) {
      const url = await mint(who, { owner_scope: true });
      expect((await url.land('mine')).status).toBe(200);
      expect((await file())!.data.toString()).toBe('mine');
    }
  });
});

describe('a replaced file keeps its level', () => {
  const now2 = '2026-12-30T00:00:00.000Z';
  beforeEach(async () => {
    await storage.createSharingGroup({ id: 'grp-1', ownerGaii: ALICE, name: 'Friends', members: [], defaultPermissions: { read: true, write: false }, createdAt: now2, updatedAt: now2 });
  });
  const LEVELS: Array<[string, Partial<StorageFileRecord>]> = [
    ['members', { visibility: 'members' }],
    ['group', { visibility: 'group', groupId: 'grp-1' }],
    ['workspace', { visibility: 'workspace', workspaceRef: 'org-1/ws-1' }],
    ['private with its workspace link', { visibility: 'private', workspaceRef: 'org-1/ws-1' }],
    ['an organism the owner has left', { visibility: 'organism:c58d1f3b-2222-4333-8444-a55566667777' }],
  ];
  for (const [path, send] of PATHS) {
    it.each(LEVELS)(`${path}: %s`, async (_name, level) => {
      await plant(level);
      expect((await send()).status).toBeLessThan(300);
      const f = (await file())!;
      expect(f.data.toString()).toBe('new bytes');
      expect({ visibility: f.visibility, groupId: f.groupId ?? undefined, workspaceRef: f.workspaceRef ?? undefined })
        .toEqual({ visibility: level.visibility, groupId: level.groupId, workspaceRef: level.workspaceRef });
    });

    it(`${path}: a named visibility is applied, and a new file takes the node's default`, async () => {
      expect((await send()).status).toBeLessThan(300);
      expect((await file())!.visibility).toBe('private');
      await plant({ visibility: 'members' });
      expect((await send({ visibility: 'owner' })).status).toBeLessThan(300);
      expect((await file())!.visibility).toBe('owner');
    });

    it(`${path}: the new bytes of a public file wait for the owner, and the file stays as it is`, async () => {
      config.publishGate = 'agents';
      await plant({ visibility: 'public' });
      expect((await send()).status).toBe(202);
      const f = (await file())!;
      expect([f.visibility, f.data.toString()]).toEqual(['public', 'secret of alice']);
    });
  }

  it('the level is the one the file has when the bytes land, not at the mint', async () => {
    await plant({ visibility: 'members' });
    const url = await mint(bot, { owner_scope: true });
    await storage.updateFileVisibility(ALICE, KEY, 'private');
    expect((await url.land('new bytes')).status).toBe(200);
    expect((await file())!.visibility).toBe('private');
  });

  it('the agent\'s own file and the owner\'s own upload take the default, as before', async () => {
    await plant({ visibility: 'members' });
    await plant({ visibility: 'members', ownerGaii: BOT });
    expect((await post(bot, { key: KEY, data: b64('a') })).status).toBe(201);
    expect((await post(alice, { key: KEY, data: b64('b'), owner_scope: true })).status).toBe(201);
    expect((await file(BOT))!.visibility).toBe('private');
    expect((await file())!.visibility).toBe('private');
  });
});

describe('the owner hears when the agent replaced a file it may not read', () => {
  for (const [path, send] of PATHS) {
    it(`${path}: one notice with the agent and the address, and the write goes through`, async () => {
      await plant();
      await setLabel({ storage, config }, actor, fileTarget(ALICE, KEY), { label: HIDDEN_LABEL });
      expect((await send()).status).toBeLessThan(300);
      expect((await file())!.data.toString()).toBe('new bytes');
      const all = await notices();
      expect(all).toHaveLength(1);
      expect(all[0]!.i18n).toEqual({ key: 'unread_replace', vars: { agent: 'bot', what: KEY } });
      expect(all[0]!.link).toBe('/v1/profile?tab=agents&agent=bot');
      expect(JSON.stringify(all[0])).not.toContain('secret of');
    });

    it(`${path}: no notice for a file the agent may read, nor for a new one`, async () => {
      expect((await send()).status).toBeLessThan(300);
      expect((await send()).status).toBeLessThan(300);
      expect(await notices()).toHaveLength(0);
    });
  }

  it('the owner replacing the same file hears nothing', async () => {
    await plant();
    await setLabel({ storage, config }, actor, fileTarget(ALICE, KEY), { label: HIDDEN_LABEL });
    expect((await post(alice, { key: KEY, data: b64('mine'), owner_scope: true })).status).toBe(201);
    expect(await notices()).toHaveLength(0);
  });
});
