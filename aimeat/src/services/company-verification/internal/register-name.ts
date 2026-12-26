/**
 * @file src/services/company-verification/internal/register-name.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description When a stored register check confirms a company as it is now: the check found the company's
 *   current business id, and the register has the company's current name for it. A check made for an id or a
 *   name the company has since changed confirms nothing. Pure, and imports no service, so company-service.ts
 *   can reach it without an import cycle.
 * @structure comparableName · namesMatch · registerHasName · nameMatchesNow · registerConfirms
 * @usage if (registerConfirms(company, verification?.businessId)) …
 * @version-history
 *   v1.1.1 — 2026-12-26 — A trademark sign is no letter of the name.
 *   v1.1.0 — 2026-12-26 — comparableName keeps the letters of every script: it kept a to z only, so two
 *     names in Greek or Cyrillic with the same digits were equal. nameMatchesNow says a stored check's
 *     answer of the company's current name (security review portion 79).
 *   v1.0.0 — 2026-12-24 — Initial. namesMatch moved here from checks.ts unchanged.
 */
import type { CompanyRecord } from '../../../models/company-schemas.js';
import type { CompanyCheck } from '../../../models/company-verification-schemas.js';

/** The signs for a trademark or a service mark (™ ℠ and the raised MC, MD and MR), which NFKD would write out as letters. */
const MARK_SIGNS = /[™℠\u{1F16A}-\u{1F16C}]/gu;

/** A name as two of them are compared: the letters and digits of any script, without case, marks, spaces and punctuation. */
export const comparableName = (s: string): string => s.replace(MARK_SIGNS, '').toLowerCase().normalize('NFKD').replace(/[^\p{L}\p{N}]+/gu, '');

/** Whether one of the register's names is the company's name here, compared without case, spacing and marks. */
export function namesMatch(name: string, registerNames: readonly string[]): boolean | null {
  if (!registerNames.length) return null;
  const mine = comparableName(name);
  return !!mine && registerNames.some(n => comparableName(n) === mine);
}

/** Whether the register has this name for the identifier: its own name, or the one the check compared and found there. */
export function registerHasName(check: CompanyCheck, name: string): boolean {
  return namesMatch(name, [check.registeredName, check.nameMatches ? check.checkedName : null].filter((n): n is string => !!n)) === true;
}

/**
 * A stored check's answer about the name the company has NOW: what a statement signs and a reader sees.
 * Null when the register gave no name to compare, and for a check from before 2026-12-24 that found the
 * name but did not note which one: the company may have been renamed since, so nothing is claimed.
 */
export function nameMatchesNow(check: CompanyCheck, name: string): boolean | null {
  if (check.nameMatches === null || check.nameMatches === undefined) return null;
  if (registerHasName(check, name)) return true;
  return check.nameMatches && !check.checkedName ? null : false;
}

/** Whether the trade register confirms the company with the business id and the name it has now. */
export function registerConfirms(company: Pick<CompanyRecord, 'businessId' | 'name'>, check: CompanyCheck | undefined): boolean {
  const id = company.businessId?.trim();
  return !!id && check?.state === 'verified' && check.value === id && registerHasName(check, company.name);
}
