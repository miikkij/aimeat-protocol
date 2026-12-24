/**
 * @file src/services/exchange/market.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The two-sided EXCHANGE marketplace records (TARGET-045 Phase C) — the DEMAND + SUPPLY sides
 *   that sit above the metered entitlement (the contract). Three public, memory-backed record types the
 *   marketplace app + agents read/write; matching + negotiation live in the app/agent layer (this service
 *   is the generic store + a simple capability match, per "node holds refined data, not orchestration"):
 *     - OFFERING — a provider's public supply listing: a capability (ext/action) + pricing (base + plans) +
 *       provenance + an optional ODPS authoring block. Discoverable by any consumer, and projectable into
 *       a full ODPS v4.2 document (services/exchange/odps.ts).
 *     - NEED — a consumer/app's open demand: a wanted capability + budget + autonomy. Providers browse open
 *       needs and BID.
 *     - BID — a provider's offer against a NEED (links an OFFERING + proposed terms). The requester accepts
 *       one → the acceptance flow mints the entitlement.
 *   Keys: `exchange.offering.{id}` / `exchange.need.{id}` / `exchange.bid.{needId}.{id}` — public so the
 *   marketplace is browsable; ownership is the record's provider/requester GHII (authorised by the routes).
 *   How an offering is used is ./offering-stats.ts; accepting a bid is ./accept-bid.ts.
 * @structure Offering·Need·Bid types · UsageTerms·NeedSpec · put/get/list/delete for each · needRow · bidRow ·
 *   matchOfferings · filterOfferings · enrichNeeds · resolveOfferingPricing
 * @usage import { putOffering, listOfferings, matchOfferings, putNeed, listOpenNeeds, putBid } from './market.js';
 * @version-history
 *   2026-12-24 — A listing no longer stores `freshness`; the browse and the detail read it (./listing-freshness.ts).
 *   2026-12-24 — Usage terms may also say publish, commercial and ai_training (content reuse).
 *   2026-12-23 — listOfferingsOf: one account's listings from its own rows, for a data space dataset
 *     (security review portion 48, F-1e5a14980a).
 *   2026-12-22 — Every list reads every page (F-5599e6946b). A contract's seller is the account, also when its
 *     agent made the listing (F-be69762e83). A need shows its app's name only when it is the requester's own
 *     and the reader may open it (F-beb62bfa4e). A bid keeps the price it was placed at. offeringStats and
 *     offeringConsumers moved to ./offering-stats.ts, acceptBid to ./accept-bid.ts (security review portion 36).
 *     moveOffering takes a listing an agent made to the account's own namespace (./hand-listing.ts, C11).
 *   2026-12-22 — A record that names another account's product, whatever its kind, is no offering
 *     (offeringNamesItsSource; security review portion 36, F-7e38adabc2).
 *   2026-12-11 — An offering, a need or a bid id is read from the row created first among those written
 *     for their own holder (firstWritten), and lists hold one row per id; putPublic keeps a row's
 *     creation time across rewrites. Another account's row under the same id stood in for the seller's
 *     listing and took a requester's need (secaudit2026dec11, exchange first copy).
 *   2026-11-15 — acceptBid asks the team approval gate before it mints (services/team/action-gate.ts, T7).
 *   2026-11-01 — A datapackage offering carries its `freshness` (plan D6).
 *   2026-11-01 — A fourth kind, `datapackage` (a data package sold as a metered feed, priced from its
 *     listing by resolveDatapackagePricing), and `deliversData` on every offering (plan D5.1, D5.5).
 *   2026-10-27 — Offerings, needs and bids are read only from the namespace of the party they name
 *     (writtenFor), and an ext-action offering whose provider does not own the extension is refused
 *     (OFFERING_PROVIDER_MISMATCH) (secaudit2026oct26, exchange:cross-namespace-prefix-scan-trusts-value).
 *   v1.12.2 — 2026-10-13 — ActionCommercial, resolveActionPricing, resolveExtActionPricing,
 *     extActionDeclaredToll and OfferingPlan moved unchanged to services/exchange-action-pricing.ts and
 *     re-exported here (pure extraction; the file had passed 800 lines).
 *   v1.12.1 — 2026-10-13 — extActionDeclaredToll: a response that reads an ext action live states the
 *     contract's toll, so a toll-only action is not stated as its toll twice (ODPS, offering detail).
 *   v1.12.0 — 2026-10-12 — resolveExtActionPricing: an extension action priced in the 4.0.0 form (its
 *     own tollMorsels, no commercial.payMorsels) is contracted at its toll as the per-call pacing, with
 *     no second toll beside it; it answered NOT_PRICED on accept, bid accept and listing although the
 *     projection listed it. The offering and bid-accept paths use it (the 4.0.0 sweep).
 *   v1.11.0 — 2026-10-11 — A morsel is pacing, never a price (decision-morseli-on-tahdistus-ei-hinta-
 *     tarjouksen-kaksi-arvoa): offeringTollMorsels + presentOffering. Responses carry `toll_morsels`; a
 *     morsel-rail offering is free and its `unit`/`basePrice` are deprecated mirrors until 4.0.0.
 *   v1.10.0 — 2026-07-27 — A consumer row carries its `callers` breakdown: the row is the human who
 *     pays, and underneath it their agents, apps and their own direct calls.
 *   v1.9.0 — 2026-07-27 — Consumer lineage marks GRANTS (`granted`, `carriedUnits`): a guest belongs on
 *     the same list as a customer, or a provider reads a consumption log with the consumption they are
 *     paying for missing from it.
 *   v1.8.0 — 2026-07-27 — Usage stats and consumer lineage match on the RAIL as well as the coordinate.
 *     A dual-priced capability projects two offerings over one (provider, ext, action), so each listing
 *     was showing the other's contracts and `totalSettledUnits` summed morsels and EUR micro-units into
 *     one figure documented as "in the offering's unit".
 *   v1.7.0 — 2026-07-25 — Pacing is per capability: Offering carries `tollMorsels` and the pricing
 *     resolver hands it to the contract, so a provider — not only the node — sets the brake.
 *   v1.6.0 — 2026-07-25 — ODPS v4.1 adoption (TARGET-045 §4 / addendum Q2+Q3): Provenance (now with
 *     transformations + SHA-256 snapshot hash + lineage) and the new `odps` authoring block move to
 *     models/odps-schemas.ts as validated schemas; Offering gains `odps`.
 *   v1.5.0 — 2026-07-21 — Agent-work surface (Gap 2): Offering.kind gains 'agent-work' + AgentWorkSurface +
 *     agentWorkCoordinate + Offering.taskSpec; resolveOfferingPricing covers agent-work (DATA/SERVICES/AGENT WORK).
 *   v1.4.0 — 2026-07-21 — Demand side as an emergent interface request: NeedSpec gains input/outputSchema
 *     (the shape the app sends/expects — a provider builds a matching app-tool). A need is app-bound.
 *   v1.3.0 — 2026-07-21 — Needs app-context: Need.usageIntent + enrichNeeds (resolve the requesting app's
 *     name/description so a provider can judge who they'd serve before offering).
 *   v1.2.0 — 2026-07-21 — Cross-app selling (Gap 1): Offering.kind ('ext-action'|'app-tool') + AppToolSurface
 *     (pinned interface); appToolCoordinate + offeringToCommercial + resolveOfferingPricing (shared mint path).
 *   v1.1.0 — 2026-07-20 — Legibility layer: UsageTerms + NeedSpec on records; offeringStats (usage/reputation)
 *     + offeringConsumers (provider lineage) derived from entitlements (no metrics table).
 *   v1.0.0 — 2026-07-20 — Initial marketplace records (offering/need/bid) + capability matching (Phase C).
 */
