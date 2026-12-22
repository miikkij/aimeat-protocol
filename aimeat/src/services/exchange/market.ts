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
 * @structure Offering·Need·Bid types · UsageTerms·NeedSpec · put/get/list/delete for each · matchOfferings ·
 *   offeringStats (reputation) · offeringConsumers (provider data-lineage)
 * @usage import { putOffering, listOfferings, matchOfferings, putNeed, listOpenNeeds, putBid } from './market.js';
 * @version-history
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
import { createEntitlement, readContractForCall, listEntitlementsByProvider, type EntitlementUnit, type PricingSpec, type AppToolSurface, type AgentWorkSurface, type SellableSurface } from '../metered/entitlements.js';
import type { Provenance, OdpsExtras } from '../../models/odps-schemas.js';
import type { FreshnessBrief } from '../datapackage/freshness.js';
import { readCallTiming } from '../call-timing.js';
import { resolvePacingToll } from '../metered/settlement.js';
import { legacyMorselFieldsLive, MORSEL_PRICE_DEPRECATION } from '../../config/pacing.js';
import { logger } from '../../utils/logger.js';
import { localAccountName } from '../../utils/gaii.js';
import { resolveDatapackagePricing } from './datapackage.js';
import { offeringNamesItsSource } from './offering-source.js';
import { agentAcceptRefusal } from '../metered/agent-contract-limit.js';

export type { AppToolSurface, AgentWorkSurface, SellableSurface };

// The pricing of a contract from its source lives in exchange-action-pricing.ts; every name is re-exported here.
import { resolveActionPricing, resolveExtActionPricing, type ActionCommercial, type OfferingPlan } from './action-pricing.js';
import { teamAgentGate } from '../team/action-gate.js';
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
  /**
   * A datapackage listing's freshness against its producer's promise (plan doc-mvwxcas3dom3, D6): the
   * state (fresh, late, stale, unscheduled), why, and both deadlines, read on the version the service
   * recorded. The projection writes it, and again when the freshness check sees the state change.
   * Absent on other kinds and on a listing projected before it existed.
   */
  freshness?: FreshnessBrief | null;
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
      providerGhii: o.providerGhii, ext: o.ext, action: o.action,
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
      providerGhii: o.providerGhii, ext: o.ext, action: o.action, capabilityLabel: label, surface: o.surface,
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
    providerGhii: o.providerGhii, ext: o.ext, action: o.action, capabilityLabel: `${o.ext}/${o.action}`, surface: null,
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
export async function enrichNeeds(storage: Storage, needs: Need[]): Promise<NeedWithContext[]> {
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
          const rec = owner && filename ? await storage.getAppByOwnerName(owner, filename) : null;
          const m = (rec?.manifest ?? {}) as { name?: string; description?: string };
          if (rec) resolved = { app: ref, name: m.name || filename, description: m.description || '' };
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
  const { items } = await storage.listAllMemory({ prefix: OFFERING_PREFIX + id, limit: 200 });
  const rec = firstWritten(items.filter(r => r.key === OFFERING_PREFIX + id), offeringKeyOf)[0] as (typeof items)[number] | undefined;
  if (!rec) return null;
  return {
    offering: rec.value as Offering,
    ...(rec.aiProvenanceId ? { aiProvenanceId: rec.aiProvenanceId } : {}),
  };
}
export async function listOfferings(storage: Storage): Promise<Offering[]> {
  const { items } = await storage.listAllMemory({ prefix: OFFERING_PREFIX, limit: 5000 });
  return firstWritten(items, offeringKeyOf).map(offeringOf).filter((v): v is Offering => !!v && v.state === 'listed');
}
/**
 * Every listing record including delisted ones — the reconcile needs to revive a listing rather than duplicate
 * it, the migration reads old ones, and the exposure report shows an account what it left public. Each is
 * read by the account it belongs to; what is for sale is listOfferings and getOffering.
 */
