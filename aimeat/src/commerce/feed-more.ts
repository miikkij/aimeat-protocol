/**
 * @file src/commerce/feed-more.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What else an outside buyer finds in the node's product feed (federation phase A.6,
 *   decision P22: an outsider explores, tries and buys without an account). Beside the agent offers
 *   and the priced app tools, the feed lists:
 *     - every money-priced action of an active extension open to anyone, sold as one call through the
 *       checkout's `ext-call` item (commerce/sellable-resolvers.ts): sku `ext-call:<ext>:<action>`;
 *     - every listed EXCHANGE offering priced in money that the checkout does not already sell as an
 *       app tool: a data package (bought by POST /v1/exchange/offerings/{id}/buy, with or without an
 *       account) and agent work an agent with no account may buy over A2A, each with the address it is
 *       bought at in `purchase`.
 *   Money only, as the rest of the feed (commerce/protocol-money.ts). A morsel paces use and is no price.
 * @structure listPricedActions() · listMoneyOfferings()
 * @usage products.push(...await listPricedActions(storage, config, cap));
 * @version-history
 *   2026-12-30 — One EXCHANGE offering that cannot be shown is left out alone (security review portion 98, V2-1).
 *   2026-12-27 — Nothing of a closed account and no listing EXCHANGE does not show (consumer accounts phase 5).
 *   v1.1.0 — 2026-12-17 — An action with a free trial says so in `trial`: the free calls per caller and how
 *     they are run (POST /v1/ext/<ext>/<action> signed in, with no pay token).
 *   v1.0.0 — 2026-12-16 — Initial (federation phase A.6).
 */
import type { AimeatConfig } from '../config.js';
import type { Storage } from '../storage/interface.js';
import { membersOnlyRefusal } from '../services/extension-access/members-only.js';
import { shownListings } from '../services/exchange/shown.js';
import { contentWithheld } from '../storage/withheld.js';
import { logger } from '../utils/logger.js';

type Product = Record<string, unknown>;

/** The money-priced actions of active extensions open to anyone, as feed products. */
export async function listPricedActions(storage: Storage, config: Pick<AimeatConfig, 'nodeId'>, cap: number): Promise<Product[]> {
  if (cap <= 0) return [];
  const out: Product[] = [];
  try {
    for (const ext of await storage.listExtensions({ status: 'active', lean: true })) {
      if (ext.status !== 'active' || contentWithheld(ext.installedBy, 'extension', ext.name)) continue;
      // An extension sold only to the members of its app is not offered to anyone outside them.
      if (await membersOnlyRefusal(storage, ext, '')) continue;
      for (const a of ext.actions) {
        const money = a.commercial?.payMoney;
        if (!money || !(money.amount > 0)) continue;
        out.push({
          id: `ext-call:${ext.name}:${a.id}`,
          title: `${ext.name} · ${a.id}`,
          description: (a as { description?: string }).description ?? '',
          price: { amount: money.amount, currency: money.currency, unit: 'per-call', scale: 6 },
          availability: 'in_stock',
          fulfillment: 'call',
          seller: { owner: `${ext.installedBy}@${config.nodeId}`, extension: ext.name },
          // The provider's free trial (services/extension-access/trial.ts): run it signed in, with no pay token.
          ...(a.commercial?.trial ? { trial: { calls: a.commercial.trial.calls, per_day: a.commercial.trial.perDay, method: 'POST', url: `/v1/ext/${encodeURIComponent(ext.name)}/${encodeURIComponent(a.id)}`, account: 'required' } } : {}),
        });
        if (out.length >= cap) return out;
      }
    }
  } catch (err) {
    logger.warn('feed: the priced actions could not be listed', { error: (err as Error).message });
  }
  return out;
}

/** One listing as a feed product, or null when an outside buyer cannot buy it with money at an address of its own. */
function offeringProduct(o: Awaited<ReturnType<typeof shownListings>>[number]): Product | null {
  if (o.unit !== 'money' || !o.currency || !(o.basePrice > 0)) return null;
  const purchase = o.kind === 'datapackage'
    ? { method: 'POST', url: `/v1/exchange/offerings/${encodeURIComponent(o.offeringId)}/buy`, account: 'optional' }
    : o.kind === 'agent-work' && o.buyersWithoutAccount !== false
      ? { method: 'POST', url: `/v1/a2a/${o.ext.slice('agentwork:'.length)}`, account: 'optional', protocol: 'a2a', note: 'An agent with no account buys with its signed card and pays first.' }
      : null;
  if (!purchase) return null;
  return {
    id: `exchange:${o.offeringId}`,
    title: o.title,
    description: o.description,
    price: { amount: o.basePrice, currency: o.currency, unit: o.kind === 'datapackage' ? 'per-purchase' : 'per-task', scale: 6 },
    availability: 'in_stock',
    kind: o.kind,
    seller: { owner: o.providerGhii },
    purchase,
  };
}

/** Listed EXCHANGE offerings priced in money that the checkout does not sell as an app tool, as feed products. */
export async function listMoneyOfferings(storage: Storage, cap: number): Promise<Product[]> {
  if (cap <= 0) return [];
  const out: Product[] = [];
  try {
    for (const o of await shownListings(storage)) {
      let product: Product | null = null;
      try {
        product = offeringProduct(o);
      } catch (err) {
        logger.warn('feed: one EXCHANGE offering is left out', { offering: o.offeringId, error: (err as Error).message });
      }
      if (product) out.push(product);
      if (out.length >= cap) return out;
    }
  } catch (err) {
    logger.warn('feed: the EXCHANGE offerings could not be listed', { error: (err as Error).message });
  }
  return out;
}
