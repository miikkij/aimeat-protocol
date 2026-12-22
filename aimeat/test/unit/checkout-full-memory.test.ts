/**
 * @file test/unit/checkout-full-memory.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A buyer or a seller whose memory is full still buys, pays and sells: the records of a
 *   purchase are the node's own bookkeeping (services/quota/purchase-records.ts). An ordinary write past
 *   the quota is refused as before, and a full account opens a bounded size of checkouts in a day, so a
 *   checkout is no free storage. The real session service and SQLite run; Stripe is a fake.
 * @usage cd aimeat && pnpm exec vitest run test/unit/checkout-full-memory.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-22 — Initial (security review portion 34).
 */
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { fakeStripe } from '../helpers/fake-stripe.js';

const stripe = fakeStripe();
vi.mock('../../src/utils/url-validator.js', async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  safeFetch: (url: string, init: RequestInit) => stripe.fetch(url, init),
}));

const { checkoutShop, orderOf, recordOf, ALICE, BOB } = await import('../helpers/checkout-fixture.js');
const { completeSession, createSession, updateSessionItems, removeSession } = await import('../../src/commerce/session-service.js');
const { memoryCeilings } = await import('../../src/services/memory/ceilings.js');
type Shop = Awaited<ReturnType<typeof checkoutShop>>;

const KB = 1024;
const MB = 1024 * KB;
const SPT = 'com.stripe.spt';
let shop: Shop;

/** Fill an account's memory past the quota, without a write the quota would judge. */
async function fill(ghii: string): Promise<void> {
  const at = new Date().toISOString();
  await shop.storage.setMemory({ key: 'notes.all', ownerGaii: ghii, value: 'x'.repeat(MB + KB) as never, visibility: 'private', tags: [], ttlHours: null, version: 1, createdAt: at, updatedAt: at });
}
/** The answer to an ordinary memory write of one account. */
const ordinary = async (ghii: string) => (await memoryCeilings({ storage: shop.storage, config: shop.config }, ghii, [{ key: 'notes.more', value: 'one more note' }])).ok;
const openWith = (bytes: number) => createSession(shop.storage, shop.config, {
  buyerOwner: 'bob', buyerIdentity: BOB, currency: 'EUR', items: [{ kind: 'unit-thing', offer_id: 'book', input: { text: 'x'.repeat(bytes) } }] as never,
});
const refusalOf = (p: Promise<unknown>) => p.then(() => null, (e: { code?: string; statusCode?: number; message: string }) => ({ code: e.code, status: e.statusCode, message: e.message }));

beforeEach(async () => {
  stripe.reset();
  shop = await checkoutShop();
  shop.config.memoryQuotaMb = 1;
});

describe('a purchase of an account whose memory is full', () => {
  it('is opened, changed and paid, and the seller, whose memory is full too, has the order', async () => {
    await fill(BOB);
    await fill(ALICE);
    expect([await ordinary(BOB), await ordinary(ALICE)]).toEqual([false, false]);
    const s = await shop.open(['book']);
    const changed = await updateSessionItems(shop.storage, shop.config, s, [{ kind: 'unit-thing', offer_id: 'book' }, { kind: 'unit-thing', offer_id: 'pen' }] as never);
    expect(changed.items).toHaveLength(2);
    expect((await completeSession(shop.storage, shop.config, await shop.read(s.id), SPT, 'pm_card')).status).toBe('completed');
    expect(shop.delivered).toEqual(['book', 'pen']);
    expect(stripe.held()).toBe(1000);
    expect((await orderOf(shop.storage, ALICE, s.id))?.status).toBe('completed');
  });

  it('that cannot be delivered or returned is kept for the seller, whose memory is full', async () => {
    await fill(BOB);
    await fill(ALICE);
    const s = await shop.open(['book']);
    shop.broken.set('book', 'the press stopped');
    stripe.failures.push({ match: /POST refunds/, how: 'refuse', times: 1 });
    expect(await refusalOf(completeSession(shop.storage, shop.config, await shop.read(s.id), SPT, 'pm_card'))).toMatchObject({ code: 'FULFILLMENT_FAILED' });
    expect(await recordOf(shop.storage, ALICE, 'commerce.undelivered.')).toMatchObject([{ status: 'open' }]);
  });

  it('at the key limit is opened as well', async () => {
    shop.config.memoryQuotaMb = 10;
    shop.config.memoryMaxKeysPerAgent = 1;
    await fill(BOB);
    expect(await ordinary(BOB)).toBe(false);
    expect((await shop.open(['book'])).status).toBe('open');
  });
});

