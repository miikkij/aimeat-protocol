/**
 * @file src/storage/types/app-purchases.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The receipt of an app taken from the store: the whole receipt with its copy of the app,
 *   the receipt as a list answers it, and one page of such a list.
 * @structure AppPurchaseRecord · AppPurchaseReceipt · AppPurchasePage
 * @version-history
 *   2026-12-25 — Extracted from types/apps.ts (max-file-lines), with AppPurchaseReceipt and AppPurchasePage:
 *     a purchase list answers receipts without the copy of the app, one page a call (security review
 *     portion 60, F-0346e883b7).
 */
import type { AppManifest } from './apps.js';

// Phase E — App Marketplace purchase receipts (immutable, self-contained)
export interface AppPurchaseRecord {
  transactionId: string;          // "mktx_..."
  buyerGaii: string;
  buyerOwner: string;
  sellerGaii: string;
  sellerOwner: string;
  appFilename: string;
  appName: string;                // from manifest at purchase time
  appVersionNumber: number;
  licenseType: 'single' | 'lifetime';
  /** The pacing amount the take moved. Stored in the column `priceMorsels` (the 3.x name). */
  tollMorsels: number;
  /** The operator's share of that pacing amount. Stored in the column `transactionFeeMorsels`. */
  operatorShareMorsels: number;
  purchasedAt: string;            // ISO timestamp
  appContent: string;             // base64-encoded full app content
  appManifest: AppManifest;       // manifest snapshot at purchase time
  appScreenshot?: string;         // base64-encoded screenshot if any
  signature: string;              // Ed25519 signature over transaction fields
  nodeId: string;                 // originating node
  nodePublicKey: string;          // node public key for verification
}

/**
 * A purchase receipt as a list answers it: every field but the copy of the app it keeps (its bytes, its
 * manifest and its screenshot), which one read of one receipt brings (getAppPurchase).
 */
export type AppPurchaseReceipt = Omit<AppPurchaseRecord, 'appContent' | 'appManifest' | 'appScreenshot'>;

/** One page of a receipt list, newest first: `after` names the last row of the page before. */
export interface AppPurchasePage {
  /** Rows wanted, held to 1..500. */
  limit: number;
  after?: { purchasedAt: string; transactionId: string };
}
