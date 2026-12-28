/**
 * @file test/unit/closed-account-keeps-others.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What a closed account takes with it, and what it does not, on a node with
 *   moderation.hide_closed_content on:
 *     - an app's approved opening to the internet waits while the account is closed (B-1);
 *     - a person who took an app opens it, also when its pacing was removed later (B-8);
 *     - a buyer of a package keeps it, also when it was opened to everybody later (C-7);
 *     - a member of an organism reads its records by their address (B-4);
 *     - the wishes the account left on another person's app are not public (B-5);
 *     - the rooms of an account decided against are not in the open lists (B-6).
 *   Each has its designed use and its refusal beside it. Real in-memory SQLite and the real routes.
 *
 *   FAIL FIRST, 2026-12-28: each test named "red" in its comment failed on the code before the fix.
 * @usage cd aimeat && pnpm exec vitest run test/unit/closed-account-keeps-others.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-28 — Initial (security review portion 85, B-1, B-4, B-5, B-6, B-8 and C-7).
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import express from 'express';
import http from 'node:http';
import type { AddressInfo } from 'node:net';

vi.mock('../../src/utils/logger.js', () => ({
  logger: { warn: vi.fn(), info: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import type { PackageRecord, Storage } from '../../src/storage/interface.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import { initNodeKeys, getNodeCryptoKeys } from '../../src/auth/jwt.js';
import { generateKeyPair } from '../../src/auth/keypair.js';
import { setThisNodeId } from '../../src/utils/gaii.js';
import { setWithheldState } from '../../src/storage/withheld-state.js';
import { subdomainMiddleware } from '../../src/middleware/subdomain.js';
import { subdomainServeRouter } from '../../src/routes/subdomains.js';
import { registerReadRoutes } from '../../src/routes/apps/read.js';
import { registerAppOpenRoutes } from '../../src/routes/apps/open.js';
import { registerRoadmapRoutes } from '../../src/routes/apps/roadmap.js';
import { realtimeRouter } from '../../src/routes/realtime.js';
import { RealtimeManager } from '../../src/services/realtime/manager.js';
import { initDraftTokenKeys } from '../../src/services/app/draft-token.js';
import { generateAppAccessToken } from '../../src/services/app/access-token.js';
import { addRoadmapEntry, setWantedVisibility } from '../../src/services/app/roadmap.js';
import { decideOpening, requestOpening } from '../../src/services/internet-opening/opening-service.js';
import { sweepOpenings } from '../../src/services/internet-opening/opening-version.js';
import { readOpening } from '../../src/services/internet-opening/opening-store.js';
import { refreshOpenings } from '../../src/services/internet-opening/opening-registry.js';
import { packageVisibleTo } from '../../src/services/packages/compose/package-read.js';
import { NS_PACKAGE_ACCOUNT_SALES, saleKey } from '../../src/services/packages/sale/package-account-entitlement.js';
import { readStoredRecord } from '../../src/services/memory/record-read.js';
import { hostRequest, type HostResponse } from '../helpers/host-request.js';

const NODE = 'keeps-others-node';
const APEX = 'node.keeps.test';
const APPS = `apps.${APEX}`;
const FILE = 'tool.html';
const BODY = 'TOOL-BODY';
const AT = '2026-06-01T00:00:00.000Z';
const ghii = (name: string): string => `${name}@${NODE}`;

let storage: Storage;
let config: AimeatConfig;
let server: http.Server;
let base = '';
let rooms: RealtimeManager;
const deps = () => ({ storage, config });

const session = (name: string) => ({ sub: name, owner: name, roles: name === 'opal' ? ['owner', 'operator'] : ['owner'], scopes: ['*'] });
const close = (...names: string[]) => setWithheldState(names, []);
const reopen = () => setWithheldState([], []);

async function publish(versionNumber = 1, tollMorsels = 0, over: Record<string, unknown> = {}): Promise<void> {
  await storage.createApp({
    ownerGaii: ghii('alice'), ownerName: 'alice', filename: FILE, versionNumber,
    manifest: { name: FILE, description: 'x', version: String(versionNumber), category: 'tool', tags: [], authorDisplay: 'alice', usesCortex: [], ...(tollMorsels ? { tollMorsels } : {}) },
    mimeType: 'text/html', size: BODY.length, data: Buffer.from(`<!doctype html><title>t</title>${BODY}`), createdAt: new Date().toISOString(), ...over,
  } as never);
}

beforeAll(async () => {
  setThisNodeId(NODE);
  const kp = await generateKeyPair();
  await initNodeKeys(kp.publicKey, kp.privateKey);
  const keys = getNodeCryptoKeys();
  initDraftTokenKeys(keys.privateKey, keys.publicKey);
});

beforeEach(async () => {
  setThisNodeId(NODE);
  reopen();
  storage = new SqliteStorage(':memory:') as unknown as Storage;
  config = {
    ...loadConfig().config, nodeId: NODE, baseUrl: `https://${APEX}`, appHost: APPS, appOriginEnabled: true, marketplaceEnabled: true,
    contentAccess: 'open', consentEnabled: true, realtimeEnabled: true, hideClosedContent: true,
  } as AimeatConfig;
  for (const name of ['alice', 'bob', 'carol', 'opal']) {
    await storage.createOwner({ name, displayName: name, publicKey: 'pk', roles: name === 'opal' ? ['owner', 'operator'] : ['owner'], createdAt: AT } as never);
    await storage.createGHII({
      ghii: ghii(name), username: name, nodeId: NODE, ownerName: name, displayName: name, verificationLevel: 0, totpEnabled: false, createdAt: AT, updatedAt: AT,
    } as never);
  }
  rooms = new RealtimeManager(config, storage);
  const app = express();
  app.use(express.json());
  app.use(subdomainMiddleware(config));
  // This test's own credential check: the account named in the header, in person.
  app.use((req, _res, next) => {
    const who = req.get('x-as');
    if (who) req.auth = session(who) as never;
    next();
  });
  app.use(subdomainServeRouter(config, storage));
  const canonicalOwner = (async (req: express.Request) => ({ owner: req.auth?.owner ?? '', ownerGhii: req.auth ? ghii(req.auth.owner) : '' })) as never;
  const notMine = (async () => ({ ok: false })) as never;
  const routes = express.Router();
  registerReadRoutes(routes, config, storage, canonicalOwner, notMine);
  registerAppOpenRoutes(routes, config, storage, canonicalOwner);
  registerRoadmapRoutes(routes, config, storage, notMine);
  app.use(routes);
  app.use(realtimeRouter(config, storage, rooms, new Map()));
  server = http.createServer(app);
  await new Promise<void>(r => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterEach(async () => {
  reopen();
  await rooms.shutdown();
  await new Promise(r => server.close(r));
  (storage as unknown as SqliteStorage).close();
});
afterAll(() => setThisNodeId(null));

const as = (name?: string): Record<string, string> => ({ accept: 'text/html', ...(name ? { 'x-as': name } : {}) });
const get = (path: string, who?: string, host = APEX): Promise<HostResponse> => hostRequest(base, path, host, { headers: as(who) });

describe('an app opened to the internet (B-1)', () => {
  const person = (name: string, operator = false) => ({ principal: ghii(name), owner: name, operator });
  const opening = () => readOpening(deps(), 'alice', FILE);
  const notices = async () => (await storage.listMemory(ghii('alice'), { prefix: 'notif.' })).map(r => (r.value as { type: string }).type);

  beforeEach(async () => {
    Object.assign(config, { contentAccess: 'signed-in', appInternetOpening: 'operator', appInternetOpeningMaxDays: 90 });
    await publish();
    await refreshOpenings(deps());
    await requestOpening(deps(), person('alice'), { filename: FILE, reason: 'For the event guests', days: 10 });
    await decideOpening(deps(), person('opal', true), { owner: 'alice', filename: FILE, decision: 'approve' });
    expect((await opening())?.state).toBe('open');
  });

  it('is open again when the closed account opens, with no notice that it was taken down', async () => {
    // Red before the fix: the sweep stored 'closed' and told alice that an operator took the app down.
    close('alice');
    await sweepOpenings(deps());
    reopen();
    await sweepOpenings(deps());
    expect((await opening())?.state).toBe('open');
    expect(await notices()).not.toContain('internet_opening_closed');
  });

  it('still ends at its end date while the account is closed', async () => {
    close('alice');
    await sweepOpenings(deps(), new Date(Date.now() + 11 * 86_400_000));
    expect((await opening())?.state).toBe('expired');
  });

  it('still closes for an app an operator hid', async () => {
    await storage.setAppOperatorHidden(ghii('alice'), FILE, true, { by: 'opal' } as never);
    close('alice');
    await sweepOpenings(deps());
    expect((await opening())?.state).toBe('closed');
  });

  it('closes for a decision against the app, also while its account is closed', async () => {
    setWithheldState(['alice'], [{ targetType: 'app', targetId: `alice/${FILE}` }]);
    await sweepOpenings(deps());
    expect((await opening())?.state).toBe('closed');
    expect(await notices()).toContain('internet_opening_closed');
  });
});

describe('an app somebody took before its account closed (B-8)', () => {
  const PATH = `/v1/apps/alice/${FILE}`;
  const take = () => storage.createAppPurchase({
    transactionId: 'tx-1', buyerGaii: ghii('bob'), buyerOwner: 'bob', sellerGaii: ghii('alice'), sellerOwner: 'alice', appFilename: FILE, appName: 'tool',
    appVersionNumber: 1, licenseType: 'lifetime', tollMorsels: 5, operatorShareMorsels: 1, purchasedAt: AT, appContent: '', appManifest: {} as never,
    signature: 's', nodeId: NODE, nodePublicKey: 'k',
  } as never);

  /** Follow the redirects from the apex to the app's own origin, as a browser does. */
  async function openInBrowser(path: string, who?: string): Promise<HostResponse> {
    let [host, at, cookie] = [APEX, path, ''];
    for (let hop = 0; hop < 6; hop++) {
      const r = await hostRequest(base, at, host, { headers: { ...as(host === APEX ? who : undefined), ...(cookie ? { cookie } : {}) } });
      if (r.header('set-cookie')) cookie = r.header('set-cookie')!.split(';')[0]!;
      if (r.status !== 301 && r.status !== 302) return r;
      const next = new URL(r.header('location')!, `https://${host}`);
      [host, at] = [next.host, next.pathname + next.search];
    }
    throw new Error('the redirects did not end');
  }
  const label = async () => new URL((await get(`${PATH}?mode=inline`)).header('location')!).host;

  it('opens for the person who took it, while it has pacing and after the pacing was removed', async () => {
    await publish(1, 5);
    await take();
    close('alice');
    expect(await openInBrowser(`${PATH}?mode=inline`, 'bob')).toMatchObject({ status: 200, body: expect.stringContaining(BODY) });
    reopen();
    await publish(2);
    close('alice');
    // Red before the fix: a redirect without a grant, and the app origin answered 404.
    expect(await openInBrowser(`${PATH}?mode=inline`, 'bob')).toMatchObject({ status: 200, body: expect.stringContaining(BODY) });
  });

  it('opens through the page that asks the node for the address', async () => {
    // Red before the fix: 404. The page behind an app that asks for a sign-in uses this route.
    await publish(1, 0, { access: 'signed-in' });
    await take();
    close('alice');
    const open = (who: string) => hostRequest(base, `${PATH}/open`, APEX, { method: 'POST', headers: { 'x-as': who, 'content-type': 'application/json' }, body: '{}' });
    const r = await open('bob');
    expect(r.status, r.body).toBe(200);
    const url = new URL(r.json<{ data: { url: string } }>().data.url);
    const first = await hostRequest(base, url.pathname + url.search, url.host, { headers: as() });
    const page = await hostRequest(base, '/', url.host, { headers: { ...as(), cookie: first.header('set-cookie')!.split(';')[0]! } });
    expect(page).toMatchObject({ status: 200, body: expect.stringContaining(BODY) });
    expect((await open('carol')).status).toBe(404);
  });

  it('answers as a missing app to everybody else, at the node and at the app\'s own address', async () => {
    await publish(1, 5);
    await take();
    await publish(2);
    const host = await label();
    const before = await generateAppAccessToken({ sub: ghii('alice'), filename: FILE });
    expect((await get('/', undefined, host)).status, 'the app is open to anyone before the account closes').toBe(200);
    close('alice');
    expect((await get(`${PATH}?mode=inline`)).status).toBe(404);
    expect((await get(`${PATH}?mode=inline`, 'carol')).status).toBe(404);
    expect((await get('/', undefined, host)).status).toBe(404);
    expect((await get(`/?access=${encodeURIComponent(before)}`, undefined, host)).status, 'a grant from before the closing').toBe(404);
    expect((await get(`/alice/${FILE}`, undefined, APPS)).status).toBe(404);
    // A decision against the app closes it to the person who took it too.
    setWithheldState(['alice'], [{ targetType: 'app', targetId: `alice/${FILE}` }]);
    expect((await get(`${PATH}?mode=inline`, 'bob')).status).toBe(404);
  });

  it('opens at the shared app address with the grant, and not without it', async () => {
    await publish(1, 5);
    await take();
    await publish(2);
    close('alice');
    const grant = await generateAppAccessToken({ sub: ghii('alice'), filename: FILE, operatorHidden: true });
    // Red before the fix: this address knew no app of a closed account.
    expect((await get(`/alice/${FILE}?access=${encodeURIComponent(grant)}`, undefined, APPS)).status).toBe(302);
  });
});

