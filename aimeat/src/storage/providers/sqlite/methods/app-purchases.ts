/**
 * @file src/storage/providers/sqlite/methods/app-purchases.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description SQLite methods for the domain of postgres-kysely/methods/app-purchases.ts
 *   (appPurchaseMethods), so a fix in one provider finds its twin by file name. Bodies moved verbatim from
 *   the files named in the version history; bound to SqliteStorage via the prototype merge in ../index.ts.
 * @structure appPurchaseMethods
 * @usage Object.assign(SqliteStorage.prototype, appPurchaseMethods) in ../index.ts
 * @version-history
 *   2026-12-25 — The two purchase lists read the receipt columns only, one page a call (security review portion 60, F-0346e883b7).
 *   2026-12-20 — listSingleLicenseVersions: the versions bought with a single licence, without the content.
 *   2026-12-17 — hasValidLicense takes purchasedUntil, for a licence under a former name (security review portion 25, F-14919e36d0).
 *   2026-10-15 — hasValidLicense takes the version being served: a single licence covers it only when bought at that version or later (feature-list audit #110).
 *   v1.1.0 — 2026-10-11 — A morsel is pacing, never a price: the columns priceMorsels /
 *     transactionFeeMorsels map to AppPurchaseRecord.tollMorsels / operatorShareMorsels, and the receipt's
 *     manifest snapshot is read through normalizeAppManifestPacing.
 *   v1.0.0 — 2026-10-05 — createAppPurchase, getAppPurchase, listAppPurchasesByBuyer,
 *     listAppPurchasesBySeller, hasValidLicense, deserializeAppPurchase moved here from apps.ts so the file
 *     mirrors postgres-kysely/methods/app-purchases.ts (secaudit 2026-10, M8).
 */
import type { AppPurchasePage, AppPurchaseReceipt, AppPurchaseRecord } from '../../../interface.js';
import type { SqliteStorage } from '../index.js';
import { normalizeAppManifestPacing } from '../../../app-manifest-pacing.js';

/** The columns a list reads: every one but the copy of the app (appContent, appManifest, appScreenshot). */
const RECEIPT_COLUMNS = [
  'transactionId', 'buyerGaii', 'buyerOwner', 'sellerGaii', 'sellerOwner', 'appFilename', 'appName', 'appVersionNumber',
  'licenseType', 'priceMorsels', 'transactionFeeMorsels', 'purchasedAt', 'signature', 'nodeId', 'nodePublicKey',
].join(', ');

function toReceipt(row: Record<string, unknown>): AppPurchaseReceipt {
  return {
    transactionId: row.transactionId as string,
    buyerGaii: row.buyerGaii as string,
    buyerOwner: row.buyerOwner as string,
    sellerGaii: row.sellerGaii as string,
    sellerOwner: row.sellerOwner as string,
    appFilename: row.appFilename as string,
    appName: row.appName as string,
    appVersionNumber: row.appVersionNumber as number,
    licenseType: row.licenseType as 'single' | 'lifetime',
    tollMorsels: row.priceMorsels as number,
    operatorShareMorsels: row.transactionFeeMorsels as number,
    purchasedAt: row.purchasedAt as string,
    signature: row.signature as string,
    nodeId: row.nodeId as string,
    nodePublicKey: row.nodePublicKey as string,
  };
}

/** One page of the receipts of one side, newest first. */
function receiptPage(s: SqliteStorage, side: 'buyerGaii' | 'sellerGaii', gaii: string, page: AppPurchasePage): AppPurchaseReceipt[] {
  const after = page.after ? ' AND (purchasedAt < ? OR (purchasedAt = ? AND transactionId < ?))' : '';
  const params = page.after ? [page.after.purchasedAt, page.after.purchasedAt, page.after.transactionId] : [];
  const rows = s.db.prepare(`SELECT ${RECEIPT_COLUMNS} FROM app_purchases WHERE ${side} = ?${after} ORDER BY purchasedAt DESC, transactionId DESC LIMIT ?`)
    .all(gaii, ...params, Math.max(1, Math.min(Math.floor(page.limit), 500))) as Record<string, unknown>[];
  return rows.map(toReceipt);
}

