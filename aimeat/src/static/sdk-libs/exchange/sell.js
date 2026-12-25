/**
 * @file exchange/sell.js
 * @description The SELL half of AIMEAT.exchange — putting a capability on the market and watching
 *   what it does. Three kinds of supply share one publish call: a raw extension action, an app-tool
 *   a provider app sells cross-app, and a task type one of the owner's agents performs. Pricing is
 *   never sent from here in a way the server would trust — the node reads it authoritatively from
 *   the source — so `publish` carries the framing (title, terms, provenance, ODPS block) and the
 *   coordinate, and the price follows from what the source declares.
 *
 *   `stats` and `consumers` are the two halves of "is this being used, and by whom". `consumers` is
 *   provider-only and carries the breakdown underneath each row: the human who pays, and beneath
 *   them their agents, apps and ecosystem apps — which is how an app answers "is my data being read
 *   from an application, or by an agent directly?".
 * @structure publish(spec) · update(id, patch) · delist(id, opts) · stats(id) · consumers(id) ·
 *   buyers(opts) · endContract(row, opts) · reconcile(opts) · providerHistory() · grants() · grant(spec) · revokeGrant(spec) · normalizeSpec
 * @usage await AIMEAT.exchange.publish({ ext: 'prh-api', action: 'validate', title: '…', usageTerms: {…} });
 * @version-history
 *   v1.2.1 — 2026-12-25 — update() keeps the plans of an agent-work listing (security review portion 56).
 *   v1.2.0 — 2026-12-22 — buyers() and endContract(): the seller sees every buyer's contract and ends one
 *     in which nothing paid is left, or any contract when its paid term ends ({ when: 'term_ends' }). update() delists only a listing the node replaced: the node now keeps
 *     the offering id, and taking it down would remove the listing just changed.
 *   v1.1.1 — 2026-12-14 — publish() sends buyersWithoutAccount, perBuyerDailyLimit and deliversData
 *     (camelCase or snake_case) when given; normalizeSpec dropped them, so the node never saw them.
 *     update() carries the listing's own values of them into the republish.
 *   v1.1.0 — 2026-10-11 — An agent-work listing sends its pacing amount as `toll_morsels` (tollMorsels;
 *     priceMorsels is the deprecated 3.x name, sent under its own name so the node reads it as pacing
 *     until 4.0.0 and refuses it after), never as a morsel price
 *     (decision-morseli-on-tahdistus-ei-hinta-tarjouksen-kaksi-arvoa).
 *   v1.0.0 — 2026-07-28 — Initial (NOSTE prompt 02 — the EXCHANGE browser library, gap G19).
 */
import { authed, pub, send, qs, exchangeError } from './client.js';
import { get as getOffering } from './browse.js';

const enc = encodeURIComponent;

/** Pick the first defined value — lets every field be written camelCase or snake_case. */
function pick(...vals) {
  for (const v of vals) if (v !== undefined && v !== null) return v;
  return undefined;
}

/** Drop undefined keys so an unset field is absent rather than explicitly null on the wire. */
function compact(obj) {
  const out = {};
  for (const k of Object.keys(obj)) if (obj[k] !== undefined) out[k] = obj[k];
  return out;
}

/**
 * Normalise a listing spec into the body POST /v1/exchange/offerings expects. Accepts camelCase
 * (what a JS app writes) or the wire's snake_case, so neither habit is punished.
 * @param {Record<string, any>} spec
 * @returns {Record<string, any>}
 */
export function normalizeSpec(spec) {
  const s = /** @type {Record<string, any>} */ (spec || {});
  return compact({
    kind: s.kind,
    // ext-action: the extension + action you own.
    ext: s.ext,
    action: s.action,
    // app-tool: one tool of one of your apps (the node pins its interface version on listing).
    app_id: pick(s.appId, s.app_id),
    tool: s.tool,
    // agent-work: a task type one of your agents performs, settled per delivered task.
    agent_name: pick(s.agentName, s.agent_name),
    task_type: pick(s.taskType, s.task_type),
    // The pacing amount: morsels per delivered task, never a price. priceMorsels / price_morsels are
    // the deprecated 3.x names: sent under their own name, so the node reads them as pacing until
    // 4.0.0 and refuses them from then on with a message that names the field to use.
    toll_morsels: pick(s.tollMorsels, s.toll_morsels),
    price_morsels: pick(s.priceMorsels, s.price_morsels),
    price_money: pick(s.priceMoney, s.price_money),
    plans: s.plans,
    input_schema: pick(s.inputSchema, s.input_schema),
    output_schema: pick(s.outputSchema, s.output_schema),
    // Shared framing.
    title: s.title,
    description: s.description,
    tags: s.tags,
    usage_terms: pick(s.usageTerms, s.usage_terms),
    provenance: s.provenance,
    odps: s.odps,
    // agent-work: whether a buyer with no account here may buy it over A2A, and the daily limit for
    // one such buyer (1 to 1000). Absent: allowed, at the node's default limit.
    buyers_without_account: pick(s.buyersWithoutAccount, s.buyers_without_account),
    per_buyer_daily_limit: pick(s.perBuyerDailyLimit, s.per_buyer_daily_limit),
    // ext-action: whether the listing delivers data. Absent: the action's own statement, else the
    // node's proposal from the output schema.
    delivers_data: pick(s.deliversData, s.delivers_data),
  });
}

