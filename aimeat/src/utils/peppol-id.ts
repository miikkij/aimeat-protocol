/**
 * @file src/utils/peppol-id.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The one check of a Peppol participant id, for a company record and for an invoice
 *   party. A participant id is an identifier scheme and an identifier joined by a colon: the scheme
 *   is the four-digit ISO 6523 ICD code of the Peppol code list, the identifier is the party's number
 *   in that scheme ("0216:003734782098").
 *
 *   WHAT IS CHECKED, AND FROM WHICH SOURCE.
 *   - The general shape (four digits, a colon, 1 to 45 characters of letters, digits, dot, hyphen,
 *     underscore or tilde, 50 characters in all) follows the shape of the ids in the Peppol code
 *     list of identifier schemes (docs.peppol.eu, ICD list). The Peppol policy document itself was
 *     not read when this was written, so this check is deliberately not stricter than that.
 *   - Scheme 0216 (OVT code, issued by TIEKE, the scheme a Finnish company uses in Peppol) is checked
 *     against the OVT structure: "0037", the eight digits of the business id without its hyphen, and
 *     at most five further letters or digits. Maventa's public sending guide uses exactly that form
 *     ("0216:003734782098"). The business id's check digit is checked too, because a typed id with
 *     a wrong digit is the common mistake and the operator would refuse it only at send time.
 *   - Every other scheme passes the general shape only.
 *
 *   The value is stored as written, without surrounding space. A leading
 *   "iso6523-actorid-upis::" (the scheme prefix some directories print) is dropped.
 * @structure checkPeppolId(raw) → { ok, value } | { ok: false, message } · FINNISH_PEPPOL_SCHEME
 * @usage const id = checkPeppolId(input.peppolId); if (!id.ok) throw new CompanyError('INVALID_PEPPOL_ID', 400, id.message);
 * @version-history
 *   v1.0.0 — 2026-12-05 — Initial (NextGen 2026-12 #5, wish-peppol-verkkolasku-chatista).
 */

/** The identifier scheme a Finnish company uses in Peppol: the OVT code (TIEKE). */
export const FINNISH_PEPPOL_SCHEME = '0216';

const ACTOR_PREFIX = 'iso6523-actorid-upis::';
const GENERAL_RE = /^(\d{4}):([A-Za-z0-9][A-Za-z0-9._~-]{0,44})$/;
const OVT_RE = /^0037(\d{8})[0-9A-Za-z]{0,5}$/;
/** The weights of the Finnish business id check digit (Y-tunnus), first seven digits. */
const BUSINESS_ID_WEIGHTS = [7, 9, 10, 5, 8, 4, 2];

export type PeppolIdCheck = { ok: true; value: string } | { ok: false; message: string };

/** Whether the eight digits are a Finnish business id whose last digit is its check digit. */
function finnishBusinessIdDigitsOk(eight: string): boolean {
  const sum = BUSINESS_ID_WEIGHTS.reduce((s, w, i) => s + w * Number(eight[i]), 0);
  const rest = sum % 11;
  if (rest === 1) return false;
  const check = rest === 0 ? 0 : 11 - rest;
  return check === Number(eight[7]);
}

/**
 * Check one Peppol participant id. Answers the value to store, or the sentence that says what is
 * wrong with it. Never throws: the caller turns a refusal into its own error type.
 */
export function checkPeppolId(raw: unknown): PeppolIdCheck {
  if (typeof raw !== 'string') return { ok: false, message: 'A Peppol id is text: the scheme, a colon and the identifier, e.g. "0216:003712345678".' };
  let value = raw.trim();
  if (value.toLowerCase().startsWith(ACTOR_PREFIX)) value = value.slice(ACTOR_PREFIX.length);
  if (value.length > 50) return { ok: false, message: 'A Peppol id is at most 50 characters.' };
  const m = GENERAL_RE.exec(value);
  if (!m) {
    return { ok: false, message: 'A Peppol id is the four-digit scheme, a colon and the identifier, with no spaces, e.g. "0216:003712345678".' };
  }
  const [, scheme, identifier] = m;
  if (scheme === FINNISH_PEPPOL_SCHEME) {
    const ovt = OVT_RE.exec(identifier as string);
    if (!ovt) {
      return { ok: false, message: 'A Finnish Peppol id (scheme 0216) is "0216:" and the OVT code: 0037, the eight digits of the business id, and at most five more letters or digits, e.g. "0216:003712345678".' };
    }
    if (!finnishBusinessIdDigitsOk(ovt[1] as string)) {
      return { ok: false, message: `The business id inside this Peppol id (${(ovt[1] as string).slice(0, 7)}-${(ovt[1] as string).slice(7)}) has a wrong check digit. Check the digits.` };
    }
  }
  return { ok: true, value };
}