describe('a checkout is no free storage', () => {
  beforeEach(async () => { shop.config.memoryMaxValueSizeKb = 64; await fill(BOB); });

  it('a full account opens two memory values of checkouts in a day, then is refused in words that say what to do', async () => {
    const first = await openWith(60 * KB);
    await openWith(60 * KB);
    const refused = await refusalOf(openWith(60 * KB));
    expect(refused).toMatchObject({ code: 'QUOTA_EXCEEDED', status: 413 });
    expect(refused!.message).toMatch(/memory is full.*removed ones too, take \d+ kB of the 128 kB kept for purchases.*Nothing was stored\. Send smaller inputs, or remove something from your memory/s);
    expect(await recordOf(shop.storage, BOB, 'commerce.session.')).toHaveLength(2);
    // An ordinary checkout still fits beside them. Removing one does not start the day again; making
    // room in the memory does.
    expect((await shop.open(['book'])).status).toBe('open');
    await removeSession(shop.storage, BOB, first.id);
    expect(await refusalOf(openWith(60 * KB))).toMatchObject({ code: 'QUOTA_EXCEEDED' });
    await shop.storage.deleteMemory(BOB, 'notes.all', BOB);
    await shop.storage.purgeBinnedMemory(BOB, ['notes.all']);
    expect((await openWith(60 * KB)).status).toBe('open');
  });

  it('checkouts opened at the same moment share the day\'s room', async () => {
    const out = await Promise.all(Array.from({ length: 6 }, () => refusalOf(openWith(60 * KB))));
    expect(out.filter(o => o === null)).toHaveLength(2);
  });

  it('a free checkout stores a large input as an ordinary write does; its small record needs no room', async () => {
    shop.prices.set('book', 0);
    const refused = await refusalOf(openWith(20 * KB));
    expect(refused).toMatchObject({ code: 'QUOTA_EXCEEDED', status: 413 });
    expect(refused!.message).toMatch(/^This checkout is free, and what you send with it is kept in your memory\. Memory quota exceeded: .*Or send a smaller input\.$/s);
    const s = await openWith(1 * KB);
    expect((await completeSession(shop.storage, shop.config, await shop.read(s.id))).status).toBe('completed');
    // A paid checkout made free by a change does not carry its large input along.
    shop.prices.set('book', 5_000_000);
    const paid = await openWith(20 * KB);
    shop.prices.set('book', 0);
    const items = [{ kind: 'unit-thing', offer_id: 'book', input: { text: 'x'.repeat(19 * KB) } }] as never;
    expect(await refusalOf(updateSessionItems(shop.storage, shop.config, paid, items))).toMatchObject({ code: 'QUOTA_EXCEEDED' });
    // With room, the same free checkout is stored and kept.
    shop.config.memoryQuotaMb = 10;
    const large = await openWith(20 * KB);
    expect((await completeSession(shop.storage, shop.config, await shop.read(large.id))).status).toBe('completed');
  });

  it('a change of a checkout answers to the same size', async () => {
    await openWith(60 * KB);
    const s = await openWith(10 * KB);
    const items = (kb: number) => [{ kind: 'unit-thing', offer_id: 'book', input: { text: 'x'.repeat(kb * KB) } }] as never;
    expect((await updateSessionItems(shop.storage, shop.config, s, items(60))).items).toHaveLength(1);
    await shop.open(['book']);
    await shop.open(['book', 'pen']);
    await openWith(1 * KB);
    expect(await refusalOf(openWith(8 * KB))).toMatchObject({ code: 'QUOTA_EXCEEDED' });
  });

  it('USE: the checkouts of the days before do not count, and an account with room is not asked', async () => {
    const a = await openWith(60 * KB);
    const b = await openWith(60 * KB);
    const yesterday = new Date(Date.now() - 25 * 3_600_000).toISOString();
    for (const s of [a, b]) {
      const rec = (await shop.storage.getMemory(BOB, `commerce.session.${s.id}`))!;
      await shop.storage.deleteMemory(BOB, rec.key, BOB);
      await shop.storage.setMemory({ ...rec, createdAt: yesterday, ttlHours: null });
    }
    expect((await openWith(60 * KB)).status).toBe('open');
    shop.config.memoryQuotaMb = 10;
    for (let i = 0; i < 4; i++) expect((await openWith(60 * KB)).status).toBe('open');
  });
});
