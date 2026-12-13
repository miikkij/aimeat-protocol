/**
 * @file src/services/ai-functions/sale.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A sold AI function (payers buyer, `sale` { price, currency }): its exchange coordinate
 *   and the charge of one run. A sold function is offered on the exchange like a priced app tool
 *   (services/exchange/projection-ai-function.ts); a buyer accepts the offering with
 *   aimeat_exchange_accept, and each run is settled through the one metered chokepoint
 *   (services/metered/access.ts authoriseMeteredCall): the buyer's contract is found and charged, the
 *   operator's fee is taken and the author is credited with the rest, and a run that fails is refunded.
 *   The author's AI runs it (pay.ts), and the author's own side runs it free.
 *
 *   The price model and the fee are the priced app tool's, the same path the spec names for selling
 *   (doc-mxjp18xajruw section 20).
 * @structure functionCoordinate(ownerName, name) · chargeSoldRun(deps, args)
 * @usage import { chargeSoldRun } from './sale.js';
 * @version-history
 *   v1.0.0 — 2026-12-13 — Initial (AI functions phase 5, selling).
 */
import type { Storage } from '../../storage/interface.js';
import type { AimeatConfig } from '../../config.js';
import { authoriseMeteredCall } from '../metered/access.js';
import { meteredRefusalText } from '../extension-access/metered-response.js';
import { FunctionRunError } from './run-error.js';

/** The metered coordinate of a sold function: `aifn:<owner>/<name>` and the action `run`. */
export function functionCoordinate(ownerName: string, name: string): { ext: string; action: string } {
  return { ext: `aifn:${ownerName}/${name}`, action: 'run' };
}

/** What a settled run calls once it knows how it ended: `accrue` when it delivered, `refund` when it did not. */
export interface SoldRun { accrue(): Promise<void>; refund(): Promise<void> }

/**
 * Charge one run of a sold function to its caller's contract, before anything runs. Null when nothing
 * is charged (the author's own call). Refused with NO_CONTRACT (402) when the caller has accepted no
 * offering for it, or with the chokepoint's own code (an ended budget, a paused contract).
 */
export async function chargeSoldRun(
  deps: { storage: Storage; config: AimeatConfig },
  args: { ref: string; ownerName: string; name: string; title: string; caller: string },
): Promise<SoldRun | null> {
  const coord = functionCoordinate(args.ownerName, args.name);
  const label = `${args.title} (${args.ref})`;
  const outcome = await authoriseMeteredCall({
    config: deps.config, storage: deps.storage, caller: args.caller,
    product: { ext: coord.ext, action: coord.action, label, providerOwner: args.ownerName },
  });
  if (outcome.kind === 'free_owner') return null;
  if (outcome.kind === 'no_right') {
    throw new FunctionRunError('NO_CONTRACT', 402,
      `${args.ref} is sold per run. Accept its offering first: aimeat_exchange_offerings finds it, and aimeat_exchange_accept with its offering_id makes your contract.`,
      { coordinate: `${coord.ext}/${coord.action}` });
  }
  if (outcome.kind !== 'settled') {
    const r = meteredRefusalText(outcome, label, deps.config);
    throw new FunctionRunError(r.code, r.status, r.message);
  }
  return { accrue: async () => { await outcome.accrue(); }, refund: () => outcome.refund() };
}
