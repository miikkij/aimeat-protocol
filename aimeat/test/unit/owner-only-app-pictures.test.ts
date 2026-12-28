/**
 * @file test/unit/owner-only-app-pictures.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The icon and the screenshot of an app only its owner opens are read by the owner's side
 *   alone, also at the file address both are stored under with visibility `public`: the public file route, a
 *   download address, a file reference (the MCP tools), an extension's file read and a page's file map. The
 *   provenance record of such a picture is not public by it. The same for an app the operator hid. The
 *   screenshot of an app that opens for signed-in accounts or for one organism is read there by whom the app
 *   opens for, unless its owner shows it to everybody, as at the app's own screenshot endpoint. The pictures of
 *   every other app, and of the same app once it opens again, are read as before.
 *
 *   Real store and routes. The provenance part runs on PostgreSQL too when DATABASE_URL is set.
 * @usage cd aimeat && pnpm exec vitest run test/unit/owner-only-app-pictures.test.ts
 * @version-history
 *   2026-12-28 — Initial (security review portion 87).
 */
import { randomUUID } from 'node:crypto';
import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import express from 'express';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import type { Storage } from '../../src/storage/interface.js';
import { setThisNodeId } from '../../src/utils/gaii.js';
import { generateKeyPair } from '../../src/auth/keypair.js';
import { initNodeKeys, getNodeCryptoKeys } from '../../src/auth/jwt.js';
import { initDownloadTokenKeys } from '../../src/services/stored-files/download-token.js';
import { generatePageFrameToken, initPageFrameTokenKeys } from '../../src/services/page/frame-token.js';
import { storageFilesRouter } from '../../src/routes/storage-files.js';
import { pageHostRouter } from '../../src/routes/page-host.js';
import { fileHandleFor } from '../../src/services/file-refs/file-refs.js';
import { makeExtensionFiles } from '../../src/services/extension/internal/files.js';
import { readerFor } from '../../src/services/classification/reader.js';
import { twoProviders } from './erasure-test-kit.js';
import { requirePostgresWhenAsked } from './postgres-arm.js';

requirePostgresWhenAsked('owner-only-app-pictures');
const { names, storageOf } = twoProviders(['sqlite', ...(process.env.DATABASE_URL ? ['postgres-kysely'] : [])]);

const NODE = 'app-picture-node';
const AT = '2026-06-01T00:00:00.000Z';
const ORG = 'org-11111111-1111-4111-8111-111111111111';
const WS = 'ws-1';
const APP = 'budget.html';
const NO_APP = 'nothing.html';
const PICTURES = ['apps/screenshots/', 'apps/icons/'];
const ghii = (name: string): string => `${name}@${NODE}`;

let storage: Storage;
let config: AimeatConfig;
let server: http.Server;
let base = '';

const person = (name: string) => ({ sub: name, owner: name, roles: ['owner'], scopes: ['*'] });
const agent = (name: string) => ({ sub: `scout#${name}@${NODE}`, owner: name, roles: ['agent'], scopes: ['storage:read'] });
type Who = ReturnType<typeof person> & { federated?: boolean };
/** A session of an account of another node, whose name is that of an account here. */
const visitor = (name: string): Who => ({ sub: `${name}@other-node`, owner: name, roles: ['owner'], scopes: ['*'], federated: true });
const OWNER_SIDE: Array<[string, Who]> = [['the owner', person('alice')], ['the owner\'s agent', agent('alice')]];

const appRow = (owner: string, filename: string, versionNumber: number, access: string | null) => ({
  ownerGaii: `${owner}@${NODE}`, ownerName: owner, filename, versionNumber, forkable: false, access,
  manifest: { name: 'Budget', description: 'x', version: '1.0.0', category: 'utility', tags: [], authorDisplay: owner, usesCortex: [] },
  mimeType: 'text/html', size: 3, data: Buffer.from('<p>'), createdAt: AT,
}) as never;
const picture = (owner: string, key: string, more: object = {}) => ({
  ownerGaii: owner, key, mimeType: 'image/png', size: 7, data: Buffer.from('PICTURE'), visibility: 'public', createdAt: AT, ...more,
}) as never;
const openTo = (access: string | null) => storage.setAppAccess(ghii('alice'), APP, access);

