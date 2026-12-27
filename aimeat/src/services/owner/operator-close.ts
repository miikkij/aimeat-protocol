/**
 * @file src/services/owner/operator-close.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The operator closes an account, with the choice to stop its paid contracts too
 *   (Jouni, 2026-12-22). One operation for POST /v1/admin/owners/:name/disable and the MCP tool
 *   aimeat_admin_owner_disable.
 *
 *   A closed account sells nothing new, and what its buyers have paid for runs to its end
 *   (services/account/contracts-stopped.ts). For an account closed for abuse the operator can stop
 *   those contracts as well. The choice is off unless given:
 *
 *     - the account is open: it is closed as always, and with the choice on its contracts stop;
 *     - the account is closed already and the choice is given, on or off: only the contracts change. Who
 *       closed the account stays as it was, so a directory or a home node that closed it can still open it;
 *     - the account is closed already and no choice is given: as before this choice existed.
 *
 *   The stop goes with the closing, so opening the account (reactivateOwnerByOperator, and every other
 *   opening) ends it with nothing to undo. The act is written to the operator trail as the closing is.
 * @structure CloseByOperatorResult · closeOwnerByOperator(storage, config, act)
 * @usage const r = await closeOwnerByOperator(storage, config, { target: 'alice', by: 'op', actorGaii, stopPaidContracts: true });
 * @version-history
 *   v1.0.0 — 2026-12-22 — Initial.
 */
import type { AimeatConfig } from '../../config.js';
import type { Storage } from '../../storage/interface.js';
import { logger } from '../../utils/logger.js';
import { paidContractsStopped, setPaidContractsStopped } from '../account/contracts-stopped.js';
import { tellBuyersContractsStopped } from '../exchange/contracts-stopped-notice.js';
import { recordOperatorAction } from '../operator-record/access-audit.js';
import { deactivateOwnerByOperator, type OwnerLifecycleResult } from './lifecycle.js';

export interface CloseByOperator {
  /** The account to close, and the operator's account name. */
  target: string;
  by: string;
  /** The exact principal that acts: the operator in person, or their agent. */
  actorGaii: string;
  /** Stop (true) or let run (false) what buyers have already paid for. Absent: not touched. */
  stopPaidContracts?: boolean;
}

export type CloseByOperatorResult =
  | { ok: true; result: OwnerLifecycleResult; paidContractsStopped: boolean; buyersTold: number }
  | { ok: false; status: number; code: string; message: string };

const NOTHING_ENDED: OwnerLifecycleResult = { sessionsRevoked: 0, patsRevoked: 0, grantsRevoked: 0, incomplete: [] };

/** Close `target` and set the choice, or change the choice alone on an account that is closed already. */
export async function closeOwnerByOperator(storage: Storage, config: AimeatConfig, act: CloseByOperator): Promise<CloseByOperatorResult> {
  const { target, by, actorGaii, stopPaidContracts: stop } = act;
  const onlyTheChoice = stop !== undefined && target !== by && !!(await storage.getOwner(target))?.disabledAt;
  let result = NOTHING_ENDED;
  if (!onlyTheChoice) {
    const closed = await deactivateOwnerByOperator(storage, target, by, { config, actorGaii });
    if (!closed.ok) return closed;
    result = closed.result!;
  }

  const ghii = `${target}@${config.nodeId}`;
  let buyersTold = 0;
  if (stop !== undefined) {
    const set = await setPaidContractsStopped(storage, target, config.nodeId, stop, by);
    if (set.changed) {
      await recordOperatorAction(storage, config, {
        operatorGhii: `${by}@${config.nodeId}`, actorGaii, ownerOf: ghii, area: 'account', action: stop ? 'contracts-stop' : 'contracts-run',
      });
    }
    const since = set.tellBuyers ? await paidContractsStopped(storage, ghii) : null;
    if (since) {
      // The contracts are stopped already: a notice that fails does not undo it, and the refusal of a
      // call says the same thing to the buyer.
      buyersTold = await tellBuyersContractsStopped(storage, config, ghii, since).catch((err: unknown) => {
        logger.warn('operator-close: the buyers were not told that the contracts are stopped', { seller: ghii, error: String(err) });
        return 0;
      });
    }
  }
  return { ok: true, result, paidContractsStopped: !!(await paidContractsStopped(storage, ghii)), buyersTold };
}
