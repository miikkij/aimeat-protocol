/**
 * @file src/utils/company-served.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Whether a company's address ({slug}.co.<apex>) has a company behind it. Each path that
 *   answers for the address asks this one function: the page itself (routes/subdomains.ts), the sign-in
 *   target of its origin (services/app-address/origin-target.ts), the open route (routes/companies.ts) and the
 *   access request (services/organism-join-requests/access-targets.ts). They answer "not found" for the
 *   same companies.
 *
 *   A company row stays after its owner's account is erased, for the bookkeeping that names it, under the
 *   erasure's pseudonym (storage/erased-account-records.ts). Nobody can change that row, and an app it
 *   names is found by account name, which the next holder of the name can have. So its address answers
 *   nothing. The rule is asked at the read, so it holds for a row an earlier erasure left, too.
 *
 *   It is here and not in services/company/, because services/app/ asks it and services/company/ asks services/app/.
 * @structure companyAtAddress(company)
 * @usage if (!companyAtAddress(company)) return companyNotFound();
 * @version-history
 *   v1.1.0 — 2026-12-27 — A closed account's company has no address while the account is closed (consumer
 *     accounts phase 5).
 *   v1.0.0 — 2026-12-26 — Initial (security review portion 79, lead 1).
 */
import type { CompanyRecord } from '../models/company-schemas.js';
import { isErasedPartyPseudonym } from '../storage/erased-party.js';
import { ownerWithheld } from '../storage/withheld.js';

/** The company is active, and its owner's account is neither erased nor closed. */
export function companyAtAddress(company: CompanyRecord | null | undefined): company is CompanyRecord {
  return !!company && company.status === 'active' && !isErasedPartyPseudonym(company.ownerGhii) && !ownerWithheld(company.ownerGhii);
}
