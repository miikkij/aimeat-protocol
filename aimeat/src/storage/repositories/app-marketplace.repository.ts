/**
 * @file src/storage/repositories/app-marketplace.repository.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Storage-interface contract for the app marketplace: records and queries app-purchase
 *   transactions and checks whether a buyer holds a valid (single/lifetime) license for a seller's app.
 *
 * @structure
 *   - AppMarketplaceRepository: interface implemented per backend (SQLite/Prisma)
 *   - createAppPurchase / getAppPurchase / listAppPurchasesByBuyer|BySeller: purchase persistence + lookup
 *   - hasValidLicense(): license validity check for a buyer/seller/filename pair
 *
 * @version-history
 *   2026-12-25 — The two purchase lists answer one page of receipts, without the copy of the app (security review portion 60, F-0346e883b7).
 *   2026-12-20 — listSingleLicenseVersions: the versions the version retention keeps for single licences.
 *   2026-12-17 — hasValidLicense takes purchasedUntil, for a licence under a former name (security review portion 25, F-14919e36d0).
 *   2026-10-15 — hasValidLicense takes the version being served: a single licence covers it only when bought at that version or later (feature-list audit #110).
 *   v1.0.0 — 2026-07-13 — Header added; file pre-dates header standard
 */
import type { AppPurchasePage, AppPurchaseReceipt, AppPurchaseRecord } from '../interface.js';

export interface AppMarketplaceRepository {
    createAppPurchase(record: AppPurchaseRecord): Promise<AppPurchaseRecord>;
    getAppPurchase(transactionId: string): Promise<AppPurchaseRecord | null>;
    /**
     * One page of the receipts of a buyer, or of a seller, newest first (purchasedAt, then transactionId, both
     * descending). A row never carries the copy of the app the receipt keeps: that is getAppPurchase. `limit` is
     * held to 1..500. A caller that owes the person every row reads services/app-record/purchase-receipts.ts.
     */
    listAppPurchasesByBuyer(buyerGaii: string, page: AppPurchasePage): Promise<AppPurchaseReceipt[]>;
    listAppPurchasesBySeller(sellerGaii: string, page: AppPurchasePage): Promise<AppPurchaseReceipt[]>;
    /**
     * A lifetime licence covers every version. A single one, given versionNumber, covers that version only when bought at it or later.
     * `purchasedUntil` (ISO 8601) counts only purchases made at or before that time: a licence under a name an app had
     * before a move, which a later app of the same name must not inherit (services/app-rights/former-names.ts).
     */
    hasValidLicense(buyerGaii: string, sellerGaii: string, filename: string, licenseType?: 'single' | 'lifetime', versionNumber?: number, purchasedUntil?: string): Promise<boolean>;
    /**
     * The version numbers somebody took a single licence at, for one app, without the purchases'
     * content. The version retention keeps these, because a single licence opens the version bought
     * (services/app/version-retention.ts). `purchasedUntil` (ISO 8601) counts only purchases made at or
     * before that time, as hasValidLicense does for a name an app had before a move.
     */
    listSingleLicenseVersions(sellerGaii: string, filename: string, purchasedUntil?: string): Promise<number[]>;
}
