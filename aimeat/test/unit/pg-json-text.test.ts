/**
 * @file test/unit/pg-json-text.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A text with half an emoji or a NUL never fails a PostgreSQL write, and every other text
 *   is stored as it is (storage/providers/postgres-kysely/json-text.ts):
 *   - jsonText leaves a text without the two characters byte for byte as JSON.stringify writes it, a text
 *     that holds the six characters `\u0000` themselves included;
 *   - a preview cut at an emoji holds no half of it (utils/messaging.ts);
 *   - with DATABASE_URL, a memory record with each of them is stored on PostgreSQL and read back.
 * @structure jsonText · messagePreview · PostgreSQL
 * @usage cd aimeat && DATABASE_URL=postgresql://… pnpm exec vitest run test/unit/pg-json-text.test.ts
 * @version-history
 *   2026-12-30 — Initial (security review portion 98).
 */
import { describe, it, expect } from 'vitest';
import { randomUUID } from 'node:crypto';
import { jsonText } from '../../src/storage/providers/postgres-kysely/json-text.js';
import { messagePreview } from '../../src/utils/messaging.js';
import { hasLoneSurrogate } from '../../src/models/input-limits.js';
import { createStorage } from '../../src/storage/storage-factory.js';
import { requirePostgresWhenAsked } from './postgres-arm.js';

requirePostgresWhenAsked('pg-json-text');
const PG_URL = process.env.DATABASE_URL ?? '';
const HALF = '\ud83d';
const whole = [
  '她在公园里读书。床前明月光，疑是地上霜。', '𠀀𠮷 😀👩‍👩‍👧 ẍ̷̧', 'the six characters \\u0000 and \\ud83d', '\u2028 \u202e \ufeff', { 键: ['值', 1, null, true, { a: new Date(0) }] }, null, 7,
];

describe('jsonText', () => {
  it('writes what JSON.stringify writes when nothing is refused', () => {
    for (const value of whole) expect(jsonText(value)).toBe(JSON.stringify(value));
  });
  it('replaces a half pair and a NUL in values and in names, and nothing else', () => {
    expect(JSON.parse(jsonText({ [`k${HALF}`]: [`a${HALF}b`, 'x\u0000y', '😀', '\\u0000', 3] }))).toEqual({ 'k\ufffd': ['a\ufffdb', 'x\ufffdy', '😀', '\\u0000', 3] });
  });
});

describe('messagePreview', () => {
  it('ends before an emoji it cannot hold whole', () => {
    for (let n = 130; n < 145; n++) expect(hasLoneSurrogate(messagePreview(`${'a'.repeat(n)}😀😀😀😀😀😀😀😀`)), String(n)).toBe(false);
  });
});

describe.skipIf(!PG_URL)('PostgreSQL', () => {
  it('stores and reads back every one of them', async () => {
    const s = await createStorage({ provider: 'postgres-kysely', dbUrl: PG_URL });
    const alice = `alice${randomUUID().slice(0, 8)}@n`;
    const at = new Date().toISOString();
    const put = (key: string, value: unknown) => s.setMemory({ key, ownerGaii: alice, value: value as never, visibility: 'private', tags: [], ttlHours: null, version: 1, createdAt: at, updatedAt: at });
    try {
      for (const [i, value] of whole.entries()) {
        await put(`k.${i}`, value);
        expect((await s.getMemory(alice, `k.${i}`))?.value ?? null).toEqual(JSON.parse(JSON.stringify(value)));
      }
      await put('half', { title: `cut${HALF}`, nul: 'a\u0000b' });
      expect((await s.getMemory(alice, 'half'))?.value).toEqual({ title: 'cut\ufffd', nul: 'a\ufffdb' });
    } finally {
      await s.deleteAllMemory(alice);
      await (s as unknown as { close?: () => Promise<void> }).close?.();
    }
  });
});
