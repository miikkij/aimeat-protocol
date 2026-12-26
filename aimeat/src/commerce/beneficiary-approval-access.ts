/**
 * @file src/commerce/beneficiary-approval-access.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Reading and recording a beneficiary's approval: one function each for
 *   GET and POST /v1/commerce/beneficiary/approvals and the two branches of
 *   aimeat_commerce_beneficiary_approve.
 *
 *   READ. Anyone reads their own state. Another person's state is an operator question asked through
 *   operatorOverride (the operator in person, or the operator's agent holding operator:admin), which
 *   writes the operator trail that person reads in their account feed.
 *
 *   RECORD. Each surface first holds its own gate (requireOperator on REST; the operator check and
 *   commerce:beneficiary-verify on MCP); the input is checked here. Recording another person's approval
 *   then asks operatorOverride with action 'verify', so that person's feed names the operator's act;
 *   recording your own writes no line. `verifiedBy` is the principal that recorded it: the agent when
 *   an agent did.
 *
 *   Before 2026-12-16 the MCP tool asked the read without the trail and named the agent's person in
 *   `verifiedBy`, and neither surface wrote a trail line for a recorded approval (portion 17,
 *   F-df9bc59a9b).
 * @structure ApprovalStateView · ApprovalStateRead · readApprovalState(deps, auth, self, asked) ·
 *   ApprovalRecordInput · ApprovalRecordResult · recordApprovalAs(deps, auth, self, principal, input)
 * @usage
 *   const out = await readApprovalState({ storage, config }, req.auth, self, asked);
 *   const put = await recordApprovalAs({ storage, config }, req.auth, self, resolveIdentity(req.auth!, config.nodeId), input);
 * @version-history
 *   2026-12-26 — A new approval is for a person's identity (utils/gaii.ts isValidGHII), the name a split may
 *     name (security review portion 76, coherence C8).
 *   2026-12-16 — recordApprovalAs checks the input for both surfaces: the MCP tool stored an approval under
 *     any non-empty `ghii`, and one under a bare name was never read by the eligibility check. It refuses
 *     INVALID_INPUT (400) as the REST route did (portion 17 coherence remark 19).
 *   2026-12-16 — Initial: the read moved out of GET /v1/commerce/beneficiary/approvals unchanged, and the
 *     record out of POST, with the operator trail for another person's approval added, so the MCP tool
 *     calls both (portion 17, F-df9bc59a9b).
 */
import type { AimeatConfig } from '../config.js';
import type { Storage } from '../storage/interface.js';
import { isValidGHII } from '../utils/gaii.js';
import { operatorOverride, type OperatorAuth } from '../services/operator/override.js';
import { readApproval, putApproval, beneficiaryEligibility, type BeneficiaryApproval } from './beneficiary-release.js';

/** What both surfaces answer about one beneficiary. */
export interface ApprovalStateView {
  ghii: string;
  approval: BeneficiaryApproval | null;
  state: string;
  payable: boolean;
  message: string;
}

export type ApprovalStateRead =
  | { ok: true; view: ApprovalStateView }
  | { ok: false; code: 'FORBIDDEN'; message: string };

/**
 * The approval state of `asked`, or of the caller's own account (`self`, the owner GHII of the
 * caller's resolved identity) when `asked` is empty. Reading somebody else's is admitted only through
 * operatorOverride, which writes the trail before the read.
 */
export async function readApprovalState(
  deps: { storage: Storage; config: AimeatConfig },
  auth: OperatorAuth | null | undefined,
  self: string,
  asked: string,
): Promise<ApprovalStateRead> {
  const { storage, config } = deps;
  if (asked && asked !== self && !(await operatorOverride(storage, config, auth,
    { ownerOf: asked, area: 'beneficiary', action: 'read', subject: 'approval' }))) {
    return { ok: false, code: 'FORBIDDEN', message: 'You may read your own approval state only' };
  }
  const ghii = asked || self;
  const approval = await readApproval(storage, ghii);
  const gate = await beneficiaryEligibility(storage, config, ghii);
  return { ok: true, view: { ghii, approval, state: gate.state, payable: gate.eligible, message: gate.message } };
}

/** An approval to record, as the surface read it; `verifiedBy` is the recording principal, given separately. */
export type ApprovalRecordInput = Omit<Parameters<typeof putApproval>[1], 'verifiedBy' | 'state'> & { state: unknown };

export type ApprovalRecordResult =
  | { ok: true; approval: BeneficiaryApproval }
  | { ok: false; status: 400 | 403; code: 'FORBIDDEN' | 'INVALID_INPUT'; message: string };

/**
 * Record an approval the surface has already gated (the operator, and on MCP commerce:beneficiary-verify).
 * The input is checked here, once for both surfaces: `ghii` is an owner GHII (owner@node-id), because
 * the eligibility check reads the approval under that name and one stored under a bare name is never
 * read; `state` is one of the three; a verification says how it was established. Another person's
 * approval then passes operatorOverride with action 'verify', which writes the trail line in that
 * person's feed before the write; the caller's own account (`self`) writes none.
 */
export async function recordApprovalAs(
  deps: { storage: Storage; config: AimeatConfig },
  auth: OperatorAuth | null | undefined,
  self: string,
  principal: string,
  raw: ApprovalRecordInput,
): Promise<ApprovalRecordResult> {
  const { storage, config } = deps;
  const ghii = typeof raw.ghii === 'string' ? raw.ghii.trim() : '';
  // An approval that is stored under another form of name can still be taken back.
  if (!isValidGHII(ghii) && !(ghii.indexOf('@') > 0 && await readApproval(storage, ghii))) {
    return { ok: false, status: 400, code: 'INVALID_INPUT', message: '`ghii` must be an owner GHII (owner@node-id)' };
  }
  const state = raw.state;
  if (state !== 'verified' && state !== 'unverified' && state !== 'rejected') {
    return { ok: false, status: 400, code: 'INVALID_INPUT', message: '`state` must be verified, unverified or rejected' };
  }
  if (state === 'verified' && typeof raw.method !== 'string') {
    return { ok: false, status: 400, code: 'INVALID_INPUT',
      message: 'A verification must say HOW representation was established. Set `method`, e.g. "suomifi-valtuudet" or "contract-on-file".' };
  }
  const input = { ...raw, ghii, state: state as BeneficiaryApproval['state'] };
  if (input.ghii !== self && !(await operatorOverride(storage, config, auth,
    { ownerOf: input.ghii, area: 'beneficiary', action: 'verify', subject: 'approval' }))) {
    return { ok: false, status: 403, code: 'FORBIDDEN', message: 'Recording an approval is an operator action' };
  }
  const approval = await putApproval(storage, { ...input, verifiedBy: principal });
  return { ok: true, approval };
}
