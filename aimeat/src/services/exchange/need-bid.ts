/**
 * @file src/services/exchange/need-bid.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The demand side of EXCHANGE, written once for its REST routes and MCP tools: posting a
 *   NEED (POST /v1/exchange/needs, aimeat_exchange_need_post) and a provider's BID on one
 *   (POST /v1/exchange/needs/:id/bids, aimeat_exchange_bid). Each function takes the resolved caller
 *   and the input, applies the rules and stores the record; the surface only reads its input and
 *   renders the answer.
 *
 *   The two surfaces built both records in two copies before 2026-12-16 (portion 17 coherence remarks
 *   14 and 15). The rules were the same that day; one function keeps them the same.
 *
 *   A need that names an app names the requester's OWN app: the public list shows the app's name beside the
 *   request, so a seller is not told that another person's app asks (F-beb62bfa4e). A need of a person, or of
 *   their AI, names no app (Jouni, 2026-12-24); the list then shows the account that asks. A bid keeps the price it was placed at,
 *   and the requester accepts that price or is refused (./accept-bid.ts). Sizes and counts are in
 *   ./market-limits.ts.
 * @structure postNeed · NeedInput · NeedOutcome · closeNeed · placeBid · BidInput · BidOutcome
 * @usage
 *   const out = await postNeed({ storage, config }, { requesterGaii, requesterOwner, description, appId, ... });
 *   const bid = await placeBid({ storage }, { needId, bidderGhii, bidderOwner, ext, action, ... });
 * @version-history
 *   2026-12-27 — The matches of a need leave out what is not shown (./shown.ts), and the need of a closed
 *     account takes no bid (consumer accounts phase 5).
 *   2026-12-26 — The refusal of another account's app does not say whether that account has it
 *     (consumer accounts phase 3).
 *   v1.2.1 — 2026-12-25 — postNeed refuses a budget in morsels without asking the node's version.
 *   v1.2.0 — 2026-12-24 — A need may name no app: a search for material that found nothing becomes one
 *     (services/reuse/, content reuse).
 *   v1.1.0 — 2026-12-22 — The app of a need is the requester's, a bid keeps its price, a need is closed on its
 *     stored version, and texts and counts have limits (security review portion 36: F-beb62bfa4e,
 *     F-1a61486a1b, F-473031f060, F-53a5663534).
 *   v1.0.0 — 2026-12-16 — Moved out of routes/exchange-market.ts and mcp/exchange.ts as one function each
 *     (portion 17 coherence remarks 14, 15).
 */
import type { AimeatConfig } from '../../config.js';
import type { Storage } from '../../storage/interface.js';
import {
  type Need, type Bid, newNeedId, newBidId, putNeed, getNeed, needRow, parseNeedSpec, putBid, listBids, listNeeds,
  matchOfferings, presentOffering, resolveExtActionPricing,
} from './market.js';
import { MORSEL_PRICE_FIELDS_REMOVED_IN } from '../../config/pacing.js';
import { appDisplayName } from '../app-record/app-ref.js';
import { findExtension } from '../component-address/address.js';
import { updateRecord, UNCHANGED } from '../record-cas.js';
import { moneyPriceOf } from './accept.js';
import { MARKET_LIMITS, overLimit } from './market-limits.js';
import { needShown, shownOfferings } from './shown.js';

type Refusal = { ok: false; status: number; code: string; message: string; details?: Record<string, unknown> };

export interface NeedInput {
  /** The RESOLVED caller, never a field of the input. */
  requesterGaii: string;
  requesterOwner: string;
  description: string;
  /** The app the need is posted for, `owner/filename`. Null when a person or their AI asks. */
  appId?: string | null;
  ext?: string | null;
  action?: string | null;
  spec?: unknown;
  usageIntent?: string | null;
  budgetUnit?: unknown;
  budgetCap?: unknown;
  autonomy?: unknown;
}

export type NeedOutcome = { ok: true; need: Need; matches: Array<Record<string, unknown>> } | Refusal;

/** A whole non-negative number, floored; anything else is no cap. */
const capOf = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? Math.floor(v) : null);

