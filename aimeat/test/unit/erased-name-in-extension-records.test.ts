/**
 * @file test/unit/erased-name-in-extension-records.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description An account erasure and the records an extension of another account keeps in its own
 *   namespace (services/owner/internal/erasure-extension-records.ts). The name is released for reuse, so a
 *   role, an owner or an offer under it passed to the next holder. The whole erasure runs on a real storage,
 *   and what does not name the person stays as it was. SQLite always, PostgreSQL when DATABASE_URL is set.
 * @usage cd aimeat && pnpm exec vitest run test/unit/erased-name-in-extension-records.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-27 — Initial (security review portion 84, question 1).
 */
import { describe, expect, it, vi } from 'vitest';
import { randomUUID } from 'node:crypto';
import { requirePostgresWhenAsked } from './postgres-arm.js';
import { NODE, now, people, twoProviders, type TestStorage } from './erasure-test-kit.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import { eraseOwner } from '../../src/services/owner/erasure.js';
import { withoutParty } from '../../src/services/owner/internal/erasure-extension-records.js';
import { erasedNames } from '../../src/storage/erased-names.js';

requirePostgresWhenAsked('erased-name-in-extension-records');
const { names, storageOf } = twoProviders(['sqlite', ...(process.env.DATABASE_URL ? ['postgres-kysely'] : [])]);
const config = { ...loadConfig().config, nodeId: NODE } as AimeatConfig;

const put = (s: TestStorage, ownerGaii: string, key: string, value: unknown) => s.setMemory({
  key, ownerGaii, value, visibility: 'private', tags: ['kept'], ttlHours: null, version: 1, createdAt: now(), updatedAt: now(),
});
const valueOf = async (s: TestStorage, owner: string, key: string): Promise<any> => (await s.getMemory(owner, key))?.value;

