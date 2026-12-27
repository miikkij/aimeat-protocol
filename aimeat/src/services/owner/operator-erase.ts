/**
 * @file src/services/owner/operator-erase.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The operator's erase of another person's account. One service function, called by the
 *   route DELETE /v1/admin/owners/:name, the MCP tool aimeat_admin_owner_delete and the operator half
 *   of DELETE /v1/owners/:name, so all three refuse the same cases with the same codes.
 *
 *   TWO STEPS, ON PURPOSE. The operator first deactivates the account (lifecycle.ts), which stops
 *   every credential and keeps the data, and only then erases it. An active account is refused with
 *   ACCOUNT_ACTIVE, so the admin route, the MCP tool and the admin pages never remove the account of a
 *   person who is still using it. DELETE /v1/owners/:name keeps its operator half, which erases any
 *   account in one call: it passes `activeToo`.
 *
 *   THE PERSON'S CONFIRMATION IS NOT GIVEN FOR THEM. Where the node keeps legal records only with the
 *   person's confirmation (apps.legal_records "export-and-consent"), the operator cannot give it: the
 *   erase answers LEGAL_RECORDS_CONSENT_REQUIRED and erases nothing. Each app follows its other users
 *   (the default of eraseOwner) unless the caller passes a choice for it.
 *
 * @structure eraseOwnerByOperator(storage, config, target, by, actorGaii, opts?) → OperatorEraseResult
 * @usage const r = await eraseOwnerByOperator(storage, config, 'alice', 'operator-bob', 'operator-bob@node');
 * @version-history
 *   2026-12-28 — A choice for a file name that is no app of the account (APP_NOT_FOUND) and a receiver no
 *     account here has the name of (APP_RECEIVER_NOT_FOUND) are refused before anything is written
 *     (security review portion 88).
 *   2026-12-27 — A call sent again answers that the account is deleted, where the node keeps the names of
 *     deleted accounts (consumer accounts phase 7).
 *   2026-12-25 — The answer names the providers that did not end the node's access to a connected account
 *     (security review, decisions of portions 53 and 54).
 *   2026-12-23 — The last active operator is not erased: 409 CONFLICT (operators.ts keepAnotherOperator;
 *     change-prover, security review portion 45).
 *   v1.1.0 — 2026-12-23 — `opts`: the operator half of DELETE /v1/owners/:name runs through here, so it
 *     no longer stores a confirmation in the person's name from the operator's request (security review
 *     portion 45, coherence C1).
 *   v1.0.0 — 2026-12-13 — Initial: an operator could only deactivate an account from the admin page
 *     and over MCP; erasing one needed a hand-made REST call.
 */
import type { Storage } from '../../storage/interface.js';
import type { AimeatConfig } from '../../config.js';
import { accountNameRetired } from '../account-name/account-name.js';
import { eraseOwner } from './erasure.js';
import { LastOperatorError } from '../operators.js';
import { LegalRecordsConsentRequired } from '../app/transfer/erasure-apps.js';
import { appsNotHeld, type ErasureChoice } from '../app/transfer/erasure-plan.js';
import { unknownReceivers } from './erasure-confirmation.js';
import { recordOperatorAction } from '../operator-record/access-audit.js';
import { announceOperatorServices } from '../operator-services-record/events.js';
import { withoutAccounts } from '../connections/end-at-provider.js';

export type OperatorEraseResult =
  | {
    ok: true; agentsDeleted: number; deletionLog: string[];
    /** The providers that did not end the node's access. The operator is not told which account it was. */
    accessLeft: ReturnType<typeof withoutAccounts>;
    /** The account was deleted before this call: a call sent again. Known only on a node that keeps the names of deleted accounts. */
    alreadyDeleted?: true;
  }
  | { ok: false; status: number; code: string; message: string; details?: Record<string, unknown> };

/**
 * Erase `target` for the operator `by` (account name). `actorGaii` is the exact principal that
 * asked (the operator in person or their agent), for the operator trail. `opts.activeToo` erases an
 * account that was not deactivated first, and `opts.apps` is a choice per app file name.
 */
export async function eraseOwnerByOperator(
  storage: Storage, config: AimeatConfig, target: string, by: string, actorGaii: string,
  opts: { activeToo?: boolean; apps?: Record<string, ErasureChoice> } = {},
): Promise<OperatorEraseResult> {
  if (target === by) {
    return { ok: false, status: 400, code: 'INVALID_INPUT', message: 'You cannot erase your own account here. Delete it from your own account page.' };
  }
  const owner = await storage.getOwner(target);
  if (!owner) {
    if (await accountNameRetired(storage, config, target)) return { ok: true, agentsDeleted: 0, deletionLog: [], accessLeft: [], alreadyDeleted: true };
    return { ok: false, status: 404, code: 'NOT_FOUND', message: `Owner not found: ${target}` };
  }
  if (!owner.disabledAt && !opts.activeToo) {
    return {
      ok: false, status: 409, code: 'ACCOUNT_ACTIVE',
      message: `The account ${target} is active. Deactivate it first (aimeat_admin_owner_disable or POST /v1/admin/owners/${target}/disable), then erase it.`,
    };
  }

  // A mistyped file name would leave its app to the default, which can be deletion, and a receiver nobody
  // here has the name of would leave it with an operator. Both are refused, as in the person's own route.
  const choices = opts.apps ?? {};
  const missing = await appsNotHeld(storage, `${target}@${config.nodeId}`, choices);
  if (missing.length) {
    return { ok: false, status: 400, code: 'APP_NOT_FOUND', message: `This account has no app named ${missing.join(', ')}. Nothing was deleted.`, details: { apps: missing } };
  }
  const unknown = await unknownReceivers({ storage, config }, choices, target);
  if (unknown.length) {
    return { ok: false, status: 400, code: 'APP_RECEIVER_NOT_FOUND', message: `An app cannot be given to ${unknown.join(', ')}: no other account here has that name. Nothing was deleted.`, details: { accounts: unknown } };
  }

  // The trail is written before the erase, as the person's own route does: the usage row and the
  // log line outlive the account, and a failed erase still shows that the operator asked.
  await recordOperatorAction(storage, config, {
    operatorGhii: `${by}@${config.nodeId}`, actorGaii,
    ownerOf: `${target}@${config.nodeId}`, area: 'account', action: 'delete', subject: target,
  });

  try {
    const { agentsDeleted, deletionLog, accessLeft } = await eraseOwner(storage, config.nodeId, target, config, { apps: choices, legalConsent: null, keepAnOperator: true });
    await announceOperatorServices(storage, config);
    return { ok: true, agentsDeleted, deletionLog, accessLeft: withoutAccounts(accessLeft) };
  } catch (err) {
    if (err instanceof LastOperatorError) return { ok: false, status: err.status, code: err.code, message: err.message };
    if (err instanceof LegalRecordsConsentRequired) {
      return {
        ok: false, status: err.status, code: err.code,
        message: `This node keeps legal records only with the person's own confirmation, which an operator cannot give. The apps it concerns: ${err.apps.join(', ')}. The person erases the account themselves, or the node's apps.legal_records setting changes.`,
        details: { apps: err.apps },
      };
    }
    throw err;
  }
}
