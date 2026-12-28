/**
 * @file test/unit/extension-person-data-bounds.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What one run can make the node do through ctx.person, on a real storage (security review
 *   portion 86, reader E):
 *     - E-1, E-3: read() and readFile() refuse a key no record can have (longer than the node can index,
 *       or text no storage keeps) before it is matched, logged or looked up;
 *     - E-2: what an extension deletes from its own space stays restorable up to the space's own limit, so
 *       it does not fill the person's bin;
 *     - E-5: a key that is only the start of other keys loads no value, and the holder order stays;
 *     - E-6: the question a refused call leaves is not stored for an account that was erased meanwhile.
 * @usage cd aimeat && pnpm exec vitest run test/unit/extension-person-data-bounds.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-28 — Initial (security review portion 86).
 */
import { describe, it, expect, vi, beforeAll, beforeEach } from 'vitest';
import { requirePostgresWhenAsked } from './postgres-arm.js';
import { twoProviders, people, NODE, now, type People, type TestStorage } from './erasure-test-kit.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import type { ExtensionRecord, MemoryRecord } from '../../src/storage/interface.js';

let matched = 0;
vi.mock('../../src/storage/pattern-utils.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../src/storage/pattern-utils.js')>();
  return { ...actual, consentMatchPattern: (pattern: string, key: string) => { matched++; return actual.consentMatchPattern(pattern, key); } };
});

const { setThisNodeId } = await import('../../src/utils/gaii.js');
const { generateKeyPair } = await import('../../src/auth/keypair.js');
const { attachExtensionPerson } = await import('../../src/services/extension/internal/person-data.js');
const { PERSON_DATA_KEY, READ_KEY_MAX } = await import('../../src/services/extension/person-data-declaration.js');
const { allowPersonAreas, deletePersonSpace, personExtensionView } = await import('../../src/services/extension/person-permission.js');
const { getPendingConsentAudit } = await import('../../src/services/consent-audit/audit-buffer.js');
const { getOwnerScopeMemory } = await import('../../src/services/owner-scope/memory.js');
const { deleteMemoryRecord, restoreMemoryRecord } = await import('../../src/services/memory-bin/bin.js');
const { writeMemoryRecord } = await import('../../src/services/memory/write.js');
const { eraseOwner } = await import('../../src/services/owner/erasure.js');
const { serviceNamespaceOf } = await import('../../src/utils/service-namespace.js');

requirePostgresWhenAsked('extension-person-data-bounds');
const { names, storageOf } = twoProviders(['sqlite', ...(process.env.DATABASE_URL ? ['postgres-kysely'] : [])]);
const config: AimeatConfig = { ...loadConfig({}).config, nodeId: NODE };

beforeAll(async () => {
  setThisNodeId(NODE);
  for (const n of names) { const k = await generateKeyPair(); await storageOf(n).setNodeKey(k.publicKey, k.privateKey); }
});
beforeEach(() => { matched = 0; });

const DECLARED = {
  space: { purpose: 'Remembers your city' },
  reads: [
    { kind: 'memory' as const, pattern: 'notes.**', purpose: 'Reads your notes' },
    { kind: 'memory' as const, pattern: 'plans.**', purpose: 'Reads your plans' },
    { kind: 'file' as const, pattern: 'receipts/**', purpose: 'Reads your receipts' },
  ],
};