import { randomUUID } from 'node:crypto';
import type { Storage } from '../../storage/interface.js';
import type { AimeatConfig } from '../../config.js';
import type { EntitlementUnit, PricingSpec, AppToolSurface, AgentWorkSurface, SellableSurface } from '../metered/entitlements.js';
import type { Provenance, OdpsExtras } from '../../models/odps-schemas.js';
import type { FreshnessBrief } from '../datapackage/freshness.js';
import { listAllMemoryPages } from '../../storage/memory-pages.js';
import { resolvePacingToll } from '../metered/settlement.js';
import { legacyMorselFieldsLive, MORSEL_PRICE_DEPRECATION } from '../../config/pacing.js';
import { logger } from '../../utils/logger.js';
import { localAccountName, ownerGhiiOf } from '../../utils/gaii.js';
import { mayOpenApp } from '../app/access.js';
import type { AudienceAuth } from '../audience.js';
import { resolveDatapackagePricing } from './datapackage.js';
import { offeringNamesItsSource } from './offering-source.js';

export type { AppToolSurface, AgentWorkSurface, SellableSurface };

// The pricing of a contract from its source lives in exchange-action-pricing.ts; every name is re-exported here.
import { resolveActionPricing, resolveExtActionPricing, type ActionCommercial, type OfferingPlan } from './action-pricing.js';
export { resolveActionPricing, resolveExtActionPricing, extActionDeclaredToll } from './action-pricing.js';
export type { ActionCommercial, OfferingPlan } from './action-pricing.js';
/**
 * Provenance attestation + the ODPS authoring block. Both are defined (and validated) in
 * `models/odps-schemas.ts` and re-exported here so the offering record stays the single import site.
 * A PROMISE by the provider, not a platform guarantee — but structured, attributed and projectable
 * into the ODPS v4.2 document served at `/v1/exchange/offerings/{id}/odps.yaml`.
 */
export type { Provenance, OdpsExtras };

/**
 * How a consumer may use the delivered data — the consent-forward half of provenance. A provider PROMISE
 * surfaced to the consumer BEFORE they contract, so "may I refine and resell this downstream?" is answered
 * up front (it is not enforced by the node — it is the stated licence the contract is accepted under).
 */
export interface UsageTerms {
  derivatives: boolean;        // may the consumer build derivative works from the output?
  resale: boolean;             // may the consumer resell / redistribute the raw or derived output?
  attribution: boolean;        // must the consumer attribute the source?
  // Absent: the provider has not said, which a search answers as 'unstated' (services/datapackage/reuse-terms.ts).
  publish?: boolean;           // may the consumer show the output to others, e.g. in a newsletter?
  commercial?: boolean;        // may the consumer use it in business?
  ai_training?: boolean;       // may the consumer train an AI with it?
  note?: string;               // free-text nuance (e.g. "internal analytics only")
}

/**
 * The interface a requesting app is WAITING to call — what makes a NEED an emergent, machine-matchable
 * data-API request rather than a wish. The app declares the exact shape it will SEND and the shape it EXPECTS
 * back; a provider builds a matching app-tool (or extension) whose I/O satisfies it. `inputSchema`/`outputSchema`
 * are the precise contract (like an offering's); `requiredFields`/`format`/`sample` are the light human hints.
 */
export interface NeedSpec {
  requiredFields: string[];    // fields the output MUST contain to be acceptable (light hint)
  format?: string;             // desired shape, e.g. 'JSON array of { name, businessId }' (light hint)
  sample?: string;             // an example of an acceptable response (illustrative)
  notes?: string;              // constraints (freshness, coverage, rate) the fulfilment must meet
  inputSchema?: Record<string, unknown>;   // the shape the app will SEND on each call (the request contract)
  outputSchema?: Record<string, unknown>;  // the shape the app EXPECTS back (the response contract to match)
}

