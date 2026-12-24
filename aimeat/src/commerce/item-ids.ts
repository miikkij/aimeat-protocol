/**
 * @file src/commerce/item-ids.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The one pair of functions that writes and reads an item id (a sku) on the outward
 *   commerce protocols (ACP, UCP) and in the product feed. ACP and UCP each had a copy of both: a
 *   membership, a plan, an account's package and a pacing pack were shown as `offer:...`, an id nobody
 *   could buy with again, and only ACP read an extension call.
 *
 *   An id names the kind first and then what the checkout line of that kind needs:
 *     offer:<agent GAII>:<offer id>            app-tool:<owner>/<app file>:<tool>
 *     ext-call:<extension>:<action>            subscription:<extension>:<plan id>
 *     membership:<owner>/<app file>:<role>     package-account:<group id>
 *     package:<repository>|<group id>|<buy or renew:...>
 *     pacing-pack
 *   A group id carries "::", so a package id separates its parts with "|".
 * @structure parseItemId() · itemIdOf()
 * @usage const ref = parseItemId('app-tool:alice/shop.html:quote');
 * @version-history
 *   v1.0.0 — 2026-12-22 — Moved here from routes/commerce-acp.ts and routes/commerce-ucp.ts, one pair for
 *     both; every kind the checkout sells has an id of its own (coherence review of portion 34, remark 2).
 */
import { CommerceError } from './errors.js';
import type { SellableRef } from './sellable-resolvers.js';
import type { CheckoutLineItem } from './types.js';

/** The kinds whose line names an app (or an extension) and one thing in it: `<kind>:<app>:<tool>`. */
const APP_KINDS: readonly string[] = ['app-tool', 'ext-call', 'membership', 'subscription'];
const PACKAGE = 'package:';
const PACKAGE_ACCOUNT = 'package-account:';
const PACING_PACK = 'pacing-pack';

/** The checkout line an item id names, or CommerceError 400 INVALID_ITEM. */
export function parseItemId(id: string): SellableRef {
  if (id === PACING_PACK) return { kind: PACING_PACK };
  if (id.startsWith(PACKAGE_ACCOUNT) && id.length > PACKAGE_ACCOUNT.length) return { kind: 'package-account', app: id.slice(PACKAGE_ACCOUNT.length) };
  if (id.startsWith(PACKAGE)) {
    const [repository, groupId, offerId] = id.slice(PACKAGE.length).split('|');
    if (repository && groupId) return { kind: 'package', agent: repository, app: groupId, offer_id: offerId || 'buy' };
  }
  const [kind = '', where = '', ...rest] = id.split(':');
  const what = rest.join(':');
  if (where && what) {
    if (kind === 'offer') return { kind, agent: where, offer_id: what };
    if (APP_KINDS.includes(kind)) return { kind, app: where, tool: what };
  }
  throw new CommerceError('INVALID_ITEM', 400, `Unparseable item id: ${id} (use "offer:<agentGaii>:<offerId>", "app-tool:<owner>/<appId>:<tool>", "ext-call:<extension>:<action>", "membership:<owner>/<appId>:<role>", "subscription:<extension>:<plan>", "package:<repository>|<group id>|buy" or "package-account:<group id>")`);
}

/** The item id of a checkout line: parseItemId reads it back to a line of the same kind. */
export function itemIdOf(line: Pick<CheckoutLineItem, 'kind' | 'agent' | 'offerId' | 'app'>): string {
  if (line.kind === PACING_PACK) return PACING_PACK;
  if (line.kind === 'package-account') return `${PACKAGE_ACCOUNT}${line.app ?? line.agent}`;
  if (line.kind === 'package') return `${PACKAGE}${line.agent}|${line.app ?? ''}|${line.offerId}`;
  if (APP_KINDS.includes(line.kind)) return `${line.kind}:${line.app ?? line.agent}:${line.offerId}`;
  return `offer:${line.agent}:${line.offerId}`;
}
