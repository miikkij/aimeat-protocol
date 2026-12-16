/**
 * @file test/unit/data-wallet-embed-apps.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The Data wallet's section "Applications you allowed" (public/views/profile/data-wallet/
 *   embed-apps.js) turns the person's memory records `embed.<host>` into rows with embedRowOf(item):
 *   the application's address, what it may do, when it was allowed, how many items it keeps, their
 *   size and the newest change. A record that fails the shape check of the embed library
 *   (src/static/sdk-libs/embed/record.js isRecord) gives no row, and embedRowsOf keeps only the
 *   person's own records.
 * @version-history
 *   v1.0.1 — 2026-12-16 — Types follow the current code (check:test-types back to its baseline).
 *   v1.0.0 — 2026-12-15 — Initial.
 */
import { describe, it, expect, vi } from 'vitest';
// @ts-expect-error a served library's ESM source, JSDoc-typed, with no declaration file
import { isRecord } from '../../src/static/sdk-libs/embed/record.js';

vi.mock('/js/api.js', () => ({ apiGet: vi.fn(), apiPost: vi.fn(), apiPut: vi.fn(), apiDelete: vi.fn(), api: vi.fn() }));

// @ts-expect-error a browser module under public/ with no declaration file
const { embedRowOf, embedRowsOf, isEmbedRecord } = await import('../../public/views/profile/data-wallet/embed-apps.js');

const record = (over: Record<string, unknown> = {}) => ({
  app: 'https://powersticks.msc.example',
  id: 'p-1',
  granted: ['identity', 'data'],
  grantedAt: '2026-12-10T08:00:00.000Z',
  items: {
    save: { value: { level: 3 }, updatedAt: '2026-12-12T09:00:00.000Z' },
    name: { value: 'Ä', updatedAt: '2026-12-14T10:00:00.000Z' },
  },
  ...over,
});
const item = (value: unknown, over: Record<string, unknown> = {}) => ({
  key: 'embed.powersticks.msc.example', owner_gaii: 'alice@node-a', version: 4, value, ...over,
});

describe('embedRowOf', () => {
  it('reads the address, the permissions, the items with their size and the newest change', () => {
    const r = embedRowOf(item(record()));
    expect(r).toMatchObject({
      key: 'embed.powersticks.msc.example', host: 'powersticks.msc.example', address: 'https://powersticks.msc.example/',
      granted: ['identity', 'data'], grantedAt: '2026-12-10T08:00:00.000Z', items: 2, newest: '2026-12-14T10:00:00.000Z', version: 4,
    });
    // UTF-8 bytes of each item's value as JSON, as AIMEAT.embed.grants() counts them: {"level":3} is 11, "Ä" is 4.
    expect(r!.bytes).toBe(15);
    expect(r!.record).toEqual(record());
  });

  it('gives a record with no items and no permission left', () => {
    const r = embedRowOf(item(record({ granted: [], items: {} })));
    expect(r).toMatchObject({ granted: [], items: 0, bytes: 0, newest: '' });
  });

  it('builds the address from the key when the record names no https origin', () => {
    expect(embedRowOf(item(record({ app: 'not an origin' })))!.address).toBe('https://powersticks.msc.example/');
  });

  it('gives no row for a value that fails the shape check, the same as record.js isRecord', () => {
    const bad = [
      null, 'text', [], { app: 'https://a.example', id: 'x', granted: 'identity', items: {} },
      { app: 'https://a.example', granted: [], items: {} }, { app: 'https://a.example', id: 'x', granted: [], items: [] },
    ];
    for (const v of bad) {
      expect(isRecord(v)).toBe(false);
      expect(isEmbedRecord(v)).toBe(false);
      expect(embedRowOf(item(v))).toBeNull();
    }
    expect(isEmbedRecord(record())).toBe(isRecord(record()));
  });

  it('gives no row for a key outside embed. or with no host', () => {
    expect(embedRowOf(item(record(), { key: 'notes.embed.x' }))).toBeNull();
    expect(embedRowOf(item(record(), { key: 'embed.' }))).toBeNull();
  });
});

describe('embedRowsOf', () => {
  it('keeps the person\'s own records only, sorted by address', () => {
    const rows = embedRowsOf([
      item(record({ app: 'https://zeta.msc.example' }), { key: 'embed.zeta.msc.example' }),
      item(record({ app: 'https://alpha.msc.example' }), { key: 'embed.alpha.msc.example' }),
      item(record(), { key: 'embed.agent.msc.example', owner_gaii: 'claude#alice@node-a' }),
      item({ broken: true }, { key: 'embed.broken.msc.example' }),
    ]);
    expect(rows.map((r: { host: string }) => r.host)).toEqual(['alpha.msc.example', 'zeta.msc.example']);
    expect(embedRowsOf(null)).toEqual([]);
  });
});
