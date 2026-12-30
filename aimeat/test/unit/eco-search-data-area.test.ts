/**
 * @file test/unit/eco-search-data-area.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A connected outside app (an ecosystem app, GEAI) and the organism records it wrote, after
 *   the owner takes the data area away. The read by key asked the area and refused; the listing, the
 *   count, the memory search, the librarian and discovery returned the same records. They now ask the
 *   area too. While the owner grants the area, for reading or for writing, the app finds what it wrote, and
 *   its own flat keys need no area.
 *   Real SQLite storage and the real memory routes on express.
 * @usage cd aimeat && pnpm exec vitest run test/unit/eco-search-data-area.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-30 — Initial.
 */
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import express from 'express';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import { memoryRouter } from '../../src/routes/memory.js';
import { callerFromAuth } from '../../src/services/caller-context.js';
import { readerFor } from '../../src/services/classification/reader.js';
import { createMemorySource } from '../../src/services/discovery/internal/sources/memory-source.js';
import { librarianSearch } from '../../src/services/discovery/librarian.js';
import type { DiscoveryContext } from '../../src/services/discovery/types.js';
import type { EcoDataAreaGrant } from '../../src/storage/interface.js';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';

const N = 'eco-area-node';
const ALICE = `alice@${N}`;
const ECO = `eco:shop#alice@${N}`;
const KEPT = 'organism.o1.w.ws1.notes.a.latest';
const OTHER = 'organism.o2.w.ws1.notes.b.latest';
const FLAT = 'shop.orders';
const stamp = '2026-12-01T12:00:00.000Z';
const auth = { sub: ECO, owner: 'alice', roles: ['ecosystem'], scopes: ['memory:read', 'memory:write'] };
const area = (organism: string, ...rights: Array<'read' | 'write'>) => ({ area: 'organisms', pattern: organism, rights } as EcoDataAreaGrant);

let storage: SqliteStorage;
let config: AimeatConfig;
let server: http.Server;
let base: string;

/** The areas the owner grants the app now. */
const grant = async (...dataAreas: EcoDataAreaGrant[]) => { await storage.updateEcosystemApp(ECO, { dataAreas } as never); };

beforeEach(async () => {
  storage = new SqliteStorage(':memory:');
  config = { ...loadConfig().config, nodeId: N, consentEnabled: true };
  await storage.createOwner({ name: 'alice', displayName: 'alice', publicKey: 'pk', roles: ['owner'], createdAt: stamp } as never);
  await storage.createGHII({ username: 'alice', nodeId: N, ghii: ALICE, displayName: 'alice', ownerName: 'alice', verificationLevel: 0, totpEnabled: false, createdAt: stamp, updatedAt: stamp } as never);
  await storage.createEcosystemApp({
    app: 'shop', owner: 'alice', ownerGhii: ALICE, geai: ECO, displayName: 'shop', publicKey: 'pk-shop', scopes: auth.scopes, status: 'active',
    dataAreas: [area('o1', 'read', 'write'), area('o2', 'read', 'write')], morselBalance: 0, createdAt: stamp, updatedAt: stamp, approvedAt: stamp, lastSeen: stamp,
  } as never);
  for (const id of ['o1', 'o2']) {
    await storage.createOrganism({
      id, name: id, description: 'x', type: 'project', interests: [], creatorGhii: ALICE, createdBy: ALICE, owners: [ALICE], admins: [ALICE], members: [ALICE],
      agentGaiis: [], boardId: `b-${id}`, joinPolicy: 'invite_only', maxMembers: 10, visibility: 'private',
      moderationConfig: { flagsEnabled: false, autoHideThreshold: 5, appealsEnabled: false }, memoryNamespace: `organism.${id}`, createdAt: stamp, updatedAt: stamp,
    } as never);
    await storage.createMembership({ id: `m-${id}`, organismId: id, ghii: 'alice', role: 'creator', status: 'active', joinedAt: stamp } as never);
    const manifest = { key: `organism.${id}.w.ws1.meta.manifest`, ownerGaii: ALICE, value: { name: 'Room' }, visibility: 'private', tags: [], ttlHours: null, version: 1, createdAt: stamp, updatedAt: stamp };
    await storage.setMemory(manifest as never);
  }
  for (const key of [KEPT, OTHER, FLAT]) {
    await storage.setMemory({ key, ownerGaii: ECO, value: { title: 'harbour order' }, visibility: 'private', tags: [], ttlHours: null, version: 1, createdAt: stamp, updatedAt: stamp } as never);
  }
  const app = express();
  app.use((req, _res, next) => { (req as unknown as { auth: unknown }).auth = { ...auth }; next(); });
  app.use(memoryRouter(config, storage));
  server = http.createServer(app);
  await new Promise<void>(r => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterEach(async () => { await new Promise<void>(r => server.close(() => r())); storage.close(); });

const get = async (path: string): Promise<Record<string, any>> => ((await (await fetch(`${base}${path}`)).json()) as { data: Record<string, any> }).data;
const keysOf = (rows: Array<{ key: string }>) => rows.map(r => r.key).sort();

/** The same question on every path that lists or searches the app's own records. */
const paths: Array<[string, () => Promise<string[]>]> = [
  ['the listing with values', async () => keysOf((await get('/v1/memory')).items)],
  ['the listing with a limit', async () => keysOf((await get('/v1/memory?limit=50')).items)],
  ['the key listing', async () => keysOf((await get('/v1/memory?include=meta')).items)],
  ['the search', async () => keysOf((await get('/v1/memory/search?q=harbour')).results)],
  ['the librarian', async () => {
    const found = await librarianSearch(storage, config, {
      ownerName: 'alice', fanOutOwner: false, readsAll: false, viewerGaii: ECO, query: 'harbour', scope: 'own',
      reader: readerFor({ storage, config }, auth as never), organismCaller: callerFromAuth(auth as never, N, storage),
    });
    return keysOf(found.hits);
  }],
  ['discovery', async () => {
    const context = {
      caller: { ownerName: 'alice', sub: ECO, gaii: ECO, isOwnerSession: false, scopes: auth.scopes }, scope: 'own', filters: { q: 'harbour', limit: 50 },
      reader: readerFor({ storage, config }, auth as never), organismCaller: callerFromAuth(auth as never, N, storage),
    } as unknown as DiscoveryContext;
    return keysOf((await createMemorySource(storage, config).enumerate(context)).map(h => h.record as { key: string }));
  }],
];

describe('an outside app\'s organism records, after the owner takes the data area away', () => {
  it.each(paths)('FAILURE: %s leaves out the records of the area that is gone, and keeps the rest', async (_name, ask) => {
    await grant(area('o1', 'read', 'write'));
    expect(await ask()).toEqual([KEPT, FLAT].sort());
  });

  it.each(paths)('EDGE: %s keeps the app\'s own flat keys with no area at all', async (_name, ask) => {
    await grant();
    expect(await ask()).toEqual([FLAT]);
  });

  it('FAILURE: the count counts what the listing shows', async () => {
    await grant(area('o1', 'read', 'write'));
    expect((await get('/v1/memory?count=true')).count).toBe(2);
    expect((await get('/v1/memory?count=true&prefix=shop.')).count).toBe(1);
  });

  it.each(paths)('USE KEPT: %s finds every record while the areas stand, granted for reading or for writing', async (_name, ask) => {
    expect(await ask()).toEqual([KEPT, OTHER, FLAT].sort());
    await grant(area('o1', 'read'), area('o2', 'write'));
    expect(await ask()).toEqual([KEPT, OTHER, FLAT].sort());
  });
});