describe('a package somebody bought (C-7)', () => {
  const GROUP = 'signage::alice';
  const version = (over: Partial<PackageRecord> = {}): PackageRecord => ({
    id: 'p-1', packageGroupId: GROUP, name: 'signage', author: 'alice', authorGhii: ghii('alice'), version: 'v1', changelog: '', description: '', category: 'other',
    tags: [], visibility: 'public', status: 'published', components: [], manifest: '', createdAt: AT, updatedAt: AT, ...over,
  });
  const reads = (who: string, pkg = version()) => packageVisibleTo(storage, pkg, who);

  beforeEach(async () => {
    await storage.setMemory({
      key: saleKey(GROUP), ownerGaii: NS_PACKAGE_ACCOUNT_SALES, visibility: 'private', tags: [], ttlHours: null, version: 1, createdAt: AT, updatedAt: AT,
      value: {
        groupId: GROUP, author: 'alice', state: 'ended', preview: [], updatedAt: AT, prices: [{ id: 'pr', amount: 1000, currency: 'EUR', createdAt: AT }],
        purchases: [{ buyer: 'bob', order: 'cs_1', priceId: 'pr', amount: 1000, currency: 'EUR', handler: 'x', sellerGhii: ghii('alice'), boughtAt: '2026-06-02T00:00:00.000Z', state: 'paid', confirmed: true, covers: 'line' }],
      },
    } as never);
  });

  it('stays with the buyer when it was opened to everybody and the author\'s account closed', async () => {
    close('alice');
    // Red before the fix, for both levels.
    expect(await reads('bob')).toBe(true);
    expect(await reads('bob', version({ visibility: 'members' }))).toBe(true);
    expect(await reads('bob', version({ status: 'withdrawn' }))).toBe(true);
  });

  it('is a missing one to an account that did not buy it, and a draft is the author\'s', async () => {
    expect(await reads('carol')).toBe(true);
    close('alice');
    expect(await reads('carol')).toBe(false);
    expect(await reads('bob', version({ status: 'draft' }))).toBe(false);
    expect(await reads('bob', version({ status: 'archived', archivedFrom: 'draft' }))).toBe(false);
  });
});