/** A public supply listing. `kind` distinguishes a raw extension action (the original surface) from an
 *  app-tool (a method a provider app sells cross-app). For BOTH, `ext`/`action` hold the metered COORDINATE
 *  (app-tool uses `apptool:{owner}/{appId}` + the tool name) so the entitlement + stats machinery is shared. */
export interface Offering {
  offeringId: string;
  providerGhii: string;
  providerOwner: string;
  kind: 'ext-action' | 'app-tool' | 'agent-work' | 'datapackage' | 'ai-function';
  ext: string;
  action: string;
  surface: SellableSurface | null;   // app-tool (pinned interface), agent-work (task type) or datapackage (pinned schemas); null for ext-action
  /**
   * Whether this offering delivers data (plan doc-mvwxcas3dom3, D5.5): the provider states it, and the
   * node proposes it when the source says nothing (services/exchange/datapackage.ts proposeDeliversData).
   * The data intermediation setting and its findings read it. Absent on a listing made before it existed.
   */
  deliversData?: boolean;
  /**
   * Agent work only: whether an agent with no account on this node may buy it over A2A (paying
   * first, proving itself with its signed card), and how many paid purchases one such buyer may make
   * in 24 hours (null: the default, A2A_FOREIGN_DAILY_DEFAULT). Absent on a listing projected before
   * 2026-12-12, which reads as allowed, as it always sold.
   */
  buyersWithoutAccount?: boolean;
  perBuyerDailyLimit?: number | null;
  title: string;
  description: string;
  unit: EntitlementUnit;
  /** Per call or task on the `unit` rail: the money price in micro-units, or on the morsel rail the
   *  pacing amount (a free offering). Presented as `toll_morsels` on the morsel rail (presentOffering). */
  basePrice: number;
  currency: string | null;
  plans: OfferingPlan[];
  /** For kind==='agent-work': the task interface (what the consumer sends / the agent delivers). */
  taskSpec?: { inputSchema: Record<string, unknown>; outputSchema: Record<string, unknown> } | null;
  /**
   * The underlying capability this listing sells, as `ext:<extension>:<action>`.
   *
   * An ext-action listing and an app-tool listing can resolve to the SAME call — the tool's
   * `action_id` binding IS that action — and until this was recorded nothing connected them. The
   * marketplace showed one capability twice, under two titles, with two descriptors that had to be
   * authored and kept in step separately. Buyers cannot tell they are the same call.
   *
   * Absent on offerings listed before this existed, and on agent-work, which has no extension
   * behind it.
   */
  capabilityBinding?: string | null;
  provenance: Provenance | null;
  /**
   * How much of what this capability RETURNS a model wrote — an `aimeat.provenance/v1` document
   * (TARGET-058), projected from the app-tool manifest's `aiProvenance` (tool's own, or the app-level
   * default when the tool states none). `provenance` above is the ODPS attestation about the DATA;
   * this one is about the OUTPUT a buyer receives.
   *
   * Loosely typed and always optional, because the manifest is all-or-nothing: an unparseable block
   * is dropped by inheritAiProvenance() rather than failing the projection, and a future `spec`
   * version must never be able to delist an app's whole shelf.
   */
  aiProvenance?: Record<string, unknown> | null;
  /**
   * The pacing amount per call on top of whatever this offering is paid in — the provider's own pacing.
   * Part burns, the operator share follows the fee policy, the rest is credited to the provider.
   * Projected from the source and captured into the contract at accept, so changing it later governs
   * new contracts while existing ones keep the terms they were signed at.
   */
  tollMorsels?: number | null;
  usageTerms: UsageTerms | null;   // how the consumer may use the output (derivatives/resale/attribution)
  /**
   * The provider's ODPS authoring block — the Open Data Product Specification fields the node cannot derive
   * (value proposition, categories, standards, use cases, sample, SLA + data-quality COMMITMENTS, the legal
   * data holder, jurisdiction/exit terms). Optional: without it the listing still projects a valid, thinner
   * ODPS v4.2 document at `/v1/exchange/offerings/{id}/odps.yaml`.
   */
  odps?: OdpsExtras | null;
  tags: string[];
  state: 'listed' | 'delisted';
  /**
   * TARGET-050 — this listing is a PROJECTION of its source (the app-tool manifest, the extension action
   * or the agent's offer), not a hand-authored snapshot: the source's `exchange` flag put it here and the
   * source's price/labels flow into it. `sourceHash` is the content identity of that source at the last
   * reconcile, so a change is detectable without re-writing every listing. A CONTRACT is never a
   * projection — it stays pinned to the interface version and price it was signed at.
   */
  auto?: boolean;
  sourceHash?: string | null;
  createdAt: string;
  updatedAt: string;
}

/**
 * The pacing amount one call on an offering is charged, in morsels (ruling decision-morseli-on-
 * tahdistus-ei-hinta-tarjouksen-kaksi-arvoa, 2026-10-11). A morsel-rail offering is free, and its
 * per-call amount is pacing (settleMorsels charges it through chargePacing), so it adds to the
 * declared toll; a money offering carries only the toll. `declared` defaults to the listing's own
 * toll; the detail route passes the extension action's live one for a raw ext offering.
 */
export function offeringTollMorsels(
  config: AimeatConfig, o: Pick<Offering, 'unit' | 'basePrice' | 'tollMorsels'>, declared: number | null | undefined = o.tollMorsels,
): number {
  const toll = resolvePacingToll(config, declared);
  return o.unit === 'morsels' ? Math.max(0, o.basePrice) + toll : toll;
}