/** bob's extension `coach`, which declares DECLARED. */
async function installed(s: TestStorage, p: People): Promise<ExtensionRecord> {
  const ext = {
    name: `${p.bob}/coach`, version: '1.0.0', description: 'A coach', author: p.bob, status: 'active', requiredApis: [], actions: [], limits: { memoryMb: 16, timeoutMs: 5000, maxApiCalls: 20 }, federation: { advertise: false, capabilities: [] },
    installedBy: p.bob, installedAt: now(), updatedAt: now(), config: { [PERSON_DATA_KEY]: DECLARED },
  } as unknown as ExtensionRecord;
  return s.createExtension(ext);
}
const allow = async (s: TestStorage, p: People, ext: ExtensionRecord, areas: string[]): Promise<void> => {
  const deps = { storage: s, config };
  const seen = await personExtensionView(deps, p.aliceGhii, ext.name);
  if (!seen.ok) throw new Error(seen.message);
  const out = await allowPersonAreas(deps, { inPerson: true, ownerGhii: p.aliceGhii }, ext.name, { areas, asked: seen.value.asked! });
  if (!out.ok) throw new Error(out.message);
};
/** ctx.person of a run alice started herself. */
const personOf = (s: TestStorage, p: People, ext: ExtensionRecord) => attachExtensionPerson({
  config, storage: s, ext, actionId: 'run', purchased: false, caller: { gaii: p.aliceGhii, owner: p.alice, roles: ['owner'], scopes: [] },
})!;
const put = (s: TestStorage, ownerGaii: string, key: string, value: unknown): Promise<MemoryRecord> => s.setMemory({
  key, ownerGaii, value, visibility: 'private', tags: [], ttlHours: null, version: 1, createdAt: now(), updatedAt: now(),
} as MemoryRecord);
const logged = (p: People) => getPendingConsentAudit(p.aliceGhii).filter(e => e.action === 'read');

describe.each(names)('ctx.person asks for keys that can exist (%s)', (which) => {
  it('refuses a key longer than the node can index before it is matched, with no permission given', async () => {
    const s = storageOf(which); const p = await people(s); const ext = await installed(s, p);
    const person = personOf(s, p, ext);
    matched = 0;
    await expect(person.read('notes' + '.'.repeat(1_000_000))).rejects.toThrow(/^INVALID_KEY: /);
    await expect(person.readFile('receipts/' + 'a'.repeat(1_000_000))).rejects.toThrow(/^INVALID_KEY: /);
    expect(matched).toBe(0);
  });

  it('refuses text no storage keeps, in an allowed area and in one that is not, and logs nothing', async () => {
    const s = storageOf(which); const p = await people(s); const ext = await installed(s, p);
    await allow(s, p, ext, ['memory:notes.**']);
    const person = personOf(s, p, ext);
    for (const key of ['notes.a\u0000b', 'plans.a\u0000b', 'plans.\ud800', `notes.${'a'.repeat(READ_KEY_MAX)}`]) {
      await expect(person.read(key), JSON.stringify(key.slice(0, 20))).rejects.toThrow(/^INVALID_KEY: /);
    }
    await expect(person.readFile('receipts/a\u0000b')).rejects.toThrow(/^INVALID_KEY: /);
    expect(logged(p)).toEqual([]);
  });

  it('USE KEPT: an ordinary nested key and the longest key are read, and a refused read gives one row', async () => {
    const s = storageOf(which); const p = await people(s); const ext = await installed(s, p);
    await allow(s, p, ext, ['memory:notes.**']);
    const person = personOf(s, p, ext);
    // Text that does not compress, so PostgreSQL stores the key whole in its index.
    const long = `notes.${Array.from({ length: 1500 }, (_, i) => (i * 7919 % 36).toString(36)).join('')}`;
    await put(s, p.aliceGhii, 'notes.trip.day-1/morning', 'coffee');
    await put(s, p.aliceGhii, long, 'long');
    expect(await person.read('notes.trip.day-1/morning')).toBe('coffee');
    expect(await person.read(long)).toBe('long');
    await expect(person.read('plans.next')).rejects.toThrow(/^PERSON_PERMISSION: /);
    expect(logged(p).map(e => [e.memoryKey, e.allowed])).toEqual([['notes.trip.day-1/morning', true], [long, true], ['plans.next', false]]);
  });
});