const pub = (key: string, who?: Who, query = '') => fetch(`${base}/v1/pub/${encodeURIComponent(ghii('alice'))}/${key}${query}`, { headers: who ? { 'x-as': JSON.stringify(who) } : {} });
/** An answer without what differs in every one of them, and with the filename taken out. */
const read = async (key: string, who?: Who) => {
  const r = await pub(key, who);
  const text = await r.text();
  return { status: r.status, body: r.status === 200 ? text : (JSON.parse(text) as { error: unknown }).error, cache: r.headers.get('cache-control'), cors: r.headers.get('access-control-allow-origin') };
};
const byRef = (key: string, who: Who) => fileHandleFor(storage, config, `${ghii('alice')}/${key}`, {
  gaii: who.sub.includes('@') ? who.sub : ghii(who.owner), sub: who.sub, owner: who.owner, reader: readerFor({ storage, config }, who as never),
});
const byExtension = async (key: string, who: Who): Promise<string> => {
  const files = makeExtensionFiles({ config, storage, callerGaii: who.sub.includes('@') ? who.sub : ghii(who.owner), callerOwner: who.owner, extName: 'x', callerRoles: who.roles, callerScopes: who.scopes } as never);
  const file = await files.read(`${ghii('alice')}/${key}`);
  return file ? Buffer.from(file.base64, 'base64').toString() : 'missing';
};
const download = async (url: string) => (await fetch(`${base}${new URL(url).pathname}`)).status;

beforeAll(async () => {
  setThisNodeId(NODE);
  const kp = await generateKeyPair();
  await initNodeKeys(kp.publicKey, kp.privateKey);
  const keys = getNodeCryptoKeys();
  initDownloadTokenKeys(keys.privateKey, keys.publicKey);
  initPageFrameTokenKeys(keys.privateKey, keys.publicKey);
});