/** An offering as a response shows it: `toll_morsels` always, and a money price only on the money rail. */
export type PresentedOffering = Omit<Offering, 'unit' | 'basePrice' | 'currency'> & {
  unit?: EntitlementUnit; basePrice?: number; currency?: string | null;
  /** The pacing amount per call, in morsels. */
  toll_morsels: number;
  /**
   * A datapackage listing's freshness against its producer's promise (plan doc-mvwxcas3dom3, D6): the
   * state (fresh, late, stale, unscheduled), why, and both deadlines. Read from the package when the
   * listing is shown (./listing-freshness.ts), never stored. Absent on other kinds.
   */
  freshness?: FreshnessBrief | null;
  /** The deprecated mirrors of a morsel-rail offering, each with the note on what to read instead. */
  deprecated?: Record<string, string>;
};

/**
 * Present an offering. A money offering keeps `unit`, `basePrice` (micro-units) and `currency`, which
 * are its money price. A morsel-rail offering is free with pacing: until MORSEL_PRICE_FIELDS_REMOVED_IN
 * its `unit: 'morsels'` and `basePrice` stay as mirrors of the pacing amount, named in `deprecated`;
 * from that release they are left out and `toll_morsels` is the only figure.
 */
export function presentOffering(
  config: AimeatConfig, o: Offering, opts: { declaredToll?: number | null; mirror?: boolean } = {},
): PresentedOffering {
  const toll = offeringTollMorsels(config, o, opts.declaredToll !== undefined ? opts.declaredToll : o.tollMorsels);
  if (o.unit !== 'morsels') return { ...o, toll_morsels: toll };
  const rest: Omit<Offering, 'unit' | 'basePrice' | 'currency'> & Partial<Offering> = { ...o };
  delete rest.unit; delete rest.basePrice; delete rest.currency;
  if (!(opts.mirror ?? legacyMorselFieldsLive())) return { ...rest, toll_morsels: toll };
  return {
    ...rest, unit: 'morsels', basePrice: toll, currency: null, toll_morsels: toll,
    deprecated: { unit: MORSEL_PRICE_DEPRECATION, basePrice: MORSEL_PRICE_DEPRECATION },
  };
}

/**
 * A contract's money price and pacing as a response shows them, for the REST and MCP contract views.
 * A money contract keeps `unit`, `currency` and `price_per_call` (micro-units) and adds `toll_morsels`.
 * A morsel-rail contract is free: its per-call amount is pacing charged beside the toll
 * (services/metered/settlement.ts settleMorsels), so `toll_morsels` counts both, and `unit`, `currency`
 * and `price_per_call` are deprecated mirrors of it until MORSEL_PRICE_FIELDS_REMOVED_IN, gone from it.
 */
export function presentContractTerms(
  config: AimeatConfig, e: { unit: EntitlementUnit; currency?: string | null; pricePerCall: number; tollMorsels?: number | null },
): Record<string, unknown> {
  const toll = resolvePacingToll(config, e.tollMorsels);
  if (e.unit === 'money') return { unit: e.unit, currency: e.currency ?? null, price_per_call: e.pricePerCall, toll_morsels: toll };
  const pacing = Math.max(0, e.pricePerCall) + toll;
  if (!legacyMorselFieldsLive()) return { toll_morsels: pacing };
  return {
    unit: e.unit, currency: e.currency ?? null, price_per_call: pacing, toll_morsels: pacing,
    deprecated: { unit: MORSEL_PRICE_DEPRECATION, price_per_call: MORSEL_PRICE_DEPRECATION },
  };
}

/**
 * The BUDGET_TOO_LOW sentence, one for the REST and MCP accept paths: a money floor names its currency,
 * a morsel-rail floor names the pacing one call (or block) takes, never a price.
 */
export function budgetFloorText(capUnits: number, minCharge: number, unit: EntitlementUnit, currency: string | null): string {
  return unit === 'money'
    ? `Budget cap (${capUnits}) is below the ${minCharge}-${currency ?? 'EUR'} minimum charge`
    : `Budget cap (${capUnits}) is below the ${minCharge} morsels of pacing one charge takes`;
}

/** The metered coordinate for an app-tool surface — the (ext, action) pair the entitlement + gate key on. */
export function appToolCoordinate(ownerName: string, appId: string, tool: string): { ext: string; action: string } {
  return { ext: `apptool:${ownerName}/${appId}`, action: tool };
}

/** The metered coordinate for an agent-work surface (a provider agent's task type; settled per delivered task). */
export function agentWorkCoordinate(ownerName: string, agentName: string, taskType: string): { ext: string; action: string } {
  return { ext: `agentwork:${ownerName}/${agentName}`, action: taskType };
}

/** Build an ActionCommercial from an offering's stored price/plans, so the shared pricing resolver
 *  (resolveActionPricing) works for app-tool offerings too — the offering's listing IS the authoritative price. */
export function offeringToCommercial(o: Offering): ActionCommercial {
  return {
    tollMorsels: o.unit === 'morsels' ? o.basePrice : undefined,
    payMoney: o.unit === 'money' ? { amount: o.basePrice, currency: o.currency ?? 'EUR' } : undefined,
    plans: o.plans,
  };
}

/**
 * Resolve the authoritative pricing + metered coordinate to mint a contract from an offering — shared by the
 * REST and MCP accept flows, for BOTH kinds. For app-tool the price comes from the offering's own listing;
 * for ext-action it comes LIVE from the provider's extension action (so the provider's current price wins).
 * The seller is always the ACCOUNT: a listing its agent made is the account's sale, and money booked to the
 * agent was in no list its owner reads (security review portion 36, F-be69762e83).
 */
