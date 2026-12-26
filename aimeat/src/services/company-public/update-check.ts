/**
 * @file src/services/company-public/update-check.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Every check of one call that changes several parts of a company, made before the first part
 *   is stored. aimeat_company_update takes the company's own details, its public facts and booking
 *   settings, a decision on a booking and one act on its register check in the same call, and each has its
 *   own service. A call refused for one part had stored the parts before it.
 *
 *   WHAT THIS ANSWERS FOR is what the node knows before it writes: that each part validates, that the
 *   workspace, the booking and the extract are there, and that the caller may do it. A register or an AI
 *   model that does not answer later is reported by the act itself, after the details are stored.
 * @structure CompanyUpdateParts · checkCompanyUpdate
 * @usage const { company, decision } = await checkCompanyUpdate(deps, ownerGhii, caller, companyId, parts);   // before the first write
 * @version-history
 *   v1.0.0 — 2026-12-26 — Initial (security review portion 78).
 */
import type { CompanyRecord, NewCompanyInput } from '../../models/company-schemas.js';
import type { CallerContext } from '../caller-context.js';
import { planCompanyUpdate, type CompanyProvenanceInput } from '../company/company-service.js';
import { mustHavePasswordMail } from '../company/company-smtp.js';
import { mustHaveIdToCheck } from '../company-verification/checks.js';
import { readExtractFile } from '../company-verification/signatories.js';
import { checkCompanyStatement } from '../company-verification/statement.js';
import { checkBookingDecision, isBookingDecision, type BookingDecision } from './booking.js';
import { CompanyPublicError, type CompanyPublicDeps } from './facts.js';
import { checkCompanyPublic } from './manage.js';

/** The parts of one call, as aimeat_company_update names them. A part not sent is undefined. */
export interface CompanyUpdateParts {
  update: Partial<NewCompanyInput>;
  provenance?: CompanyProvenanceInput;
  public_facts?: unknown;
  booking?: unknown;
  public_answers?: unknown;
  booking_decision?: unknown;
  action?: unknown;
  storage_key?: unknown;
  mail_without_protection?: unknown;
}

const sent = (v: unknown): boolean => v !== undefined;

/** Throws the refusal the first bad part gives by itself. Answers the company as it is, and the decision as read. */
export async function checkCompanyUpdate(
  deps: CompanyPublicDeps, ownerGhii: string, caller: CallerContext, companyId: string, parts: CompanyUpdateParts,
): Promise<{ company: CompanyRecord; decision: { booking_id: string; decision: BookingDecision; message: string | null } | null }> {
  const { company, patch } = await planCompanyUpdate(deps.storage, ownerGhii, companyId, parts.update, parts.provenance);
  const settings = sent(parts.public_facts) || sent(parts.booking) || sent(parts.public_answers)
    ? await checkCompanyPublic(deps, company, {
      ...(sent(parts.public_facts) ? { facts: parts.public_facts } : {}), ...(sent(parts.booking) ? { booking: parts.booking } : {}),
      ...(typeof parts.public_answers === 'boolean' ? { answers: parts.public_answers } : {}),
    }) : null;

  let decision: { booking_id: string; decision: BookingDecision; message: string | null } | null = null;
  if (sent(parts.booking_decision)) {
    const d = (parts.booking_decision ?? {}) as { booking_id?: unknown; decision?: unknown; message?: unknown };
    if (typeof d.booking_id !== 'string' || !isBookingDecision(d.decision)) {
      throw new CompanyPublicError('INVALID_INPUT', 400, 'booking_decision is { booking_id, decision: "accept" | "decline" | "cancel", message? }.');
    }
    decision = { booking_id: d.booking_id, decision: d.decision, message: typeof d.message === 'string' ? d.message : null };
    await checkBookingDecision(deps, company, settings, decision.booking_id, decision.decision, { inPerson: caller.inPerson, principal: caller.principal });
  }

  if (sent(parts.mail_without_protection)) await mustHavePasswordMail(deps.storage, company.id);

  // The act runs after the details are stored, so it is checked against the company as they leave it.
  const after = { ...company, ...patch };
  if (parts.action === 'verify') mustHaveIdToCheck(after);
  if (parts.action === 'signatories_propose') await readExtractFile(deps, caller, parts.storage_key);
  if (parts.action === 'statement') await checkCompanyStatement(deps, after);
  return { company, decision };
}
