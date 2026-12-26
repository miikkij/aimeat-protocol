/**
 * @file test/unit/dependency-map-names-and-bounds.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What the dependency map stores for one source, and which names its lists give to a
 *   reader (security review portion 63), through the real routers on the real SQLite store:
 *   - F-3d3e3d9f32: one source gives at most MAX_ADDRESSES_PER_KIND rows of a kind, and an app that
 *     cannot be read does not stop the scan of the ones after it.
 *   - CB1: `used_by` names an app opened to signed-in people or to one organism only to the readers
 *     the app list shows it to. The counts are over everyone, as before.
 *   - F-70907eeaff, F-8c9788387e: a private cortex is named only to its owner and to an operator.
 * @usage cd aimeat && pnpm exec vitest run test/unit/dependency-map-names-and-bounds.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-26 — Initial (security review portion 63).
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import express from 'express';
import http from 'node:http';
import { randomUUID } from 'node:crypto';
import type { AddressInfo } from 'node:net';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import type { Storage } from '../../src/storage/interface.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import { generateKeyPair } from '../../src/auth/keypair.js';
import { initNodeKeys, initRevocationStorage, issueJWT } from '../../src/auth/jwt.js';
import { initSessionAuth } from '../../src/auth/middleware.js';
import { initStats } from '../../src/services/stats.js';
import { setThisNodeId } from '../../src/utils/gaii.js';
import { requestIdMiddleware } from '../../src/middleware/request-id.js';
import {
  backfillDependencyMap, extractDependencies, refreshAppDependencies, refreshCortexDependencies, visibleAppRefs,
} from '../../src/services/dependency-map.js';
import { dependenciesRouter } from '../../src/routes/dependencies.js';
import { extensionsRouter } from '../../src/routes/extensions.js';
import { libraryPacksRouter } from '../../src/routes/library-packs.js';

const NODE_ID = 'aimeat-depmap-names';
const PEOPLE = ['alice', 'bob', 'carol', 'dave'] as const;
const ORG = randomUUID();
const ghii = (name: string) => `${name}@${NODE_ID}`;
const now = new Date().toISOString();
const PAGE = '<html><script src="/lib/chartjs@4.js"></script><script src="/v1/cortex/alice-lib/libs/x.js"></script><script>fetch("/v1/ext/weather/run")</script></html>';

let storage: Storage;
let config: AimeatConfig;
let server: http.Server;
let base = '';
const tokens: Record<string, string> = {};

async function publish(owner: string, filename: string, html: string): Promise<void> {
  const data = Buffer.from(html);
  await storage.createApp({
    ownerGaii: ghii(owner), ownerName: owner, filename, versionNumber: 1,
    manifest: { name: filename, description: 'd', version: '1.0.0', author: owner, category: 'tool', tags: [] } as never,
    mimeType: 'text/html', size: data.length, data, createdAt: now,
  });
}
async function cortex(name: string, installedBy: string, visibility: 'public' | 'private'): Promise<void> {
  await storage.createCortexExtension({
    name, namespace: installedBy, shortName: name, apiVersion: 'v1', version: '1.0.0', description: 'd', author: installedBy, tags: [],
    labels: {}, status: 'active', visibility, installedAt: now, installedBy, manifest: '', components: [],
    activationArtifacts: { schemaKeys: [], promptKeys: [], actionIds: [], boardIds: [], seedDataKeys: [], ontologyKeys: [], libFiles: [] },
  } as never);
  await refreshCortexDependencies(storage, name, '1.0.0', { 'x.js': "fetch('/v1/ext/weather/run')" });
}

async function get(path: string, who?: string): Promise<{ status: number; data: any }> {
  const res = await fetch(`${base}${path}`, { headers: who ? { Authorization: `Bearer ${tokens[who]}` } : {} });
  return { status: res.status, data: ((await res.json()) as { data?: unknown }).data };
}

beforeAll(async () => {
  setThisNodeId(NODE_ID);
  storage = new SqliteStorage(':memory:') as unknown as Storage;
  config = { ...loadConfig().config, nodeId: NODE_ID, baseUrl: 'https://node.test' };
  const nodeKeys = await generateKeyPair();
  await initNodeKeys(nodeKeys.publicKey, nodeKeys.privateKey);
  initSessionAuth(storage, config);
  initRevocationStorage(storage, NODE_ID);
  await initStats();
  for (const name of PEOPLE) {
    const roles = name === 'dave' ? ['owner', 'operator'] : ['owner'];
    await storage.createOwner({ name, displayName: name, publicKey: (await generateKeyPair()).publicKey, roles, createdAt: now } as never);
    await storage.createSession({ sessionId: `s-${name}`, gaii: name, owner: name, issuedAt: now, expiresAt: new Date(Date.now() + 3_600_000).toISOString() });
    tokens[name] = await issueJWT({ sub: name, owner: name, node: NODE_ID, roles } as never, 3600, `s-${name}`);
  }
  for (const name of ['alice', 'bob']) {
    await storage.createMembership({ id: randomUUID(), organismId: ORG, ghii: name, role: 'member', status: 'active', joinedAt: now });
  }
  await storage.createExtension({
    name: 'weather', version: '1.0.0', description: 'd', author: 'alice', status: 'active', requiredApis: [], actions: [], config: {},
    limits: { memoryMb: 16, timeoutMs: 1000, maxApiCalls: 5 }, federation: { advertise: false, capabilities: [] }, installedBy: 'alice', installedAt: now,
  } as never);
  await cortex('alice-lib', 'alice', 'private');
  await cortex('open-lib', 'alice', 'public');
  await cortex('lonely-lib', 'alice', 'private');
  for (const [filename, access] of [['open.html', null], ['team.html', `organism:${ORG}`], ['staff.html', 'signed-in'], ['parked.html', null]] as const) {
    // Only the parked app names the lonely cortex, so no app a stranger may see says it exists.
    const html = filename === 'parked.html' ? '<script src="/v1/cortex/lonely-lib/libs/x.js"></script>' : PAGE;
    await publish('alice', filename, html);
    await refreshAppDependencies(storage, (await storage.getAppByOwnerName('alice', filename))!);
    if (access) expect(await storage.setAppAccess(ghii('alice'), filename, access)).toBe(true);
  }
  expect(await storage.setAppListing(ghii('alice'), 'parked.html', 'unlisted')).toBe(true);

  const app = express();
  app.use(express.json());
  app.use(requestIdMiddleware());
  app.use(dependenciesRouter(config, storage));
  app.use(extensionsRouter(config, storage));
  app.use(libraryPacksRouter(config, storage));
  server = await new Promise<http.Server>((resolve) => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}, 120_000);

afterAll(async () => {
  server?.closeAllConnections();
  await new Promise((r) => { server.close(() => r(null)); });
  setThisNodeId(null);
});

const filenames = (names: string[]) => names.map(n => n.slice(n.indexOf('/') + 1)).sort();

describe('the names in used_by follow what the app list shows the reader (CB1)', () => {
  it.each([
    ['carol', ['open.html', 'staff.html']],
    ['bob', ['open.html', 'staff.html', 'team.html']],
    ['alice', ['open.html', 'staff.html', 'team.html']],
    ['dave', ['open.html', 'staff.html', 'team.html']],
  ] as const)('%s reads GET /v1/dependencies?extension=', async (who, expected) => {
    const { status, data } = await get('/v1/dependencies?extension=weather', who);
    expect(status).toBe(200);
    expect(data.used_by.apps.map((a: { filename: string }) => a.filename).sort()).toEqual(expected);
    expect(data.used_by.apps_total).toBe(3);
  });

  it('a visitor with no sign-in reads the open app only, in the extension list and in both library answers', async () => {
    const ext = (await get('/v1/extensions')).data.extensions.find((e: { name: string }) => e.name === 'weather');
    expect(filenames(ext.used_by.app_names)).toEqual(['open.html']);
    expect(ext.used_by.apps).toBe(3);
    const pack = (await get('/v1/library-packs')).data.packs.find((p: { id: string }) => p.id === 'chartjs');
    expect(filenames(pack.used_by.app_names)).toEqual(['open.html']);
    expect(pack.used_by.apps).toBe(3);
    expect(filenames((await get('/v1/library-packs/chartjs')).data.pack.used_by.app_names)).toEqual(['open.html']);
  });

  it('a signed-in reader of the extension list reads what the app list shows them', async () => {
    const names = async (who: string) => filenames((await get('/v1/extensions', who)).data.extensions
      .find((e: { name: string }) => e.name === 'weather').used_by.app_names);
    expect(await names('carol')).toEqual(['open.html', 'staff.html']);
    expect(await names('bob')).toEqual(['open.html', 'staff.html', 'team.html']);
  });

  it('?app= and the whole map leave out an app the reader is not shown', async () => {
    expect((await get('/v1/dependencies?app=alice/team.html', 'carol')).status).toBe(404);
    expect((await get('/v1/dependencies?app=alice/team.html', 'bob')).status).toBe(200);
    const refs = async (who: string) => filenames((await get('/v1/dependencies', who)).data.apps.map((a: { app: string }) => a.app));
    expect(await refs('carol')).toEqual(['open.html', 'staff.html']);
    expect(await refs('alice')).toEqual(['open.html', 'parked.html', 'staff.html', 'team.html']);
  });

  it('a caller that knows only the account name is read as that signed-in account', async () => {
    const seen = async (who?: string) => filenames([...(await visibleAppRefs(storage, who ? ghii(who) : undefined)).visible]);
    expect(await seen()).toEqual(['open.html']);
    expect(await seen('carol')).toEqual(['open.html', 'staff.html']);
    expect(await seen('bob')).toEqual(['open.html', 'staff.html', 'team.html']);
    expect(await seen('alice')).toEqual(['open.html', 'parked.html', 'staff.html', 'team.html']);
  });
});

describe('a private cortex is named to its owner and to an operator only (F-70907eeaff, F-8c9788387e)', () => {
  it('who uses an extension: the names are filtered and the count is over everyone', async () => {
    const cx = async (who: string) => {
      const { used_by } = (await get('/v1/dependencies?extension=weather', who)).data;
      return { names: used_by.cortexes.map((c: { name: string }) => c.name).sort(), total: used_by.cortexes_total };
    };
    expect(await cx('carol')).toEqual({ names: ['open-lib'], total: 3 });
    expect(await cx('alice')).toEqual({ names: ['alice-lib', 'lonely-lib', 'open-lib'], total: 3 });
    expect(await cx('dave')).toEqual({ names: ['alice-lib', 'lonely-lib', 'open-lib'], total: 3 });
  });

  it('the extension list and the whole map', async () => {
    const used = async (who?: string) => (await get('/v1/extensions', who)).data.extensions.find((e: { name: string }) => e.name === 'weather').used_by;
    expect(await used()).toMatchObject({ cortexes: 3, cortex_names: ['open-lib'] });
    expect((await used('alice')).cortex_names.sort()).toEqual(['alice-lib', 'lonely-lib', 'open-lib']);
    const map = async (who: string) => (await get('/v1/dependencies', who)).data;
    const carols = await map('carol');
    expect(carols.extensions.find((e: { name: string }) => e.name === 'weather')).toMatchObject({ cortexes: 3, cortex_names: ['open-lib'] });
    // The lonely cortex is used by an app Carol is not shown. The other private one stands in the
    // source of an open app, which anybody can read, so its row says nothing new.
    const rows = (m: { cortexes: Array<{ name: string }> }) => m.cortexes.map(c => c.name).sort();
    expect(rows(carols)).toEqual(['alice-lib']);
    expect(rows(await map('alice'))).toEqual(['alice-lib', 'lonely-lib']);
  });
});

describe('one source gives a bounded number of rows (F-3d3e3d9f32)', () => {
  it('an app with many addresses keeps the first 500 of a kind, and an ordinary app keeps all of its own', async () => {
    const many = Array.from({ length: 20_000 }, (_, i) => `/v1/ext/a${i}/ /v1/cortex/c${i}/libs/ `).join('');
    const found = extractDependencies(many, Array.from({ length: 2_000 }, (_, i) => `d${i}`));
    expect(found.extensions.length).toBe(500);
    expect(found.cortex.length).toBe(500);
    const usual = extractDependencies(Array.from({ length: 200 }, (_, i) => `/v1/ext/a${i}/`).join(' '));
    expect(usual.extensions.length).toBe(200);
  });

  it('an address longer than any name the node installs is not kept', () => {
    const long = 'x'.repeat(5_000);
    const found = extractDependencies(`/v1/ext/${long}/ /v1/ext/ok/ /v1/cortex/${long}/libs/ /v1/ext/fine@1${long}/`, [long]);
    expect(found.extensions.map(e => e.name)).toEqual(['ok']);
    expect(found.cortex).toEqual([]);
  });

  it('the start scan goes on past an app that fails', async () => {
    const s = new SqliteStorage(':memory:') as unknown as Storage;
    const keep = storage;
    storage = s;
    try {
      await s.createOwner({ name: 'alice', displayName: 'alice', publicKey: (await generateKeyPair()).publicKey, roles: ['owner'], createdAt: now } as never);
      for (const f of ['a.html', 'b.html', 'c.html']) await publish('alice', f, PAGE);
    } finally { storage = keep; }
    const replace = s.replaceDependencyEdges.bind(s);
    s.replaceDependencyEdges = (async (kind, ref, edges) => {
      if (ref === 'alice/b.html') throw new Error('this source cannot be stored');
      return replace(kind, ref, edges);
    }) as Storage['replaceDependencyEdges'];
    expect((await backfillDependencyMap(s)).apps).toBe(2);
    expect((await s.listDependencyEdges({ toKind: 'extension', toName: 'weather' })).map(e => e.fromRef).sort()).toEqual(['alice/a.html', 'alice/c.html']);
  });
});