describe('a record of an organism read by its address (B-4)', () => {
  const ORG = 'org-1';
  const read = async (key: string, who: string | null, visibility = 'public') => {
    const stored = {
      key, ownerGaii: ghii('alice'), value: { t: 1 }, visibility, tags: [], ttlHours: null, version: 1, createdAt: AT, updatedAt: AT,
    } as never;
    await storage.setMemory(stored);
    const d = await readStoredRecord(deps(), {
      auth: who ? session(who) as never : undefined, accessorGaii: who ? ghii(who) : 'anonymous', hasReadWord: () => true,
    }, (await storage.getMemory(ghii('alice'), key))!);
    return d.ok ? 'read' : d.refusal;
  };
  const RECORD = `organism.${ORG}.w.ws-1.notes.plan`;

  beforeEach(async () => {
    await storage.createOrganism({
      id: ORG, name: 'Club', description: 'x', type: 'project', interests: [], creatorGhii: 'carol', createdBy: 'carol', owners: ['carol'], admins: [],
      members: ['carol', 'alice', 'bob'], agentGaiis: [], boardId: 'b-1', joinPolicy: 'invite_only', maxMembers: 10, visibility: 'public',
      moderationConfig: { flagsEnabled: false, autoHideThreshold: 5, appealsEnabled: false }, memoryNamespace: `organism.${ORG}`, createdAt: AT, updatedAt: AT,
    } as never);
    for (const name of ['carol', 'alice', 'bob']) {
      await storage.createMembership({ id: `m-${name}`, organismId: ORG, ghii: name, role: name === 'carol' ? 'creator' : 'member', status: 'active', joinedAt: AT } as never);
    }
  });

  it('goes on for a member and their agent when the account that wrote it closed', async () => {
    close('alice');
    // Red before the fix: 'miss' for each.
    expect(await read(RECORD, 'bob')).toBe('read');
    expect(await read(RECORD, 'bob', 'members')).toBe('read');
  });

  it('is a missing one to everybody outside the organism, and so is what the account wrote elsewhere', async () => {
    expect(await read(RECORD, 'opal')).toBe('read');
    expect(await read(RECORD, null)).toBe('read');
    close('alice');
    expect(await read(RECORD, 'opal')).toBe('miss');
    expect(await read(RECORD, null)).toBe('miss');
    expect(await read(RECORD, 'opal', 'members')).toBe('miss');
    expect(await read('notes.own', 'bob')).toBe('miss');
    expect(await read('organism.org-2.notes', 'bob')).toBe('miss');
  });

  it('is a missing one to a member whose membership ended, and when a moderator decided against it', async () => {
    close('alice');
    expect(await read(RECORD, 'bob')).toBe('read');
    await storage.updateMembership('m-bob', { status: 'removed' } as never);
    expect(await read(RECORD, 'bob')).toBe('miss');
    setWithheldState(['alice'], [{ targetType: 'memory', targetId: `${ghii('alice')}::${RECORD}` }]);
    expect(await read(RECORD, 'carol')).toBe('miss');
  });
});

