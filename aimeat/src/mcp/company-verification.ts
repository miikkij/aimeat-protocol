/**
 * @file src/mcp/company-verification.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The actions aimeat_company_update takes about a company's checked details and
 *   signatories (NextGen 2026-12 #17), and the `verification` block aimeat_company_list answers per
 *   company. No tool of its own: the existing company tools carry it (mcp/companies.ts calls these).
 *   Every rule is in services/company-verification/, which the REST routes call too
 *   (routes/company/company-verification.ts).
 *
 *   WHAT AN AI CAN DO HERE: ask for the register check, bring a trade register extract and get the
 *   proposal read from it, discard a proposal, show or hide the confirmed signatories, and ask for the
 *   company statement. WHAT IT CANNOT:
 *   confirm a signatory, remove one, or say which account a signatory uses. Those are the owner's own
 *   acts on the Companies page, and the answer to a proposal gives the page's address to hand over.
 * @structure COMPANY_ACTIONS · runCompanyAction · companyVerificationBlock
 * @usage const result = await runCompanyAction({ storage, config }, caller(), companyId, { action: 'verify' });
 * @version-history
 *   v1.1.0 — 2026-12-24 — signatories_show and signatories_hide: the owner's switch for showing the confirmed
 *     signatories to an obliged organisation that knows the business id.
 *   v1.0.1 — 2026-12-06 — The REST routes' file is named at its new path (routes/company/).
 *   v1.0.0 — 2026-12-05 — Initial (wish-yrityksen-lompakko-rekisteritarkistus-ja-nimenkirjoittajat).
 */
import type { AimeatConfig } from '../config.js';
import type { Storage } from '../storage/interface.js';
import type { CompanyRecord } from '../models/company-schemas.js';
import type { CallerContext } from '../services/caller-context.js';
import { CompanyError } from '../services/company-record/own-company.js';
import { verifyCompany } from '../services/company-verification/checks.js';
import { proposeSignatories, discardProposal, setSignatoriesShown } from '../services/company-verification/signatories.js';
import { issueCompanyStatement } from '../services/company-verification/statement.js';
import { verificationWire } from '../services/company-verification/view.js';

export const COMPANY_ACTIONS = ['verify', 'signatories_propose', 'signatories_discard', 'signatories_show', 'signatories_hide', 'statement'] as const;
export type CompanyAction = typeof COMPANY_ACTIONS[number];

type Deps = { storage: Storage; config: AimeatConfig };

/** The `verification` block of one company, as the owner reads it. */
export function companyVerificationBlock(deps: Deps, company: CompanyRecord): Promise<Record<string, unknown>> {
  return verificationWire(deps, company);
}

/** The address of the company on the Companies page, where the owner confirms. */
const companyPage = (config: AimeatConfig, companyId: string): string =>
  `${config.baseUrl}/v1/profile?tab=companies&open=${encodeURIComponent(companyId)}`;

/** Run one action for the caller's owner. Throws CompanyError with the code the REST route answers. */
export async function runCompanyAction(
  deps: Deps, caller: CallerContext, companyId: string,
  input: { action: CompanyAction; storage_key?: string; include_signatories?: boolean },
): Promise<Record<string, unknown>> {
  switch (input.action) {
    case 'verify': {
      const { company } = await verifyCompany(deps, caller.ownerGhii, companyId);
      return {
        action: 'verify', verification: await verificationWire(deps, company),
        next: 'A check that reads "not_checked" with reason "register_unavailable" means the register did not answer: tell the owner it could not be checked now, and try again later. It is not an error.',
      };
    }
    case 'signatories_propose': {
      if (!input.storage_key) throw new CompanyError('INVALID_INPUT', 400, 'storage_key is needed: the trade register extract as a private file in your storage (aimeat_storage_upload).');
      const { company } = await proposeSignatories(deps, caller, companyId, { storage_key: input.storage_key });
      return {
        action: 'signatories_propose', verification: await verificationWire(deps, company), confirm_url: companyPage(deps.config, company.id),
        next: 'The proposal is not on the list yet. Only the owner confirms it, signed in themselves: give them confirm_url and say what the proposal reads. You cannot confirm it for them.',
      };
    }
    case 'signatories_discard': {
      const { company } = await discardProposal(deps, caller, companyId);
      return { action: 'signatories_discard', verification: await verificationWire(deps, company) };
    }
    case 'signatories_show':
    case 'signatories_hide': {
      const { company } = await setSignatoriesShown(deps, caller, companyId, input.action === 'signatories_show');
      return {
        action: input.action, verification: await verificationWire(deps, company),
        next: 'verification.signatories.visibility says whether they are shown now and what they wait for. The signatory list itself did not change.',
      };
    }
    case 'statement': {
      const statement = await issueCompanyStatement(deps, caller.ownerGhii, companyId, { includeSignatories: input.include_signatories === true });
      return {
        action: 'statement', statement,
        next: 'Anyone who has verify_url can check the statement: give that address to the counterparty. The statement gives no access to anything.',
      };
    }
  }
}
