/**
 * @file test/unit/closed-account-organism-app.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description An app opened to one organism whose author's account is closed, on a node with
 *   moderation.hide_closed_content on. The organism's active members keep it (Jouni, 2026-12-28): they open
 *   it, find it on the organism's wall and in the team's tools, sign in to it, and read and hear its own
 *   space. Everybody else is answered as for an app that does not exist, or asked to sign in. A decision
 *   against the app and an operator's hide close it to the members too. Real in-memory SQLite with the real
 *   routes, and the two storage reads on both providers.
 *
 *   FAIL FIRST, 2026-12-28: each test named "red" in its comment failed on the code before the fix.
 * @usage pnpm exec vitest run test/unit/closed-account-organism-app.test.ts
 *   PostgreSQL too: node --env-file=.env.test.postgres-kysely node_modules/vitest/vitest.mjs run test/unit/closed-account-organism-app.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-28 — Initial (security review portion 85, C-4).
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import express from 'express';
import http from 'node:http';
import { randomUUID } from 'node:crypto';
import type { AddressInfo } from 'node:net';

vi.mock('../../src/utils/logger.js', () => ({
  logger: { warn: vi.fn(), info: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

import { requirePostgresWhenAsked } from './postgres-arm.js';
import { twoProviders } from './erasure-test-kit.js';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import type { Storage } from '../../src/storage/interface.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import { initNodeKeys, getNodeCryptoKeys } from '../../src/auth/jwt.js';
import { generateKeyPair } from '../../src/auth/keypair.js';
import { setThisNodeId } from '../../src/utils/gaii.js';
import { setWithheldState } from '../../src/storage/withheld-state.js';
import { subdomainMiddleware } from '../../src/middleware/subdomain.js';
import { subdomainServeRouter } from '../../src/routes/subdomains.js';
import { registerReadRoutes } from '../../src/routes/apps/read.js';
import { registerAppOpenRoutes } from '../../src/routes/apps/open.js';
import { initDraftTokenKeys } from '../../src/services/app/draft-token.js';
import { organismWall } from '../../src/services/app/organism-wall.js';
import { closedToGrantee } from '../../src/services/app/grant-standing.js';
import { getAppConfig } from '../../src/services/app/config.js';
import { accountMayOpenApp } from '../../src/services/ai/policy-store.js';
import { accountAppReader } from '../../src/services/app-access/read-gate.js';
import { mayViewApp } from '../../src/services/app-access/visibility.js';
import { appRecordForAuthorize, resolveFrameAppTarget } from '../../src/services/app-address/origin-target.js';
import { callerFromAuth, type CallerContext } from '../../src/services/caller-context.js';
import { addOrganismMember } from '../../src/services/invitations.js';
import { teamSetupForCaller } from '../../src/services/team/for-caller.js';
import { readTeamRecord } from '../../src/services/team-record/record.js';
import { readTeamTools, useTool } from '../../src/services/team/tools.js';
import { readSpaceKey, writeSpaceKey } from '../../src/services/app-space/memory.js';
import { principalWritesSpace } from '../../src/services/app-space/access.js';
import { appSpaceHearing } from '../../src/services/app-space/live.js';
import { offChangeEvent, onChangeEvent, type ChangeEvent } from '../../src/services/event-bus.js';
import { appDataMapKey, DATA_MAP_SPEC } from '../../src/services/data-map-record/data-map-types.js';
import { hostRequest, type HostResponse } from '../helpers/host-request.js';

requirePostgresWhenAsked('closed-account-organism-app');

const NODE = 'team-app-node';
const APEX = 'node.team.test';
const APPS = `apps.${APEX}`;
const FILE = 'tool.html';
const BODY = 'TEAM-TOOL-BODY';
const PATH = `/v1/apps/alice/${FILE}`;
const AT = '2026-06-01T00:00:00.000Z';
const ghii = (name: string): string => `${name}@${NODE}`;
const session = (name: string) => ({ sub: name, owner: name, roles: name === 'opal' ? ['owner', 'operator'] : ['owner'], scopes: ['*'] });
const close = (): void => setWithheldState(['alice'], []);
/** The account and the app are both decided against. */
const decide = (): void => setWithheldState(['alice'], [{ targetType: 'app', targetId: `alice/${FILE}` }]);