export async function resolveOfferingPricing(
  storage: Storage, o: Offering, planId: string | null,
): Promise<
  | { ok: true; unit: EntitlementUnit; pricePerCall: number; currency: string | null; pricing: PricingSpec | null;
      providerGhii: string; ext: string; action: string; capabilityLabel: string; surface: SellableSurface | null;
      tollMorsels: number | null }
  | { ok: false; status: number; code: string; message: string }
> {
  // A data package prices from its listing too; `per_month` mints its subscription plan (plan D5.2).
  if (o.kind === 'datapackage' && o.surface?.kind === 'datapackage') {
    const priced = resolveDatapackagePricing(o, planId);
    if (!priced.ok) return { ok: false, status: 400, code: priced.code, message: priced.message };
    return {
      ok: true, unit: priced.unit, pricePerCall: priced.pricePerCall, currency: priced.currency, pricing: priced.pricing,
      providerGhii: ownerGhiiOf(o.providerGhii), ext: o.ext, action: o.action,
      capabilityLabel: `${o.surface.packageName} v${o.surface.ifaceVersion}`, surface: o.surface, tollMorsels: o.tollMorsels ?? null,
    };
  }
  // app-tool, agent-work and a sold AI function price from the offering's own listing (the provider authored it).
  if ((o.kind === 'app-tool' || o.kind === 'agent-work' || o.kind === 'ai-function') && o.surface) {
    const priced = resolveActionPricing(offeringToCommercial(o), planId);
    if (!priced.ok) return { ok: false, status: 400, code: priced.code, message: priced.message };
    const label = o.surface.kind === 'app-tool'
      ? `${o.surface.appId}/${o.surface.tool} v${o.surface.ifaceVersion}`
      : o.surface.kind === 'agent-work' ? `${o.surface.agentName}:${o.surface.taskType}`
        : o.surface.kind === 'ai-function' ? `aifn:${o.surface.ownerName}/${o.surface.name}` : `${o.ext}/${o.action}`;
    return {
      ok: true, unit: priced.unit, pricePerCall: priced.pricePerCall, currency: priced.currency, pricing: priced.pricing,
      providerGhii: ownerGhiiOf(o.providerGhii), ext: o.ext, action: o.action, capabilityLabel: label, surface: o.surface,
      tollMorsels: o.tollMorsels ?? null,
    };
  }
  // ext-action: authoritative LIVE price from the provider's extension action.
  const extRec = await storage.getExtension(o.ext);
  const act = extRec?.actions.find(a => a.id === o.action);
  if (!extRec || !act) return { ok: false, status: 404, code: 'NOT_FOUND', message: 'Offering capability no longer exists' };
  // The provider is the extension's installer, as on the (ext, action) path and as the listing route
  // checks: a listing that names someone else is not that extension's offering (secaudit2026oct26).
  if (localAccountName(o.providerGhii) !== localAccountName(extRec.installedBy)) {
    return { ok: false, status: 409, code: 'OFFERING_PROVIDER_MISMATCH', message: 'This listing names a provider that does not own the extension behind it, so it cannot be accepted. Accept the extension\'s own listing instead.' };
  }
  const priced = resolveExtActionPricing(act, planId);
  if (!priced.ok) return { ok: false, status: 400, code: priced.code, message: priced.message };
  return {
    ok: true, unit: priced.unit, pricePerCall: priced.pricePerCall, currency: priced.currency, pricing: priced.pricing,
    providerGhii: ownerGhiiOf(o.providerGhii), ext: o.ext, action: o.action, capabilityLabel: `${o.ext}/${o.action}`, surface: null,
    // The action is the live source for a raw ext offering — its declared toll, not the listing's copy.
    tollMorsels: priced.tollMorsels,
  };
}

/** A public demand posting. */
export interface Need {
  needId: string;
  requesterGaii: string;
  requesterOwner: string;
  appId: string | null;
  ext: string | null;           // desired capability (may be null when only a description is known)
  action: string | null;
  description: string;
  spec: NeedSpec | null;        // the minimum shape a fulfilment must return (makes the need answerable)
  usageIntent: string | null;   // how the requester will USE the data — lets a provider judge before serving
  budgetUnit: EntitlementUnit | null;
  budgetCap: number | null;
  autonomy: 'supervised' | 'auto';
  state: 'open' | 'matched' | 'closed';
  /** The bid that was accepted; absent on a need matched before 2026-12-22. */
  matchedBid?: string;
  createdAt: string;
  updatedAt: string;
}

/** A need enriched with the requesting app's identity + purpose, so a provider knows WHO/WHAT they'd serve. */
export interface NeedWithContext extends Need {
  appContext: { app: string; name: string; description: string } | null;
}

/**
 * Attach app context to needs: when a need names a requesting app (`appId` = "owner/filename" or a bare
 * filename under the requester), resolve that app's published name + description so a provider can judge the
 * consumer before offering (per "do I even want to serve an app that misuses the data?"). Best-effort — a
 * need without a resolvable app gets `appContext: null` and is grouped under its requester instead.
 */
export async function enrichNeeds(
  { storage, config }: { storage: Storage; config: AimeatConfig }, needs: Need[], reader: AudienceAuth | null | undefined,
): Promise<NeedWithContext[]> {
  const cache = new Map<string, { app: string; name: string; description: string } | null>();
  const out: NeedWithContext[] = [];
  for (const n of needs) {
    let appContext: NeedWithContext['appContext'] = null;
    if (n.appId) {
      const ref = n.appId.includes('/') ? n.appId : `${n.requesterOwner}/${n.appId}`;
      if (cache.has(ref)) { appContext = cache.get(ref) ?? null; }
      else {
        const [owner, filename] = ref.split('/');
        let resolved: NeedWithContext['appContext'] = null;
        try {
          // The requester's own app, and only to a reader who may open it: the public list named any
          // account's app, a hidden one and one for an organism's members included (F-beb62bfa4e).
          const rec = owner && filename && owner === n.requesterOwner ? await storage.getAppByOwnerName(owner, filename) : null;
          const readable = !!rec && !rec.operatorHidden && await mayOpenApp(storage, config, rec, reader);
          const m = (rec?.manifest ?? {}) as { name?: string; description?: string };
          if (rec && readable) resolved = { app: ref, name: m.name || filename, description: m.description || '' };
        } catch (err) { logger.warn('m: unresolved app → null context', { error: String(err) }); }
        cache.set(ref, resolved); appContext = resolved;
      }
    }
    out.push({ ...n, appContext });
  }
  return out;
}