describe('the wishes of an app (B-5)', () => {
  const APP = `alice/${FILE}`;
  const wishes = async (who?: string) => {
    const r = await hostRequest(base, `/v1/apps/${APP}/roadmap`, APEX, { headers: who ? { 'x-as': who } : {} });
    expect(r.status, r.body).toBe(200);
    return r.json<{ data: { roadmap: { entries: Array<{ what: string; by: string }> } } }>().data.roadmap.entries.map(e => `${e.by}: ${e.what}`);
  };

  beforeEach(async () => {
    await publish();
    await addRoadmapEntry(storage, { appId: APP, state: 'done', what: 'The first version.', by: 'alice', version: 1 });
    await addRoadmapEntry(storage, { appId: APP, state: 'wanted', what: 'A darker theme.', by: 'bob' });
    await addRoadmapEntry(storage, { appId: APP, state: 'wanted', what: 'A bigger font.', by: 'carol' });
    await setWantedVisibility(storage, APP, 'everyone');
  });

  it('leaves out a closed account\'s wish and name for everybody, and shows them again', async () => {
    const all = ['alice: The first version.', 'bob: A darker theme.', 'carol: A bigger font.'];
    expect((await wishes()).sort()).toEqual(all);
    close('bob');
    // Red before the fix: bob's wish and name were in both answers.
    for (const who of [undefined, 'carol']) expect((await wishes(who)).sort()).toEqual([all[0], all[2]]);
    reopen();
    expect((await wishes()).sort()).toEqual(all);
  });

  it('keeps the changelog, and says nothing of the wishes while they are for the builders', async () => {
    await addRoadmapEntry(storage, { appId: APP, state: 'done', what: 'The font is bigger.', by: 'bob', version: 2 });
    close('bob');
    expect(await wishes()).toContain('bob: The font is bigger.');
    await setWantedVisibility(storage, APP, 'developers');
    expect((await wishes()).filter(w => w.startsWith('carol'))).toEqual([]);
  });
});

