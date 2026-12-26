/**
 * @file src/utils/business-id.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The shape of the two identifiers a company's register check sends out: the Finnish
 *   business id (Y-tunnus: seven digits, a hyphen and a check digit) and an EU VAT number (the
 *   two-letter member state code and the national number). Pure: no storage, no network. A value
 *   that does not have the shape is never sent to a register.
 * @structure finnishBusinessId · businessIdForms · euVatNumber
 * @usage const id = finnishBusinessId(company.businessId); if (id) lookup(id);
 * @version-history
 *   v1.1.0 — 2026-12-26 — businessIdForms: the forms one id can be stored in, for a search.
 *   v1.0.0 — 2026-12-05 — Initial (NextGen 2026-12 #17).
 */

/** The weights of the check digit, for the first seven digits. */
const WEIGHTS = [7, 9, 10, 5, 8, 4, 2];

/**
 * The business id in its registered form ("1234567-1"), or null when the value is not a Finnish
 * business id: the wrong shape, or a check digit that does not match. A six-digit id from before
 * the seven-digit form gets its leading zero.
 */
export function finnishBusinessId(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const m = /^(\d{6,7})-(\d)$/.exec(raw.trim());
  if (!m) return null;
  const seven = (m[1] as string).padStart(7, '0');
  const sum = WEIGHTS.reduce((s, w, i) => s + w * Number(seven[i]), 0);
  const rest = sum % 11;
  if (rest === 1) return null;
  const check = rest === 0 ? 0 : 11 - rest;
  return check === Number(m[2]) ? `${seven}-${m[2]}` : null;
}

/**
 * Every way the same business id can be stored: the value itself, and for a Finnish id its registered
 * form and the six-digit form without the leading zero. A search by business id asks for each of them.
 */
export function businessIdForms(raw: string): string[] {
  const typed = raw.trim();
  const id = finnishBusinessId(typed);
  if (!id) return [typed];
  return [...new Set([typed, id, ...(id.startsWith('0') ? [id.slice(1)] : [])])];
}

/** The member state codes VIES answers for: the EU's, with EL for Greece and XI for Northern Ireland. */
const VIES_STATES = new Set([
  'AT', 'BE', 'BG', 'CY', 'CZ', 'DE', 'DK', 'EE', 'EL', 'ES', 'FI', 'FR', 'HR', 'HU', 'IE', 'IT', 'LT', 'LU',
  'LV', 'MT', 'NL', 'PL', 'PT', 'RO', 'SE', 'SI', 'SK', 'XI',
]);

/**
 * A VAT number as VIES takes it: the member state code and the national number without spaces,
 * dots or hyphens. Null when the value does not start with a member state code VIES knows or the
 * rest is not 2 to 12 letters and digits.
 */
export function euVatNumber(raw: unknown): { countryCode: string; number: string; value: string } | null {
  if (typeof raw !== 'string') return null;
  const clean = raw.trim().toUpperCase().replace(/[\s.-]/g, '');
  const m = /^([A-Z]{2})([0-9A-Z+*]{2,12})$/.exec(clean);
  if (!m || !VIES_STATES.has(m[1] as string)) return null;
  return { countryCode: m[1] as string, number: m[2] as string, value: `${m[1]}${m[2]}` };
}
