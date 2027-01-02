/**
 * @file test/unit/stored-files-landing-during-body.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What happens to a file upload when something changes while its bytes are on the way, through
 *   the real routes with real tokens on both backends, and an S3 service in this process
 *   (test/helpers/fake-s3.ts) for the files of 1 kB and more:
 *     - the permission word taken away, the owner deactivated or the account erased while the body arrives:
 *       the bytes are refused as they are at the start, the file stays as it was, and nothing is left in the
 *       object store. Asked on the presigned PUT, the raw body, the direct upload and an app's own space;
 *     - the account erased while the object store takes the bytes: no row and no object;
 *     - a replace that names no level leaves the level alone: one the owner closed in between stays closed;
 *     - a file deleted in between is a new file and takes the node's default, never the level it had;
 *     - the designed use: a public file stays public, and the owner's own slow upload is stored.
 * @usage cd aimeat && pnpm exec vitest run test/unit/stored-files-landing-during-body.test.ts
 *   With DATABASE_URL set it runs on PostgreSQL as well.
 * @version-history
 *   v1.1.0 — 2026-12-30 — A file the owner opens while an agent's next version is on its way: with the
 *     publish gate on, the new bytes wait for the owner.
 *   v1.0.0 — 2026-12-30 — Initial.
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import express from 'express';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { generateKeyPair as generateUploadKeys } from 'jose';
import { initUploadTokenKeys } from '../../src/services/upload/token.js';
import type { Storage, StorageFileRecord } from '../../src/storage/interface.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import { generateKeyPair } from '../../src/auth/keypair.js';
import { initNodeKeys, initRevocationStorage, issueJWT } from '../../src/auth/jwt.js';
import { initSessionAuth } from '../../src/auth/middleware.js';
import { initStats } from '../../src/services/stats.js';
import { setThisNodeId } from '../../src/utils/gaii.js';
import { APP_SPACE_FILE_PREFIX, appSpaceOwner, newAppId } from '../../src/utils/app-id.js';
import { requestIdMiddleware } from '../../src/middleware/request-id.js';
import { installRequestMemo } from '../../src/services/request/memo.js';
import { storageFilesRouter } from '../../src/routes/storage-files.js';
import { uploadRouter } from '../../src/routes/upload.js';
import { appSpaceRouter } from '../../src/routes/apps/app-space.js';
import { eraseOwner } from '../../src/services/owner/erasure.js';
import { installFileStores } from '../../src/services/file-store/file-store-resolver.js';
import { startFakeS3, type FakeS3 } from '../helpers/fake-s3.js';
import { twoProviders, NODE } from './erasure-test-kit.js';
import { requirePostgresWhenAsked } from './postgres-arm.js';

requirePostgresWhenAsked('stored-files-landing-during-body');

const { names, storageOf } = twoProviders(['sqlite', ...(process.env.DATABASE_URL ? ['postgres-kysely'] : [])]);
const WORD = 'storage:write-as-owner';
const SCOPES = ['storage:read', 'storage:write', 'app:write', WORD];
const KEY = 'cv.txt';
const BUCKET = 'node-files';
const SMALL = 'new bytes';
const LARGE = 'n'.repeat(5000);
type Body = Record<string, any>;
type During = () => Promise<unknown>;
type Answer = { status: number; body: Body };

let s3: FakeS3;
let count = 0;
/** Run once: when the object store has taken a request of `verb`, before it answers. */
let atStore: { verb: string; run: During } | null = null;
/** Run once: right before the storage method that writes the file's row starts. */
let beforeRow: During | null = null;

const listen = (s: http.Server): Promise<number> => new Promise(r => { s.listen(0, '127.0.0.1', () => r((s.address() as AddressInfo).port)); });
const nap = (ms: number): Promise<void> => new Promise(r => { setTimeout(r, ms); });

beforeAll(async () => {
  const probe = http.createServer();
  const port = await listen(probe);
  await new Promise<void>(r => { probe.close(() => r()); });
  s3 = await startFakeS3({
    port, buckets: [BUCKET], accessKeyId: 'id', secretAccessKey: 'secret',
    onRequest: async verb => {
      if (atStore?.verb !== verb) return;
      const { run } = atStore;
      atStore = null;
      await run();
    },
  });
});
afterAll(async () => { await s3.close(); });

