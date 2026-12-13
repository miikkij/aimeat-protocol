/**
 * @file src/services/owner/operator-erase.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The operator's erase of another person's account, after deactivation. One service
 *   function, called by the route DELETE /v1/admin/owners/:name and the MCP tool
 *   aimeat_admin_owner_delete, so both refuse the same cases with the same codes.
 *
 *   TWO STEPS, ON PURPOSE. The operator first deactivates the account (lifecycle.ts), which stops
 *   every credential and keeps the data, and only then erases it. An active account is refused with
 *   ACCOUNT_ACTIVE, so this route, the MCP tool and the admin pages never remove the account of a
 *   person who is still using it. DELETE /v1/owners/:name is unchanged: the person erases their own
 *   account in one step there, and its operator half still erases any account in one call.
 *
 *   THE PERSON'S CHOICES ARE NOT MADE FOR THEM. Each app follows its other users (the default of
 *   eraseOwner), and where the node keeps legal records only with the person's confirmation
 *   (apps.legal_records "export-and-consent"), the operator cannot give that confirmation: the erase
 *   answers LEGAL_RECORDS_CONSENT_REQUIRED and erases nothing.
 *
 * @structure eraseOwnerByOperator(storage, config, target, by, actorGaii) → OperatorEraseResult
 * @usage const r = await eraseOwnerByOperator(storage, config, 'alice', 'operator-bob', 'operator-bob@node');
 * @version-history
 *   v1.0.0 — 2026-12-13 — Initial: an operator could only deactivate an account from the admin page
 *     and over MCP; erasing one needed a hand-made REST call.
 */
import type { Storage } from '../../storage/interface.js';
import type { AimeatConfig } from '../../config.js';
import { eraseOwner } from './erasure.js';
import { LegalRecordsConsentRequired } from '../app/transfer/erasure-apps.js';
import { recordOperatorAction } from '../operator/access-audit.js';
import { announceOperatorServices } from '../operator-services/events.js';

export type OperatorEraseResult =
  | { ok: true; agentsDeleted: number; deletionLog: string[] }
  | { ok: false; status: number; code: string; message: string; details?: Record<string, unknown> };

/**
 * Erase `target` for the operator `by` (account name). `actorGaii` is the exact principal that
 * asked (the operator in person or their agent), for the operator trail.
 */
export async function eraseOwnerByOperator(
  storage: Storage, config: AimeatConfig, target: string, by: string, actorGaii: string,
): Promise<OperatorEraseResult> {
  if (target === by) {
    return { ok: false, status: 400, code: 'INVALID_INPUT', message: 'You cannot erase your own account here. Delete it from your own account page.' };
  }
  const owner = await storage.getOwner(target);
  if (!owner) return { ok: false, status: 404, code: 'NOT_FOUND', message: `Owner not found: ${target}` };
  if (!owner.disabledAt) {
    return {
      ok: false, status: 409, code: 'ACCOUNT_ACTIVE',
      message: `The account ${target} is active. Deactivate it first (aimeat_admin_owner_disable or POST /v1/admin/owners/${target}/disable), then erase it.`,
    };
  }

  // The trail is written before the erase, as the person's own route does: the usage row and the
  // log line outlive the account, and a failed erase still shows that the operator asked.
  await recordOperatorAction(storage, config, {
    operatorGhii: `${by}@${config.nodeId}`, actorGaii,
    ownerOf: `${target}@${config.nodeId}`, area: 'account', action: 'delete', subject: target,
  });

  try {
    const { agentsDeleted, deletionLog } = await eraseOwner(storage, config.nodeId, target, config, { apps: {}, legalConsent: null });
    await announceOperatorServices(storage, config);
    return { ok: true, agentsDeleted, deletionLog };
  } catch (err) {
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
