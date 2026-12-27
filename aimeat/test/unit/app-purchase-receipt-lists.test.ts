/**
 * @file test/unit/app-purchase-receipt-lists.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The lists of an account's purchases and sales (security review portion 60, F-0346e883b7),
 *   on SQLite and, when DATABASE_URL is set, on PostgreSQL. A listed row names the receipt and carries no
 *   copy of the app, its manifest or its screenshot; one read is at most 500 rows; the caller that needs
 *   every row (GET /v1/app-store/purchases and /sales, the account export) gets them all, page by page,
 *   each once and newest first; and one receipt read by its id still carries the app.
 * @usage cd aimeat && pnpm exec vitest run test/unit/app-purchase-receipt-lists.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-25 — Initial. Red on the old code: every listed row carried the app's content, and
 *     the read had no limit.
 */
import { describe, it, expect } from 'vitest';
import { randomUUID } from 'node:crypto';
import { requirePostgresWhenAsked } from './postgres-arm.js';
import { twoProviders, type TestStorage } from './erasure-test-kit.js';
import type { AppPurchaseRecord } from '../../src/storage/interface.js';
import { purchaseReceiptsOf } from '../../src/services/app-record/purchase-receipts.js';
import { exportExtraSections } from '../../src/services/owner-export/internal/export-sections.js';

requirePostgresWhenAsked('app-purchase-receipt-lists');
const { names, storageOf } = twoProviders(['sqlite', ...(process.env.DATABASE_URL ? ['postgres-kysely'] : [])]);
const NODE = 'node-test';
const CONTENT = Buffer.from('<p>the whole app</p>').toString('base64');

async function buy(s: TestStorage, buyer: string, seller: string, at: string, id = `mktx_${randomUUID()}`): Promise<string> {
  const p: AppPurchaseRecord = {
    transactionId: id, buyerGaii: `${buyer}@${NODE}`, buyerOwner: buyer, sellerGaii: `${seller}@${NODE}`, sellerOwner: seller,
    appFilename: 'paid.html', appName: 'Paid', appVersionNumber: 2, licenseType: 'single', tollMorsels: 7, operatorShareMorsels: 1,
    purchasedAt: at, appContent: CONTENT, appManifest: { name: 'Paid' } as never, appScreenshot: CONTENT, signature: 'sig', nodeId: NODE, nodePublicKey: 'key',
  };
  await s.createAppPurchase(p);
  return id;
}
const pair = () => { const t = randomUUID().slice(0, 8); return { buyer: `alice${t}`, seller: `bob${t}` }; };
const at = (minute: number) => new Date(Date.UTC(2026, 11, 1, 0, minute)).toISOString();

describe.each(names)('the lists of purchases and sales: %s', which => {
  it('a listed row carries the receipt and no copy of the app; the receipt read by its id carries it', async () => {
    const s = storageOf(which);
    const { buyer, seller } = pair();
    const id = await buy(s, buyer, seller, at(1));
    const [bought] = await s.listAppPurchasesByBuyer(`${buyer}@${NODE}`, { limit: 10 });
    const [sold] = await s.listAppPurchasesBySeller(`${seller}@${NODE}`, { limit: 10 });
    for (const row of [bought!, sold!]) {
      expect(row).toEqual({
        transactionId: id, buyerGaii: `${buyer}@${NODE}`, buyerOwner: buyer, sellerGaii: `${seller}@${NODE}`, sellerOwner: seller,
        appFilename: 'paid.html', appName: 'Paid', appVersionNumber: 2, licenseType: 'single', tollMorsels: 7, operatorShareMorsels: 1,
        purchasedAt: at(1), signature: 'sig', nodeId: NODE, nodePublicKey: 'key',
      });
    }
    const whole = await s.getAppPurchase(id);
    expect([whole?.appContent, whole?.appScreenshot, whole?.appManifest.name]).toEqual([CONTENT, CONTENT, 'Paid']);
  });

  it('one read is a page, and the pages together are every row once, newest first', async () => {
    const s = storageOf(which);
    const { buyer, seller } = pair();
    // Five of the seven were taken in the same moment, so the page has to end inside one.
    const ids: string[] = [];
    for (const n of [1, 2, 2, 2, 2, 2, 3]) ids.push(await buy(s, buyer, seller, at(n)));
    const gaii = `${buyer}@${NODE}`;
    expect(await s.listAppPurchasesByBuyer(gaii, { limit: 3 })).toHaveLength(3);
    expect(await s.listAppPurchasesByBuyer(gaii, { limit: -1 })).toHaveLength(1);
    const seen: Array<{ transactionId: string; purchasedAt: string }> = [];
    for (let after: { purchasedAt: string; transactionId: string } | undefined; ;) {
      const page = await s.listAppPurchasesBySeller(`${seller}@${NODE}`, { limit: 3, ...(after ? { after } : {}) });
      seen.push(...page);
      if (page.length < 3) break;
      after = page[page.length - 1]!;
    }
    expect(seen.map(r => r.transactionId).sort()).toEqual([...ids].sort());
    expect(seen.map(r => r.purchasedAt)).toEqual([at(3), at(2), at(2), at(2), at(2), at(2), at(1)]);
  });

  it('use kept: the caller that lists all gets all 501 rows, and so does the account export', async () => {
    const s = storageOf(which);
    const { buyer, seller } = pair();
    for (let n = 0; n < 501; n++) await buy(s, buyer, seller, at(n));
    expect(await s.listAppPurchasesByBuyer(`${buyer}@${NODE}`, { limit: 100_000 })).toHaveLength(500);
    expect(await purchaseReceiptsOf(s, 'buyer', `${buyer}@${NODE}`)).toHaveLength(501);
    expect(await purchaseReceiptsOf(s, 'seller', `${seller}@${NODE}`)).toHaveLength(501);
    expect(await purchaseReceiptsOf(s, 'buyer', `${seller}@${NODE}`)).toEqual([]);
    const { app_purchases } = await exportExtraSections(s, `${buyer}@${NODE}`, []);
    expect(app_purchases).toHaveLength(501);
    expect(app_purchases[0]).toMatchObject({ app_filename: 'paid.html', seller_gaii: `${seller}@${NODE}`, toll_morsels: 7, purchased_at: at(500) });
  }, 60_000);
});
