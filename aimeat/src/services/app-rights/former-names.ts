/**
 * @file src/services/app-rights/former-names.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What a buyer bought follows the app when it moves to another owner (ruling
 *   2026-12-08, `decision-app-space-phase-3-plan-approved-custody-account-14-day-offer`, item 3). The
 *   receipts stay where the sale wrote them, under the seller who sold; a read of a licence or a
 *   product purchase that finds nothing under the app's name now asks again under each name the app
 *   had before (storage AppFormerName), newest first.
 * @structure formerNamesOf · formerRefsOf · hasLicenseUnderAnyName · singleReceiptUnderAnyName
 * @usage if (await hasLicenseUnderAnyName(storage, buyer, app.ownerGaii, filename)) …
 * @version-history
 *   2026-12-26 — singleReceiptUnderAnyName, for a single licence taken again (security review portion U3).
 *   2026-12-17 — A licence under a former name counts only when bought at or before the app left that
 *     name; one sold later belongs to the next app of that name (security review portion 25, F-14919e36d0).
 *   v1.0.0 — 2026-12-08 — Initial (app space phase 3).
 */
import type { Storage, AppPurchaseReceipt } from '../../storage/interface.js';
import type { AppFormerName } from '../../storage/types/app-moves.js';
import { purchaseReceiptsOf } from '../app-record/purchase-receipts.js';

/** The names the app now at (ownerGhii, filename) had before, newest first. Empty for an app never moved. */
export async function formerNamesOf(storage: Storage, ownerGhii: string, filename: string): Promise<AppFormerName[]> {
  const id = await storage.getAppIdentityByApp(ownerGhii, filename);
  if (!id) return [];
  return (await storage.listAppFormerNames(id.appId)).reverse();
}

/** The former names as `owner/filename` references, newest first. */
export async function formerRefsOf(storage: Storage, ownerGhii: string, filename: string): Promise<string[]> {
  return (await formerNamesOf(storage, ownerGhii, filename)).map(n => `${n.ownerName}/${n.filename}`);
}

/**
 * A licence for the app, under its name now or under a name it had: what a buyer bought from a former
 * owner still opens the app. Under a former name only a purchase made while this app held that name
 * counts (at or before its `movedAt`): the name is free again after the move, and a later app the former
 * owner publishes under it, with the licences sold for that app, is another app (F-14919e36d0).
 */
export async function hasLicenseUnderAnyName(
  storage: Storage, buyer: string, ownerGhii: string, filename: string, licenseType?: 'single' | 'lifetime', version?: number,
): Promise<boolean> {
  if (await storage.hasValidLicense(buyer, ownerGhii, filename, licenseType, version)) return true;
  for (const n of await formerNamesOf(storage, ownerGhii, filename)) {
    if (await storage.hasValidLicense(buyer, n.ownerGhii, n.filename, licenseType, version, n.movedAt)) return true;
  }
  return false;
}

/**
 * The buyer's newest receipt of a single licence that covers `version` of the app, under its name now or a
 * name it had (the same rule as above), or null. The purchase route answers it when the licence is taken again.
 */
export async function singleReceiptUnderAnyName(
  storage: Storage, buyer: string, ownerGhii: string, filename: string, version: number,
): Promise<AppPurchaseReceipt | null> {
  if (!await hasLicenseUnderAnyName(storage, buyer, ownerGhii, filename, 'single', version)) return null;
  const names = [{ ownerGhii, filename, until: null as string | null },
    ...(await formerNamesOf(storage, ownerGhii, filename)).map(n => ({ ownerGhii: n.ownerGhii, filename: n.filename, until: n.movedAt }))];
  return (await purchaseReceiptsOf(storage, 'buyer', buyer)).find(r => r.licenseType === 'single' && r.appVersionNumber >= version
    && names.some(n => n.ownerGhii === r.sellerGaii && n.filename === r.appFilename && (n.until === null || r.purchasedAt <= n.until))) ?? null;
}