/** A provider's bid against a NEED. */
export interface Bid {
  bidId: string;
  needId: string;
  bidderGhii: string;
  bidderOwner: string;
  offeringId: string | null;
  ext: string;
  action: string;
  planId: string | null;
  /**
   * The money price the action had when the bid was placed: one charge (a call, or the plan's block or period)
   * and the plan. Null when it had none. The requester accepts this price or is refused (./accept-bid.ts);
   * absent on a bid placed before 2026-12-22.
   */
  price?: { amount: number; currency: string; plan: Record<string, unknown> } | null;
  note: string;
  state: 'open' | 'accepted' | 'withdrawn';
  createdAt: string;
}

const OFFERING_PREFIX = 'exchange.offering.';
const NEED_PREFIX = 'exchange.need.';
const bidPrefix = (needId: string) => `exchange.bid.${needId}.`;

/**
 * Whether a record is the one its writer service wrote: offerings, needs and bids are stored in the
 * namespace of the party they name (putOffering, putNeed, putBid), and that party's account name
 * matches the owner field beside it. The account holder in person may still write a record under these
 * keys through the memory routes (utils/reserved-keys.ts MARKET_KEY_PREFIXES); such a record speaks for
 * its own writer only (secaudit2026oct26, exchange:cross-namespace-prefix-scan-trusts-value).
 */
function writtenFor(rec: { ownerGaii: string }, party: unknown, partyOwner: unknown): boolean {
  return typeof party === 'string' && !!party && rec.ownerGaii === party
    && (partyOwner === undefined || partyOwner === localAccountName(party));
}
/**
 * And an offering sells what its provider holds: a record that names another account's product, or whose
 * kind and coordinate disagree, is no offering, so it is not listed, not shown, not granted on and not
 * accepted (./offering-source.ts; security review portion 36, F-7e38adabc2).
 */
const offeringOf = (rec: { ownerGaii: string; value: unknown }): Offering | null => {
  const v = listingOf(rec);
  return v && offeringNamesItsSource(v) ? v : null;
};
/** A listing record as its writer keeps it, whatever it names: for the account's own upkeep of its records, never to sell from. */
const listingOf = (rec: { ownerGaii: string; value: unknown }): Offering | null => {
  const v = rec.value as Offering | null;
  return v && v.offeringId && writtenFor(rec, v.providerGhii, v.providerOwner) ? v : null;
};

/** A stored row with the fields the choice between copies reads. */
type MarketRow = { key: string; ownerGaii: string; value: unknown; createdAt?: string | Date };

/**
 * The row that counts for one offering, need or bid id. Any account can store a row under someone
 * else's id in its own namespace and name itself as the party (writtenFor holds for it), so the first
 * such row in store order could stand for the id: the listing page showed another provider and price
 * under a seller's id, and a need's requester lost their own need to a copy (secaudit2026dec11,
 * exchange first copy). An id is made by the service when the record is first written, and a copy can
 * only be made after the id is seen, so of the rows written for their own holder whose value names the
 * id of their key, the one created first counts. putPublic keeps a row's creation time across its
 * rewrites, and the memory routes set it on the server, so it cannot be dated back.
 */
function firstWritten(rows: readonly MarketRow[], keyOf: (rec: MarketRow) => string | null): MarketRow[] {
  const byKey = new Map<string, MarketRow>();
  const made = (r: MarketRow): string => (r.createdAt instanceof Date ? r.createdAt.toISOString() : String(r.createdAt ?? ''));
  for (const r of rows) {
    // The row's key must be exactly the key its value's id is stored under: a row under a longer
    // key ending in someone's id (`exchange.need.x.<id>`) was listed as a second row for that id
    // (change-prover, 2026-12-11).
    if (keyOf(r) !== r.key) continue;
    const was = byKey.get(r.key);
    if (!was || made(r) < made(was) || (made(r) === made(was) && r.ownerGaii < was.ownerGaii)) byKey.set(r.key, r);
  }
  return [...byKey.values()];
}
/** The key a row written for its own holder belongs under, from its value; null when it is not such a row. */
const offeringKeyOf = (r: MarketRow): string | null => { const o = offeringOf(r); return o ? OFFERING_PREFIX + o.offeringId : null; };
const listingKeyOf = (r: MarketRow): string | null => { const o = listingOf(r); return o ? OFFERING_PREFIX + o.offeringId : null; };
const needKeyOf = (r: MarketRow): string | null => { const n = needOf(r); return n ? NEED_PREFIX + n.needId : null; };
const bidKeyOf = (r: MarketRow): string | null => { const b = bidOf(r); return b && b.needId ? bidPrefix(b.needId) + b.bidId : null; };

async function putPublic(storage: Storage, ownerGhii: string, key: string, value: unknown, tag: string): Promise<void> {
  const now = new Date().toISOString();
  // The row keeps the time it was first written: which copy of an id counts is the first written
  // (firstWritten), so a re-listing must not make the seller's own row look newer than a copy.
  const was = await storage.getMemoryMeta(ownerGhii, key);
  const createdAt = was?.createdAt ? new Date(was.createdAt).toISOString() : now;
  await storage.setMemory({ key, ownerGaii: ownerGhii, value, visibility: 'public', tags: [tag], ttlHours: null, version: 1, createdAt, updatedAt: now });
}

