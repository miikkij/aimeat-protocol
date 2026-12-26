/**
 * @file test/unit/checkout-room-near-quota.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Checkouts opened at one moment in an account that is near its quota, and not past it,
 *   share the room that is left (security review portion 72, F-1ce80856da): together they store what they
 *   store one after another. The use kept: an account with room opens all of them at once, and an account
 *   whose bin is full still buys. The real session service and SQLite run; no payment is made.
 * @usage cd aimeat && pnpm exec vitest run test/unit/checkout-room-near-quota.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-26 — Initial (security review portion 72, F-1ce80856da).
 */
import { beforeEach, describe, expect, it } from 'vitest';
import { checkoutShop, recordOf, BOB } from '../helpers/checkout-fixture.js';
import { createSession } from '../../src/commerce/session-service.js';

const KB = 1024;
let shop: Awaited<ReturnType<typeof checkoutShop>>;

const put = async (key: string, bytes: number): Promise<void> => {
  const at = new Date().toISOString();
  await shop.storage.setMemory({ key, ownerGaii: BOB, value: 'x'.repeat(bytes) as never, visibility: 'private', tags: [], ttlHours: null, version: 1, createdAt: at, updatedAt: at });
};
/** Open one checkout with an input of this size: null when it was opened, otherwise the code of the refusal. */
const open = (bytes: number): Promise<string | null> => createSession(shop.storage, shop.config, {
  buyerOwner: 'bob', buyerIdentity: BOB, currency: 'EUR', items: [{ kind: 'unit-thing', offer_id: 'book', input: { text: 'x'.repeat(bytes) } }] as never,
}).then(() => null, (e: { code?: string }) => e.code ?? 'ERROR');
const stored = async (): Promise<number> => (await recordOf(shop.storage, BOB, 'commerce.session.')).length;

beforeEach(async () => {
  shop = await checkoutShop();
  shop.config.memoryQuotaMb = 1;
  shop.config.memoryMaxValueSizeKb = 64;
});

describe('checkouts of one account at one moment', () => {
  it('near the quota they store together what they store one after another', async () => {
    await put('notes.all', 870 * KB);
    const out = await Promise.all(Array.from({ length: 12 }, () => open(60 * KB)));
    expect(out.filter((c) => c === null)).toHaveLength(2);
    expect(out.filter((c) => c === 'QUOTA_EXCEEDED')).toHaveLength(10);
    expect(await stored()).toBe(2);
    expect(await open(60 * KB)).toBe('QUOTA_EXCEEDED');
  });

  it('use kept: with room, all of them are opened, and small ones near the quota too', async () => {
    shop.config.memoryQuotaMb = 10;
    expect(await Promise.all(Array.from({ length: 12 }, () => open(60 * KB)))).toEqual(Array(12).fill(null));
    shop.config.memoryQuotaMb = 1;
    expect(await Promise.all(Array.from({ length: 12 }, () => open(200)))).toEqual(Array(12).fill(null));
    expect(await stored()).toBe(24);
  });

  it('use kept: an account whose bin holds more than a quota still opens a checkout', async () => {
    shop.config.memoryMaxValueSizeKb = 1024;
    for (const i of [1, 2]) { await put(`old.${i}`, 900 * KB); await shop.storage.deleteMemory(BOB, `old.${i}`, BOB); }
    await put('notes.all', 600 * KB);
    expect(await open(60 * KB)).toBeNull();
    expect((await shop.storage.listBinnedMemory(BOB, { prefix: 'old.', limit: 10 })).length).toBe(2);
  });
});