let storage: Storage;
let config: AimeatConfig;
let server: http.Server;
let base = '';
let org = '';
const deps = () => ({ storage, config });
const as = (name: string): CallerContext => callerFromAuth(session(name), NODE, storage);
const nobody = (): CallerContext => callerFromAuth({ sub: `anonymous@${NODE}`, owner: 'anonymous', roles: ['agent'], scopes: [], anonymous: true }, NODE, storage);

async function publish(s: Storage, filename: string, over: Record<string, unknown> = {}, owner = 'alice'): Promise<void> {
  await s.createApp({
    ownerGaii: ghii(owner), ownerName: owner, filename, versionNumber: 1,
    manifest: { name: `The ${filename}`, description: 'x', version: '1', category: 'tool', tags: [], authorDisplay: owner, usesCortex: [] },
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
afterAll(() => setThisNodeId(null));

// carol leads the team, alice (who made the app) and bob are in it, dave is not, opal is the operator.
beforeEach(async () => {
  setThisNodeId(NODE);
  setWithheldState([], []);
  storage = new SqliteStorage(':memory:') as unknown as Storage;
  config = {
    ...loadConfig().config, nodeId: NODE, baseUrl: `https://${APEX}`, appHost: APPS, appOriginEnabled: true, marketplaceEnabled: true,
    contentAccess: 'open', hideClosedContent: true,
  } as AimeatConfig;
  for (const name of ['alice', 'bob', 'carol', 'dave', 'opal']) {
    await storage.createOwner({ name, displayName: name, publicKey: 'pk', roles: session(name).roles, createdAt: AT } as never);
    await storage.createGHII({
      ghii: ghii(name), username: name, nodeId: NODE, ownerName: name, displayName: name, verificationLevel: 0, totpEnabled: false, createdAt: AT, updatedAt: AT,
    } as never);
  }
  const made = await teamSetupForCaller(deps(), as('carol'), { dry_run: false, teams: [{ name: 'Harbour', language: 'en' }] });
  if (!made.ok) throw new Error(made.message);
  org = made.teams[0]!.organism_id!;
  for (const name of ['alice', 'bob']) {
    await addOrganismMember(storage, config, { organism: (await storage.getOrganism(org))!, inviterGhii: 'carol', inviteeRaw: name, role: 'member', workspaces: [] });
  }
  expect((await readTeamRecord(storage, org)) !== null).toBe(true);
  await publish(storage, FILE, { access: `organism:${org}` });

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
  const routes = express.Router();
  registerReadRoutes(routes, config, storage, canonicalOwner, (async () => ({ ok: false })) as never);
  registerAppOpenRoutes(routes, config, storage, canonicalOwner);
  app.use(routes);
  server = http.createServer(app);
  await new Promise<void>(r => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterEach(async () => {
  setWithheldState([], []);
  await new Promise(r => server.close(r));
  (storage as unknown as SqliteStorage).close();
});

const get = (path: string, who?: string, host = APEX, extra: Record<string, string> = {}): Promise<HostResponse> =>
  hostRequest(base, path, host, { headers: { accept: 'text/html', ...(who ? { 'x-as': who } : {}), ...extra } });
const open = (who: string): Promise<HostResponse> =>
  hostRequest(base, `${PATH}/open`, APEX, { method: 'POST', headers: { 'x-as': who, 'content-type': 'application/json' }, body: '{}' });

describe('opening the app', () => {
  it('goes on for a member, through the page that asks the node for the address and at the node itself', async () => {
    close();
    // Red before the fix: 404 for both.
    const r = await open('bob');
    expect(r.status, r.body).toBe(200);
    const url = new URL(r.json<{ data: { url: string } }>().data.url);
    const first = await get(url.pathname + url.search, undefined, url.host);
    const page = await get('/', undefined, url.host, { cookie: first.header('set-cookie')!.split(';')[0]! });
    expect(page).toMatchObject({ status: 200, body: expect.stringContaining(BODY) });
    expect((await get(`${PATH}?mode=inline`, 'bob')).status).toBe(302);
  });

  it('asks a browser with no session to sign in at the app\'s own address, as before the account closed', async () => {
    const host = new URL((await open('bob')).json<{ data: { url: string } }>().data.url).host;
    const before = (await get('/', undefined, host)).header('location');
    expect(before).toContain('/v1/app-open?app=');
    close();
    // Red before the fix: 404, so the link a member kept led nowhere.
    expect((await get('/', undefined, host)).header('location')).toBe(before);
    expect((await get(`/alice/${FILE}`, undefined, APPS)).header('location')).toBe(before);
    expect((await get('/', undefined, host, { accept: 'application/json' })).status, 'a program').toBe(404);
  });

  it('is refused to everybody outside the organism, and to a member whose membership ended', async () => {
    close();
    expect((await open('dave')).status).toBe(404);
    expect((await get(`${PATH}?mode=inline`, 'dave')).status).toBe(404);
    expect((await get(PATH, undefined, APEX, { accept: 'application/json' })).status, 'nobody signed in').toBe(401);
    const m = (await storage.getMembership(org, 'bob'))!;
    await storage.updateMembership(m.id, { status: 'removed' } as never);
    expect((await open('bob')).status).toBe(404);
  });

  it('is refused to the members too when the app was decided against, and when an operator hid it', async () => {
    const host = new URL((await open('bob')).json<{ data: { url: string } }>().data.url).host;
    decide();
    expect((await open('bob')).status).toBe(404);
    expect((await get('/', undefined, host)).status).toBe(404);
    await storage.setAppOperatorHidden(ghii('alice'), FILE, true, { by: 'opal' } as never);
    close();
    expect((await open('bob')).status).toBe(404);
    expect((await get('/', undefined, host)).status).toBe(404);
  });

  it('answers an app that was not opened to an organism as a missing one, to a member too', async () => {
    await publish(storage, 'open.html');
    await publish(storage, 'mine.html', { access: 'signed-in' });
    close();
    for (const f of ['open.html', 'mine.html']) expect((await get(`/v1/apps/alice/${f}?mode=inline`, 'bob')).status).toBe(404);
  });
});

describe('where the members find the app', () => {
  const wall = async (who = 'bob'): Promise<string[]> => {
    const out = await organismWall(deps(), { sub: ghii(who), owner: who }, org, 'en');
    return out.ok ? out.wall.apps.map(a => a.filename) : [out.code];
  };
  const tools = async (who = 'bob') => {
    const v = await readTeamTools(deps(), as(who), org);
    return { used: v.tools.map(t => t.app), closed: v.not_open_to_you, candidates: v.candidates.map(c => c.app) };
  };

  it('is the organism\'s wall and the team\'s tools, as before the account closed', async () => {
    await publish(storage, 'second.html', { access: `organism:${org}` });
    await publish(storage, 'elsewhere.html', { access: 'organism:another' });
    await publish(storage, 'open.html');
    await useTool(deps(), as('bob'), org, { app: `alice/${FILE}` });
    close();
    // Red before the fix: an empty wall, and a tool counted as not open to the reader.
    expect((await wall()).sort()).toEqual(['second.html', FILE]);
    expect(await tools()).toEqual({ used: [`alice/${FILE}`], closed: 0, candidates: ['alice/second.html'] });
    expect(await useTool(deps(), as('carol'), org, { app: 'alice/second.html' })).toMatchObject({ teams: 1 });
    expect(await wall('dave'), 'a private organism is a missing one to dave').toEqual(['NOT_FOUND']);
  });

  it('is the wall for an app that belongs to the organism and is opened to its members', async () => {
    const row = (await storage.getAppIdentityByApp(ghii('alice'), FILE))!;
    const bound = vi.spyOn(storage, 'listAppsOfOrganism').mockResolvedValue([{ ...row, organismId: org } as never]);
    close();
    expect(await wall()).toEqual([FILE]);
    decide();
    expect(await wall()).toEqual([]);
    bound.mockRestore();
  });

  it('is neither when the app was decided against or an operator hid it', async () => {
    await useTool(deps(), as('bob'), org, { app: `alice/${FILE}` });
    decide();
    expect(await wall()).toEqual([]);
    expect(await tools()).toMatchObject({ used: [], closed: 1 });
    await storage.setAppOperatorHidden(ghii('alice'), FILE, true, { by: 'opal' } as never);
    close();
    expect(await wall()).toEqual([]);
    expect(await tools()).toMatchObject({ used: [], closed: 1 });
  });
});

describe('what the app itself needs', () => {
  const settings = async (who: string | null) => {
    const reader = who ? { ownerOrOperator: false, gate: accountAppReader(session(who), who) } : { ownerOrOperator: false };
    const r = await getAppConfig(storage, 'alice', FILE, reader, config);
    return r.ok ? 'ok' : r.status;
  };

  it('is a sign-in to it, for a member only', async () => {
    const redirect = `https://x.${APPS}/`;
    close();
    // Red before the fix: every one of them answered as for a missing app.
    expect(await closedToGrantee(storage, `alice/${FILE}`, 'bob')).toBe(false);
    expect(await resolveFrameAppTarget(config, storage, `alice/${FILE}`)).toMatchObject({ ok: true, ownerOnly: true });
    expect(await appRecordForAuthorize(config, storage, `alice/${FILE}`, redirect)).not.toBeNull();
    expect(await closedToGrantee(storage, `alice/${FILE}`, 'dave')).toBe(true);
    expect(await closedToGrantee(storage, `alice/${FILE}`, 'bob@another-node')).toBe(true);
    decide();
    expect(await closedToGrantee(storage, `alice/${FILE}`, 'bob')).toBe(true);
    expect((await resolveFrameAppTarget(config, storage, `alice/${FILE}`)).ok).toBe(false);
    expect(await appRecordForAuthorize(config, storage, `alice/${FILE}`, redirect)).toBeNull();
  });

  it('is its settings and its details, for a member only', async () => {
    const view = async (who: string) => mayViewApp(storage, config, { ownerName: who, member: true, auth: session(who) as never }, (await storage.getAppByOwnerName('alice', FILE))!, 'detail');
    close();
    // Red before the fix: 404 and no detail for the member; 404 for nobody, so the page did not ask again with the session.
    expect([await settings('bob'), await settings(null), await settings('dave')]).toEqual(['ok', 401, 404]);
    expect([await view('bob'), await view('dave')]).toEqual([true, false]);
    decide();
    expect([await settings('bob'), await settings(null)]).toEqual([404, 404]);
    expect(await view('bob')).toBe(false);
  });

  it('is not the AI use its author declared: that stays closed with the account', async () => {
    const app = () => storage.getAppByOwnerName('alice', FILE);
    expect(await accountMayOpenApp(storage, ghii('bob'), (await app())!)).toBe(true);
    close();
    expect(await accountMayOpenApp(storage, ghii('bob'), (await app())!)).toBe(false);
  });
});

describe('the app\'s own space', () => {
  let appId = '';
  const read = async (caller: CallerContext, key: string) => {
    const r = await readSpaceKey(deps(), { caller, appId, key });
    return r.ok ? r.value : r.status;
  };

  beforeEach(async () => {
    appId = (await storage.getAppIdentityByApp(ghii('alice'), FILE))!.appId;
    await storage.setMemory({
      ownerGaii: ghii('alice'), key: appDataMapKey('tool'), visibility: 'public', tags: [], ttlHours: null, version: 1, createdAt: AT, updatedAt: AT,
      value: {
        spec: DATA_MAP_SPEC, what: 'x', usedFor: 'x', form: 'static', arrangement: 'x', machinery: [], leaves: [], held: [], elsewhere: [], source: 'declared', at: AT,
        space: { parts: [{ kind: 'keys', prefix: 'open.', audience: 'public' }, { kind: 'keys', prefix: 'board.', audience: 'signed-in' }] },
      },
    } as never);
    for (const key of ['open.a', 'board.a', 'own.a']) expect((await writeSpaceKey(deps(), { caller: as('alice'), appId, key, value: 1 })).ok).toBe(true);
  });

  it('answers a member what it answered before, and nobody else', async () => {
    close();
    // Red before the fix: 404 for each of the member's reads.
    expect([await read(as('bob'), 'open.a'), await read(as('bob'), 'board.a'), await read(as('bob'), 'own.a')]).toEqual([1, 1, 403]);
    for (const key of ['open.a', 'board.a']) {
      expect(await read(as('dave'), key)).toBe(404);
      expect(await read(nobody(), key)).toBe(401);
    }
    decide();
    expect(await read(as('bob'), 'board.a')).toBe(404);
    expect(await read(nobody(), 'open.a')).toBe(404);
  });

  it('tells a member of a change, and nobody else', async () => {
    const heard = async (who: string | null, key: string): Promise<boolean> => {
      const seen: ChangeEvent[] = [];
      const h = (e: ChangeEvent): void => { seen.push(e); };
      onChangeEvent(h);
      try { await writeSpaceKey(deps(), { caller: as('alice'), appId, key, value: Math.random() }); } finally { offChangeEvent(h); }
      const evt = seen.find(e => e.appSpace)!.appSpace!;
      return appSpaceHearing(storage, who ? { kind: 'owner', principal: ghii(who) } : { kind: 'visitor', principal: '' })(evt as never);
    };
    close();
    // Red before the fix: false for the member.
    expect([await heard('bob', 'board.a'), await heard('bob', 'open.a'), await heard('bob', 'own.a')]).toEqual([true, true, false]);
    for (const who of ['dave', null]) expect([await heard(who, 'board.a'), await heard(who, 'open.a')]).toEqual([false, false]);
    decide();
    expect([await heard('bob', 'board.a'), await heard('bob', 'open.a')]).toEqual([false, false]);
  });

  it('is not written by a member who builds nothing in it', async () => {
    close();
    const app = (await storage.getAppIdentityByApp(ghii('alice'), FILE))!;
    expect(await principalWritesSpace(storage, app, ghii('bob'), 'live')).toBe(false);
    expect((await writeSpaceKey(deps(), { caller: as('bob'), appId, key: 'board.a', value: 2 })).ok).toBe(false);
  });
});

describe('the two storage reads', () => {
  const { names, storageOf } = twoProviders(['sqlite', ...(process.env.DATABASE_URL ? ['postgres-kysely'] : [])]);

  it.each(names)('name and list the kept apps of a closed account (%s)', async (name) => {
    const s = storageOf(name);
    const tail = randomUUID().slice(0, 8);
    const [author, other] = [`alice${tag(tail)}`, `erin${tag(tail)}`];
    const access = `organism:${tail}`;
    for (const [f, over] of [
      ['kept.html', { access }], ['decided.html', { access }], ['hidden.html', { access, operatorHidden: true, operatorHiddenBy: 'opal', operatorHiddenAt: AT }],
      ['elsewhere.html', { access: `organism:x${tail}` }], ['all.html', {}], ['own.html', { access: 'owner' }],
    ] as const) await publish(s, f, over, author);
    await publish(s, 'other.html', { access }, other);
    const closed = async () => Object.fromEntries((await s.findClosedApps(['kept.html', 'decided.html', 'hidden.html', 'all.html', 'own.html', 'gone.html'].map(filename => ({ ownerName: author, filename }))))
      .map(a => [a.filename, a.keptFor ?? (a.operatorHidden ? 'hidden' : 'owner')]));
    const listed = async (opts: Record<string, unknown> = {}) => (await s.listApps({ access, viewerGhii: ghii('bob'), limit: 50, ...opts })).apps.map(a => a.filename).sort();

    expect(await closed()).toEqual({ 'hidden.html': 'hidden', 'own.html': 'owner' });
    expect(await listed({ keptForMembers: true })).toEqual(['decided.html', 'kept.html', 'other.html']);
    setWithheldState([author], [{ targetType: 'app', targetId: `${author}/decided.html` }]);
    expect(await closed()).toEqual({
      'kept.html': access, 'decided.html': 'hidden', 'hidden.html': 'hidden', 'all.html': 'hidden', 'own.html': 'hidden', 'gone.html': 'hidden',
    });
    expect(await listed({ keptForMembers: true })).toEqual(['kept.html', 'other.html']);
    expect(await listed({ keptForMembers: true, viewerGhii: undefined })).toEqual(['kept.html', 'other.html']);
    expect(await listed(), 'a listing that does not name the members').toEqual(['other.html']);
    expect((await s.listApps({ access, keptForMembers: true, limit: 50 })).total).toBe(2);
  });
});

/** A part of a name that a rerun on the same database does not repeat. */
function tag(tail: string): string { return tail.replace(/-/g, ''); }
