/**
 * @file src/storage/company-patch.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The columns a CompanyPatch writes, for both providers' patchCompany: the SQLite table
 *   `companies` and the PostgreSQL table `Company` name the columns alike. Only the fields the patch
 *   names come out, so an update writes what it changes and nothing it merely read (portion 17: an
 *   update from a whole-record read put back an IBAN or a front page another write had just changed).
 *   The column names come from this fixed list, never from the patch's own keys.
 * @structure sameSignatories(stored, expected) · companyPatchColumns(patch)
 * @usage for (const [column, value] of companyPatchColumns(patch)) set.push(`${column} = ?`)
 * @version-history
 *   2026-12-26 — sameSignatories, for both providers' replaceCompanySignatories.
 *   2026-12-23 — vatStatus.
 *   2026-12-16 — Initial (portion 17).
 */
import type { CompanyPatch } from '../models/company-schemas.js';
import type { CompanyVerificationFields } from '../models/company-verification-schemas.js';

/** Patch fields that are one column each, by the same name. */
const PLAIN_COLUMNS = [
  'name', 'description', 'descriptionProvenanceId', 'organismId', 'frontPageAccess',
  'businessId', 'vatId', 'vatStatus', 'streetAddress', 'postalCode', 'city', 'country', 'email', 'phone',
  'iban', 'bic', 'einvoiceAddress', 'einvoiceOperator', 'peppolId', 'status', 'updatedAt',
] as const satisfies ReadonlyArray<keyof CompanyPatch>;

/** Whether the stored signatories column still holds the list a change was made from (replaceCompanySignatories). */
export const sameSignatories = (stored: string | null, expected: CompanyVerificationFields['signatories']): boolean =>
  JSON.stringify(stored ? JSON.parse(stored) : null) === JSON.stringify(expected ?? null);

/** The [column, value] pairs the patch writes; the front page is two columns. */
export function companyPatchColumns(patch: CompanyPatch): Array<[string, string | null]> {
  const out: Array<[string, string | null]> = [];
  for (const column of PLAIN_COLUMNS) {
    if (patch[column] !== undefined) out.push([column, (patch[column] as string | null) ?? null]);
  }
  if (patch.frontPage !== undefined) {
    out.push(['frontPageKind', patch.frontPage.kind], ['frontPageTarget', patch.frontPage.target]);
  }
  return out;
}
