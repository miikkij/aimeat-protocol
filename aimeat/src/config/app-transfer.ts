/**
 * @file src/config/app-transfer.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The operator's settings for moving an app to another owner and for the apps of an
 *   erased account (services/app/transfer/, app space phase 3; Development doc-mxf06bhe66q5). Mixed
 *   into AimeatConfig (config-types.ts), as AppAuditConfig is.
 * @structure AppTransferConfig · LEGAL_RECORDS_METHODS
 * @version-history
 *   v1.0.0 — 2026-12-08 — Initial (app space phase 3).
 */

/** How the records with a legal retention duty of an erased account's apps are handled. */
export const LEGAL_RECORDS_METHODS = ['keep', 'export-and-consent', 'operator-holds'] as const;
export type LegalRecordsMethod = typeof LEGAL_RECORDS_METHODS[number];

export interface AppTransferConfig {
  /**
   * The operator account an app goes to when it is left in operator custody (`apps.custody_account`,
   * AIMEAT_APP_CUSTODY_ACCOUNT). Empty: the oldest operator account. Every operator account may give a
   * floating app on.
   */
  appCustodyAccount: string;
  /** Days an offer to move an app waits for its recipient (`apps.transfer_offer_days`, 14). */
  appTransferOfferDays: number;
  /**
   * What an account's erasure does with its apps' records that a law asks to keep (receipts, the
   * app's audit log, compliance documents): `keep` (the node keeps them, the default),
   * `export-and-consent` (removed only after the person exports them and takes the duty on) or
   * `operator-holds` (the node keeps them and names the operator as their holder).
   */
  appLegalRecords: LegalRecordsMethod;
}