export const appPurchaseMethods = {

  // ── App Marketplace (purchase receipts) ──

  async createAppPurchase(this: SqliteStorage, record: AppPurchaseRecord): Promise<AppPurchaseRecord> {
    this.db.prepare(`INSERT INTO app_purchases (transactionId, buyerGaii, buyerOwner, sellerGaii, sellerOwner, appFilename, appName, appVersionNumber, licenseType, priceMorsels, transactionFeeMorsels, purchasedAt, appContent, appManifest, appScreenshot, signature, nodeId, nodePublicKey) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(
      record.transactionId, record.buyerGaii, record.buyerOwner,
      record.sellerGaii, record.sellerOwner, record.appFilename,
      record.appName, record.appVersionNumber, record.licenseType,
      // The 3.x column names hold the pacing amount and its operator share (ruling 2026-10-11).
      record.tollMorsels, record.operatorShareMorsels, record.purchasedAt,
      record.appContent, JSON.stringify(record.appManifest),
      record.appScreenshot ?? null, record.signature,
      record.nodeId, record.nodePublicKey,
    );
    return record;
  },

  async getAppPurchase(this: SqliteStorage, transactionId: string): Promise<AppPurchaseRecord | null> {
    const row = this.db.prepare('SELECT * FROM app_purchases WHERE transactionId = ?').get(transactionId) as Record<string, unknown> | undefined;
    return row ? this.deserializeAppPurchase(row) : null;
  },

  async listAppPurchasesByBuyer(this: SqliteStorage, buyerGaii: string, page: AppPurchasePage): Promise<AppPurchaseReceipt[]> {
    return receiptPage(this, 'buyerGaii', buyerGaii, page);
  },

  async listAppPurchasesBySeller(this: SqliteStorage, sellerGaii: string, page: AppPurchasePage): Promise<AppPurchaseReceipt[]> {
    return receiptPage(this, 'sellerGaii', sellerGaii, page);
  },

  async hasValidLicense(this: SqliteStorage, buyerGaii: string, sellerGaii: string, filename: string, licenseType?: 'single' | 'lifetime', versionNumber?: number, purchasedUntil?: string): Promise<boolean> {
    // Only the purchases made by `purchasedUntil`, when given: a licence under a name the app had before a
    // move. purchasedAt is stored as ISO 8601 text, which compares in time order.
    const until = purchasedUntil ? ' AND purchasedAt <= ?' : '';
    const at = purchasedUntil ? [purchasedUntil] : [];
    // Lifetime license: any purchase of this app grants access to all versions
    const lifetime = this.db.prepare(`SELECT 1 FROM app_purchases WHERE buyerGaii = ? AND sellerGaii = ? AND appFilename = ? AND licenseType = ?${until} LIMIT 1`).get(buyerGaii, sellerGaii, filename, 'lifetime', ...at) as Record<string, unknown> | undefined;
    if (lifetime) return true;
    // Single license: locked to the version bought. Given the version being served, a purchase of that
    // version or a later one is needed; a later app version needs the update service (feature-list
    // audit #110). Without a version: any purchase of this app (the purchase route's own question).
    if (!licenseType || licenseType === 'single') {
      const single = (versionNumber !== undefined
        ? this.db.prepare(`SELECT 1 FROM app_purchases WHERE buyerGaii = ? AND sellerGaii = ? AND appFilename = ? AND appVersionNumber >= ?${until} LIMIT 1`).get(buyerGaii, sellerGaii, filename, versionNumber, ...at)
        : this.db.prepare(`SELECT 1 FROM app_purchases WHERE buyerGaii = ? AND sellerGaii = ? AND appFilename = ?${until} LIMIT 1`).get(buyerGaii, sellerGaii, filename, ...at)) as Record<string, unknown> | undefined;
      return !!single;
    }
    return false;
  },

  async listSingleLicenseVersions(this: SqliteStorage, sellerGaii: string, filename: string, purchasedUntil?: string): Promise<number[]> {
    const until = purchasedUntil ? ' AND purchasedAt <= ?' : '';
    const rows = this.db.prepare(`SELECT DISTINCT appVersionNumber FROM app_purchases WHERE sellerGaii = ? AND appFilename = ? AND licenseType = ?${until}`)
      .all(sellerGaii, filename, 'single', ...(purchasedUntil ? [purchasedUntil] : [])) as Array<{ appVersionNumber: number }>;
    return rows.map(r => Number(r.appVersionNumber));
  },

  deserializeAppPurchase(this: SqliteStorage, row: Record<string, unknown>): AppPurchaseRecord {
    const record: AppPurchaseRecord = {
      ...toReceipt(row),
      appContent: row.appContent as string,
      appManifest: normalizeAppManifestPacing(JSON.parse((row.appManifest as string) || '{}')),
    };
    if (row.appScreenshot) record.appScreenshot = row.appScreenshot as string;
    return record;
  },
};