/**
 * List a supply OFFERING. The node enforces a legibility gate before anything reaches the market:
 * a published input AND output schema (`SCHEMA_REQUIRED`) and stated usage terms
 * (`USAGE_TERMS_REQUIRED`), because a listing nobody can integrate or govern is not supply. The
 * money price and the pacing amount are read from the source, so a capability with neither is
 * refused with `NOT_PRICED` rather than listed.
 * @param {Record<string, any>} spec
 *   ext-action: `{ ext, action, title?, description?, tags?, usageTerms, provenance?, odps?, deliversData? }`
 *   app-tool:   `{ kind: 'app-tool', appId, tool, … }`
 *   agent-work: `{ kind: 'agent-work', agentName, taskType, priceMoney?, tollMorsels?, inputSchema, outputSchema,
 *     buyersWithoutAccount?, perBuyerDailyLimit?, … }`
 *     (priceMoney: { amount in micro-units, currency }; tollMorsels: the pacing amount per task)
 * @returns {Promise<any>}  The created offering.
 */
export async function publish(spec) {
  const d = await send('/v1/exchange/offerings', 'POST', normalizeSpec(spec), 'Failed to list the offering');
  return d.offering;
}

/**
 * Change a listing's framing. DERIVED — the node has no PATCH route for an offering, deliberately:
 * a listing is a PROJECTION of its source, and the source is where price and coordinate live. So
 * this lists the same coordinate again with `patch` merged over the current framing. Consequences,
 * stated because they are real:
 *   - the offering id STAYS: the node keeps one listing by hand per product and rail and changes it.
 *     Only when the source's price moved to another rail or currency is it a new listing, and then the
 *     superseded one is delisted here.
 *   - price, plans and the metered coordinate of an extension action or an app tool are NOT patchable
 *     here. They come from the source — change the extension action or the tool manifest, then call
 *     {@link reconcile}. An agent-work listing keeps its own plans unless the patch names `plans`.
 *   - a PROJECTED listing (`auto`) is refused with `SOURCE_MANAGED` rather than duplicated, because
 *     the next reconcile would overwrite whatever this wrote. The message names the source to edit.
 * @param {string} id     The offering to replace.
 * @param {Record<string, any>} patch  Framing fields (title, description, tags, usageTerms, provenance, odps).
 * @returns {Promise<any>}  The offering as it stands now.
 */
