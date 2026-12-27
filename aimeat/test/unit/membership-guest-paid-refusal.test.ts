/**
 * @file test/unit/membership-guest-paid-refusal.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Security review portion 28, F-a8df76e4cb and coherence C1, for a membership bought without
 *   an account, against real SQLite with the card rail stubbed: a card page paid in time and brought back
 *   after the role's price changed, or after the seller stopped selling the role, is refunded (or kept as
 *   an undelivered payment when the refund fails) and the purchase is marked failed, so a second return
 *   refunds nothing again. A page that was not paid answers the refusal as before and the purchase stays
 *   open; a late page not paid answers PURCHASE_EXPIRED as before.
 * @usage pnpm exec vitest run test/unit/membership-guest-paid-refusal.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-17 — Initial (secaudit portion 28). On the code before the fix: the paid page after the
 *     price change answered PRICE_CHANGED with no collect and no refund, and the purchase stayed open.
 */
import { describe, it, expect, vi, beforeAll, afterAll, beforeEach } from 'vitest';
import { rmSync, existsSync } from 'node:fs';

const card = { id: 'com.stripe.checkout', currencies: ['EUR'], collect: vi.fn(), refund: vi.fn() };
vi.mock('../../src/commerce/payment-handlers.js', async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  getPaymentHandler: (id: string) => (id === 'com.stripe.checkout' ? card : undefined),
  listPaymentHandlers: () => [card],
}));

const { createStorage } = await import('../../src/storage/storage-factory.js');
const { PaymentError } = await import('../../src/commerce/payment-handlers.js');
const { completeGuestPurchase, NS_PURCHASE } = await import('../../src/commerce/membership-guest.js');
const { putCarryPlan } = await import('../../src/services/app-members/members.js');
type Storage = Awaited<ReturnType<typeof createStorage>>;

const SQLITE_PATH = `./test/.guest-paid-refusal-${process.pid}.db`;
const NODE = 'aimeat-test-001-club';
const SELLER = `alice@${NODE}`;
const APP = 'alice/club.html';
const PRICE = 1_000_000;
let storage: Storage;
const config = { nodeId: NODE } as never;

const sellRoles = (roles: Record<string, number>) => putCarryPlan(storage, {
  appId: APP, roles: Object.fromEntries(Object.keys({ member: 1, ...roles }).map(r => [r, []])),
  terms: Object.fromEntries(Object.keys({ member: 1, ...roles }).map(r => [r, { days: 30 }])), setBy: 'alice',
  sale: Object.fromEntries(Object.entries(roles).map(([r, amount]) => [r, { amount, currency: 'EUR', renews: false, stripePrices: [] }])),
} as never);

let n = 0;
async function openPurchase(opts: { late?: boolean; amount?: number; role?: string } = {}): Promise<{ id: string; page: string }> {
  n++;
  const id = `gm_${String(n).padStart(24, 'a')}`;
  const page = `cs_guest_${n}`;
  const created = Date.now() - (opts.late ? 24 : 1) * 3_600_000;
  const p = {
    id, appId: APP, role: opts.role ?? 'member', emailHash: 'h', emailShown: 'bob@example.com', amount: opts.amount ?? PRICE, currency: 'EUR',
    days: 30, renews: false, status: 'open', cardPages: [page],
    createdAt: new Date(created).toISOString(), expiresAt: new Date(created + 23 * 3_600_000).toISOString(),
  };
  const now = new Date().toISOString();
  await storage.setMemory({ key: `appmempur.${id}`, ownerGaii: NS_PURCHASE, value: p, visibility: 'private', tags: ['app-member'], ttlHours: null, version: 1, createdAt: now, updatedAt: now });
  return { id, page };
}
const stored = async (id: string) => (await storage.getMemory(NS_PURCHASE, `appmempur.${id}`))?.value as { status: string; failure?: string; trackingCode?: string };

beforeAll(async () => {
  storage = await createStorage({ provider: 'sqlite', sqlitePath: SQLITE_PATH });
  const data = Buffer.from('<html><body>club</body></html>');
  await storage.createApp({
    ownerGaii: SELLER, ownerName: 'alice', filename: 'club.html', versionNumber: 1,
    manifest: { name: 'club', description: 'd', version: '1.0.0', author: 'alice', category: 'tool', tags: [] } as never,
    mimeType: 'text/html', size: data.length, data, createdAt: new Date().toISOString(),
  } as never);
}, 60_000);

