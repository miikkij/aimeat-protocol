/**
 * @file test/unit/directory-private-records.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What the people directory may take from a person's profile records and from an organism:
 *   a public interests or location record is shown, one kept to signed-in accounts is shown to them
 *   only, any other is not shown and is not matched by a filter; a city that is not text breaks no
 *   search; an organism made private, archived or deleted is out of the answer before the index is
 *   rebuilt (security review portion 63, F-94b3e404f4, F-32d4d91399, F-b578c66600).
 * @usage cd aimeat && node node_modules/vitest/vitest.mjs run test/unit/directory-private-records.test.ts
 *   PostgreSQL too: node --env-file=.env.test.postgres-kysely node_modules/vitest/vitest.mjs run test/unit/directory-private-records.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-26 — Initial.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { DirectoryService, registerDirectoryNotifier } from '../../src/services/catalogue/directory.js';
import { createOrganismRecord, updateOrganismRecord } from '../../src/services/organism/lifecycle.js';
import { archiveTarget, unarchiveTarget } from '../../src/services/archive/archive.js';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import { requirePostgresWhenAsked } from './postgres-arm.js';
import { twoProviders } from './erasure-test-kit.js';
import type { AimeatConfig } from '../../src/config.js';
import type { OrganismRecord, Storage } from '../../src/storage/interface.js';

requirePostgresWhenAsked('directory-private-records');
const { names: providers, storageOf } = twoProviders(['sqlite', ...(process.env.DATABASE_URL ? ['postgres-kysely'] : [])]);

const NODE = 'directory-test-node';
const NOW = '2026-12-26T00:00:00.000Z';
const config = { nodeId: NODE } as AimeatConfig;

let storage: Storage;
let directory: DirectoryService;

async function person(name: string): Promise<{ ghii: string; agent: string }> {
  const ghii = `${name}@${NODE}`;
  const agent = `helper#${name}@${NODE}`;
  await storage.createOwner({ name, publicKey: 'dGVzdA==', roles: ['owner'], createdAt: NOW });
  await storage.createAgent({
    name: 'helper', owner: name, gaii: agent, capabilities: [], publicKey: 'dGVzdA==', trustScore: 50, morselBalance: 0, createdAt: NOW, lastSeen: NOW,
  });
  await storage.createGHII({
    username: name, nodeId: NODE, ghii, displayName: name, verificationLevel: 1, ownerName: name, totpEnabled: false, createdAt: NOW, updatedAt: NOW,
  });
  await consent(ghii);
  return { ghii, agent };
}

async function consent(holder: string): Promise<void> {
  await storage.createConsent({
    id: `directory-consent-${holder}`, ownerGaii: holder, dataPattern: '*', recipient: '*', purpose: 'discovery', scope: 'federation',
    expires: null, status: 'active', grantedAt: NOW, revokedAt: null,
  });
}

async function profile(holder: string, name: string, what: 'location' | 'interests', value: unknown, visibility: 'public' | 'members' | 'private'): Promise<void> {
  await storage.setMemory({
    key: `profile.${name}.${what}`, ownerGaii: holder, value, visibility, tags: [], ttlHours: null, version: 1, createdAt: NOW, updatedAt: NOW,
  });
}

async function organism(id: string, over: Partial<OrganismRecord> = {}): Promise<string> {
  await storage.createOrganism({
    id, name: `Club ${id}`, description: 'A club', type: 'community', creatorGhii: 'alice', admins: ['alice'], members: ['alice'],
    agentGaiis: [], boardId: `org-${id}`, joinPolicy: 'open', visibility: 'public', interests: ['chess'], location: { city: 'Turku' },
    maxMembers: 0, moderationConfig: { flagsEnabled: true, autoHideThreshold: 3, appealsEnabled: true }, memoryNamespace: `organism.${id}`, createdAt: NOW, updatedAt: NOW, ...over,
  } as OrganismRecord);
  return id;
}

const names = (r: { entries: Array<{ displayName: string }> }) => r.entries.map(e => e.displayName).sort();

beforeEach(() => {
  storage = new SqliteStorage(':memory:');
  directory = new DirectoryService(config, storage);
});
afterEach(() => registerDirectoryNotifier(() => { /* the next test has its own */ }));