export async function update(id, patch) {
  const detail = await getOffering(id);
  const o = detail.offering;
  if (o.auto) {
    throw exchangeError({ error: {
      code: 'SOURCE_MANAGED',
      message: 'This listing is projected from its source (' + o.ext + '/' + o.action
        + '). Edit the source — the app-tool manifest, the extension action or the agent offer — then call'
        + ' AIMEAT.exchange.reconcile(). Editing the listing here would be undone by the next reconcile.',
    } }, 'This listing is managed by its source');
  }
  const surface = o.surface || {};
  const base = compact({
    kind: o.kind,
    ext: o.kind === 'ext-action' ? o.ext : undefined,
    action: o.kind === 'ext-action' ? o.action : undefined,
    appId: surface.kind === 'app-tool' ? surface.appId : undefined,
    tool: surface.kind === 'app-tool' ? surface.tool : undefined,
    agentName: surface.kind === 'agent-work' ? surface.agentName : undefined,
    taskType: surface.kind === 'agent-work' ? surface.taskType : undefined,
    // The pacing amount: toll_morsels as the node presents it, then the 3.x morsel-rail basePrice.
    tollMorsels: o.kind === 'agent-work'
      ? pick(o.toll_morsels, o.tollMorsels, o.unit === 'morsels' ? o.basePrice : undefined)
      : undefined,
    priceMoney: o.kind === 'agent-work' && o.unit === 'money' ? { amount: o.basePrice, currency: o.currency } : undefined,
    inputSchema: o.taskSpec ? o.taskSpec.inputSchema : undefined,
    outputSchema: o.taskSpec ? o.taskSpec.outputSchema : undefined,
    // Kept across the republish, so an update does not reset what the seller chose. The plans of agent work
    // are written on the listing itself; an extension action's and an app tool's come from the source.
    plans: o.kind === 'agent-work' ? o.plans : undefined,
    buyersWithoutAccount: o.kind === 'agent-work' ? o.buyersWithoutAccount : undefined,
    perBuyerDailyLimit: o.kind === 'agent-work' ? o.perBuyerDailyLimit : undefined,
    deliversData: o.kind === 'ext-action' ? o.deliversData : undefined,
    title: o.title,
    description: o.description,
    tags: o.tags,
    usageTerms: o.usageTerms,
    provenance: o.provenance,
    odps: o.odps,
  });
  // Publish the replacement FIRST: if it is refused, the seller still has the listing they had.
  const next = await publish({ ...base, ...(patch || {}) });
  // The same id is the listing just changed: taking it down would leave the seller with none.
  if (next.offeringId !== id) await delist(id).catch(() => { /* the replacement is live; a stale twin is better than no listing */ });
  return next;
}

/**
 * Delist an offering you own. A PROJECTED listing answers `SOURCE_MANAGED` (409) instead, naming
 * the source whose `exchange` flag actually controls it — pass `{ force: true }` to delist it until
 * the next reconcile brings it back.
 * @param {string} id
 * @param {{ force?: boolean }} [opts]
 * @returns {Promise<any>}
 */
export function delist(id, opts) {
  const query = qs({ force: opts && opts.force ? '1' : null });
  return authed('/v1/exchange/offerings/' + enc(id) + query, { method: 'DELETE' }, 'Failed to delist the offering');
}

/**
 * One offering's usage: `{ activeContracts, totalContracts, totalCalls, totalSettledUnits,
 * consumers, listedAt, lastUsedAt, timing: { count, p50Ms, p95Ms, maxMs } | null }`. Derived from
 * the contracts against it, so it is a real record of demand rather than a counter anyone can set.
 * Public — this is reputation. `timing` is null until the capability has actually served calls.
 * @param {string} id
 * @returns {Promise<any>}
 */
export async function stats(id) {
  const d = await pub('/v1/exchange/offerings/' + enc(id), 'No such offering');
  return d.stats;
}

/**
 * PROVIDER-ONLY lineage: one row per contract against your offering — who holds it, what they have
 * consumed, what it settled, the pacing morsels it burned, whether you are CARRYING them (a grant)
 * rather than billing them, and when they last called.
 *
 * Each row carries `callers`: the breakdown of who under that consumer actually called. The row is
 * the human who pays; underneath are their agents, apps and ecosystem apps, each with its own call
 * count and spend. That is the answer to "is this being used from an application, or by an agent
 * directly?" — and it is empty (not wrong) on contracts that predate the breakdown: the totals are
 * still right, only unattributed.
 * @param {string} id
 * @returns {Promise<{ offeringId: string, consumers: any[], count: number }>}
 */
export function consumers(id) {
  return authed('/v1/exchange/offerings/' + enc(id) + '/consumers', undefined, 'No such offering of yours');
}

/**
 * PROVIDER-ONLY: every contract buyers hold with you, for everything you sell, a page at a time. The
 * rows are those of {@link consumers}; a contract whose listing you took down is here too, because a
 * contract goes on after its listing is gone.
 * @param {{ limit?: number, offset?: number }} [opts]  At most 200 rows in one answer.
 * @returns {Promise<{ consumers: any[], count: number, total: number, next_offset: number|null }>}
 */
export function buyers(opts) {
  const o = opts || {};
  return authed('/v1/exchange/provider/entitlements' + qs({ limit: o.limit, offset: o.offset }), undefined, 'Failed to read your buyers');
}