describe('the picture of an app at its file address', () => {
  beforeEach(async () => {
    setThisNodeId(NODE);
    storage = new SqliteStorage(':memory:') as unknown as Storage;
    config = { ...loadConfig().config, nodeId: NODE, baseUrl: 'https://node.pictures.test', pageHost: 'pages.node.pictures.test', consentEnabled: true } as AimeatConfig;
    for (const name of ['alice', 'bob', 'mallory']) {
      await storage.createOwner({ name, displayName: name, publicKey: 'pk', roles: ['owner'], createdAt: AT } as never);
      await storage.createGHII({ ghii: ghii(name), username: name, nodeId: NODE, ownerName: name, displayName: name, verificationLevel: 0, totpEnabled: false, createdAt: AT, updatedAt: AT } as never);
    }
    await storage.createAgent({ name: 'scout', owner: 'alice', gaii: `scout#alice@${NODE}`, publicKey: 'pk', trustScore: 50, morselBalance: 0, capabilities: [], tags: [], createdAt: AT, lastSeen: AT } as never);
    // The newest version decides: the app was open to anyone before its owner closed it.
    await storage.createApp(appRow('alice', APP, 1, null));
    await storage.createApp(appRow('alice', APP, 2, 'owner'));
    for (const at of PICTURES) await storage.createStorageFile(picture(ghii('alice'), `${at}${APP}`));
    await storage.createStorageFile(picture(ghii('alice'), 'pics/holiday.png'));

    const app = express();
    app.use((req, _res, next) => {
      const as = req.get('x-as');
      if (as) req.auth = { ...JSON.parse(as), node: NODE } as never;
      if (req.path.startsWith('/p/')) req.pageOrigin = true as never;
      next();
    });
    app.use(storageFilesRouter(config, storage));
    app.use(pageHostRouter(config, storage));
    server = http.createServer(app);
    await new Promise<void>(r => server.listen(0, '127.0.0.1', r));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });
  afterEach(async () => { await new Promise(r => server.close(r)); });

  it.each(PICTURES)('%s answers as for an app that is not there, signed out and to another account', async at => {
    for (const who of [undefined, person('mallory'), agent('mallory')]) {
      const missing = await read(`${at}${NO_APP}`, who);
      expect(missing.status).toBe(404);
      expect(await read(`${at}${APP}`, who)).toEqual(missing);
    }
  });

  it.each(PICTURES)('%s is no file reference and no extension file for another account', async at => {
    expect((await byRef(`${at}${APP}`, agent('mallory'))).access).toBe((await byRef(`${at}${NO_APP}`, agent('mallory'))).access);
    expect(await byExtension(`${at}${APP}`, person('mallory'))).toBe(await byExtension(`${at}${NO_APP}`, person('mallory')));
  });

  it('a download address somebody else made while the app was open ends when its owner closes the app', async () => {
    await openTo(null);
    const handle = await (await pub(`apps/screenshots/${APP}`, person('mallory'), '?mode=handle')).json() as { data: { download_url: string } };
    const mine = await byRef(`apps/screenshots/${APP}`, person('alice'));
    expect([await download(handle.data.download_url), await download(mine.download_url!)]).toEqual([200, 200]);
    await openTo('owner');
    expect([await download(handle.data.download_url), await download(mine.download_url!)]).toEqual([404, 200]);
  });

  it.each(OWNER_SIDE)('use kept: %s reads both pictures, by address, by reference and by a download address', async (_name, who) => {
    for (const at of PICTURES) {
      expect(await read(`${at}${APP}`, who)).toMatchObject({ status: 200, body: 'PICTURE' });
      const handle = await byRef(`${at}${APP}`, who);
      expect(handle.access).toBe('granted');
      expect(await download(handle.download_url!)).toBe(200);
      const own = await (await pub(`${at}${APP}`, who, '?mode=handle')).json() as { data: { download_url: string } };
      expect(await download(own.data.download_url)).toBe(200);
    }
    expect(await byExtension(`apps/icons/${APP}`, person('alice'))).toBe('PICTURE');
  });

  it('use kept: the pictures come back when the app opens, and every other public file is read as before', async () => {
    const holiday = await read('pics/holiday.png');
    expect(holiday).toMatchObject({ status: 200, cache: 'public, max-age=300', cors: '*' });
    const asBefore = async (at: string): Promise<void> => {
      expect(await read(`${at}${APP}`)).toEqual(holiday);
      expect((await byRef(`${at}${APP}`, person('mallory'))).access).toBe('granted');
      expect(await byExtension(`${at}${APP}`, person('mallory'))).toBe('PICTURE');
    };
    await openTo(null);
    for (const at of PICTURES) await asBefore(at);
    for (const access of ['signed-in', `organism:${ORG}`]) {
      await openTo(access);
      // The icon stays public, and so does the screenshot when the owner shows it to everybody.
      await asBefore('apps/icons/');
      await storage.updateAppMeta(ghii('alice'), APP, { screenshotPublic: true });
      await asBefore('apps/screenshots/');
      await storage.updateAppMeta(ghii('alice'), APP, { screenshotPublic: false });
    }
  });

  const SHOT = `apps/screenshots/${APP}`;
  const LIMITED: Array<[access: string, refused: Array<Who | undefined>, admitted: Who[]]> = [
    ['signed-in', [undefined, visitor('bob')], [person('mallory'), agent('mallory'), person('alice'), agent('alice')]],
    [`organism:${ORG}`, [undefined, visitor('bob'), person('mallory'), agent('mallory')], [person('bob'), agent('bob'), person('alice'), agent('alice')]],
  ];

  it.each(LIMITED)('the screenshot of an app open to %s is a missing file to whom the app does not open for', async (access, refused) => {
    await club();
    await openTo(access);
    for (const who of refused) {
      expect(await read(SHOT, who)).toEqual(await read(`apps/screenshots/${NO_APP}`, who));
      if (!who) continue;
      const gone = `apps/screenshots/${NO_APP}`;
      expect((await byRef(SHOT, who)).access).toBe((await byRef(gone, who)).access);
      expect(await byExtension(SHOT, who)).toBe(await byExtension(gone, who));
    }
  });

  it.each(LIMITED)('use kept: whoever the app opens for reads the screenshot of an app open to %s, and no shared cache keeps it', async (access, _refused, admitted) => {
    await club();
    await openTo(access);
    for (const consentEnabled of [true, false]) {
      config.consentEnabled = consentEnabled;
      for (const who of admitted) {
        // The permission to read files is not asked: the app's own screenshot endpoint does not ask it.
        expect(await read(SHOT, { ...who, scopes: [] })).toMatchObject({ status: 200, body: 'PICTURE', cache: 'private, max-age=300', cors: null });
        const own = await (await pub(SHOT, who, '?mode=handle')).json() as { data: { download_url: string } };
        const ref = await byRef(SHOT, who);
        expect(ref.access).toBe('granted');
        expect([await download(own.data.download_url), await download(ref.download_url!)]).toEqual([200, 200]);
        expect(await byExtension(SHOT, who)).toBe('PICTURE');
      }
    }
  });

  it('a download address made while the app was open to anyone ends when the owner limits the app', async () => {
    await openTo(null);
    const handle = await (await pub(SHOT, undefined, '?mode=handle')).json() as { data: { download_url: string } };
    expect(await download(handle.data.download_url)).toBe(200);
    await openTo('signed-in');
    expect(await download(handle.data.download_url)).toBe(404);
  });

  it('the owner\'s own picture is not left in a shared cache while only the owner opens the app', async () => {
    for (const at of PICTURES) expect(await read(`${at}${APP}`, person('alice'))).toMatchObject({ status: 200, cache: 'private, max-age=300', cors: null });
  });

  it('on a node open to signed-in accounts only, the screenshot of an app with no setting of its own follows that', async () => {
    await openTo(null);
    config.contentAccess = 'signed-in';
    expect((await read(SHOT)).status).toBe(404);
    expect((await read(SHOT, person('mallory'))).status).toBe(200);
  });

  it.each(PICTURES)('%s of an app the operator hid is a missing file to everybody but its owner', async at => {
    await openTo(null);
    await storage.setAppOperatorHidden(ghii('alice'), APP, true, { by: 'root', at: AT, reason: 'x' });
    for (const who of [undefined, person('mallory')]) expect(await read(`${at}${APP}`, who)).toEqual(await read(`${at}${NO_APP}`, who));
    expect((await read(`${at}${APP}`, person('alice'))).status).toBe(200);
    await storage.setAppOperatorHidden(ghii('alice'), APP, false);
    expect((await read(`${at}${APP}`)).status).toBe(200);
  });

  /** An organism of bob's with alice in it. */
  async function club(): Promise<void> {
    await storage.createOrganism({
      id: ORG, name: 'Club', description: 'x', type: 'project', interests: [], creatorGhii: 'bob', createdBy: 'bob', owners: ['bob'], admins: [],
      members: ['bob', 'alice'], agentGaiis: [], boardId: 'b-1', joinPolicy: 'invite_only', maxMembers: 10, visibility: 'public',
      moderationConfig: { flagsEnabled: false, autoHideThreshold: 5, appealsEnabled: false }, memoryNamespace: `organism.${ORG}`, createdAt: AT, updatedAt: AT,
    } as never);
    for (const name of ['bob', 'alice']) {
      await storage.createMembership({ id: `m-${name}`, organismId: ORG, ghii: name, role: name === 'bob' ? 'creator' : 'member', status: 'active', joinedAt: AT } as never);
    }
  }

  it('a page of somebody else shows it no more, and a page its owner put it in does', async () => {
    await club();
    const put = (key: string, owner: string, value: unknown) => storage.setMemory({
      key: `organism.${ORG}.${key}`, ownerGaii: ghii(owner), value, visibility: 'private', tags: [], ttlHours: null, version: 1, createdAt: AT, updatedAt: AT,
    } as never);
    await put('meta.workspaces', 'bob', { workspaces: [{ id: WS, name: 'Maps', createdAt: AT, createdBy: 'bob' }] });
    await put(`w.${WS}.meta.manifest`, 'bob', { name: 'Maps' });
    await put(`w.${WS}.meta.share`, 'bob', { docs: { 'docs/by-bob': true, 'docs/by-alice': true }, access: 'open' });
    for (const owner of ['bob', 'alice']) {
      await put(`w.${WS}.docs.by-${owner}.latest`, owner, { html: '<p>x</p>', files: { 'a.png': `/v1/pub/${encodeURIComponent(ghii('alice'))}/apps/screenshots/${APP}` } });
    }
    const shown = async (page: string, k: 'pub' | 'mem') => {
      const token = await generatePageFrameToken({ org: ORG, ws: WS, sp: 'docs', ns: 'docs', id: page, r: 'latest', k });
      return (await fetch(`${base}/p/${token}/a.png`, { headers: { 'sec-fetch-dest': 'image' } })).status;
    };
    const all = async () => Object.fromEntries(await Promise.all(['by-bob', 'by-alice'].flatMap(p => (['pub', 'mem'] as const).map(async k => [`${p} ${k}`, await shown(p, k)]))));
    expect(await all()).toEqual({ 'by-bob pub': 404, 'by-bob mem': 404, 'by-alice pub': 200, 'by-alice mem': 200 });
    await openTo(null);
    expect(await all()).toEqual({ 'by-bob pub': 200, 'by-bob mem': 200, 'by-alice pub': 200, 'by-alice mem': 200 });
    // The members of the page's organism are signed in, and they are whom an app opened to that organism opens for.
    for (const access of ['signed-in', `organism:${ORG}`]) {
      await openTo(access);
      expect(await all(), access).toEqual({ 'by-bob pub': 404, 'by-bob mem': 200, 'by-alice pub': 200, 'by-alice mem': 200 });
    }
    await openTo('organism:org-99999999-9999-4999-8999-999999999999');
    expect(await all()).toEqual({ 'by-bob pub': 404, 'by-bob mem': 404, 'by-alice pub': 200, 'by-alice mem': 200 });
  });
});

