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
 * @structure postNeed · NeedInput · NeedOutcome · placeBid · BidInput · BidOutcome
 * @usage
 *   const out = await postNeed({ storage, config }, { requesterGaii, requesterOwner, description, appId, ... });
 *   const bid = await placeBid({ storage }, { needId, bidderGhii, bidderOwner, ext, action, ... });
 * @version-history
 *   v1.0.0 — 2026-12-16 — Moved out of routes/exchange-market.ts and mcp/exchange.ts as one function each
 *     (portion 17 coherence remarks 14, 15).
 */
import type { AimeatConfig } from '../../config.js';
import type { Storage } from '../../storage/interface.js';
import {
  type Need, type Bid, newNeedId, newBidId, putNeed, getNeed, parseNeedSpec, putBid, matchOfferings, presentOffering,
} from './market.js';
import { legacyMorselFieldsLive, MORSEL_PRICE_FIELDS_REMOVED_IN } from '../../config/pacing.js';
import { findExtension } from '../component/address.js';

type Refusal = { ok: false; status: number; code: string; message: string; details?: Record<string, unknown> };

export interface NeedInput {
  /** The RESOLVED caller, never a field of the input. */
  requesterGaii: string;
  requesterOwner: string;
  description: string;
  /** The app the need is posted for, `owner/filename`. */
  appId: string;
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

/** Post an open need for the caller's app, and the offerings that already satisfy it. */
export async function postNeed(deps: { storage: Storage; config: AimeatConfig }, i: NeedInput): Promise<NeedOutcome> {
  const { storage, config } = deps;
  if (!i.description) return { ok: false, status: 400, code: 'BAD_REQUEST', message: 'description is required' };
  // A need is ALWAYS posted on behalf of a specific app: the app that needs data or a method it cannot
  // produce itself. This binds the demand to a requester a provider can judge.
  if (!i.appId) {
    return { ok: false, status: 400, code: 'NEED_APP_REQUIRED',
      message: 'app_id is required — a need is posted on behalf of the specific app that needs the data (owner/filename)' };
  }
  // A morsel budget caps the pacing a morsel-rail contract may take. It is a 3.x unit name, accepted
  // until MORSEL_PRICE_FIELDS_REMOVED_IN (ruling decision-morseli-on-tahdistus-ei-hinta-tarjouksen-kaksi-arvoa).
  if (i.budgetUnit === 'morsels' && !legacyMorselFieldsLive()) {
    return { ok: false, status: 400, code: 'MORSEL_PRICE_REMOVED',
      message: 'A budget in morsels is no longer accepted. Morsels set the pace of use and are not a price: set the budget in money. Each offering states its own pacing amount.',
      details: { field: 'budget_unit', value: 'morsels', removed_in: MORSEL_PRICE_FIELDS_REMOVED_IN } };
  }
  const now = new Date().toISOString();
  const need: Need = {
    needId: newNeedId(),
    requesterGaii: i.requesterGaii,
    requesterOwner: i.requesterOwner,
    appId: i.appId,
    ext: i.ext || null, action: i.action || null,
    description: i.description,
    spec: parseNeedSpec(i.spec),
    usageIntent: i.usageIntent || null,
    budgetUnit: i.budgetUnit === 'money' || i.budgetUnit === 'morsels' ? i.budgetUnit : null,
    budgetCap: capOf(i.budgetCap),
    autonomy: i.autonomy === 'auto' ? 'auto' : 'supervised',
    state: 'open', createdAt: now, updatedAt: now,
  };
  await putNeed(storage, need);
  // Offerings that already satisfy it, so the requester can accept directly with no bid.
  const matches = await matchOfferings(storage, { ext: need.ext, action: need.action, text: need.description });
  return { ok: true, need, matches: matches.slice(0, 10).map(o => presentOffering(config, o)) };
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
  if (!n) return { ok: false, status: 404, code: 'NOT_FOUND', message: 'No such need' };
  if (n.state !== 'open') return { ok: false, status: 409, code: 'NEED_CLOSED', message: `Need is ${n.state}` };
  if (!i.ext || !i.action) return { ok: false, status: 400, code: 'BAD_REQUEST', message: 'ext and action are required' };
  // The bidder's own first (services/component/address.ts).
  const extRec = await findExtension(storage, i.ext, i.bidderOwner, 'manage');
  if (!extRec || extRec.installedBy !== i.bidderOwner) {
    return { ok: false, status: 403, code: 'FORBIDDEN', message: 'Bid only with an action your extension owns' };
  }
  if (!extRec.actions.find(a => a.id === i.action)) {
    return { ok: false, status: 404, code: 'NOT_FOUND', message: `Action "${i.action}" not found on "${extRec.name}"` };
  }
  const bid: Bid = {
    bidId: newBidId(), needId: n.needId,
    bidderGhii: i.bidderGhii, bidderOwner: i.bidderOwner,
    offeringId: i.offeringId || null, ext: extRec.name, action: i.action,
    planId: i.planId || null, note: i.note ?? '',
    state: 'open', createdAt: new Date().toISOString(),
  };
  await putBid(storage, bid);
  return { ok: true, bid };
}