describe.each(names)('an erased account in the records of an extension (%s)', (which) => {
  it('gives no role, no ownership and no offer to the next holder of the name', async () => {
    const s = storageOf(which), p = await people(s);
    const ext = `ext:roles-${randomUUID().slice(0, 8)}`;
    await put(s, ext, 'iam.assignments', { [p.aliceGhii]: 'admin', [p.star]: 'editor', [p.alice]: 'admin', [p.bobGhii]: 'viewer' });
    await put(s, ext, 'iam.config', { ownerGhii: p.aliceGhii, subject: 'owner', defaultRole: 'viewer' });
    await put(s, `${ext}.shop1`, 'listings', [
      { id: '1', title: 'Tulips', desc: 'Call me', seller: p.aliceGhii }, { id: '2', title: 'Roses', seller: p.star }, { id: '3', title: 'Bread', seller: p.bobGhii },
    ]);

    const { deletionLog } = await eraseOwner(s, NODE, p.alice, config);

    expect(deletionLog.some(l => l.startsWith('shared_records:'))).toBe(true);
    expect(await valueOf(s, ext, 'iam.assignments')).toEqual({ [p.bobGhii]: 'viewer' });
    expect(await valueOf(s, ext, 'iam.config')).toEqual({ subject: 'owner', defaultRole: 'viewer' });
    expect(await valueOf(s, `${ext}.shop1`, 'listings')).toEqual([{ id: '3', title: 'Bread', seller: p.bobGhii }]);
    expect((await s.getMemory(ext, 'iam.assignments'))).toMatchObject({ visibility: 'private', tags: ['kept'], version: 2 });
  });

  it('replaces the name in any other record, its field names and its key, and keeps the record', async () => {
    const s = storageOf(which), p = await people(s);
    const ext = `ext:orders-${randomUUID().slice(0, 8)}`;
    const other = { by: p.bobGhii, note: `${p.alice} is a word here`, near: `x${p.aliceGhii}`, count: 3 };
    await put(s, ext, 'orders', { rows: [{ buyer: p.aliceGhii, owner: p.alice, sum: 12, tail: [`seen by ${p.star}`] }, other], scores: { [p.aliceGhii]: 1, [p.star]: 2, [p.bobGhii]: 3 } });
    await put(s, ext, `profile.${p.aliceGhii}`, { theme: 'dark' });
    await put(s, ext, `profile.${p.bobGhii}`, { theme: 'light' });

    await eraseOwner(s, NODE, p.alice, config);

    const { rows, scores } = await valueOf(s, ext, 'orders');
    const pseudonym: string = rows[0].buyer;
    expect(pseudonym).toMatch(/^erased:[0-9a-f]{24}$/);
    expect(rows).toEqual([{ buyer: pseudonym, owner: pseudonym, sum: 12, tail: [`seen by ${pseudonym}`] }, other]);
    expect(scores).toEqual({ [pseudonym]: 1, [`${pseudonym}.2`]: 2, [p.bobGhii]: 3 });
    expect(await s.getMemory(ext, `profile.${p.aliceGhii}`)).toBeNull();
    expect(await valueOf(s, ext, `profile.${pseudonym}`)).toEqual({ theme: 'dark' });
    expect(await valueOf(s, ext, `profile.${p.bobGhii}`)).toEqual({ theme: 'light' });
  });

  it('keeps a list of record keys leading to the records, and two records of one person apart', async () => {
    const s = storageOf(which), p = await people(s);
    const ext = `ext:index-${randomUUID().slice(0, 8)}`;
    await put(s, ext, `profile.${p.aliceGhii}`, { theme: 'dark' });
    await put(s, ext, `profile.${p.star}`, { theme: 'blue' });
    await put(s, ext, `profile.${p.bobGhii}`, { theme: 'light' });
    await put(s, ext, 'index', { keys: [`profile.${p.aliceGhii}`, `profile.${p.bobGhii}`] });
    await eraseOwner(s, NODE, p.alice, config);
    const { keys } = await valueOf(s, ext, 'index');
    expect(keys[0]).toMatch(/^profile\.erased:[0-9a-f]{24}$/);
    expect(await valueOf(s, ext, keys[0])).toBeTruthy();
    const profiles = (await s.listMemory(ext, { limit: 10 })).filter(r => r.key.startsWith('profile.'));
    expect(profiles.map(r => (r.value as { theme: string }).theme).sort()).toEqual(['blue', 'dark', 'light']);
    expect(JSON.stringify(profiles.map(r => r.key))).not.toContain(p.aliceGhii);
  });

  it('leaves the role of a person whose identity only begins with the erased one', async () => {
    const s = storageOf(which), p = await people(s);
    const ext = `ext:far-${randomUUID().slice(0, 8)}`;
    const roles = { [`${p.aliceGhii}.example.org`]: 'admin', [`x${p.aliceGhii}`]: 'editor' };
    await put(s, ext, 'iam.assignments', { ...roles, [p.aliceGhii]: 'viewer' });
    await eraseOwner(s, NODE, p.alice, config);
    expect(await valueOf(s, ext, 'iam.assignments')).toEqual(roles);
  });

  it('reads every page, and writes no record that does not name the person', async () => {
    const s = storageOf(which), p = await people(s);
    const ext = `ext:many-${randomUUID().slice(0, 8)}`;
    for (let i = 0; i < 120; i++) await put(s, ext, `row.${String(i).padStart(3, '0')}`, { by: i % 60 === 59 ? p.aliceGhii : p.bobGhii });
    await eraseOwner(s, NODE, p.alice, config);
    const rows = await s.listMemory(ext, { limit: 200 });
    expect(rows).toHaveLength(120);
    expect(rows.filter(r => (r.value as { by: string }).by !== p.bobGhii).map(r => [r.key, r.version])).toEqual([['row.059', 2], ['row.119', 2]]);
    expect(rows.filter(r => r.version !== 1)).toHaveLength(2);
  });
});

describe('withoutParty', () => {
  const who = (ghii: string) => erasedNames('alice', [ghii], 'erased:1');

  it('decides the package records on a node whose id has a capital letter', () => {
    const own = who('alice@Example-Node');
    expect(withoutParty('iam.config', { ownerGhii: 'alice@Example-Node', subject: 'owner' }, own)).toEqual({ subject: 'owner' });
    expect(withoutParty('iam.assignments', { 'alice@Example-Node': 'admin', 'bob@Example-Node': 'viewer' }, own)).toEqual({ 'bob@Example-Node': 'viewer' });
    expect(withoutParty('listings', [{ id: '1', seller: 'bot#alice@Example-Node' }], own)).toEqual([]);
  });

  it('does work that follows the number of the fields that name the person', () => {
    const n = 4000;
    const value = Object.fromEntries(Array.from({ length: n }, (_, i) => [`a${i}#alice@node`, i]));
    const asked = vi.spyOn(Set.prototype, 'has');
    const out = withoutParty('scores', value, who('alice@node')) as Record<string, number>;
    const times = asked.mock.calls.length;
    asked.mockRestore();
    expect(times).toBeLessThan(4 * n);
    expect(Object.values(out)).toEqual(Object.values(value));
    expect(Object.keys(out).slice(0, 3)).toEqual(['erased:1', 'erased:1.2', 'erased:1.3']);
  });

  it('answers the same value when nothing names the person, whatever its shape', () => {
    for (const value of [null, 7, 'alice', [], { by: 'bob@node', list: [null, { alice: 1 }] }]) expect(withoutParty('listings', value, who('alice@node'))).toBe(value);
  });
});