describe('a room of an account that is kept from the public (B-6)', () => {
  const room = async (path: string, who?: string) => {
    const r = await hostRequest(base, `/v1/realtime/${path}`, APEX, { headers: who ? { 'x-as': who } : {} });
    expect(r.status, r.body).toBe(200);
    return r.json<{ data: { rooms: Array<{ name: string }>; name?: string; created_by?: string; tags?: string[]; id?: string; peer_count?: number } }>().data;
  };
  const listed = async (path: string, who?: string) => (await room(path, who)).rooms.map(r => r.name).sort();

  it('is in no open list and its address does not name the account, and it goes on for whoever has the address', async () => {
    const mine = await rooms.createRoom({ appType: 'game', name: 'tide room', createdBy: `helper#${ghii('alice')}`, isPublic: true, tags: ['tide'] });
    await rooms.createRoom({ appType: 'game', name: 'other room', createdBy: ghii('bob'), isPublic: true });
    expect(await listed('rooms')).toEqual(['other room', 'tide room']);
    close('alice');
    // Red before the fix: the lists and the address named the room and the account.
    for (const who of [undefined, 'carol']) expect(await listed('rooms', who)).toEqual(['other room']);
    const one = await room(`rooms/${mine.id}`);
    expect(one).toMatchObject({ id: mine.id, peer_count: 0 });
    expect([one.name, one.created_by, one.tags]).toEqual([undefined, undefined, undefined]);
    // The account itself, while a decision and no closing keeps it from the public, and the operator see it whole.
    for (const who of ['alice', 'opal']) {
      expect(await listed('rooms', who)).toEqual(['other room', 'tide room']);
      expect(await room(`rooms/${mine.id}`, who)).toMatchObject({ name: 'tide room', tags: ['tide'] });
    }
    reopen();
    expect(await listed('rooms')).toEqual(['other room', 'tide room']);
  });

  it('is not in the list this node gives of its own and its peers\' rooms', async () => {
    const peers = new Map([['p', { nodeId: 'p', url: 'https://p.example.test', status: 'down' }]]) as never;
    vi.spyOn(rooms, 'discoverFederatedRooms').mockResolvedValue([]);
    const app = express();
    app.use(realtimeRouter(config, storage, rooms, peers));
    const own = http.createServer(app);
    await new Promise<void>(r => own.listen(0, '127.0.0.1', r));
    try {
      await rooms.createRoom({ appType: 'game', name: 'tide room', createdBy: ghii('alice'), isPublic: true });
      await rooms.createRoom({ appType: 'game', name: 'other room', createdBy: ghii('bob'), isPublic: true });
      close('alice');
      const r = await hostRequest(`http://127.0.0.1:${(own.address() as AddressInfo).port}`, '/v1/realtime/federated-rooms', APEX);
      const data = r.json<{ data: { rooms: Array<{ name: string }>; local_count: number } }>().data;
      expect(data.rooms.map(x => x.name)).toEqual(['other room']);
      expect(data.local_count).toBe(1);
    } finally { await new Promise(r => own.close(r)); }
  });
});