describe.each(names)('the provenance record of an app picture, %s', which => {
  it('is not public while only the owner opens the app, and is again when the app opens', async () => {
    setThisNodeId(NODE);
    const s = storageOf(which);
    const x = randomUUID().slice(0, 8);
    const name = `alice${x}`;
    await s.createOwner({ name, displayName: name, publicKey: 'pk', roles: ['owner'], createdAt: AT } as never);
    await s.createGHII({ ghii: ghii(name), username: name, nodeId: NODE, ownerName: name, displayName: name, verificationLevel: 0, totpEnabled: false, createdAt: AT, updatedAt: AT } as never);
    await s.createApp(appRow(name, APP, 1, null));
    await s.createApp(appRow(name, APP, 2, 'owner'));
    // `open.html` was its owner's alone in an older version; the newest one decides.
    await s.createApp(appRow(name, 'open.html', 1, 'owner'));
    await s.createApp(appRow(name, 'open.html', 2, null));
    const linked = async (key: string): Promise<string> => {
      const id = `p-${randomUUID()}`;
      await s.createAiProvenance({
        id, ownerGhii: ghii(name), principal: ghii(name), contentHash: null, generatedAt: AT, createdAt: AT,
        record: { spec: 'aimeat.provenance/v1', level: 'ai-generated', humanInvolvement: 'none', generatedAt: AT },
      } as never);
      await s.createStorageFile(picture(ghii(name), key, { aiProvenanceId: id }));
      return id;
    };
    const icon = await linked(`apps/icons/${APP}`);
    const shot = await linked(`apps/screenshots/${APP}`);
    const open = [await linked('apps/icons/open.html'), await linked(`apps/screenshots/${NO_APP}`), await linked(`pics/${APP}`)];
    const publicNow = async () => (await s.publiclyLinkedProvenanceIds([icon, shot, ...open])).sort();
    const just = (...ids: string[]) => [...ids, ...open].sort();
    expect(await publicNow()).toEqual(just());
    await s.setAppAccess(ghii(name), APP, null);
    expect(await publicNow()).toEqual(just(icon, shot));
    // An app that opens for fewer people: its icon is public, its screenshot when the owner shows it to everybody.
    await s.setAppAccess(ghii(name), APP, 'signed-in');
    expect(await publicNow()).toEqual(just(icon));
    await s.updateAppMeta(ghii(name), APP, { screenshotPublic: true });
    expect(await publicNow()).toEqual(just(icon, shot));
    // What the operator hid, and an app only its owner opens, show neither, whatever that choice says.
    await s.setAppOperatorHidden(ghii(name), APP, true, { by: 'root', at: AT, reason: 'x' });
    expect(await publicNow()).toEqual(just());
    await s.setAppOperatorHidden(ghii(name), APP, false);
    await s.setAppAccess(ghii(name), APP, 'owner');
    expect(await publicNow()).toEqual(just());
  });
});