afterAll(async () => {
  await (storage as unknown as { close?: () => void | Promise<void> }).close?.();
  for (const suffix of ['', '-wal', '-shm']) {
    const p = SQLITE_PATH + suffix;
    if (existsSync(p)) { try { rmSync(p); } catch { /* the test's own scratch file */ } }
  }
});

beforeEach(async () => {
  card.collect.mockReset();
  card.refund.mockReset();
  card.refund.mockResolvedValue({ outcome: 'refunded' });
  await sellRoles({ member: PRICE });
});

describe('F-a8df76e4cb and C1: a guest membership\'s paid card page that will not be delivered', () => {
  it('ATTACK: a paid page brought back after the price changed is refunded and the purchase marked failed', async () => {
    const { id, page } = await openPurchase({ amount: PRICE + 1 });
    card.collect.mockResolvedValue({ trackingCode: `pi_price_${n}` });
    await expect(completeGuestPurchase(storage, config, id, page)).rejects.toMatchObject({ code: 'PRICE_CHANGED', statusCode: 409 });
    expect(card.refund).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ trackingCode: `pi_price_${n}`, amount: PRICE + 1 }));
    const after = await stored(id);
    expect(after.status).toBe('failed');
    expect(after.trackingCode).toBe(`pi_price_${n}`);
    expect(after.failure).toContain('was refunded');
    // A second return (the webhook after the person came back) refunds nothing again.
    await expect(completeGuestPurchase(storage, config, id, page)).rejects.toMatchObject({ code: 'FULFILLMENT_FAILED', statusCode: 409 });
    expect(card.refund).toHaveBeenCalledTimes(1);
    expect((await stored(id)).status).toBe('failed');
  });

  it('ATTACK: a paid page for a role the seller stopped selling is refunded', async () => {
    const { id, page } = await openPurchase({ role: 'patron' });
    card.collect.mockResolvedValue({ trackingCode: `pi_role_${n}` });
    await expect(completeGuestPurchase(storage, config, id, page)).rejects.toMatchObject({ code: 'ROLE_NOT_FOR_SALE', statusCode: 404 });
    expect(card.refund).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ trackingCode: `pi_role_${n}` }));
    expect((await stored(id)).status).toBe('failed');
  });

  it('FAILURE: a refund that does not go through is kept for the seller as an undelivered payment', async () => {
    const { id, page } = await openPurchase({ amount: PRICE + 2 });
    card.collect.mockResolvedValue({ trackingCode: `pi_kept_${n}` });
    card.refund.mockRejectedValue(new Error('the provider did not answer'));
    await expect(completeGuestPurchase(storage, config, id, page)).rejects.toMatchObject({ code: 'PRICE_CHANGED' });
    const kept = await storage.getMemory(SELLER, `commerce.undelivered.${id}`);
    expect((kept?.value as { trackingCode?: string } | undefined)?.trackingCode).toBe(`pi_kept_${n}`);
    expect((await stored(id)).failure).toContain('not returned');
  });

  it('USE KEPT: a page that was not paid answers PRICE_CHANGED as before and the purchase stays open', async () => {
    const { id, page } = await openPurchase({ amount: PRICE + 3 });
    card.collect.mockRejectedValue(new PaymentError('PAYMENT_NOT_CAPTURED', 402, 'not paid'));
    await expect(completeGuestPurchase(storage, config, id, page)).rejects.toMatchObject({
      code: 'PRICE_CHANGED', statusCode: 409, message: 'The price changed after this purchase was opened. Start it again.',
    });
    expect(card.refund).not.toHaveBeenCalled();
    expect((await stored(id)).status).toBe('open');
  });

  it('USE KEPT: a page for another purchase is refused as before, with nothing collected', async () => {
    const { id } = await openPurchase({ amount: PRICE + 4 });
    await expect(completeGuestPurchase(storage, config, id, 'cs_someone_else')).rejects.toMatchObject({ code: 'PRICE_CHANGED' });
    expect(card.collect).not.toHaveBeenCalled();
    expect((await stored(id)).status).toBe('open');
  });

  it('USE KEPT: a late page that was not paid answers PURCHASE_EXPIRED and stays open', async () => {
    const { id, page } = await openPurchase({ late: true });
    card.collect.mockRejectedValue(new PaymentError('PAYMENT_NOT_CAPTURED', 402, 'not paid'));
    await expect(completeGuestPurchase(storage, config, id, page)).rejects.toMatchObject({ code: 'PURCHASE_EXPIRED', statusCode: 409 });
    expect(card.refund).not.toHaveBeenCalled();
    expect((await stored(id)).status).toBe('open');
  });
});
