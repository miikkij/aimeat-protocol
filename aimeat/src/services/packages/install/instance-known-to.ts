/**
 * @file src/services/packages/install/instance-known-to.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The refusal for an installed package that belongs to another account. An install is its
 *   owner's private record, so an account with no relation to it is answered as if the id named
 *   nothing. The node operator's account, which GET /v1/instances/{id} serves, still reads why the
 *   act is refused.
 * @structure instanceMissing(id) · refuseOtherAccountsInstance(storage, caller, id, message)
 * @usage
 *   if (instance.owner !== caller.owner) {
 *     return refuseOtherAccountsInstance(storage, caller.owner, id, 'Only the instance owner can fork it');
 *   }
 * @version-history
 *   2026-12-26 -- Initial (consumer accounts phase 3).
 */
import type { Storage } from '../../../storage/interface.js';
import { actsForOperatorAccount } from '../../operator/override.js';

export interface InstanceRefusal { ok: false; status: number; code: string; message: string }

/** The one answer for an instance id that names nothing the caller may know of. */
export function instanceMissing(id: string): InstanceRefusal {
    return { ok: false, status: 404, code: 'NOT_FOUND', message: `Instance not found: ${id}` };
}

/** The answer to an account that does not own the install: 403 with the reason to the operator's, else 404. */
export async function refuseOtherAccountsInstance(
    storage: Storage, owner: string, id: string, message: string,
): Promise<InstanceRefusal> {
    if (await actsForOperatorAccount(storage, undefined, { principal: owner, owner })) {
        return { ok: false, status: 403, code: 'FORBIDDEN', message };
    }
    return instanceMissing(id);
}