describe.each(names)('an extension deletes in its own space (%s)', (which) => {
  const big = 'x'.repeat(1000 * 1024);
  const agentWrites = (s: TestStorage, p: People) => writeMemoryRecord({ storage: s, config },
    { principal: p.star, targetGaii: p.aliceGhii, scopes: ['memory:write', 'memory:write-as-owner'], roles: ['agent'] },
    { key: 'agent.note', value: 'kept', visibility: 'private', ownerScoped: true, pipeline: 'test' });

  it('and the person\'s agent still writes after many rounds of set and delete', async () => {
    const s = storageOf(which); const p = await people(s); const ext = await installed(s, p);
    await allow(s, p, ext, ['space']);
    await put(s, p.aliceGhii, 'diary.old', 'mine');
    const mine = await deleteMemoryRecord({ storage: s, config }, { caller: p.aliceGhii, ownerName: p.alice, key: 'diary.old', roles: ['owner'] });
    expect(mine.ok).toBe(true);
    const person = personOf(s, p, ext);
    for (let i = 0; i < 25; i++) {
      await person.set(`k${i}`, big);
      expect(await person.delete(`k${i}`)).toBe(true);
    }
    expect(await agentWrites(s, p)).toMatchObject({ ok: true });
    expect(await s.binnedMemoryBytes(p.aliceGhii)).toBeLessThanOrEqual(config.extensionPersonMaxKb * 1024 + 1024);
    // What the person deleted themselves is not what makes the room.
    expect(await restoreMemoryRecord({ storage: s, config }, { caller: p.aliceGhii, ownerName: p.alice, key: 'diary.old', roles: ['owner'] })).toMatchObject({ ok: true });
  }, 60_000);

  it('keeps no more deleted records than the space may hold, the newest of them', async () => {
    const s = storageOf(which); const p = await people(s); const ext = await installed(s, p);
    await allow(s, p, ext, ['space']);
    const person = attachExtensionPerson({ config: { ...config, extensionPersonMaxKeys: 3 }, storage: s, ext, actionId: 'run', purchased: false,
      caller: { gaii: p.aliceGhii, owner: p.alice, roles: ['owner'], scopes: [] } })!;
    for (let i = 0; i < 6; i++) {
      await person.set(`k${i}`, i);
      await person.delete(`k${i}`);
      await new Promise(r => setTimeout(r, 3));
    }
    expect((await s.listBinnedMemory(p.aliceGhii, { limit: 50 })).map(r => r.key.split('.').at(-1))).toEqual(['k3', 'k4', 'k5']);
  });

  it('USE KEPT: what the person removed from the space stays restorable, whatever the extension deletes later', async () => {
    const s = storageOf(which); const p = await people(s); const ext = await installed(s, p);
    await allow(s, p, ext, ['space']);
    const person = attachExtensionPerson({ config: { ...config, extensionPersonMaxKeys: 2 }, storage: s, ext, actionId: 'run', purchased: false,
      caller: { gaii: p.aliceGhii, owner: p.alice, roles: ['owner'], scopes: [] } })!;
    await person.set('a', 1);
    await person.set('b', 2);
    const seen = await personExtensionView({ storage: s, config }, p.aliceGhii, ext.name);
    if (!seen.ok) throw new Error(seen.message);
    const removed = await deletePersonSpace({ storage: s, config }, { inPerson: true, ownerGhii: p.aliceGhii }, ext.name, seen.value.spaces[0]!.part);
    expect(removed).toMatchObject({ ok: true, value: { deleted: 2 } });
    for (let i = 0; i < 4; i++) {
      await new Promise(r => setTimeout(r, 3));
      await person.set(`k${i}`, i);
      await person.delete(`k${i}`);
    }
    expect((await s.listBinnedMemory(p.aliceGhii, { limit: 50 })).map(r => r.key.split('.').at(-1)).sort()).toEqual(['a', 'b', 'k2', 'k3']);
  });

  it('USE KEPT: a deleted key is set again, and the person restores what the extension deleted', async () => {
    const s = storageOf(which); const p = await people(s); const ext = await installed(s, p);
    await allow(s, p, ext, ['space']);
    const person = personOf(s, p, ext);
    await person.set('city', 'Turku');
    expect(await person.delete('city')).toBe(true);
    expect(await person.delete('city')).toBe(false);
    expect(await person.get('city')).toBeNull();
    await person.set('city', 'Oulu');
    expect(await person.get('city')).toBe('Oulu');
    await person.delete('city');
    const [binned] = await s.listBinnedMemory(p.aliceGhii, { limit: 5 });
    expect(await restoreMemoryRecord({ storage: s, config }, { caller: p.aliceGhii, ownerName: p.alice, key: binned!.key, roles: ['owner'] })).toMatchObject({ ok: true });
    expect(await person.get('city')).toBe('Oulu');
  });
});