/** Post an open need of the caller, or of an app of theirs, and answer the offerings that already satisfy it. */
export async function postNeed(deps: { storage: Storage; config: AimeatConfig }, i: NeedInput): Promise<NeedOutcome> {
  const { storage, config } = deps;
  if (!i.description) return { ok: false, status: 400, code: 'BAD_REQUEST', message: 'description is required' };
  // A budget in morsels is a 3.x unit name and is refused: a morsel is pacing, never a price (ruling
  // decision-morseli-on-tahdistus-ei-hinta-tarjouksen-kaksi-arvoa).
  if (i.budgetUnit === 'morsels') {
    return { ok: false, status: 400, code: 'MORSEL_PRICE_REMOVED',
      message: 'A budget in morsels is no longer accepted. Morsels set the pace of use and are not a price: set the budget in money. Each offering states its own pacing amount.',
      details: { field: 'budget_unit', value: 'morsels', removed_in: MORSEL_PRICE_FIELDS_REMOVED_IN } };
  }
  const spec = parseNeedSpec(i.spec);
  const over = overLimit([
    { name: 'description', value: i.description, max: MARKET_LIMITS.description },
    { name: 'usage_intent', value: i.usageIntent, max: MARKET_LIMITS.description },
    { name: 'app_id', value: i.appId, max: MARKET_LIMITS.name },
    { name: 'ext', value: i.ext, max: MARKET_LIMITS.name },
    { name: 'action', value: i.action, max: MARKET_LIMITS.name },
    { name: 'spec.requiredFields', value: spec?.requiredFields, maxEntries: MARKET_LIMITS.requiredFields, maxEach: MARKET_LIMITS.name },
    { name: 'spec.format', value: spec?.format, max: MARKET_LIMITS.hint },
    { name: 'spec.sample', value: spec?.sample, max: MARKET_LIMITS.hint },
    { name: 'spec.notes', value: spec?.notes, max: MARKET_LIMITS.hint },
    { name: 'spec.inputSchema', value: spec?.inputSchema, maxBytes: MARKET_LIMITS.schemaBytes },
    { name: 'spec.outputSchema', value: spec?.outputSchema, maxBytes: MARKET_LIMITS.schemaBytes },
  ]);
  if (over) return { ok: false, status: 400, code: 'TOO_LARGE', message: over };
  // The app is the requester's own. A label for an app that is not published yet is fine; one that names
  // another account of this node is not, whether or not that account has such an app.
  const holder = i.appId?.includes('/') ? i.appId.split('/')[0]! : i.requesterOwner;
  if (holder !== i.requesterOwner && await storage.getOwner(holder)) {
    return { ok: false, status: 403, code: 'NOT_YOUR_APP',
      // Named without `.html`, which the node adds only to a name that exists.
      message: `"${appDisplayName(i.appId ?? '')}" names an app of the account ${holder}. Post the need for an app of your own: sellers read there who asks for the data.` };
  }
  if ((await listNeeds(storage, { openOnly: true, owner: i.requesterOwner })).length >= MARKET_LIMITS.openNeedsPerAccount) {
    return { ok: false, status: 409, code: 'TOO_MANY_NEEDS',
      message: `You have ${MARKET_LIMITS.openNeedsPerAccount} open needs, which is the limit. Close one that you no longer have.` };
  }
  const now = new Date().toISOString();
  const need: Need = {
    needId: newNeedId(),
    requesterGaii: i.requesterGaii,
    requesterOwner: i.requesterOwner,
    appId: i.appId || null,
    ext: i.ext || null, action: i.action || null,
    description: i.description,
    spec,
    usageIntent: i.usageIntent || null,
    budgetUnit: i.budgetUnit === 'money' ? i.budgetUnit : null,
    budgetCap: capOf(i.budgetCap),
    autonomy: i.autonomy === 'auto' ? 'auto' : 'supervised',
    state: 'open', createdAt: now, updatedAt: now,
  };
  await putNeed(storage, need);
  // Offerings that already satisfy it, so the requester can accept directly with no bid.
  const matches = await shownOfferings(storage,
    await matchOfferings(storage, { ext: need.ext, action: need.action, text: need.description }), i.requesterGaii);
  return { ok: true, need, matches: matches.slice(0, 10).map(o => presentOffering(config, o)) };
}

