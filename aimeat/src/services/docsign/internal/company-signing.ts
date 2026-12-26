/**
 * @file src/services/docsign/internal/company-signing.ts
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
 *   WHEN A PARTY SIGNS (signatureRefusal). The signer is on the list at that moment too: a person
 *   taken off the list after the request was made no longer signs for the company. And the rule holds
 *   again for the signers the request names, by the list as it is then: a person whose rule changed
 *   from alone to together does not sign for the company alone.
 *
 *   An agent is never a signatory: the list names people, and a person signs as themselves.
 * @structure CompanySigning · companySigningFor · signatureRefusal
 * @usage const company = await companySigningFor(ctx, caller, { id, signers }, parties);
 * @version-history
 *   v1.2.0 — 2026-12-26 — A signatory's account counts only while the person it was linked for holds the
 *     name (security review portion 79). A link that carries no time counts from the entry's confirmation.
 *   v1.1.0 — 2026-12-23 — signatureRefusal (was stillSignatory) asks the rule at the signature too
 *     (security review portion 51, F-355c2a178c).
 *   v1.0.0 — 2026-12-05 — Initial (wish-yrityksen-lompakko-rekisteritarkistus-ja-nimenkirjoittajat).
 */
import type { Storage } from '../../../storage/interface.js';
import type { CompanySignatory } from '../../../models/company-verification-schemas.js';
import type { CallerContext } from '../../caller-context.js';
import { heldSince } from '../../account/instance.js';
import { confirmedSignatories } from '../../company-verification/checks.js';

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

/** How the signers' rules let them sign for the company: one alone, two together, or null for not at all. */
function ruleMet(rules: readonly ('alone' | 'together')[]): CompanySigning['rule'] | null {
  if (rules.includes('alone')) return 'alone';
  return rules.length >= 2 ? 'together' : null;
}

/**
 * The confirmed entry that names `account`, when the person it was linked for still holds the name: a
 * deleted account's name can be registered again, and the next holder is not the signatory. A link from
 * before 2026-12-26 carries no time: it counts for an account that was there when the entry was confirmed,
 * and the owner links any other account again.
 */
async function entryOf(storage: Storage, list: readonly CompanySignatory[], account: string): Promise<CompanySignatory | undefined> {
  const entry = list.find(x => x.account === account);
  const since = entry?.linkedAt ?? entry?.confirmedAt;
  return entry && (!since || await heldSince(storage, account, since)) ? entry : undefined;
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
    const entry = await entryOf(storage, list, s);
    if (!entry) {
      throw new CompanySigningRefusal('NOT_A_SIGNATORY', 403,
        `${s} is not on ${company.name}'s confirmed list of signatories, so ${s} cannot sign in the company's name. The company's owner confirms the signatories on the Companies page.`);
    }
    rules.push(entry.rule);
  }
  const rule = ruleMet(rules);
  if (rule) return { id: company.id, name: company.name, businessId: company.businessId, signers, rule };
  throw new CompanySigningRefusal('TWO_SIGNATORIES_NEEDED', 409,
    `${signers.join(', ')} signs for ${company.name} only together with another signatory, and this request names no second one. Add a second signatory of the company as a party who signs for it, or a signatory who signs alone.`);
}

/**
 * Why `signer` cannot sign for the company now, or null: the list and its rule as they are at the
 * signature, for the signers the request names. `signed` are the parties whose signatures the request
 * holds: one who signed for the company was on the list then, and that signature stays given, so it
 * still counts as a second signatory after its giver has left the list.
 */
export async function signatureRefusal(
  storage: Storage, company: CompanySigning, signer: string, signed: readonly string[],
): Promise<CompanySigningRefusal | null> {
  const list = await confirmedSignatories(storage, company.id);
  if (!await entryOf(storage, list, signer)) {
    return new CompanySigningRefusal('NOT_A_SIGNATORY', 403, `${signer} is no longer on ${company.name}'s confirmed list of signatories, so this signature cannot be given in the company's name.`);
  }
  const rules: ('alone' | 'together')[] = [];
  for (const s of company.signers) {
    const entry = await entryOf(storage, list, s);
    if (entry) rules.push(entry.rule);
    else if (signed.includes(s)) rules.push('together');
  }
  return ruleMet(rules) ? null : new CompanySigningRefusal('TWO_SIGNATORIES_NEEDED', 409,
    `${signer} signs for ${company.name} only together with another signatory now, and this request has no second one on the company's confirmed list. Make a new request that names a second signatory of the company, or a signatory who signs alone.`);
}