describe.each(names)('a key read across the person and their agents (%s)', (which) => {
  /** How many records with their values the storage hands out to a read over several identities. */
  function countValues(s: TestStorage): { of: () => number; restore: () => void } {
    let n = 0;
    const reads = s as unknown as Record<'listMemoryForOwners' | 'getMemoryForOwners', (...a: unknown[]) => Promise<MemoryRecord[]>>;
    const spies = (['listMemoryForOwners', 'getMemoryForOwners'] as const).map(name => {
      const real = reads[name].bind(s);
      return vi.spyOn(reads, name).mockImplementation(async (...a: unknown[]) => { const rows = await real(...a); n += rows.length; return rows; });
    });
    return { of: () => n, restore: () => spies.forEach(x => x.mockRestore()) };
  }

  it('loads no value of the keys that only start with it', async () => {
    const s = storageOf(which); const p = await people(s); const ext = await installed(s, p);
    await allow(s, p, ext, ['memory:notes.**']);
    for (let i = 0; i < 200; i++) await put(s, p.star, `notes.${i}`, { i });
    const values = countValues(s);
    try {
      expect(await personOf(s, p, ext).read('notes.')).toBeNull();
      expect(values.of()).toBe(0);
      expect(await getOwnerScopeMemory(s, NODE, p.alice, 'notes.1')).toMatchObject({ ownerGaii: p.star, value: { i: 1 } });
      expect(values.of()).toBe(1);
    } finally { values.restore(); }
  });

  it('USE KEPT: the person\'s copy first, then the agents in their order, and an archived copy is not found', async () => {
    const s = storageOf(which); const p = await people(s);
    const order = (await s.getAgentsByOwner(p.alice)).map(a => a.gaii);
    expect(order).toHaveLength(2);
    for (const gaii of [...order].reverse()) await put(s, gaii, 'notes.both', gaii);
    const read = async (key: string) => (await getOwnerScopeMemory(s, NODE, p.alice, key))?.ownerGaii ?? null;
    expect(await read('notes.both')).toBe(order[0]);
    expect((await getOwnerScopeMemory(s, NODE, p.alice, 'notes.both', { skipAgent: a => a.gaii === order[0] }))?.ownerGaii).toBe(order[1]);
    await put(s, p.aliceGhii, 'notes.both', 'mine');
    expect(await read('notes.both')).toBe(p.aliceGhii);
    await put(s, order[0]!, 'notes.kept', 'away');
    await s.archiveMemoryByKey('notes.kept', { archivedRoot: 'notes.kept', archivedBy: p.aliceGhii, archivedAt: now() });
    expect(await read('notes.kept')).toBeNull();
  });
});

describe.each(names)('the question a refused call leaves (%s)', (which) => {
  const asksOf = (s: TestStorage, ghii: string) => s.listMemory(serviceNamespaceOf(ghii), { prefix: 'person-asks.' });

  it('is not stored for an account that was erased while the run went on', async () => {
    const s = storageOf(which); const p = await people(s); const ext = await installed(s, p);
    const person = personOf(s, p, ext);
    await eraseOwner(s, NODE, p.alice, config);
    await expect(person.get('city')).rejects.toThrow(/^PERSON_PERMISSION: /);
    expect(await asksOf(s, p.aliceGhii)).toEqual([]);
  });

  it('is not stored for the next holder of the name either', async () => {
    const s = storageOf(which); const p = await people(s); const ext = await installed(s, p);
    const person = personOf(s, p, ext);
    await eraseOwner(s, NODE, p.alice, config);
    const at = now();
    await s.createOwner({ name: p.alice, displayName: 'Dave', publicKey: 'pk2', roles: ['owner'], createdAt: at });
    await s.createGHII({ ghii: p.aliceGhii, username: p.alice, nodeId: NODE, ownerName: p.alice, displayName: 'Dave', verificationLevel: 0, totpEnabled: false, createdAt: at, updatedAt: at });
    await expect(person.get('city')).rejects.toThrow(/^PERSON_PERMISSION: /);
    expect(await asksOf(s, p.aliceGhii)).toEqual([]);
  });

  it('USE KEPT: is stored for a standing account', async () => {
    const s = storageOf(which); const p = await people(s); const ext = await installed(s, p);
    await expect(personOf(s, p, ext).get('city')).rejects.toThrow(/^PERSON_PERMISSION: /);
    expect((await asksOf(s, p.aliceGhii)).map(r => (r.value as { action: string }).action)).toEqual(['run']);
  });
});
