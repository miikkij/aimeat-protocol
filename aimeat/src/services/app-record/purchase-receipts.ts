/**
 * @file src/services/app-record/purchase-receipts.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Every purchase or sale of one account, read from the store page by page. The store's two
 *   lists answer at most one page a call and never the copy of the app a receipt keeps; the callers that
 *   owe the person all of their rows (GET /v1/app-store/purchases, GET /v1/app-store/sales, the account
 *   export) read them here, so none of them holds a loop of its own. One receipt with the app in it is
 *   storage.getAppPurchase.
 * @structure purchaseReceiptsOf(storage, side, gaii)
 * @usage const bought = await purchaseReceiptsOf(storage, 'buyer', 'alice@node');
 * @version-history
 *   v1.0.0 — 2026-12-25 — Initial (security review portion 60, F-0346e883b7).
 */
import type { Storage, AppPurchaseReceipt } from '../../storage/interface.js';

const PAGE = 500;

/** All receipts where `gaii` is the buyer or the seller, newest first. */
export async function purchaseReceiptsOf(storage: Storage, side: 'buyer' | 'seller', gaii: string): Promise<AppPurchaseReceipt[]> {
  const out: AppPurchaseReceipt[] = [];
  for (let after: { purchasedAt: string; transactionId: string } | undefined; ;) {
    const opts = { limit: PAGE, ...(after ? { after } : {}) };
    const page = side === 'buyer' ? await storage.listAppPurchasesByBuyer(gaii, opts) : await storage.listAppPurchasesBySeller(gaii, opts);
    out.push(...page);
    if (page.length < PAGE) return out;
    const last = page[page.length - 1]!;
    after = { purchasedAt: last.purchasedAt, transactionId: last.transactionId };
  }
}
