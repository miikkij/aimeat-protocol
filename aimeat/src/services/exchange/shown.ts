/**
 * @file src/services/exchange/shown.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Which listings, needs and bids of EXCHANGE this node shows to the public. A listing stays
 *   stored as `listed` while its source is closed, because nothing is written when an account closes or a
 *   moderator decides, so every public reader asks here, and a new contract does:
 *     - the seller's account is closed, on a node that hides a closed account's content;
 *     - the app that sells the tool is hidden, by an operator, by a decision or by its owner's closed account;
 *     - a moderator decided against the agent that does the work.
 *   All three only with moderation.hide_closed_content on. A need and a bid are shown while the account of the one who posted it is.
 *
 *   An operator's check (services/aml/, services/data-intermediation/), the owner's own overview and the
 *   projection read the listings themselves (market.ts), and see all of them. A seller sees their own.
 * @structure shownOfferings · offeringShown · shownListings · needShown · shownNeeds · shownBids
 * @usage const rows = await shownListings(storage);   // what is for sale, as the public sees it
 * @version-history
 *   2026-12-30 — A listing that names its app without `.html` follows the app that name stands for.
 *   v1.0.0 — 2026-12-27 — Initial (consumer accounts phase 5). A hidden app's tools were on EXCHANGE for
 *     everybody, and a new contract for one was made.
 */
import type { Storage } from '../../storage/interface.js';
import { localAccountName, ownerGhiiOf } from '../../utils/gaii.js';
import { closedContentHidden } from '../../storage/withheld-state.js';
import { contentWithheld, ownerWithheld } from '../../storage/withheld.js';
import { closedAppsNamed } from '../app-record/app-ref.js';
import { getNeed, listBids, listNeeds, listOfferings, type Bid, type Need, type Offering } from './market.js';

type Reads = Pick<Storage, 'findClosedApps' | 'appFilenamesAmong'>;

/** The app whose tool a listing sells, or null for another kind of product. */
function appOf(o: Offering): { ownerName: string; filename: string } | null {
  return o.surface?.kind === 'app-tool' ? { ownerName: o.surface.ownerName, filename: o.surface.appId } : null;
}

/** Is the seller's account closed, or was the extension, the data package or the agent a listing sells decided against? */
function sellerWithheld(o: Offering): boolean {
  if (ownerWithheld(o.providerGhii)) return true;
  if (o.kind === 'ext-action') return contentWithheld(null, 'extension', o.ext);
  if (o.kind === 'datapackage') return contentWithheld(null, 'data_package', `${ownerGhiiOf(o.providerGhii)}::${o.ext.slice(o.ext.indexOf('/') + 1)}`);
  return o.surface?.kind === 'agent-work'
    && contentWithheld(o.providerGhii, 'agent', `${o.surface.agentName}#${ownerGhiiOf(o.providerGhii)}`);
}

const keyOf = (a: { ownerName: string; filename: string }): string => `${a.ownerName}/${a.filename}`;

/**
 * The listings of `offerings` the public sees. `reader` is the resolved identity of who asks, whose own
 * listings all stay. One question to storage, for the apps behind them all.
 */
export async function shownOfferings(storage: Reads, offerings: Offering[], reader?: string | null): Promise<Offering[]> {
  if (!closedContentHidden()) return offerings;
  const own = reader ? localAccountName(reader) : null;
  const open = offerings.filter(o => o.providerOwner === own || !sellerWithheld(o));
  const apps = new Map(open.flatMap((o) => {
    const app = o.providerOwner === own ? null : appOf(o);
    return app ? [[keyOf(app), app] as const] : [];
  }));
  if (apps.size === 0) return open;
  const hidden = new Set((await closedAppsNamed(storage, [...apps.values()])).filter(a => a.operatorHidden).map(keyOf));
  if (hidden.size === 0) return open;
  return open.filter((o) => {
    const app = appOf(o);
    return o.providerOwner === own || !app || !hidden.has(keyOf(app));
  });
}

/** Does the public see this one listing? What a contract holder and the seller still read is the caller's to ask. */
export async function offeringShown(storage: Reads, o: Offering, reader?: string | null): Promise<boolean> {
  return (await shownOfferings(storage, [o], reader)).length === 1;
}

/** What is for sale, as the public sees it. */
export async function shownListings(storage: Storage, reader?: string | null): Promise<Offering[]> {
  return shownOfferings(storage, await listOfferings(storage), reader);
}

/** Does the public see this need? */
export function needShown(n: Need): boolean {
  return !ownerWithheld(n.requesterGaii);
}

/** The posted needs the public sees. */
export async function shownNeeds(storage: Storage, opts?: { openOnly?: boolean; owner?: string }): Promise<Need[]> {
  return (await listNeeds(storage, opts)).filter(needShown);
}

/** The bids on a need the public sees: none while the need itself is not shown, and none of a closed account. */
export async function shownBids(storage: Storage, needId: string): Promise<Bid[]> {
  const bids = (await listBids(storage, needId)).filter(b => !ownerWithheld(b.bidderGhii));
  if (bids.length === 0) return bids;
  const need = await getNeed(storage, needId);
  return !need || needShown(need) ? bids : [];
}