export async function listAllOfferings(storage: Storage): Promise<Offering[]> {
  const { items } = await storage.listAllMemory({ prefix: OFFERING_PREFIX, limit: 5000 });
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

export async function putNeed(storage: Storage, n: Need): Promise<Need> {
  await putPublic(storage, n.requesterGaii, NEED_PREFIX + n.needId, n, 'exchange-need');
  return n;
}
export async function getNeed(storage: Storage, id: string): Promise<Need | null> {
  const { items } = await storage.listAllMemory({ prefix: NEED_PREFIX + id, limit: 200 });
  const rec = firstWritten(items.filter(r => r.key === NEED_PREFIX + id), needKeyOf)[0];
  return rec ? (rec.value as Need) : null;
}
const needOf = (rec: { ownerGaii: string; value: unknown }): Need | null => {
  const v = rec.value as Need | null;
  return v && v.needId && writtenFor(rec, v.requesterGaii, v.requesterOwner) ? v : null;
};
export async function listNeeds(storage: Storage, opts?: { openOnly?: boolean; owner?: string }): Promise<Need[]> {
  const { items } = await storage.listAllMemory({ prefix: NEED_PREFIX, limit: 5000 });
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
  const { items } = await storage.listAllMemory({ prefix: bidPrefix(needId), limit: 2000 });
  return firstWritten(items, bidKeyOf).map(bidOf).filter((v): v is Bid => !!v);
}
export async function getBid(storage: Storage, needId: string, bidId: string): Promise<Bid | null> {
  const key = bidPrefix(needId) + bidId;
  const rec = firstWritten((await storage.listAllMemory({ prefix: key, limit: 200 })).items.filter(r => r.key === key), bidKeyOf)[0];
  return rec ? (rec.value as Bid) : null;
}
const bidOf = (rec: { ownerGaii: string; value: unknown }): Bid | null => {
  const v = rec.value as Bid | null;
  return v && v.bidId && writtenFor(rec, v.bidderGhii, v.bidderOwner) ? v : null;
};

// ── METRICS / REPUTATION (the measurability layer) ───────────────────────────
/**
 * Usage/reputation for an offering — the "is this API actually used, and successful?" signal that was in
 * the original measurability spec. Derived entirely from the entitlements against it (each carries its own
 * call + spend counters), so it needs no separate metrics table: a real, tamper-resistant record of demand.
 */
export interface OfferingStats {
  activeContracts: number;     // live entitlements (state === 'active')
  totalContracts: number;      // every entitlement ever minted against this capability
  totalCalls: number;          // metered calls served across all contracts
  totalSettledUnits: number;   // value settled to the provider, in the offering's unit
  consumers: number;           // distinct consuming identities
  listedAt: string;            // when the offering was first listed
  lastUsedAt: string | null;   // most recent contract activity (proxy: latest entitlement update with calls)
  /** Observed delivery time, so a service commitment can be proposed from evidence rather than guessed.
   *  Null until the capability has actually served calls (call-timing.ts). */
  timing: { count: number; p50Ms: number; p95Ms: number; maxMs: number } | null;
}

/**
 * True when an entitlement was minted on THIS offering's rail. A capability priced in both morsels and
 * money projects two offerings over one (provider, ext, action) coordinate, so matching on the coordinate
 * alone showed each listing the other's contracts — and summed two units into one `totalSettledUnits`
 * that claims to be "in the offering's unit". A morsel listing then reported a EUR balance beside a
 * "1 morsel per call" price.
 */
function sameRail(e: { unit: EntitlementUnit; currency?: string | null }, o: Offering): boolean {
  if (e.unit !== o.unit) return false;
  return o.unit !== 'money' || (e.currency ?? 'EUR') === (o.currency ?? 'EUR');
}

/** Compute an offering's usage stats from the entitlements minted against its (provider, ext, action, rail). */
export async function offeringStats(storage: Storage, o: Offering): Promise<OfferingStats> {
  const ents = (await listEntitlementsByProvider(storage, o.providerGhii))
    .filter(e => e.ext === o.ext && e.action === o.action && sameRail(e, o));
  const consumers = new Set(ents.map(e => e.consumerGaii));
  let totalCalls = 0, totalSettledUnits = 0, activeContracts = 0, lastUsedAt: string | null = null;
  for (const e of ents) {
    totalCalls += e.budget.calls;
    totalSettledUnits += e.budget.spentUnits;
    if (e.state === 'active') activeContracts += 1;
    if (e.budget.calls > 0 && (!lastUsedAt || e.updatedAt > lastUsedAt)) lastUsedAt = e.updatedAt;
  }
  // Observed delivery time comes from the timing record, not from the entitlements: a contract knows what
  // it paid, only the call itself knows how long it took.
  const t = await readCallTiming(storage, o.providerGhii, o.ext, o.action);
  return {
    activeContracts, totalContracts: ents.length, totalCalls, totalSettledUnits,
    consumers: consumers.size, listedAt: o.createdAt, lastUsedAt,
    timing: t ? { count: t.count, p50Ms: t.p50Ms, p95Ms: t.p95Ms, maxMs: t.maxMs } : null,
  };
}

/**
 * The provider's DATA-LINEAGE view: who holds a contract against this offering, how much they have consumed,
 * and when they last used it — answering "where is my data used, by whom, and how much?". One row per live
 * or historical contract. Provider-only (the route authorises); the consuming identity is shown so the
 * provider can see (and, via the off-switch, react to) each relationship.
 */
export interface ConsumerRow {
  consumerGaii: string;
  appId: string | null;
  contractRef: string;
  unit: EntitlementUnit;
  calls: number;
  settledUnits: number;
  /** The pacing toll this contract carries per call, beside its money price. */
  tollMorsels: number;
  /** Pacing charged across this contract's calls: `calls * tollMorsels`. The name is kept for its
   *  readers; since 2026-10-11 only the burn rate's share of it burns (chargePacing). */
  burnedMorsels: number;
  /** True when the PROVIDER carries this consumer rather than billing them (an EXCHANGE grant). */
  granted: boolean;
  /**
   * WHO under that consumer actually called, and how much each of them used. The row above is the
   * human who pays; this is their agents, apps and ecosystem apps, plus the human's own direct calls.
   * Empty on contracts that predate the breakdown — the totals are still right, only unattributed.
   */
  callers: Array<{ gaii: string; calls: number; settledUnits: number; carriedUnits: number; lastUsedAt: string }>;
  /**
   * What a granted consumer's calls have cost the provider, in the listing's unit — the list price
   * they chose not to charge, accumulated. Zero on a paying contract, where `settledUnits` is the
   * figure that means something.
   */
  carriedUnits: number;
  state: string;
  lastUsedAt: string;
}

/**
 * List the consumers holding contracts against an offering (provider lineage/consumption log).
 *
 * `settledUnits` is REVENUE in the contract's own unit; the pacing morsels a combined price also
 * burns are a wallet transaction and appear nowhere on the entitlement's meter. A provider reading
 * only `settledUnits` therefore sees half of what their price charges, and cannot derive the other
 * half either: a contract signed before its listing carried a toll has calls but no burn, so
 * `calls * (the listing's toll today)` would invent morsels that were never taken. The toll is read
 * from the CONTRACT, which froze it at accept, so the figure is what that consumer actually paid.
 */
export async function offeringConsumers(storage: Storage, o: Offering): Promise<ConsumerRow[]> {
  const ents = (await listEntitlementsByProvider(storage, o.providerGhii))
    .filter(e => e.ext === o.ext && e.action === o.action && sameRail(e, o));
  return ents
    .map(e => {
      const toll = typeof e.tollMorsels === 'number' && e.tollMorsels > 0 ? e.tollMorsels : 0;
      return {
        consumerGaii: e.consumerGaii, appId: e.appId, contractRef: e.contractRef, unit: e.unit,
        calls: e.budget.calls, settledUnits: e.budget.spentUnits,
        tollMorsels: toll, burnedMorsels: toll * e.budget.calls,
        // A guest belongs on the same list as a customer, marked as one. Leaving grants out would
        // show a provider a consumption log with the consumption they are paying for missing.
        granted: !!e.grant, carriedUnits: e.grant?.carriedUnits ?? 0,
        callers: Object.entries(e.callers ?? {})
          .map(([gaii, u]) => ({ gaii, calls: u.calls, settledUnits: u.spentUnits, carriedUnits: u.carriedUnits ?? 0, lastUsedAt: u.lastUsedAt }))
          .sort((x, y) => y.calls - x.calls),
        state: e.state, lastUsedAt: e.updatedAt,
      };
    })
    .sort((a, b) => b.calls - a.calls);
}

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

export type AcceptBidResult =
    | { ok: true; entitlementId: string; ext: string; action: string; unit: string; pricing: unknown }
    | { ok: false; status: number; code: string; message: string };

/**
 * Accept a bid: turn it into a metered contract, and mark the bid and the need as settled.
 *
 * The whole sequence existed on both doors — resolve the capability, price it, carry any spend
 * already on an existing contract, create the entitlement, then move both records. The MCP copy had
 * already lost `tollMorsels`, so the same capability burned morsels per call through one door and
 * ran free through the other on what the consumer thinks is one contract. That is what a copy costs:
 * not a crash, a contract that means two different things.
 */
export async function acceptBid(
    deps: { storage: Storage; config: AimeatConfig },
    input: { needId: string; bidId: string; consumerGaii: string; owner: string; capUnits?: number | null },
): Promise<AcceptBidResult> {
    const { storage, config } = deps;

    const n = await getNeed(storage, input.needId);
    if (!n) return { ok: false, status: 404, code: 'NOT_FOUND', message: 'Need not found' };
    const bid = await getBid(storage, n.needId, input.bidId);
    if (!bid) return { ok: false, status: 404, code: 'NOT_FOUND', message: 'Bid not found' };

    const extRec = await storage.getExtension(bid.ext);
    const act = extRec?.actions.find(a => a.id === bid.action);
    if (!extRec || !act) return { ok: false, status: 404, code: 'NOT_FOUND', message: 'Bid capability no longer exists' };

    const priced = resolveExtActionPricing(act, bid.planId);
    if (!priced.ok) return { ok: false, status: 400, code: priced.code, message: priced.message };

    const capUnits = input.capUnits ?? n.budgetCap;
    // An agent with no daily purchase limit holds no contract that costs money (services/metered/agent-contract-limit.ts).
    const noLimit = await agentAcceptRefusal(deps, { consumerGaii: input.consumerGaii, unit: priced.unit, currency: priced.currency, charge: priced.pricePerCall });
    if (noLimit) return { ok: false, ...noLimit };
    // A paying contract made by an agent that works for a team waits for a lead (services/team/action-gate.ts, T7).
    // The principal decides: a person's GHII is never held.
    const teamHeld = await teamAgentGate(deps, input.consumerGaii, 'pay',
        { need: input.needId, bid: input.bidId, cap: capUnits }, `accept the bid ${input.bidId} for ${bid.ext}/${bid.action}`);
    if (teamHeld) return { ok: false, status: teamHeld.status, code: teamHeld.code, message: teamHeld.message };
    const existing = await readContractForCall(storage, input.consumerGaii, bid.ext, bid.action);
    const ent = await createEntitlement(storage, {
        consumerGaii: input.consumerGaii,
        appId: n.appId,
        providerGhii: `${extRec.installedBy}@${config.nodeId}`,
        ext: bid.ext,
        action: bid.action,
        capabilityLabel: `${bid.ext}/${bid.action}`,
        unit: priced.unit,
        pricePerCall: priced.pricePerCall,
        currency: priced.currency,
        pricing: priced.pricing,
        capUnits,
        contractRef: `bid:${bid.bidId}`,
        // The pacing toll the ACTION declares for itself (0 when that toll is the per-call amount).
        tollMorsels: priced.tollMorsels,
        createdBy: input.owner,
        carrySpend: existing,
    });

    // Append updates; the other bids stay for the record.
    bid.state = 'accepted';
    await putBid(storage, bid);
    n.state = 'matched';
    n.updatedAt = new Date().toISOString();
    await putNeed(storage, n);

    return { ok: true, entitlementId: ent.entitlementId, ext: ent.ext, action: ent.action, unit: ent.unit, pricing: ent.pricing };
}
