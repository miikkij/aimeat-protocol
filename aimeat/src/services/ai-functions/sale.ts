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
 * @structure functionCoordinate(ownerName, name) · assertMayBuy(ref, spend, freeRun) · chargeSoldRun(deps, args) ·
 *   holdsContract(storage, reader, ownerName, name) · endSoldContracts(storage, ownerGhii, ownerName, name)
 * @usage import { chargeSoldRun } from './sale.js';
 * @version-history
 *   2026-12-22 — A buyer with a paid part left when the function is removed is told, and the author gets a record
 *     that it is owed (services/exchange/product-ended.ts; Jouni, 2026-12-22).
 *   v1.2.0 — 2026-12-22 — holdsContract: a sold function's card shows its instructions to a buyer only
 *     (security review portion 33, F-05e40bc1fa).
 *   v1.1.0 — 2026-12-13 — The caller's session goes to the chokepoint, so a hosted app is asked contract:spend
 *     and its spending cap as on every other metered path (change-prover run on 61de2c1b70, defect 2).
 *     assertMayBuy: a dry run and a version comparison of a sold function are its author's only (defect 1
 *     and question 1), an agent or ecosystem app needs exchange:invoke as on the app-tool route, and a run
 *     no door called directly is not a purchase. endSoldContracts: a removed sold function's contracts and
 *     grants end with it, so a function made again under the name is bought again at its own price (question 2).
 *   v1.0.0 — 2026-12-13 — Initial (AI functions phase 5, selling).
 */
import type { Storage } from '../../storage/interface.js';
import type { AimeatConfig } from '../../config.js';
import { authoriseMeteredCall } from '../metered/access.js';
import { listEntitlementsByProvider, listGrantsByProvider, readEntitlementForCall, revokeEntitlement, revokeGrant } from '../metered/entitlements.js';
import { meteredRefusalText } from '../extension-access/metered-response.js';
import { tellPaidProductEnded } from '../exchange/product-ended.js';
import { FunctionRunError } from './run-error.js';
import { scopeIsCovered } from '../../utils/scope-coverage.js';
import type { CallerKind } from '../caller-facts.js';

/** The metered coordinate of a sold function: `aifn:<owner>/<name>` and the action `run`. */
export function functionCoordinate(ownerName: string, name: string): { ext: string; action: string } {
  return { ext: `aifn:${ownerName}/${name}`, action: 'run' };
}

/**
 * The caller's session as the chokepoint reads it: an app grant (role `app`) must hold contract:spend and
 * stay under its spending cap (services/metered/access.ts appSpendRefusal).
 */
export interface SpendSession { roles: string[]; scopes: string[]; appGrantId?: string | null }

/** The word an agent or an ecosystem app needs to spend its owner's contract, as on the app-tool invoke route. */
const SPEND_WORD = 'exchange:invoke';

/**
 * Refuse what may not buy a run of a sold function, before anything is decided or run (the caller is
 * outside the author's side). A dry run and a version comparison give a real answer with no purchase,
 * so they are the author's alone. A run no door called directly (a workflow, a job, a schedule, an
 * extension) carries no session to check a spend against. An agent or an ecosystem app needs
 * exchange:invoke (exchange:write covers it), the word the app-tool invoke route asks before a contract
 * is drawn on (routes/webmcp-invoke-gate.ts); an app grant is asked contract:spend in the chokepoint.
 */
export function assertMayBuy(ref: string, spend: (SpendSession & { kind: CallerKind }) | undefined, freeRun: boolean): void {
  if (freeRun) {
    throw new FunctionRunError('FUNCTION_SOLD', 403,
      `${ref} is sold per run: a dry run and a version comparison are for its author. Run it normally under your contract.`);
  }
  if (!spend) {
    throw new FunctionRunError('FUNCTION_SOLD', 403,
      `${ref} is sold per run and is bought only when you call it directly (aimeat_capabilities_invoke or POST /v1/capabilities/{id}/invoke), not from a workflow, a job, a schedule or an extension.`);
  }
  if ((spend.kind === 'agent' || spend.kind === 'ecosystem') && !scopeIsCovered(spend.scopes, SPEND_WORD)) {
    throw new FunctionRunError('SCOPE_DENIED', 403,
      `${ref} is sold per run, and a run spends your owner's contract, which needs the permission ${SPEND_WORD}. The owner gives it on this agent's page in Settings & Controls.`,
      { required: SPEND_WORD });
  }
}

/** Whether `reader` holds a contract or a grant for the function that is in force now. */
export async function holdsContract(storage: Storage, reader: string, ownerName: string, name: string): Promise<boolean> {
  const coord = functionCoordinate(ownerName, name);
  return (await readEntitlementForCall(storage, reader, coord.ext, coord.action))?.state === 'active';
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
  args: { ref: string; ownerName: string; name: string; title: string; caller: string; session: SpendSession },
): Promise<SoldRun | null> {
  const coord = functionCoordinate(args.ownerName, args.name);
  const label = `${args.title} (${args.ref})`;
  const outcome = await authoriseMeteredCall({
    config: deps.config, storage: deps.storage, caller: args.caller, session: args.session,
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

/**
 * End every contract and grant on a removed sold function's coordinate. Revoked, not deleted: the
 * buyer's history and spend stay readable, and a function made again under the same name is accepted
 * again at its own price instead of reviving a contract made for the one that is gone.
 */
export async function endSoldContracts(storage: Storage, ownerGhii: string, ownerName: string, name: string): Promise<number> {
  const coord = functionCoordinate(ownerName, name);
  const on = (e: { ext: string; action: string; state?: string }) => e.ext === coord.ext && e.action === coord.action && e.state !== 'revoked';
  let ended = 0;
  const contracts = (await listEntitlementsByProvider(storage, ownerGhii)).filter(on);
  for (const e of contracts) {
    if (await revokeEntitlement(storage, e.consumerGaii, e.ext, e.action)) ended++;
  }
  for (const g of (await listGrantsByProvider(storage, ownerGhii)).filter(on)) {
    if (await revokeGrant(storage, g.consumerGaii, g.ext, g.action)) ended++;
  }
  await tellPaidProductEnded(storage, { sellerGhii: ownerGhii, why: 'removed', at: new Date().toISOString(), contracts });
  return ended;
}
