/**
 * @file src/services/docsign/company-signing.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A signature in a company's name (NextGen 2026-12 #17). A signing request may say
 *   that some of its parties sign for a company. The company's confirmed list of signatories
 *   (services/company-verification/signatories.ts) then decides twice:
 *
 *   WHEN THE REQUEST IS MADE (companySigningFor). The company is one of the creator's own; an absent
 *   company and another owner's company answer the same 404. Every party named as signing for the
 *   company is on the confirmed list, by the account the owner named for that signatory (403
 *   NOT_A_SIGNATORY otherwise). And the rule holds for the parties named: one of them signs alone, or
 *   at least two of them sign together (409 TWO_SIGNATORIES_NEEDED otherwise), so a "two together"
 *   rule is never met by one person.
 *
 *   WHEN A PARTY SIGNS (stillSignatory). The signer is on the list at that moment too: a person
 *   taken off the list after the request was made no longer signs for the company.
 *
 *   An agent is never a signatory: the list names people, and a person signs as themselves.
 * @structure CompanySigning · companySigningFor · stillSignatory
 * @usage const company = await companySigningFor(ctx, caller, { id, signers }, parties);
 * @version-history
 *   v1.0.0 — 2026-12-05 — Initial (wish-yrityksen-lompakko-rekisteritarkistus-ja-nimenkirjoittajat).
 */
import type { Storage } from '../../storage/interface.js';
import type { CallerContext } from '../caller-context.js';
import { confirmedSignatories } from '../company-verification/checks.js';

/** What a request keeps about the company its parties sign for. */
export interface CompanySigning {
  id: string;
  name: string;
  businessId: string | null;
  /** The parties (GHII) who sign in the company's name. */
  signers: string[];
  /** How the rule was met when the request was made. */
  rule: 'alone' | 'together';
}

/** A refusal in the shape the signing service throws (records.ts turns it into its own error type). */
export class CompanySigningRefusal extends Error {
  constructor(public readonly code: string, public readonly status: number, message: string) { super(message); }
}

/**
 * Check a new request's company and the parties who sign for it. `signers` left out: the person the
 * caller acts for. Answers what the request keeps.
 */
export async function companySigningFor(
  storage: Storage, caller: Pick<CallerContext, 'ownerGhii'>, input: { id: string; signers?: string[] }, parties: readonly string[],
): Promise<CompanySigning> {
  const company = await storage.getCompany(input.id);
  if (!company || company.ownerGhii !== caller.ownerGhii) {
    throw new CompanySigningRefusal('COMPANY_NOT_FOUND', 404, 'No such company among your companies.');
  }
  const signers = [...new Set((input.signers?.length ? input.signers : [caller.ownerGhii]).map(s => s.trim()).filter(Boolean))];
  const list = await confirmedSignatories(storage, company.id);
  const rules: ('alone' | 'together')[] = [];
  for (const s of signers) {
    if (!parties.includes(s)) {
      throw new CompanySigningRefusal('INVALID_INPUT', 400, `${s} signs for the company, so ${s} must be one of the parties.`);
    }
    const entry = list.find(x => x.account === s);
    if (!entry) {
      throw new CompanySigningRefusal('NOT_A_SIGNATORY', 403,
        `${s} is not on ${company.name}'s confirmed list of signatories, so ${s} cannot sign in the company's name. The company's owner confirms the signatories on the Companies page.`);
    }
    rules.push(entry.rule);
  }
  if (rules.includes('alone')) return { id: company.id, name: company.name, businessId: company.businessId, signers, rule: 'alone' };
  if (rules.filter(r => r === 'together').length >= 2) return { id: company.id, name: company.name, businessId: company.businessId, signers, rule: 'together' };
  throw new CompanySigningRefusal('TWO_SIGNATORIES_NEEDED', 409,
    `${signers.join(', ')} signs for ${company.name} only together with another signatory, and this request names no second one. Add a second signatory of the company as a party who signs for it, or a signatory who signs alone.`);
}

/** Whether `signer` is on the company's confirmed list now. */
export async function stillSignatory(storage: Storage, company: CompanySigning, signer: string): Promise<boolean> {
  return (await confirmedSignatories(storage, company.id)).some(x => x.account === signer);
}