describe('a person in the directory', () => {
  it('shows a public location and public interests, and finds the person by them', async () => {
    const { ghii } = await person('alice');
    await profile(ghii, 'alice', 'location', { city: 'Turku', country: 'FI', geo: [60.45, 22.27] }, 'public');
    await profile(ghii, 'alice', 'interests', ['chess'], 'public');
    await directory.rebuildIndex();
    const found = await directory.search({ city: 'turku', interest: 'CHESS' });
    expect(found.entries[0]).toMatchObject({ displayName: 'alice', city: 'Turku', country: 'FI', lat: 60.45, interests: ['chess'] });
    expect(directory.getStats().topCities).toEqual([{ name: 'Turku', count: 1 }]);
  });

  it('keeps a private location and private interests out of the entry, the filters, the facets and the statistics', async () => {
    const { ghii } = await person('bob');
    await profile(ghii, 'bob', 'location', { city: 'Oulu', geo: [65.01, 25.47] }, 'private');
    await profile(ghii, 'bob', 'interests', ['gliding'], 'private');
    await directory.rebuildIndex();
    const all = await directory.search({ accountReader: true });
    expect(names(all)).toEqual(['bob']);
    expect(all.entries[0].city).toBeUndefined();
    expect(all.entries[0].lat).toBeUndefined();
    expect(all.entries[0].interests).toEqual([]);
    expect(JSON.stringify(all)).not.toMatch(/Oulu|gliding/);
    expect((await directory.search({ city: 'Oulu', accountReader: true })).total).toBe(0);
    expect((await directory.search({ interest: 'gliding', accountReader: true })).total).toBe(0);
    expect((await directory.search({ lat: 65, lon: 25.5, radiusKm: 50, accountReader: true })).total).toBe(0);
    expect(JSON.stringify(directory.getStats())).not.toMatch(/Oulu|gliding/);
    expect(JSON.stringify(directory.getStats({ accountReader: true }))).not.toMatch(/Oulu|gliding/);
  });

  it('shows a record kept to signed-in accounts to them, and to nobody else', async () => {
    const { ghii } = await person('carol');
    await profile(ghii, 'carol', 'location', { city: 'Vaasa' }, 'members');
    await directory.rebuildIndex();
    expect(names(await directory.search({ city: 'Vaasa', accountReader: true }))).toEqual(['carol']);
    expect((await directory.search({ city: 'Vaasa' })).total).toBe(0);
    expect((await directory.search({})).entries[0].city).toBeUndefined();
    expect(directory.getStats().topCities).toEqual([]);
    expect(directory.getStats({ accountReader: true }).topCities).toEqual([{ name: 'Vaasa', count: 1 }]);
  });

  it("lets the person's own record decide over the copy an agent of theirs holds", async () => {
    const { ghii, agent } = await person('dave');
    await consent(agent);
    await profile(agent, 'dave', 'location', { city: 'Lahti' }, 'public');
    await directory.rebuildIndex();
    expect((await directory.search({ city: 'Lahti' })).total).toBe(1);
    await profile(ghii, 'dave', 'location', { city: 'Lahti' }, 'private');
    await directory.rebuildIndex();
    expect((await directory.search({ city: 'Lahti' })).total).toBe(0);
  });

  it('drops a location made private before the index is rebuilt', async () => {
    const { ghii } = await person('alice');
    await profile(ghii, 'alice', 'location', { city: 'Turku' }, 'public');
    await directory.rebuildIndex();
    expect((await directory.search({ city: 'Turku' })).total).toBe(1);
    await profile(ghii, 'alice', 'location', { city: 'Turku' }, 'private');
    expect((await directory.search({ city: 'Turku', accountReader: true })).total).toBe(0);
    const all = await directory.search({ accountReader: true });
    expect(all.entries[0].city).toBeUndefined();
    expect(all.facets.cities).toEqual([]);
  });

  it('drops a location that was deleted before the index is rebuilt', async () => {
    const { ghii } = await person('alice');
    await profile(ghii, 'alice', 'location', { city: 'Turku' }, 'public');
    await directory.rebuildIndex();
    await storage.deleteMemory(ghii, 'profile.alice.location');
    expect((await directory.search({ city: 'Turku' })).total).toBe(0);
    expect((await directory.search({})).entries[0].city).toBeUndefined();
  });
});