describe.each(names)('a file upload whose bytes are on the way: %s', which => {
  let storage: Storage;
  let config: AimeatConfig;
  let server: http.Server;
  let port = 0;
  let owner = '', ALICE = '', BOT = '', alice = '', bot = '', appId = '';

  beforeAll(async () => {
    storage = storageOf(which);
    for (const m of ['createStorageFile', 'replaceStorageFile'] as const) {
      const real = (storage as unknown as Record<string, ((...a: unknown[]) => Promise<unknown>) | undefined>)[m]?.bind(storage);
      if (!real) continue;
      (storage as unknown as Record<string, unknown>)[m] = async (...a: unknown[]) => {
        const run = beforeRow;
        beforeRow = null;
        await run?.();
        return real(...a);
      };
    }
    installFileStores(storage, {
      ...loadConfig().config, nodeId: NODE, fileStore: 's3', fileStoreS3Endpoint: s3.url, fileStoreS3Bucket: BUCKET, fileStoreS3Region: 'us-east-1',
      fileStoreS3AccessKeyId: 'id', fileStoreS3SecretAccessKey: 'secret', fileStoreMinMb: 1 / 1024, fileStoreKinds: [],
    } as AimeatConfig);
    // As the node boots: the checks of one request share their reads of the agent and the owner.
    installRequestMemo(storage);
  });

  const token = async (sub: string, roles: string[], scopes: string[], again = ''): Promise<string> => {
    const sid = `s-${owner}-${roles[0]}${again}`;
    await storage.createSession({ sessionId: sid, gaii: sub, owner, issuedAt: new Date().toISOString(), expiresAt: new Date(Date.now() + 3_600_000).toISOString() });
    return issueJWT({ sub, owner, node: NODE, roles, scopes } as never, 3600, sid);
  };

  beforeEach(async () => {
    atStore = beforeRow = null;
    setThisNodeId(NODE);
    owner = `al${Date.now().toString(36)}${count++}`;
    ALICE = `${owner}@${NODE}`;
    BOT = `bot#${ALICE}`;
    config = { ...loadConfig().config, nodeId: NODE, baseUrl: 'https://node.test', fileStoreMinMb: 1 / 1024 } as AimeatConfig;
    const keys = await generateKeyPair();
    await initNodeKeys(keys.publicKey, keys.privateKey);
    const up = await generateUploadKeys('EdDSA', { extractable: true });
    initUploadTokenKeys(up.privateKey as CryptoKey, up.publicKey as CryptoKey);
    initSessionAuth(storage, config);
    initRevocationStorage(storage, NODE);
    await initStats();
    const made = new Date(Date.now() - 60_000).toISOString();
    await storage.createOwner({ name: owner, displayName: owner, publicKey: 'pk', roles: ['owner'], createdAt: made } as never);
    await storage.createGHII({ username: owner, nodeId: NODE, ghii: ALICE, displayName: owner, ownerName: owner, verificationLevel: 0, totpEnabled: false, createdAt: made, updatedAt: made } as never);
    await storage.createAgent({ name: 'bot', owner, gaii: BOT, publicKey: 'pk-b', trustScore: 50, morselBalance: 0, capabilities: [], defaultScopes: SCOPES, createdAt: made, lastSeen: made } as never);
    appId = newAppId();
    await storage.ensureAppIdentity({ appId, ownerGhii: ALICE, ownerName: owner, filename: 'notes.html', createdAt: made } as never);
    alice = await token(owner, ['owner'], []);
    bot = await token(BOT, ['agent'], SCOPES);
    const web = express();
    web.use(requestIdMiddleware());
    // The upload routes read the raw body themselves; JSON is parsed for the rest, as the node does it.
    web.use(uploadRouter(config, storage));
    web.use(express.json({ limit: '1mb' }));
    web.use(storageFilesRouter(config, storage));
    web.use(appSpaceRouter(config, storage));
    web.use((err: Error & { status?: number; answerCode?: string }, _q: express.Request, res: express.Response, _n: express.NextFunction) => {
      res.status(err.status ?? 500).json({ error: { code: err.answerCode ?? 'INTERNAL', message: err.message } });
    });
    server = http.createServer(web);
    port = await listen(server);
  });
  afterEach(async () => {
    server.closeAllConnections();
    await new Promise<void>(r => { server.close(() => r()); });
  });

  const plant = (visibility: string, over: Partial<StorageFileRecord> = {}) => storage.createStorageFile({
    key: KEY, ownerGaii: ALICE, visibility, mimeType: 'text/plain', size: 8, data: Buffer.from('original'), federate: false, createdAt: new Date().toISOString(), ...over,
  } as StorageFileRecord);
  const meta = () => storage.getStorageFileMeta(ALICE, KEY);
  const bytes = async (holder = ALICE, key = KEY) => (await storage.getStorageFile(holder, key))?.data.toString() ?? null;
  const call = async (as: string, method: string, path: string, body: Body): Promise<Answer> => {
    const r = await fetch(`http://127.0.0.1:${port}${path}`, { method, headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${as}` }, body: JSON.stringify(body) });
    return { status: r.status, body: await r.json() as Body };
  };
  const close = async () => { expect((await call(alice, 'PATCH', `/v1/storage/${KEY}/visibility`, { visibility: 'private' })).status).toBe(200); };
  const mint = async (as: string, over: Body = {}): Promise<Body> => {
    const m = await call(as, 'POST', '/v1/storage', { key: KEY, mode: 'presigned', mime_type: 'text/plain', ...over });
    expect(m.status, JSON.stringify(m.body)).toBe(200);
    return m.body.data as Body;
  };
  /** Send half the body, run `during`, send the rest. */
  const slow = (method: string, path: string, headers: Record<string, string>, text: string, during: During) => new Promise<Answer>((ok, bad) => {
    const req = http.request({ host: '127.0.0.1', port, method, path, headers: { 'Content-Type': 'text/plain', 'Content-Length': String(text.length), ...headers } }, res => {
      let out = '';
      res.on('data', d => { out += d; });
      res.on('end', () => ok({ status: res.statusCode!, body: JSON.parse(out) as Body }));
    });
    req.on('error', bad);
    req.write(text.slice(0, 4));
    void (async () => { await nap(150); await during(); req.end(text.slice(4)); })().catch(bad);
  });
  const codeOf = (a: Answer): string => (typeof a.body.error === 'string' ? a.body.error : a.body.error?.code);

  const wordGone: During = () => storage.updateAgent(BOT, { defaultScopes: ['storage:read', 'storage:write'] });
  const everyWordGone: During = () => storage.updateAgent(BOT, { defaultScopes: ['memory:read'] });
  const disabled: During = () => storage.updateOwner(owner, { disabledAt: new Date().toISOString() } as never);
  const erased: During = () => eraseOwner(storage, NODE, owner, config);

  type Send = (text: string, during: During) => Promise<Answer>;
  const presigned: Send = async (text, during) => slow('PUT', new URL((await mint(bot, { owner_scope: true })).upload_url).pathname, {}, text, during);
  const rawBody: Send = (text, during) => slow('POST', `/v1/storage?key=${KEY}&owner_scope=true`, { Authorization: `Bearer ${bot}` }, text, during);
  /** The bytes are in the store; `during` runs while the node asks the store about them. */
  const direct: Send = async (text, during) => {
    const m = await mint(bot, { owner_scope: true, direct: true });
    expect((await fetch(m.upload_url, { method: 'PUT', headers: m.upload_headers, body: text })).status).toBe(200);
    atStore = { verb: 'HEAD', run: during };
    const r = await fetch(`http://127.0.0.1:${port}${new URL(m.complete_url).pathname}`, { method: 'POST' });
    return { status: r.status, body: await r.json() as Body };
  };
  const PATHS: Array<[string, Send]> = [['presigned PUT', presigned], ['raw body', rawBody], ['direct upload', direct]];

  describe('asked again when the bytes have arrived', () => {
    for (const [path, send] of PATHS) {
      it.each([['in the database', SMALL], ['in the object store', LARGE]])(`${path}, %s: the word taken away, the file stays as it was`, async (_n, text) => {
        await plant('private');
        const before = s3.objects(BUCKET);
        const out = await send(text, wordGone);
        expect([out.status, codeOf(out)]).toEqual(path === 'raw body' ? [403, 'SCOPE_DENIED'] : [401, 'TOKEN_INVALID']);
        expect(JSON.stringify(out.body)).toContain(WORD);
        expect(await bytes()).toBe('original');
        expect(s3.objects(BUCKET)).toEqual(before);
      });

      it.each([['deactivated', disabled], ['erased', erased]] as Array<[string, During]>)(`${path}: the owner %s, nothing lands`, async (what, during) => {
        if (what === 'deactivated') await plant('private');
        const before = s3.objects(BUCKET);
        const out = await send(LARGE, during);
        expect(out.status, JSON.stringify(out.body)).toBe(401);
        expect(await bytes()).toBe(what === 'erased' ? null : 'original');
        expect(s3.objects(BUCKET)).toEqual(before);
      });

      it(`${path}: nothing changed, the file lands`, async () => {
        await plant('members');
        expect((await send(LARGE, async () => undefined)).status).toBeLessThan(300);
        expect([(await meta())!.visibility, await bytes()]).toEqual(['members', LARGE]);
      });
    }

    it('the agent\'s own upload: storage:write taken away while the raw body arrives', async () => {
      const out = await slow('POST', `/v1/storage?key=${KEY}`, { Authorization: `Bearer ${bot}` }, SMALL, everyWordGone);
      expect([out.status, codeOf(out)]).toEqual([403, 'SCOPE_DENIED']);
      expect(await bytes(BOT)).toBeNull();
    });

    it('the owner\'s own slow uploads are stored, and signed out in between they are not', async () => {
      const up = await mint(alice);
      expect((await slow('PUT', new URL(up.upload_url).pathname, {}, SMALL, async () => undefined)).status).toBe(200);
      expect((await slow('POST', `/v1/storage?key=${KEY}`, { Authorization: `Bearer ${alice}` }, LARGE, async () => undefined)).status).toBe(201);
      expect(await bytes()).toBe(LARGE);
      const out = await slow('POST', `/v1/storage?key=${KEY}`, { Authorization: `Bearer ${alice}` }, SMALL, () => storage.revokeSession(`s-${owner}-owner`));
      expect(out.status).toBe(401);
      expect(await bytes()).toBe(LARGE);
    });

    const spaceKey = APP_SPACE_FILE_PREFIX + 'list.txt';
    const spaceFile = () => storage.getStorageFileMeta(appSpaceOwner(appId, 'draft'), spaceKey);
    const toSpace: Array<[string, Send]> = [
      ['presigned PUT', async (text, during) => {
        const m = await call(bot, 'POST', `/v1/apps/${appId}/space/upload-url`, { path: 'list.txt', mime_type: 'text/plain', side: 'draft' });
        expect(m.status, JSON.stringify(m.body)).toBe(200);
        return slow('PUT', new URL(m.body.data.upload_url).pathname, {}, text, during);
      }],
      ['raw body', (text, during) => slow('PUT', `/v1/apps/${appId}/space/files/list.txt?side=draft`, { Authorization: `Bearer ${bot}` }, text, during)],
    ];
    for (const [path, send] of toSpace) {
      it(`an app's own space, ${path}: stored, and refused after the word, the owner or the account went`, async () => {
        expect((await send(LARGE, async () => undefined)).status).toBeLessThan(300);
        const first = (await spaceFile())!;
        expect(first.size).toBe(LARGE.length);
        const before = s3.objects(BUCKET);
        expect((await send(LARGE, everyWordGone)).status).toBeGreaterThanOrEqual(401);
        await storage.updateAgent(BOT, { defaultScopes: SCOPES });
        expect((await send(LARGE, disabled)).status).toBe(401);
        expect((await spaceFile())!.rowVersion).toBe(first.rowVersion);
        expect(s3.objects(BUCKET)).toEqual(before);
        await storage.updateOwner(owner, { disabledAt: null } as never);
        const out = await send(LARGE, erased);
        expect(out.status, JSON.stringify(out.body)).toBeGreaterThanOrEqual(401);
        expect(await spaceFile()).toBeNull();
      });
    }
  });

  describe('the account erased while the store takes the bytes', () => {
    /** Erase, and hand back how many objects there were before. */
    const eraseAt = (verb: string): (() => Promise<void>) => {
      const before = s3.objects(BUCKET);
      atStore = { verb, run: erased };
      return async () => {
        expect(atStore).toBeNull();
        expect(await meta()).toBeNull();
        expect(s3.objects(BUCKET)).toEqual(before);
      };
    };
    it.each([['presigned PUT', presigned], ['raw body', rawBody]] as Array<[string, Send]>)('%s: 410, no row and no object', async (_n, send) => {
      const nothing = eraseAt('PUT');
      const out = await send(LARGE, async () => undefined);
      expect([out.status, codeOf(out)]).toEqual([410, 'ACCOUNT_GONE']);
      await nothing();
    });
    it('inline JSON: 410, no row and no object', async () => {
      const nothing = eraseAt('PUT');
      const out = await call(alice, 'POST', '/v1/storage', { key: KEY, data: Buffer.from(LARGE).toString('base64'), mime_type: 'text/plain' });
      expect([out.status, codeOf(out)]).toEqual([410, 'ACCOUNT_GONE']);
      await nothing();
    });
    it('direct upload: 410, no row and no object', async () => {
      const m = await mint(bot, { owner_scope: true, direct: true });
      const nothing = eraseAt('GET');
      expect((await fetch(m.upload_url, { method: 'PUT', headers: m.upload_headers, body: LARGE })).status).toBe(200);
      const r = await fetch(`http://127.0.0.1:${port}${new URL(m.complete_url).pathname}`, { method: 'POST' });
      expect([r.status, (await r.json() as Body).error?.code]).toEqual([410, 'ACCOUNT_GONE']);
      await nothing();
    });
  });

  describe('a replace that names no level does not write one', () => {
    const inline: Send = (text, during) => { beforeRow = during; return call(bot, 'POST', '/v1/storage', { key: KEY, data: Buffer.from(text).toString('base64'), mime_type: 'text/plain', owner_scope: true }); };
    const atRow = (send: Send): Send => (text, during) => send(text, async () => { beforeRow = during; });
    const EACH: Array<[string, Send]> = [['inline', inline], ['presigned PUT', atRow(presigned)], ['raw body', atRow(rawBody)], ['direct upload', atRow(direct)]];

    for (const [path, send] of EACH) {
      it.each([['members', SMALL], ['public', SMALL], ['members', LARGE]])(`${path}: closed right before the write (%s), it stays closed`, async (was, text) => {
        await plant(was);
        const out = await send(text, close);
        expect(out.status, JSON.stringify(out.body)).toBeLessThan(300);
        expect(beforeRow).toBeNull();
        expect([(await meta())!.visibility, await bytes()]).toEqual(['private', text]);
        expect((out.body.data ?? out.body).visibility).toBe('private');
      });

      it(`${path}: the links the row has at the write stay, and a public file stays public`, async () => {
        await plant('members');
        await send(SMALL, () => storage.updateFileVisibility(ALICE, KEY, 'workspace', 'org-1/ws-2'));
        const f = (await meta())!;
        expect([f.visibility, f.workspaceRef]).toEqual(['workspace', 'org-1/ws-2']);
        await plant('public');
        expect((await send(LARGE, async () => undefined)).status).toBeLessThan(300);
        expect([(await meta())!.visibility, await bytes()]).toEqual(['public', LARGE]);
      });

      it.each([['private', SMALL], ['members', LARGE]] as Array<['private' | 'members', string]>)(`${path}: deleted right before the write, it is a new file at the node's default (%s)`, async (level, text) => {
        config.defaultFileVisibility = level;
        await plant('public');
        const before = s3.objects(BUCKET);
        const out = await send(text, () => storage.deleteStorageFile(ALICE, KEY));
        expect(out.status, JSON.stringify(out.body)).toBeLessThan(300);
        expect([(await meta())!.visibility, await bytes()]).toEqual([level, text]);
        // One object at most: the one of the first try is removed.
        expect(s3.objects(BUCKET).length).toBe(before.length + (text === LARGE ? 1 : 0));
      });
    }

    it('closed while the object store takes the bytes, it stays closed', async () => {
      await plant('members');
      atStore = { verb: 'PUT', run: close };
      expect((await inline(LARGE, async () => undefined)).status).toBe(201);
      expect(atStore).toBeNull();
      expect([(await meta())!.visibility, await bytes()]).toEqual(['private', LARGE]);
    });

    it('a file whose publishing waits for the owner keeps the level the owner gave it in between', async () => {
      config.publishGate = 'agents';
      await plant('members');
      beforeRow = close;
      const out = await call(bot, 'POST', '/v1/storage', { key: KEY, data: Buffer.from(SMALL).toString('base64'), mime_type: 'text/plain', owner_scope: true, visibility: 'public' });
      expect(out.status, JSON.stringify(out.body)).toBe(202);
      expect([(await meta())!.visibility, await bytes()]).toEqual(['private', SMALL]);
    });

    // The owner opens the file while the agent's next version is on its way: they approved the bytes they saw.
    const open = () => storage.updateFileVisibility(ALICE, KEY, 'public');
    const version = (text: string, over: Body = {}) => call(bot, 'POST', '/v1/storage', { key: KEY, data: Buffer.from(text).toString('base64'), mime_type: 'text/plain', owner_scope: true, ...over });
    const stillTheApproved = async (out: Answer): Promise<void> => {
      expect(out.status, JSON.stringify(out.body)).toBe(202);
      expect((out.body.data ?? out.body).publish_request).toBeTruthy();
      expect([(await meta())!.visibility, await bytes()]).toEqual(['public', 'original']);
    };

    it.each([['a level of public', { visibility: 'public' }], ['no level', {}]] as Array<[string, Body]>)('opened right before the write, by an upload that names %s: the new bytes wait for the owner', async (_n, over) => {
      config.publishGate = 'agents';
      await plant('private');
      beforeRow = open;
      await stillTheApproved(await version(SMALL, over));
      expect(beforeRow).toBeNull();
    });

    it.each([['a level of public', { visibility: 'public' }], ['no level', {}]] as Array<[string, Body]>)('opened while the object store takes the bytes, by an upload that names %s: the new bytes wait for the owner', async (_n, over) => {
      config.publishGate = 'agents';
      await plant('private');
      atStore = { verb: 'PUT', run: open };
      await stillTheApproved(await version(LARGE, over));
      expect(atStore).toBeNull();
    });

    it.each([['presigned PUT', atRow(presigned)], ['raw body', atRow(rawBody)], ['direct upload', atRow(direct)]] as Array<[string, Send]>)('%s: opened right before the write, the new bytes wait for the owner', async (_n, send) => {
      config.publishGate = 'agents';
      await plant('private');
      await stillTheApproved(await send(LARGE, open));
      expect(beforeRow).toBeNull();
    });

    it.each([['the gate is off', 'off', SCOPES], ['the agent may publish', 'agents', [...SCOPES, 'publish:public']]] as Array<[string, 'off' | 'agents', string[]]>)('opened right before the write and %s: the new bytes are stored, with no question', async (_n, gate, scopes) => {
      config.publishGate = gate;
      await storage.updateAgent(BOT, { defaultScopes: scopes });
      bot = await token(BOT, ['agent'], scopes, '-again');
      await plant('private');
      beforeRow = open;
      const out = await version(SMALL);
      expect(out.status, JSON.stringify(out.body)).toBe(201);
      expect([(await meta())!.visibility, await bytes()]).toEqual(['public', SMALL]);
    });

    it('the owner in person replaces a file that was opened in between', async () => {
      config.publishGate = 'agents';
      await plant('private');
      beforeRow = open;
      const out = await call(alice, 'POST', '/v1/storage', { key: KEY, data: Buffer.from(SMALL).toString('base64'), mime_type: 'text/plain', visibility: 'public' });
      expect(out.status, JSON.stringify(out.body)).toBe(201);
      expect([(await meta())!.visibility, await bytes()]).toEqual(['public', SMALL]);
    });

    it('a named level is written, whatever happened in between', async () => {
      await plant('public');
      beforeRow = close;
      expect((await call(bot, 'POST', '/v1/storage', { key: KEY, data: Buffer.from(SMALL).toString('base64'), owner_scope: true, visibility: 'members' })).status).toBe(201);
      expect((await meta())!.visibility).toBe('members');
    });
  });
});