// ── OFFERING ────────────────────────────────────────────────────────────────
export function newOfferingId(): string { return `off-${randomUUID().slice(0, 12)}`; }

export async function putOffering(storage: Storage, o: Offering): Promise<Offering> {
  await putPublic(storage, o.providerGhii, OFFERING_PREFIX + o.offeringId, o, 'exchange-offering');
  return o;
}
/**
 * Write a listing that is stored in another namespace of the same account, the one of an agent that made it,
 * into its new holder's. The row keeps the time it was first written, because the first written row is the
 * one that counts for its id (firstWritten); the old row goes last, so the id is served all the time.
 */
export async function moveOffering(storage: Storage, from: string, o: Offering): Promise<Offering> {
  const key = OFFERING_PREFIX + o.offeringId;
  const was = await storage.getMemoryMeta(from, key);
  const now = new Date().toISOString();
  await storage.setMemory({
    key, ownerGaii: o.providerGhii, value: o, visibility: 'public', tags: ['exchange-offering'], ttlHours: null, version: 1,
    createdAt: was?.createdAt ? new Date(was.createdAt).toISOString() : now, updatedAt: now,
  });
  await storage.deleteMemory(from, key);
  return o;
}
export async function getOffering(storage: Storage, id: string): Promise<Offering | null> {
  return (await getOfferingWithMeta(storage, id))?.offering ?? null;
}
/**
 * The offering PLUS the record metadata a caller sometimes needs — today just `aiProvenanceId`
 * (TARGET-058: an offering descriptor is prose, and prose on this surface is very often model-written).
 *
 * It exists so the one caller that needs the provenance does not read the same row twice: an offering
 * lives in a memory record, and `getOffering` deliberately hands back only the value. Same single
 * query either way.
 */
export async function getOfferingWithMeta(
  storage: Storage, id: string,
): Promise<{ offering: Offering; aiProvenanceId?: string } | null> {
  const { items } = await listAllMemoryPages(storage, { prefix: OFFERING_PREFIX + id });
  const rec = firstWritten(items.filter(r => r.key === OFFERING_PREFIX + id), offeringKeyOf)[0] as (typeof items)[number] | undefined;
  if (!rec) return null;
  return {
    offering: rec.value as Offering,
    ...(rec.aiProvenanceId ? { aiProvenanceId: rec.aiProvenanceId } : {}),
  };
}
/**
 * What is for sale, every page of it, and so in the lists below. They stopped at the first 5000 rows in key
 * order, any account's rows of the same key shape counted, so a seller past them was not found and their
 * listing was written a second time at the next reconcile (security review portion 36, F-5599e6946b).
 */
export async function listOfferings(storage: Storage): Promise<Offering[]> {
  const { items } = await listAllMemoryPages(storage, { prefix: OFFERING_PREFIX });
  return firstWritten(items, offeringKeyOf).map(offeringOf).filter((v): v is Offering => !!v && v.state === 'listed');
}
/**
 * What one account sells, of the listings `keep` takes: its own rows only, so the read does not grow with the
 * other accounts' listings. Each row is then asked for by its id, because a row under an id another account
 * wrote first is no listing (firstWritten).
 */
export async function listOfferingsOf(storage: Storage, ownerGhii: string, keep: (o: Offering) => boolean): Promise<Offering[]> {
  const mine = (await storage.listMemory(ownerGhii, { prefix: OFFERING_PREFIX }))
    .filter(r => offeringKeyOf(r) === r.key).map(offeringOf).filter((v): v is Offering => !!v && v.state === 'listed' && keep(v));
  const counted = await Promise.all(mine.map(o => getOffering(storage, o.offeringId)));
  return mine.filter((_, i) => counted[i]?.providerGhii === ownerGhii);
}
/**
 * Every listing record including delisted ones — the reconcile needs to revive a listing rather than duplicate
 * it, the migration reads old ones, and the exposure report shows an account what it left public. Each is
 * read by the account it belongs to; what is for sale is listOfferings and getOffering.
 */
export async function listAllOfferings(storage: Storage): Promise<Offering[]> {
  const { items } = await listAllMemoryPages(storage, { prefix: OFFERING_PREFIX });
  return firstWritten(items, listingKeyOf).map(listingOf).filter((v): v is Offering => !!v);
}
export async function deleteOffering(storage: Storage, id: string): Promise<boolean> {
  const o = await getOffering(storage, id);
  if (!o) return false;
  o.state = 'delisted'; o.updatedAt = new Date().toISOString();
  await putOffering(storage, o);
  return true;
}

/** Rank listed offerings that satisfy a capability. Match = exact (ext,action) when given, else a text
 *  contains over title/description/tags. Cheapest base price first (a proxy; agents refine with plans/trust). */
export async function matchOfferings(
  storage: Storage, q: { ext?: string | null; action?: string | null; text?: string | null },
): Promise<Offering[]> {
  const all = await listOfferings(storage);
  const text = (q.text || '').trim().toLowerCase();
  // A NEED's ext/action are a WISH, not a filter: an exact coordinate hit wins, and otherwise the
  // description still surfaces near-matches, which is the whole point of posting a need. Browsing
  // wants the opposite (narrow to what was asked) and gets it from filterOfferings below.
  const hits = all.filter(o => {
    if (q.ext && q.action) return o.ext === q.ext && o.action === q.action;
    if (!text) return true;
    return [o.title, o.description, o.ext, o.action, ...(o.tags || [])].join(' ').toLowerCase().includes(text);
  });
  return hits.sort((a, b) => a.basePrice - b.basePrice);
}