/**
 * The requester closes their need. Changed on its stored version: it was read, changed and written back
 * whole, so a close at the moment a bid was accepted could write the need back without the bid it matched.
 */
export async function closeNeed(storage: Storage, i: { needId: string; owner: string }): Promise<{ ok: true; needId: string; state: 'closed' } | Refusal> {
  const n = await getNeed(storage, i.needId);
  if (!n || n.requesterOwner !== i.owner) return { ok: false, status: 404, code: 'NOT_FOUND', message: 'No such need of yours' };
  const row = needRow(n);
  await updateRecord<Need | null>(storage, row.owner, row.key, v => (v ?? null) as Need | null,
    cur => (cur && cur.state !== 'closed' ? { ...cur, state: 'closed', updatedAt: new Date().toISOString() } : UNCHANGED),
    { tag: row.tag, visibility: 'public' });
  return { ok: true, needId: n.needId, state: 'closed' };
}

export interface BidInput {
  needId: string;
  /** The RESOLVED caller and its account name: the bidder. */
  bidderGhii: string;
  bidderOwner: string;
  /** The bidder's extension, as the bidder names it; the bid keeps the stored name. */
  ext: string;
  action: string;
  offeringId?: string | null;
  planId?: string | null;
  note?: string | null;
}

export type BidOutcome = { ok: true; bid: Bid } | Refusal;

/** A provider bids on an open need with an action of an extension the provider owns. */
export async function placeBid(deps: { storage: Storage }, i: BidInput): Promise<BidOutcome> {
  const { storage } = deps;
  const n = await getNeed(storage, i.needId);
  if (!n || !needShown(n)) return { ok: false, status: 404, code: 'NOT_FOUND', message: 'No such need' };
  if (n.state !== 'open') return { ok: false, status: 409, code: 'NEED_CLOSED', message: `Need is ${n.state}` };
  if (!i.ext || !i.action) return { ok: false, status: 400, code: 'BAD_REQUEST', message: 'ext and action are required' };
  // The bidder's own first (services/component-address/address.ts).
  const extRec = await findExtension(storage, i.ext, i.bidderOwner, 'manage');
  if (!extRec || extRec.installedBy !== i.bidderOwner) {
    return { ok: false, status: 403, code: 'FORBIDDEN', message: 'Bid only with an action your extension owns' };
  }
  const act = extRec.actions.find(a => a.id === i.action);
  if (!act) {
    return { ok: false, status: 404, code: 'NOT_FOUND', message: `Action "${i.action}" not found on "${extRec.name}"` };
  }
  const over = overLimit([
    { name: 'note', value: i.note, max: MARKET_LIMITS.hint },
    { name: 'plan_id', value: i.planId, max: MARKET_LIMITS.name },
    { name: 'offering_id', value: i.offeringId, max: MARKET_LIMITS.name },
  ]);
  if (over) return { ok: false, status: 400, code: 'TOO_LARGE', message: over };
  const own = (await listBids(storage, n.needId)).filter(b => b.bidderOwner === i.bidderOwner && b.state === 'open');
  if (own.length >= MARKET_LIMITS.openBidsPerNeed) {
    return { ok: false, status: 409, code: 'TOO_MANY_BIDS',
      message: `You have ${MARKET_LIMITS.openBidsPerNeed} open bids on this need, which is the limit. The requester chooses one of them.` };
  }
  const priced = resolveExtActionPricing(act, i.planId || null);
  const bid: Bid = {
    bidId: newBidId(), needId: n.needId,
    bidderGhii: i.bidderGhii, bidderOwner: i.bidderOwner,
    offeringId: i.offeringId || null, ext: extRec.name, action: i.action,
    planId: i.planId || null, price: priced.ok ? moneyPriceOf(priced) : null, note: i.note ?? '',
    state: 'open', createdAt: new Date().toISOString(),
  };
  await putBid(storage, bid);
  return { ok: true, bid };
}
