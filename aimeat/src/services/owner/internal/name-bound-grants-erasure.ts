/**
 * @file src/services/owner/internal/name-bound-grants-erasure.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The account erasure's step for the records that name a person by `name@node` and
 *   that other people or the operator keep, so the erased person's own memory does not hold them:
 *     - the operator's beneficiary approval (commerce/beneficiary-release.ts): deleted, it attests to
 *       that person only;
 *     - the accountant grants other owners gave the person (finance/accountant-access.ts): the person
 *       is taken off every client's list;
 *     - the data processing agreements that name the person's account as the counterparty's
 *       (compliance-agreements.ts): the agreement stays, as the operator's legal record, without the
 *       account, and with what the account had already signed;
 *     - the grants other owners' AI functions give the person or their agents, and the person's
 *       counts in those functions' quotas (ai-functions/erasure.ts);
 *     - the companies whose confirmed signatory the person's account is linked to
 *       (company-verification/signatories.ts): the signatory stays, without the account;
 *     - the right an operator gave the person to open apps to the internet, and to add domains, without
 *       asking (internet-opening/opening-store.ts forgetOpener): removed.
 *   A deleted account name is released for reuse (decision 2026-08-10), so each of these made the next
 *   person to register the name payable, a reader of someone's books, or a party to an agreement
 *   (secaudit2026oct26). The entries an older erasure left are refused at the time of use instead
 *   (services/account/instance.ts heldSince).
 * @structure eraseNameBoundGrants(deps, name)
 * @usage const c = await eraseNameBoundGrants({ storage, config }, name);   // services/owner/erasure.ts
 * @version-history
 *   v1.4.0 -- 2026-12-26 -- The right to open apps without an operator (security review portion 72, F-f94ca0f520).
 *   v1.3.0 -- 2026-12-26 -- The account linked to a company's signatory (security review portion 79).
 *   v1.2.0 -- 2026-12-24 -- A signature the account made is recorded on the agreement before the name is
 *     released (security review portion 52, after the change proof).
 *   v1.1.0 -- 2026-12-12 -- AI function grants and quota counts (change-prover run on AI functions phase 3).
 *   v1.0.0 -- 2026-10-27 -- Initial (secaudit2026oct26: beneficiary-release, accountant-access and
 *     compliance-agreements counterparty name reuse).
 */
import type { AimeatConfig } from '../../../config.js';
import type { Storage } from '../../../storage/interface.js';
import { deleteApprovalOf } from '../../../commerce/beneficiary-release.js';
import { removeAccountantEverywhere } from '../../finance/accountant-access.js';
import { releaseCounterpartyAccount } from '../../compliance/agreements.js';
import { recordSignaturesOf } from '../../compliance/agreements-sign.js';
import { eraseFromFunctions } from '../../ai-functions/erasure.js';
import { releaseSignatoryAccount } from '../../company-verification/signatories.js';
import { forgetOpener } from '../../internet-opening/opening-store.js';

/** Clear these records for the erased `name`. Answers what changed, per kind. */
export async function eraseNameBoundGrants(
  deps: { storage: Storage; config: AimeatConfig }, name: string,
): Promise<{ approvals: number; accountantLists: number; agreements: number; functions: number; signatories: number; openers: number }> {
  const { storage, config: { nodeId } } = deps;
  const ghii = `${name}@${nodeId}`;
  const approvals = await deleteApprovalOf(storage, ghii) ? 1 : 0;
  const accountantLists = await removeAccountantEverywhere(storage, ghii);
  await recordSignaturesOf(deps, ghii);
  const agreements = await releaseCounterpartyAccount(storage, nodeId, ghii);
  const functions = await eraseFromFunctions(storage, nodeId, name);
  const signatories = await releaseSignatoryAccount(storage, ghii);
  const openers = await forgetOpener(deps, name) ? 1 : 0;
  return { approvals, accountantLists, agreements, functions, signatories, openers };
}