/**
 * BROWSE filter — every supplied term NARROWS, independently. Distinct from {@link matchOfferings},
 * whose ext/action are a need's WISH (an exact coordinate hit, else a text near-match). Browsing
 * asked the wish matcher for one app's listings and got the whole market back, because `ext` only
 * counted alongside `action`: the app showed a moon-phase service and a Rick & Morty lookup beside
 * its own tools. A filter the server accepts and drops is worse than one it rejects.
 */
export async function filterOfferings(
  storage: Storage, q: { ext?: string | null; action?: string | null; text?: string | null },
): Promise<Offering[]> {
  const all = await listOfferings(storage);
  const text = (q.text || '').trim().toLowerCase();
  return all
    .filter(o => {
      if (q.ext && o.ext !== q.ext) return false;
      if (q.action && o.action !== q.action) return false;
      if (!text) return true;
      return [o.title, o.description, o.ext, o.action, ...(o.tags || [])].join(' ').toLowerCase().includes(text);
    })
    .sort((a, b) => a.basePrice - b.basePrice);
}

// ── NEED ────────────────────────────────────────────────────────────────────
export function newNeedId(): string { return `need-${randomUUID().slice(0, 12)}`; }

/** Where a need or a bid is stored, for a caller that changes the stored row on its version (services/record-cas.ts). */
export interface MarketRowRef { owner: string; key: string; tag: string }
export const needRow = (n: Need): MarketRowRef => ({ owner: n.requesterGaii, key: NEED_PREFIX + n.needId, tag: 'exchange-need' });
export const bidRow = (b: Bid): MarketRowRef => ({ owner: b.bidderGhii, key: bidPrefix(b.needId) + b.bidId, tag: 'exchange-bid' });

export async function putNeed(storage: Storage, n: Need): Promise<Need> {
  await putPublic(storage, n.requesterGaii, NEED_PREFIX + n.needId, n, 'exchange-need');
  return n;
}
export async function getNeed(storage: Storage, id: string): Promise<Need | null> {
  const { items } = await listAllMemoryPages(storage, { prefix: NEED_PREFIX + id });
  const rec = firstWritten(items.filter(r => r.key === NEED_PREFIX + id), needKeyOf)[0];
  return rec ? (rec.value as Need) : null;
}
const needOf = (rec: { ownerGaii: string; value: unknown }): Need | null => {
  const v = rec.value as Need | null;
  return v && v.needId && writtenFor(rec, v.requesterGaii, v.requesterOwner) ? v : null;
};
export async function listNeeds(storage: Storage, opts?: { openOnly?: boolean; owner?: string }): Promise<Need[]> {
  const { items } = await listAllMemoryPages(storage, { prefix: NEED_PREFIX });
  return firstWritten(items, needKeyOf).map(needOf).filter((v): v is Need =>
    !!v &&
    (!opts?.openOnly || v.state === 'open') &&
    (!opts?.owner || v.requesterOwner === opts.owner));
}

// ── BID ─────────────────────────────────────────────────────────────────────
export function newBidId(): string { return `bid-${randomUUID().slice(0, 12)}`; }

export async function putBid(storage: Storage, b: Bid): Promise<Bid> {
  await putPublic(storage, b.bidderGhii, bidPrefix(b.needId) + b.bidId, b, 'exchange-bid');
  return b;
}
export async function listBids(storage: Storage, needId: string): Promise<Bid[]> {
  const { items } = await listAllMemoryPages(storage, { prefix: bidPrefix(needId) });
  return firstWritten(items, bidKeyOf).map(bidOf).filter((v): v is Bid => !!v);
}
export async function getBid(storage: Storage, needId: string, bidId: string): Promise<Bid | null> {
  const key = bidPrefix(needId) + bidId;
  const rec = firstWritten((await listAllMemoryPages(storage, { prefix: key })).items.filter(r => r.key === key), bidKeyOf)[0];
  return rec ? (rec.value as Bid) : null;
}
const bidOf = (rec: { ownerGaii: string; value: unknown }): Bid | null => {
  const v = rec.value as Bid | null;
  return v && v.bidId && writtenFor(rec, v.bidderGhii, v.bidderOwner) ? v : null;
};

/**
 * Parse a need's interface-spec — the shape it sends and expects, plus light hints — from a loose
 * input object.
 *
 * It lived twice: once in routes/exchange-market.ts and once, byte-for-byte, in mcp/exchange.ts,
 * whose copy carried the comment "mirrors exchange-market.ts route parseNeedSpec". A mirror kept in
 * step by hand is not a mirror. The spec decides what a bid has to satisfy, so the two doors
 * disagreeing about what counts as a spec is the two doors disagreeing about the contract.
 */
export function parseNeedSpec(v: unknown): NeedSpec | null {
  if (!v || typeof v !== 'object') return null;
  const o = v as Record<string, unknown>;
  const isObj = (x: unknown): x is Record<string, unknown> => !!x && typeof x === 'object' && !Array.isArray(x);
  const requiredFields = Array.isArray(o.requiredFields) ? (o.requiredFields as unknown[]).filter(f => typeof f === 'string') as string[] : [];
  const spec: NeedSpec = { requiredFields };
  if (typeof o.format === 'string') spec.format = o.format;
  if (typeof o.sample === 'string') spec.sample = o.sample;
  if (typeof o.notes === 'string') spec.notes = o.notes;
  if (isObj(o.inputSchema)) spec.inputSchema = o.inputSchema;
  if (isObj(o.outputSchema)) spec.outputSchema = o.outputSchema;
  return (requiredFields.length || spec.format || spec.sample || spec.notes || spec.inputSchema || spec.outputSchema) ? spec : null;
}
