/**
 * @file test/unit/deep-stored-value.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A stored value nested many levels deep: the search and discovery answer it in the time a
 *   flat value of the same size takes (utils/value-text.ts), and a new record deeper than JSON_MAX_DEPTH is
 *   refused where memory records are written (services/memory/write.ts). The words of an ordinary value are
 *   the ones the two former functions gave, which this file keeps as its reference.
 *
 *   FAIL FIRST, 2026-12-30: on the old source the deep search took seconds, discovery threw, and the deep
 *   write was stored.
 * @structure the words of a value · the search · discovery without a query · the write
 * @usage cd aimeat && AIMEAT_VITEST_NO_LOCK=1 node node_modules/vitest/vitest.mjs run test/unit/deep-stored-value.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-30 — Initial (security review portion 98, V1-5 and V4-2).
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import { readerFor } from '../../src/services/classification/reader.js';
import { librarianSearch } from '../../src/services/discovery/librarian.js';
import { createMemorySource } from '../../src/services/discovery/internal/sources/memory-source.js';
import { writeMemoryRecord } from '../../src/services/memory/write.js';
import { textOfValue } from '../../src/utils/value-text.js';
import { AT, NODE, ghii, memoryRow } from './organism-content-test-kit.js';
import { cpuNow } from '../helpers/cpu-time.js';

const config = { ...loadConfig().config, nodeId: NODE } as AimeatConfig;
const REAL = '我能吞下玻璃而不傷身體 نص عربي 👩‍👩‍👧 𝒳𝒴';

/** The function as it was, for the words of an ordinary value. */
function former(value: unknown): string {
  if (value == null) return '';
  if (typeof value === 'string') return value;
  if (typeof value === 'number' || typeof value === 'boolean') return String(value);
  if (Array.isArray(value)) return value.map(former).join(' ');
  if (typeof value === 'object') {
    const v = value as Record<string, unknown>;
    if (typeof v.markdown === 'string') return v.markdown;
    return Object.values(v).map(former).join(' ');
  }
  return '';
}
const nested = (levels: number, leaf: unknown): unknown => { let v = leaf; for (let i = 0; i < levels; i++) v = [1, v]; return v; };

let s: SqliteStorage;
beforeEach(async () => {
  s = new SqliteStorage(':memory:');
  for (const name of ['alice', 'bob']) {
    await s.createOwner({ name, displayName: name, publicKey: 'pk', roles: ['owner'], createdAt: AT });
    await s.createGHII({ ghii: ghii(name), username: name, nodeId: NODE, ownerName: name, displayName: name, verificationLevel: 0, totpEnabled: false, createdAt: AT, updatedAt: AT });
  }
});
afterEach(() => { s.close(); });

describe('the words of a value', () => {
  it.each([
    [null], [undefined], [''], ['text'], [0], [false], [[]], [{}], [[[], 'a', null, [{}], 5]], [{ a: 'x', b: [1, { c: true }], d: null }],
    [{ markdown: `# ${REAL}`, other: 'left out' }], [[{ markdown: 'one' }, 'two']], [{ markdown: 5, a: REAL }], [nested(60, REAL)],
  ])('are what they were: %j', (value) => { expect(textOfValue(value)).toBe(former(value)); });

  it('a value nested past the call stack gives its words down to the limit', () => {
    expect(textOfValue({ title: 'garden', d: nested(50_000, 'far down') })).toContain('garden');
  });
});

const search = () => librarianSearch(s, config, {
  ownerName: 'alice', fanOutOwner: true, readsAll: true, viewerGaii: ghii('alice'), query: 'garden', scope: 'public',
  reader: readerFor({ storage: s, config }, { sub: 'alice', owner: 'alice', roles: ['owner'] } as never),
} as never);

describe('the search over a deep value', () => {
  it('takes time in proportion to its size, whatever its depth', async () => {
    const leaf = `garden ${'x'.repeat(980_000)}`;
    await s.setMemory(memoryRow('bob', 'notes.deep', { t: 'garden', d: nested(2000, leaf) }, { visibility: 'public' }));
    const started = cpuNow();
    const { hits } = await search();
    expect(cpuNow() - started).toBeLessThan(400);
    expect(hits.map(h => h.key)).toEqual(['notes.deep']);
  });

  it('usage: the snippet of an ordinary record is the text around the word', async () => {
    await s.setMemory(memoryRow('bob', 'notes.flat', { title: 'Plan', parts: [{ text: `${REAL} the garden opens in May` }, 7] }, { visibility: 'public' }));
    const [hit] = (await search()).hits;
    expect(hit).toMatchObject({ title: 'Plan', snippet: `Plan ${REAL} the garden opens in May 7` });
  });
});

describe('discovery without a query', () => {
  const ctx = (scope: 'public' | 'all' | 'own') => ({
    scope, filters: {}, caller: { sub: 'alice', ownerName: 'alice', gaii: ghii('alice'), scopes: [], isOwnerSession: true, isApp: false, isEcosystem: false },
    reader: readerFor({ storage: s, config }, { sub: 'alice', owner: 'alice', roles: ['owner'] } as never), readerAuth: null,
  }) as never;

  it.each([['public'], ['own']] as const)('scope %s: a deeply nested text and a good record are both entries', async (scope) => {
    const holder = scope === 'public' ? 'bob' : 'alice';
    await s.setMemory(memoryRow(holder, 'notes.nested', `${'['.repeat(40_000)}${']'.repeat(40_000)}`, { visibility: 'public' }));
    await s.setMemory(memoryRow(holder, 'notes.good', { rows: ['first', { words: REAL }] }, { visibility: 'public' }));
    const source = createMemorySource(s, config);
    const rows = await source.enumerate(ctx(scope));
    const entries = rows.map(r => source.toEntry(r, ctx(scope)));
    rows.forEach(r => source.textOf!(r, ctx(scope)));
    expect(entries.map(e => e.id).sort()).toEqual(['notes.good', 'notes.nested']);
    // A structured record without a description still gets one from its text.
    expect(entries.find(e => e.id === 'notes.good')!.description).toBe(`first ${REAL}`);
  });
});

describe('writing a memory record', () => {
  const caller = { principal: ghii('alice'), targetGaii: ghii('alice'), roles: ['owner'], scopes: [] } as never;
  const write = (value: unknown, more: Record<string, unknown> = {}) =>
    writeMemoryRecord({ storage: s, config } as never, caller, { key: 'notes.a', value, visibility: 'private', pipeline: 'test', ...more } as never);

  it('a value deeper than the limit is refused and nothing is stored', async () => {
    expect(await write(nested(201, 1))).toMatchObject({ ok: false, status: 400, code: 'VALIDATION_ERROR' });
    expect(await s.getMemory(ghii('alice'), 'notes.a')).toBeNull();
  });

  it('usage: a value at the limit is stored, and an older deep record keeps its changes of level', async () => {
    expect(await write(nested(200, REAL))).toMatchObject({ ok: true });
    const old = nested(900, 'old');
    await s.setMemory(memoryRow('alice', 'notes.old', old));
    const kept = await write(old, { key: 'notes.old', valueUnchanged: true, tags: ['kept'] });
    expect(kept).toMatchObject({ ok: true });
    expect((await s.getMemory(ghii('alice'), 'notes.old'))!.tags).toEqual(['kept']);
  });
});