describe('an organism in the directory', () => {
  it('is searched when another one has a city that is not text', async () => {
    await organism('good');
    await organism('odd', { location: { city: 42, country: ['FI'], geo: ['a', 'b'] } as never, interests: [7, 'go'] as never });
    await directory.rebuildIndex();
    expect(names(await directory.search({ city: 'Turku' }))).toEqual(['Club good']);
    expect(names(await directory.search({ country: 'FI' }))).toEqual([]);
    expect(names(await directory.search({ interest: 'go' }))).toEqual(['Club odd']);
    expect(names(await directory.search({ lat: 60, lon: 22, radiusKm: 20000 }))).toEqual([]);
  });

  it('leaves the answer when it is made private, archived or deleted, with no rebuild between', async () => {
    for (const id of ['a', 'b', 'c', 'd']) await organism(id);
    await directory.rebuildIndex();
    expect((await directory.search({ type: 'organisms' })).total).toBe(4);
    await storage.updateOrganism('a', { visibility: 'private' });
    await archiveTarget(storage, { level: 'organism', orgId: 'b' }, 'alice');
    await storage.deleteOrganism('c');
    const after = await directory.search({ type: 'organisms' });
    expect(names(after)).toEqual(['Club d']);
    expect(after.facets.cities).toEqual([{ name: 'Turku', count: 1 }]);
    expect(directory.getStats().totalOrganisms).toBe(1);
  });

  it('is announced to the directory when it is created, changed, archived and brought back', async () => {
    let told = 0;
    registerDirectoryNotifier(() => { told++; });
    await person('alice');
    const deps = { storage, config };
    const made = await createOrganismRecord(deps, 'alice', { name: 'Chess club', visibility: 'public', location: { city: 'Turku' } });
    if (!made.ok) throw new Error(made.message);
    const id = made.organism.id;
    expect(told).toBe(1);
    expect((await updateOrganismRecord(deps, made.organism, { visibility: 'private' })).ok).toBe(true);
    expect(told).toBe(2);
    await archiveTarget(storage, { level: 'organism', orgId: id }, 'alice');
    await unarchiveTarget(storage, { level: 'organism', orgId: id }, 'alice');
    expect(told).toBe(4);
  });

  it('is refused a city that is not text, on create and on update', async () => {
    await person('alice');
    const deps = { storage, config };
    expect(await createOrganismRecord(deps, 'alice', { name: 'Chess club', location: { city: 42 } })).toMatchObject({ ok: false, status: 400, code: 'INVALID_INPUT' });
    expect(await storage.listOrganisms({})).toEqual([]);
    const made = await createOrganismRecord(deps, 'alice', { name: 'Chess club', location: { city: 'Pori', area: null, geo: [61.5, 21.8] } });
    if (!made.ok) throw new Error(made.message);
    expect(await updateOrganismRecord(deps, made.organism, { location: { city: { a: 1 } } })).toMatchObject({ ok: false, code: 'INVALID_INPUT' });
    expect((await updateOrganismRecord(deps, made.organism, { location: { city: 'Turku', country: null } })).ok).toBe(true);
  });
});

describe.each(providers)('the organism list by city and interest (%s)', (name) => {
  it('answers when a stored organism has a city or an interest that is not text', async () => {
    storage = storageOf(name);
    const word = `Turku-${Date.now()}`;
    const good = await organism(`good-${word}`, { location: { city: word }, interests: [word] });
    const odd = await organism(`odd-${word}`, { location: { city: 42 } as never });
    try {
      expect((await storage.listOrganisms({ city: word.toLowerCase() })).map(o => o.id)).toEqual([good]);
      expect((await storage.listOrganisms({ interest: word.toUpperCase() })).map(o => o.id)).toEqual([good]);
    } finally {
      await storage.deleteOrganism(good);
      await storage.deleteOrganism(odd);
    }
  });
});
