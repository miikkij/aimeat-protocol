/**
 * @file src/storage/providers/postgres-kysely/methods/app-purchases.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description App-marketplace purchases (AppPurchase table) for the Postgres+Kysely backend: the signed
 *   purchase receipt a buyer holds for a paid app, plus the license-validity check the fork/download gate
 *   uses. Translated 1:1 from the SQLite/Prisma implementations — appManifest is a jsonb column.
 * @version-history
 *   2026-12-27 — A list has an order of its own: a row written again moved in it.
 *   2026-12-25 — The two purchase lists read the receipt columns only, one page a call (security review portion 60, F-0346e883b7).
 *   2026-12-20 — listSingleLicenseVersions: the versions bought with a single licence, without the content.
 *   2026-12-17 — hasValidLicense takes purchasedUntil, for a licence under a former name (security review portion 25, F-14919e36d0).
 *   2026-10-15 — hasValidLicense takes the version being served: a single licence covers it only when bought at that version or later (feature-list audit #110).
 *   v1.1.0 — 2026-10-11 — A morsel is pacing, never a price: the columns priceMorsels /
 *     transactionFeeMorsels map to AppPurchaseRecord.tollMorsels / operatorShareMorsels, and the receipt's
 *     manifest snapshot is read through normalizeAppManifestPacing.
 *   v1.0.0 — 2026-07-16 — Phase 5: app-marketplace purchases on Postgres+Kysely.
 */
import type { Selectable } from 'kysely';
import type { AppPurchasePage, AppPurchaseReceipt, AppPurchaseRecord } from '../../../interface.js';
import type { AppPurchase } from '../db-types.js';
import type { PostgresKyselyStorage } from '../index.js';
import { jsonb } from '../helpers.js';
import { normalizeAppManifestPacing } from '../../../app-manifest-pacing.js';

const iso = (t: Date | string): string => (t instanceof Date ? t : new Date(t)).toISOString();

/** The columns a list reads: every one but the copy of the app (appContent, appManifest, appScreenshot). */
const RECEIPT_COLUMNS = [
  'transactionId', 'buyerGaii', 'buyerOwner', 'sellerGaii', 'sellerOwner', 'appFilename', 'appName', 'appVersionNumber',
  'licenseType', 'priceMorsels', 'transactionFeeMorsels', 'purchasedAt', 'signature', 'nodeId', 'nodePublicKey',
] as const;

function toReceipt(r: Pick<Selectable<AppPurchase>, typeof RECEIPT_COLUMNS[number]>): AppPurchaseReceipt {
  return {
    transactionId: r.transactionId, buyerGaii: r.buyerGaii, buyerOwner: r.buyerOwner,
    sellerGaii: r.sellerGaii, sellerOwner: r.sellerOwner, appFilename: r.appFilename, appName: r.appName,
    appVersionNumber: r.appVersionNumber, licenseType: r.licenseType as AppPurchaseRecord['licenseType'],
    // The 3.x column names hold the pacing amount and its operator share (ruling 2026-10-11).
    tollMorsels: r.priceMorsels, operatorShareMorsels: r.transactionFeeMorsels, purchasedAt: iso(r.purchasedAt),
    signature: r.signature, nodeId: r.nodeId, nodePublicKey: r.nodePublicKey,
  };
}

function toPurchase(r: Selectable<AppPurchase>): AppPurchaseRecord {
  return {
    ...toReceipt(r),
    appContent: r.appContent,
    appManifest: normalizeAppManifestPacing((r.appManifest ?? {}) as unknown as AppPurchaseRecord['appManifest']),
    appScreenshot: r.appScreenshot ?? undefined,
  };
}

/** One page of the receipts of one side, newest first. */
async function receiptPage(s: PostgresKyselyStorage, side: 'buyerGaii' | 'sellerGaii', gaii: string, page: AppPurchasePage): Promise<AppPurchaseReceipt[]> {
  let q = s.db.selectFrom('AppPurchase').select(RECEIPT_COLUMNS).where(side, '=', gaii);
  if (page.after) {
    const { purchasedAt, transactionId } = page.after;
    const at = new Date(purchasedAt);
    q = q.where(eb => eb.or([eb('purchasedAt', '<', at), eb.and([eb('purchasedAt', '=', at), eb('transactionId', '<', transactionId)])]));
  }
  const rows = await q.orderBy('purchasedAt', 'desc').orderBy('transactionId', 'desc')
    .limit(Math.max(1, Math.min(Math.floor(page.limit), 500))).execute();
  return rows.map(toReceipt);
}

