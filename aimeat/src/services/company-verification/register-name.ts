/**
 * @file src/services/company-verification/register-name.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description When a stored register check confirms a company as it is now: the check found the company's
 *   current business id, and the register has the company's current name for it. A check made for an id or a
 *   name the company has since changed confirms nothing. Pure, and imports no service, so company-service.ts
 *   can reach it without an import cycle.
 * @structure namesMatch · registerHasName · registerConfirms
 * @usage if (registerConfirms(company, verification?.businessId)) …
 * @version-history
 *   v1.0.0 — 2026-12-24 — Initial. namesMatch moved here from checks.ts unchanged.
 */
import type { CompanyRecord } from '../../models/company-schemas.js';
import type { CompanyCheck } from '../../models/company-verification-schemas.js';

const norm = (s: string): string => s.toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, '');

/** Whether one of the register's names is the company's name here, compared without case, spacing and marks. */
export function namesMatch(name: string, registerNames: readonly string[]): boolean | null {
  if (!registerNames.length) return null;
  const mine = norm(name);
  return !!mine && registerNames.some(n => norm(n) === mine);
}

/** Whether the register has this name for the identifier: its own name, or the one the check compared and found there. */
export function registerHasName(check: CompanyCheck, name: string): boolean {
  return namesMatch(name, [check.registeredName, check.nameMatches ? check.checkedName : null].filter((n): n is string => !!n)) === true;
}

/** Whether the trade register confirms the company with the business id and the name it has now. */
export function registerConfirms(company: Pick<CompanyRecord, 'businessId' | 'name'>, check: CompanyCheck | undefined): boolean {
  const id = company.businessId?.trim();
  return !!id && check?.state === 'verified' && check.value === id && registerHasName(check, company.name);
}