/**
 * End a buyer's contract as the SELLER. The buyer is told. `when` is one of:
 *   `now` (the default): works only when nothing the buyer paid for is left (the row's `paidLeft` is
 *   null); a paid period or block is refused with `CONTRACT_PAID` and says what is left.
 *   `term_ends`: what is paid works to its end, no new period or block is charged, and the contract then
 *   ends by itself.
 *   `keep`: takes a `term_ends` back while the paid term still runs.
 * @param {{ consumer?: string, consumerGaii?: string, ext: string, action: string }} contract
 *   A row of consumers() or buyers(), or the buyer and the coordinate.
 * @param {{ when?: 'now'|'term_ends'|'keep' }} [opts]
 * @returns {Promise<{ consumer: string, ext: string, action: string, state: string, already_ended: boolean, ends_with_term: any }>}
 */
export function endContract(contract, opts) {
  const c = /** @type {Record<string, any>} */ (contract || {});
  return send('/v1/exchange/provider/entitlements/end', 'POST', compact({
    consumer: pick(c.consumer, c.consumerGaii), ext: c.ext, action: c.action, when: (opts || {}).when,
  }), 'Failed to end the contract');
}

/**
 * Re-project YOUR listings from their sources. Normally automatic — writing a tool manifest, an
 * extension or an agent offer projects it — this is the explicit handle.
 * @param {{ dryRun?: boolean, migrate?: boolean, appId?: string, ext?: string, agent?: string }} [opts]
 *   `dryRun` reports what would change without changing it; `migrate` adopts hand-authored listings
 *   into the projection model, keeping their offering ids so existing contracts keep resolving.
 * @returns {Promise<any>}  The reconcile report (`changes` with created/updated/adopted/delisted/skipped).
 */
export function reconcile(opts) {
  const o = opts || {};
  return send('/v1/exchange/reconcile', 'POST', compact({
    dry_run: o.dryRun, migrate: o.migrate, app_id: o.appId, ext: o.ext, agent: o.agent,
  }), 'Failed to reconcile your listings');
}

/**
 * Your PAST (archived / superseded) contracts as a PROVIDER — what a renegotiation replaced, with
 * the old terms and the final spend.
 * @returns {Promise<{ history: any[], count: number }>}
 */
export function providerHistory() {
  return authed('/v1/exchange/provider/history', undefined, 'Failed to read your provider history');
}

/**
 * Everyone you are CARRYING: grants you have issued (free access to a capability you sell, at your
 * cost) plus `carried` — what the whole guest list has cost you, per rail.
 * @param {{ appId?: string }} [opts]
 * @returns {Promise<{ grants: any[], count: number, carried: Record<string, number> }>}
 */
export function grants(opts) {
  return authed('/v1/exchange/grants' + qs({ app_id: opts && opts.appId }), undefined, 'Failed to read your grants');
}

/**
 * Issue a grant — you carry this consumer instead of billing them. Needs the `exchange:grant` scope
 * when an app asks on the owner's behalf, because it gives away the owner's revenue.
 * @param {{ consumer: string, offeringId: string, capCarriedUnits?: number, note?: string, appId?: string,
 *          reason?: { appId: string, role: string } }} spec
 * @returns {Promise<any>}  The issued grant.
 */
export async function grant(spec) {
  const s = /** @type {Record<string, any>} */ (spec || {});
  const d = await send('/v1/exchange/grants', 'POST', compact({
    consumer: s.consumer,
    offering_id: pick(s.offeringId, s.offering_id),
    cap_carried_units: pick(s.capCarriedUnits, s.cap_carried_units),
    note: s.note,
    app_id: pick(s.appId, s.app_id),
    reason: s.reason ? { app_id: pick(s.reason.appId, s.reason.app_id), role: s.reason.role } : undefined,
  }), 'Failed to issue the grant');
  return d.grant;
}

/**
 * Withdraw grants: `{ consumer, offeringId }` for one, or `{ appId, role?, consumer? }` for every
 * grant an app issued under an approval it is taking back. Immediate — the next call falls back to
 * whatever that consumer bought for themselves.
 * @param {{ consumer?: string, offeringId?: string, appId?: string, role?: string }} spec
 * @returns {Promise<{ revoked: number, grants: any[] }>}
 */
export function revokeGrant(spec) {
  const s = /** @type {Record<string, any>} */ (spec || {});
  return send('/v1/exchange/grants/revoke', 'POST', compact({
    consumer: s.consumer,
    offering_id: pick(s.offeringId, s.offering_id),
    app_id: pick(s.appId, s.app_id),
    role: s.role,
  }), 'Failed to withdraw the grant');
}