export const appPurchaseMethods = {
  async createAppPurchase(this: PostgresKyselyStorage, record: AppPurchaseRecord): Promise<AppPurchaseRecord> {
    await this.db.insertInto('AppPurchase').values({
      transactionId: record.transactionId, buyerGaii: record.buyerGaii, buyerOwner: record.buyerOwner,
      sellerGaii: record.sellerGaii, sellerOwner: record.sellerOwner, appFilename: record.appFilename, appName: record.appName,
      appVersionNumber: record.appVersionNumber, licenseType: record.licenseType, priceMorsels: record.tollMorsels,
      transactionFeeMorsels: record.operatorShareMorsels, purchasedAt: new Date(record.purchasedAt),
      appContent: record.appContent, appManifest: jsonb(record.appManifest ?? {}), appScreenshot: record.appScreenshot ?? null,
      signature: record.signature, nodeId: record.nodeId, nodePublicKey: record.nodePublicKey,
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
    } as any).execute();
    return record;
  },
  async getAppPurchase(this: PostgresKyselyStorage, transactionId: string): Promise<AppPurchaseRecord | null> {
    const r = await this.db.selectFrom('AppPurchase').selectAll().where('transactionId', '=', transactionId).executeTakeFirst();
    return r ? toPurchase(r) : null;
  },
  async listAppPurchasesByBuyer(this: PostgresKyselyStorage, buyerGaii: string, page: AppPurchasePage): Promise<AppPurchaseReceipt[]> {
    return receiptPage(this, 'buyerGaii', buyerGaii, page);
  },
  async listAppPurchasesBySeller(this: PostgresKyselyStorage, sellerGaii: string, page: AppPurchasePage): Promise<AppPurchaseReceipt[]> {
    return receiptPage(this, 'sellerGaii', sellerGaii, page);
  },
  async hasValidLicense(this: PostgresKyselyStorage, buyerGaii: string, sellerGaii: string, filename: string, licenseType?: 'single' | 'lifetime', versionNumber?: number, purchasedUntil?: string): Promise<boolean> {
    // Only the purchases made by `purchasedUntil`, when given: a licence under a name the app had before a move.
    const until = purchasedUntil ? new Date(purchasedUntil) : null;
    // Lifetime license: any lifetime purchase of this app grants access to all versions.
    let lq = this.db.selectFrom('AppPurchase').select('transactionId')
      .where('buyerGaii', '=', buyerGaii).where('sellerGaii', '=', sellerGaii).where('appFilename', '=', filename)
      .where('licenseType', '=', 'lifetime');
    if (until) lq = lq.where('purchasedAt', '<=', until);
    const lifetime = await lq.limit(1).executeTakeFirst();
    if (lifetime) return true;
    // Single license: locked to the version bought. Given the version being served, a purchase of that
    // version or a later one is needed; a later app version needs the update service (feature-list
    // audit #110). Without a version: any purchase of this app (the purchase route's own question).
    if (!licenseType || licenseType === 'single') {
      let q = this.db.selectFrom('AppPurchase').select('transactionId')
        .where('buyerGaii', '=', buyerGaii).where('sellerGaii', '=', sellerGaii).where('appFilename', '=', filename);
      if (versionNumber !== undefined) q = q.where('appVersionNumber', '>=', versionNumber);
      if (until) q = q.where('purchasedAt', '<=', until);
      const single = await q.limit(1).executeTakeFirst();
      return !!single;
    }
    return false;
  },
  async listSingleLicenseVersions(this: PostgresKyselyStorage, sellerGaii: string, filename: string, purchasedUntil?: string): Promise<number[]> {
    let q = this.db.selectFrom('AppPurchase').select('appVersionNumber').distinct()
      .where('sellerGaii', '=', sellerGaii).where('appFilename', '=', filename).where('licenseType', '=', 'single');
    if (purchasedUntil) q = q.where('purchasedAt', '<=', new Date(purchasedUntil));
    const rows = await q.orderBy('appVersionNumber').execute();
    return rows.map(r => Number(r.appVersionNumber));
  },
};
