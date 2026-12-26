/**
 * @file company.repository.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Repository contract for the company registry. Same discipline as the
 *   finance repository: no method applies authorization (routes compare ownerGhii against
 *   resolveIdentity), and the slug uniqueness is enforced by a unique index rather than a
 *   read-then-write check — two founders claiming the same name at the same moment must
 *   not both win.
 * @usage Storage interface composes this; providers implement in methods/companies.ts.
 * @version-history
 *   2026-12-27 — The choice about an unprotected connection stays with the server it was made for:
 *     setCompanySmtp keeps the stored one when asked, setCompanySmtpUnprotected writes over the server read.
 *   2026-12-26 — setCompanySmtpUnprotected: writes the one choice of a sending identity.
 *   2026-12-26 — replaceCompanySignatories: a write that holds only for the list it was made from
 *     (security review portion 79, change prover).
 *   2026-12-16 — patchCompany: writes only the columns a patch names (portion 17: an update from a
 *     whole-record read put back what another write had changed in between).
 *   v1.2.0 — 2026-12-05 — getCompanyVerification and setCompanyVerification: a company's checked
 *     details and signatories (NextGen 2026-12 #17); CompanyQuery.businessId.
 *   v1.1.0 — 2026-08-07 — CompanySmtp: set/get/delete a company's own sending identity.
 *   v1.0.0 — 2026-08-07 — Company registry + co origin.
 */
import type { CompanyRecord, CompanyPatch, CompanyQuery } from '../../models/company-schemas.js';
import type { CompanySmtpRecord } from '../../models/company-smtp-schemas.js';
import type { CompanyEinvoiceAccountRecord } from '../../models/company-einvoice-account-schemas.js';
import type { CompanyVerificationFields } from '../../models/company-verification-schemas.js';

export interface CompanyRepository {
  /** Throws (unique violation) when the slug is taken — that IS the arbitration. */
  createCompany(row: CompanyRecord): Promise<void>;
  getCompany(id: string): Promise<CompanyRecord | undefined>;
  /** The co-origin resolution path: {slug}.co.<apex> → company. */
  getCompanyBySlug(slug: string): Promise<CompanyRecord | undefined>;
  listCompanies(query: CompanyQuery): Promise<CompanyRecord[]>;
  countCompanies(query: CompanyQuery): Promise<number>;
  updateCompany(row: CompanyRecord): Promise<void>;
  /**
   * Writes only the columns the patch names, in one statement. An update made from a read of the
   * whole record writes through this, so a column another write changed after that read keeps its
   * new value instead of going back to the one read.
   */
  patchCompany(id: string, patch: CompanyPatch): Promise<void>;
  deleteCompany(id: string): Promise<boolean>;

  // ── Checked details and signatories (models/company-verification-schemas.ts) ──
  /** The two JSON columns of one company; undefined when there is no such company. */
  getCompanyVerification(companyId: string): Promise<CompanyVerificationFields | undefined>;
  /** Writes only the columns the patch names. updateCompany never touches them. */
  setCompanyVerification(companyId: string, patch: Partial<CompanyVerificationFields>): Promise<void>;
  /**
   * Writes the signatories only while they are still `expected`, the value the change was made from (null
   * for none), and answers whether it wrote. False: another write came first, or there is no such company.
   */
  replaceCompanySignatories(companyId: string, expected: CompanyVerificationFields['signatories'], next: CompanyVerificationFields['signatories']): Promise<boolean>;

  // ── A company's own sending identity (outbound door) ──────────────────────
  /**
   * Upsert: one sending identity per company. With `keepUnprotected` the row's own `allowUnprotected` is
   * not written: the choice stored at the write stays while the server (compared without letter case and a
   * final dot) and the password sign-in stay, and is false otherwise.
   */
  setCompanySmtp(row: CompanySmtpRecord, opts?: { keepUnprotected?: boolean }): Promise<void>;
  getCompanySmtp(companyId: string): Promise<CompanySmtpRecord | undefined>;
  /**
   * Write the owner's choice about an unprotected connection and nothing else, while the identity still is
   * the server `host` with a password sign-in. False: it is another one by now, or there is none.
   */
  setCompanySmtpUnprotected(companyId: string, host: string, allowed: boolean, at: string): Promise<boolean>;
  deleteCompanySmtp(companyId: string): Promise<boolean>;

  // ── A company's own account at the e-invoice operator ─────────────────────
  /** Store the account, or clear it with null. The key arrives as ciphertext. */
  setCompanyEinvoiceAccount(companyId: string, account: CompanyEinvoiceAccountRecord | null): Promise<void>;
  /** The account with its key as ciphertext; undefined when the company has none. The only read of the key. */
  getCompanyEinvoiceAccount(companyId: string): Promise<CompanyEinvoiceAccountRecord | undefined>;
}
