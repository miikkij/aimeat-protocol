/**
 * @file src/services/account/contracts-stopped-notice.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The buyers are told, once per closing, that the operator stopped the paid contracts of a
 *   closed account (./contracts-stopped.ts; Jouni, 2026-12-22). One notice for each person, however many
 *   contracts of the seller they and their agents and apps hold. A contract that costs its buyer nothing
 *   goes on, so nobody is told about it. A buyer with no account here (an outside party, a person of
 *   another node) has no bell, and reads the same in the refusal of the call.
 *
 *   The words are the notification's locale keys `notiftext.exchange_seller_stopped.*`; the English here
 *   is the fallback.
 * @structure productPage(ext) · tellBuyersContractsStopped(storage, config, sellerGhii, since)
 * @usage const told = await tellBuyersContractsStopped(storage, config, 'alice@node', '2026-12-22');
 * @version-history
 *   v1.0.0 — 2026-12-22 — Initial.
 */
import type { AimeatConfig } from '../../config.js';
import type { Storage } from '../../storage/interface.js';
import { localAccountName, localAccountOf } from '../../utils/gaii.js';
import { listEntitlementsByProvider, type MeteredEntitlement } from '../metered/entitlements.js';
import { resolvePacingToll } from '../metered/settlement.js';
import { notify } from '../notify.js';
import { isPartyRef } from '../parties/contract.js';
import { parseDatapackageCoordinate } from '../exchange/datapackage.js';
import { appDeepLink } from '../app/member-approve.js';
import { recordAccountEvent } from './events.js';

/** How many contracts one notice names. */
const NAMED = 5;

/**
 * Where the buyer used what the contract gives: the data package's page, the app, or the extensions page.
 * The node has no page that lists a person's contracts, so the notice leads to the product.
 */
export function productPage(ext: string): string {
  const pkg = parseDatapackageCoordinate(ext);
  if (pkg) return `/v1/dataset/${encodeURIComponent(pkg.ownerName)}/${encodeURIComponent(pkg.name)}`;
  if (ext.startsWith('apptool:')) return appDeepLink(ext.slice('apptool:'.length));
  // Agent work: the messages with the agent who does it are where it was ordered and delivered.
  if (ext.startsWith('agentwork:')) return '/v1/profile?tab=inbox';
  return '/v1/profile?tab=extensions';
}

/** Does the stop reach this contract: is it live, and does it cost its buyer a price or a pacing amount? */
function reached(config: AimeatConfig, e: MeteredEntitlement): boolean {
  const price = e.pricePerCall || (e.pricing.model === 'bundle' ? e.pricing.blockPrice : 0) || (e.pricing.model === 'subscription' ? e.pricing.periodPrice : 0);
  return e.state === 'active' && !e.grant && (price > 0 || resolvePacingToll(config, e.tollMorsels) > 0);
}

/** Tell every buyer with an account here. Answers how many were told. */
export async function tellBuyersContractsStopped(
  storage: Storage, config: AimeatConfig, sellerGhii: string, since: string,
): Promise<number> {
  // The products of each buyer's contracts, by their label, with where each was used.
  const byBuyer = new Map<string, Map<string, string>>();
  for (const e of await listEntitlementsByProvider(storage, sellerGhii)) {
    const buyer = reached(config, e) && !isPartyRef(e.consumerGaii) ? localAccountOf(e.consumerGaii) : null;
    if (buyer && await storage.getOwner(buyer)) byBuyer.set(buyer, (byBuyer.get(buyer) ?? new Map<string, string>()).set(e.capabilityLabel, productPage(e.ext)));
  }
  const seller = localAccountName(sellerGhii);
  for (const [buyer, products] of byBuyer) {
    const names = [...products.keys()];
    const items = names.slice(0, NAMED).join(', ') + (names.length > NAMED ? ` (+${names.length - NAMED})` : '');
    const link = products.get(names[0]!)!;
    // The buyer's home feed keeps the line after the bell is read, as it does for a contract's start and end.
    await recordAccountEvent(storage, {
      ownerGhii: `${buyer}@${config.nodeId}`, kind: 'contracts_stopped', subject: sellerGhii, link, data: { seller, name: items },
    }, config);
    await notify(storage, `${buyer}@${config.nodeId}`, {
      type: 'exchange_seller_stopped',
      title: `Your contracts with ${seller} are stopped`,
      body: `The account ${seller} was closed on ${since}, and the operator of this server stopped its contracts. `
        + `These do not work now: ${items}. Nothing is charged while they are stopped. `
        + 'They work again if the operator allows it or opens the account.',
      link,
      i18n: { key: 'exchange_seller_stopped', vars: { seller, since, items } },
    });
  }
  return byBuyer.size;
}
