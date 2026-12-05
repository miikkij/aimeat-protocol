/**
 * @file company-einvoice-account-schemas.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A company's own account at the node's e-invoice operator: the account id the operator
 *   gave the company (for Maventa, the company UUID) and that account's key. The key is stored as
 *   ciphertext and is not part of CompanyRecord, so no read of a company returns it; the public
 *   shape says only whether a key is set.
 * @structure CompanyEinvoiceAccountRecord (stored) · CompanyEinvoiceAccountPublic (what a read returns)
 * @usage import type { CompanyEinvoiceAccountRecord } from '../models/company-einvoice-account-schemas.js';
 * @version-history
 *   v1.0.0 — 2026-12-05 — Initial (NextGen 2026-12 #5, wish-peppol-verkkolasku-chatista).
 */

export interface CompanyEinvoiceAccountRecord {
  /** The company's account id at the operator. Not a secret. */
  accountId: string;
  /** AES-256-GCM ciphertext of the account's key (services/encryption.ts). Never leaves the server. */
  keyEnc: string;
}

/** The shape every read returns: the key is replaced by whether one is set. */
export interface CompanyEinvoiceAccountPublic {
  /** The e-invoice operator this server sends through: 'maventa', 'rest', 'mock', or null for none. */
  operator: string | null;
  /** Whether the server has an account of its own that every company without one sends through. */
  node_account: boolean;
  /** Whether a company's own account can be used with this operator (today: Maventa only). */
  own_account_possible: boolean;
  account_id: string | null;
  key_set: boolean;
  /** Which account an e-invoice of this company goes out from now: its own, the server's, or none. */
  sends_from: 'company' | 'node' | 'none';
}
