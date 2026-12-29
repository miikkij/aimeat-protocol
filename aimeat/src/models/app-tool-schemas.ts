/**
 * @file src/models/app-tool-schemas.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The app-tool manifest contract (TARGET-034 phase A): an agent-faced app declares
 *   PRICED TOOLS in the public memory record `apps.{appId}.tools` under the app owner's GHII.
 *   The commerce app-tool sellable resolver validates the record against these schemas at
 *   resolve time — a malformed manifest fails the checkout loudly (422), never silently.
 *   Each tool has two values (ruling decision-morseli-on-tahdistus-ei-hinta-tarjouksen-kaksi-arvoa): an
 *   optional money price in 6-decimal micro-units, and a pacing amount in whole morsels per call. A
 *   morsel is never a price.
 * @structure AppToolSchema · AppToolPlanSchema · AppToolsDocSchema · appToolsKey · AppTool · AppToolsDoc ·
 *   isToolPriced · toolTollMorsels · isToolOffered · normalizeToolPacing · legacyToolPriceRefusal ·
 *   toolMoneyPrices · applyLockedInput · toolsOfRemovedApp
 * @usage
 *   const rec = await storage.getMemory(sellerGhii, appToolsKey(appId));
 *   const doc = AppToolsDocSchema.parse(rec.value);
 *   const pacing = toolTollMorsels(tool);   // tollMorsels + a deprecated price.morsels
 * @version-history
 *   2026-12-29 — legacyToolPriceRefusal says the rule per tool (morsels N above 0 becomes tollMorsels N, 0
 *     is removed) and that untouched tools are refused too; it no longer asks for priceMoney, which is optional.
 *   2026-12-27 — toolsOfRemovedApp (the mark is APP_REMOVED_TAG in utils/memory-tags.ts): the manifest of an app that was removed with its package.
 *   2026-12-26 — isToolForSale: a money price or a place on the EXCHANGE.
 *   2026-12-26 — A tool may carry `fromModel`: the app's data model states it, so the app's next publish replaces it.
 *   2026-12-25 — legacyToolPriceRefusal no longer asks the node's version, and presentToolPacing is gone:
 *     a response shows a tool's pacing as `toll_morsels` alone.
 *   2026-12-24 — Usage terms may also say publish, commercial and ai_training (content reuse).
 *   v1.8.0 — 2026-11-01 — A tool takes `deliversData`, the provider's statement for its EXCHANGE listing (plan D5.5).
 *   v1.7.0 — 2026-10-11 — A morsel is pacing, never a price. isToolPriced is money only; a tool's
 *     `price.morsels` is deprecated and read as pacing (toolTollMorsels, isToolOffered,
 *     normalizeToolPacing, presentToolPacing), refused from 4.0.0 (legacyToolPriceRefusal). A `price`
 *     that carries `deprecated` is the read mirror sent back, and is not added twice.
 *   v1.6.0 — 2026-10-07 — `toolMoneyPrices`: every money price a tool is sold at, read from both
 *     `priceMoney` and `pricesMoney`, for the catalog, the WebMCP payment block and the checkout.
 *   Comment only — 2026-09-13 — `exchange` states the developer's two decisions: a tool and the flagged
 *     extension action it calls list once, and changed text past an ODPS cap is refused at the write.
 *   v1.8.0 — 2026-08-01 — TARGET-058 Phase 5: optional `aiProvenance` on a tool and on the manifest
 *     root — an `aimeat.provenance/v1` document describing the tool's OUTPUT, beside the ODPS
 *     `provenance` that describes its data. Permissive (passthrough) and optional on purpose: a
 *     manifest is all-or-nothing, so a strict field here could silently delist every offering an app
 *     has the day a v2 record appears. Existing manifests validate unchanged.
 *   v1.7.0 — 2026-07-30 — Authored text is no longer clipped: descriptions/notes to 10 000, 200 tools
 *     and 40 plans per app. The old 500-character description silently delisted a live paid offering.
 *   v1.6.0 — 2026-07-28 — `lockedInput` + applyLockedInput: a tool fixes the parameter that tells it
 *     apart from its neighbour, so two products stop being one call the caller can steer.
 *   v1.5.0 — 2026-07-28 — `isToolPriced`: one definition of whether a tool carries a price. There were
 *     two and they disagreed about `pricesMoney`, which let a USD-only tool invoke free.
 *   v1.4.0 — 2026-07-25 — `tollMorsels`: a tool declares its own pacing burn, so a node default of 0
 *     means "paced only where a provider asked for it" instead of "never paced".
 *   v1.4.0 — 2026-07-25 — ODPS: per-tool `provenance` + `odps` (the authoring block projected into the
 *     tool's ODPS v4.2 document) and APP-LEVEL defaults of both on the manifest root, inherited by every
 *     tool. Additive; existing manifests validate unchanged.
 *   v1.3.0 — 2026-07-25 — TARGET-050: the manifest becomes the SOURCE OF TRUTH for the EXCHANGE listing —
 *     `exchange` (list publicly), `pricesMoney` (EUR *and* USD on one tool) and `usageTerms` (the licence,
 *     so listing needs no second authoring step). All additive; existing manifests validate unchanged.
 *   v1.2.0 — 2026-07-21 — EXCHANGE cross-app selling (Gap 1): optional `outputSchema` (mandatory to LIST an
 *     app-tool offering — the legibility gate) + `plans` (per_call/bundle/subscription volume pricing).
 *   v1.1.0 — 2026-07-14 — Task path (phase B): optional `agent` (task assignee); tools without an
 *     action_id binding are now purchasable — fulfilled as an agent TASK instead of a capability call
 *   v1.0.0 — 2026-07-14 — Initial app-tool manifest schema (TARGET-034 phase A)
 */
import { z } from 'zod';
import { MONEY_CURRENCIES, moneyPricesOf } from '../commerce/money.js';
import { ProvenanceSchema, OdpsExtrasSchema } from './odps-schemas.js';
import { TOLL_MORSELS_MAX } from './offer-schemas.js';
import { MORSEL_PRICE_FIELDS_REMOVED_IN } from '../config/pacing.js';
import { APP_REMOVED_TAG } from '../utils/memory-tags.js';

/** A provider pricing plan on a sellable tool — mirrors exchange-market OfferingPlan so a tool can carry
 *  per-call / volume-bundle / subscription pricing surfaced on its EXCHANGE offering. */
export const AppToolPlanSchema = z.discriminatedUnion('model', [
  z.object({ id: z.string().min(1).max(60), model: z.literal('per_call') }),
  z.object({ id: z.string().min(1).max(60), model: z.literal('bundle'), blockSize: z.number().int().positive(), blockPrice: z.number().int().positive() }),
  z.object({
    id: z.string().min(1).max(60), model: z.literal('subscription'),
    periodSeconds: z.number().int().positive(), periodPrice: z.number().int().positive(),
    callsPerWindow: z.number().int().positive(), windowSeconds: z.number().int().positive(),
  }),
]);

/** One sellable tool call on an agent-faced app. */
export const AppToolSchema = z.object({
  /** Tool name — the sku's last segment and the checkout line item's tool reference. */
  name: z.string().min(1).max(80).regex(/^[a-z0-9][a-z0-9._-]*$/i, 'Tool names are alphanumeric with . _ -'),
  description: z.string().max(10_000).optional(),
  /** Free-form JSON-schema-ish shape of the tool input (documentation for buyers). */
  inputSchema: z.record(z.string(), z.unknown()).optional(),
  /** Free-form JSON-schema-ish shape of the tool OUTPUT — what a caller gets back. Mandatory (non-empty)
   *  to LIST the tool as an EXCHANGE offering (the legibility gate): a consumer must know what returns. */
  outputSchema: z.record(z.string(), z.unknown()).optional(),
  /** EXCHANGE pricing plans (per_call / bundle / subscription) surfaced on the tool's offering. The base
   *  per-call price stays in `price`/`priceMoney`; a plan lets a volume consumer prepay or subscribe. */
  plans: z.array(AppToolPlanSchema).max(40).optional(),
  /**
   * Callable fulfillment binding: the backing capability invoked on checkout completion
   * (e.g. "ext:my-extension:summarize"). Without a binding the tool is fulfilled as an agent
   * TASK (phase B) — assigned to `agent`, or to the app owner's GHII when no agent is named.
   */
  action_id: z.string().max(200).optional(),
  /**
   * The app's data model states this tool (`tools` of a kind), so every publish of the app writes it again or
   * takes it away. Set by the node only: a manifest write that sends a marked tool the manifest does not hold
   * is refused (services/app-tools/publish.ts).
   */
  fromModel: z.literal(true).optional(),
  /**
   * Input this tool FIXES, which the caller cannot override. Merged over whatever they send.
   *
   * One capability often serves several products, told apart by a parameter. Measured on production:
   * `search` (0.01 EUR) and `budget-leads` (0.05 EUR) both bind `ext:kaiku-signals:search`, and the
   * only thing between them is a `category` field the manifest DOCUMENTS as "Set to budget." while
   * the caller supplies it. So a buyer of the cheap product could send `category: budget` and receive
   * the expensive one, and a buyer of the expensive one who forgot it paid 5x for the cheap answer.
   * A price gate cannot catch that: it charges correctly for the contract taken and the extension
   * decides what comes back. Pinning the discriminator is what makes two products two calls.
   */
  lockedInput: z.record(z.string(), z.unknown()).optional(),
  /**
   * Task-path assignee (phase B): the bare name of the app owner's agent that receives the
   * fulfillment TASK when the tool has no action_id binding. Ignored for callable tools.
   */
  agent: z.string().max(100).optional(),
  /**
   * The pacing amount: morsels per call that bound the RATE this tool can be consumed at. Never a
   * price (ruling decision-morseli-on-tahdistus-ei-hinta-tarjouksen-kaksi-arvoa): a share burns, the
   * operator share follows the fee policy, and the rest is credited to the app owner. Independent of
   * `priceMoney`: a tool sold for money is still paced when this is set, and a tool with no money price
   * is free and paced. Absent = the node's default (shipped at 0). Read it with toolTollMorsels, which
   * adds a deprecated `price.morsels`.
   */
  tollMorsels: z.number().int().min(0).max(100).optional(),
  /**
   * The 3.x morsel "price". A write that sends it is refused with MORSEL_PRICE_REMOVED
   * (legacyToolPriceRefusal). In a manifest stored before 4.0.0 it is read as pacing and added to
   * `tollMorsels` (toolTollMorsels).
   */
  price: z.object({
    morsels: z.number().int().nonnegative(),
    unit: z.string().max(40).optional(),
    // Present on the mirror a 3.x node answered a read with. In a manifest stored with it, the price
    // repeats the pacing amount beside it, so a marked price is not added again.
    deprecated: z.string().max(400).optional(),
  }).optional(),
  /** Money price per call: amount in 6-decimal MICRO-UNITS (1 EUR = 1_000_000) + ISO code. */
  priceMoney: z.object({
    amount: z.number().int().positive(),
    currency: z.enum(MONEY_CURRENCIES),
  }).nullable().optional(),
  /**
   * Additional money prices, one per currency (TARGET-050) — lets one tool be bought in EUR *and* USD.
   * `priceMoney` stays the primary (every existing reader keeps working unchanged); `pricesMoney` is the
   * full set the EXCHANGE projection lists from. Writers keep `priceMoney` equal to the first entry.
   */
  pricesMoney: z.array(z.object({
    amount: z.number().int().positive(),
    currency: z.enum(MONEY_CURRENCIES),
  })).max(MONEY_CURRENCIES.length).optional(),
  /**
   * List this tool publicly on EXCHANGE (TARGET-050). The manifest is the SOURCE OF TRUTH for the
   * marketplace listing: flag on + a price → the tool is projected onto the market and its price/labels
   * track this manifest; flag off → the projected listing is delisted. Existing CONTRACTS are never
   * affected — they stay pinned to the interface version and price they were signed at.
   * A tool whose `action_id` names an extension action that is flagged too lists ONCE: the tool is
   * listed and the action is skipped as its duplicate, unless `lockedInput` makes the tool a different
   * product. Text past an ODPS cap on a flagged tool is refused at the write when it changed.
   */
  exchange: z.boolean().optional(),
  /** Whether the listing delivers data (plan D5.5). Absent: the node proposes it from outputSchema. */
  deliversData: z.boolean().optional(),
  /** Usage licence surfaced on the projected offering (mandatory to list — the legibility gate). */
  usageTerms: z.object({
    derivatives: z.boolean().optional(),
    resale: z.boolean().optional(),
    attribution: z.boolean().optional(),
    publish: z.boolean().optional(),
    commercial: z.boolean().optional(),
    ai_training: z.boolean().optional(),
    note: z.string().max(10_000).optional(),
  }).optional(),
  /** Provenance attestation carried onto the projected offering + its ODPS document. */
  provenance: ProvenanceSchema.optional(),
  /**
   * How much of what this tool RETURNS a model wrote — an `aimeat.provenance/v1` document
   * (TARGET-058). Distinct from `provenance` above, which is the ODPS attestation about the DATA the
   * tool draws on; this one is about the output a buyer receives, and it is what an agent shopping
   * for a capability reads to know whether the answer it is buying is model-written.
   *
   * `passthrough` deliberately: the record is a self-describing document with its own `spec`, so a
   * newer version of it must not be able to fail validation here. THE MANIFEST IS ALL-OR-NOTHING —
   * one field the validator rejects silently delists EVERY offering the app has — which is exactly
   * why this is optional and permissive rather than strict.
   */
  aiProvenance: z.record(z.string(), z.unknown()).optional(),
  /** ODPS v4.2 fields the node cannot derive (value proposition, SLA/quality commitments, data holder…). */
  odps: OdpsExtrasSchema.optional(),
});

/**
 * The `apps.{appId}.tools` record body. `odps`/`provenance` at THIS level are the app's defaults —
 * the company-and-brand half of an ODPS descriptor (data holder, logo, governance profile, jurisdiction,
 * provenance of the app's data) that is the same for every tool the app sells. A tool inherits them and
 * overrides field by field, so a Y-tunnus is typed once per app rather than once per capability.
 */
export const AppToolsDocSchema = z.object({
  version: z.number().int().nonnegative().optional(),
  updatedAt: z.string().max(40).optional(),
  /** App-level ODPS defaults inherited by every tool (overridable per tool). */
  odps: OdpsExtrasSchema.optional(),
  /** App-level provenance attestation inherited by every tool (overridable per tool). */
  provenance: ProvenanceSchema.optional(),
  /** App-level AI provenance inherited by every tool that states none of its own (TARGET-058). */
  aiProvenance: z.record(z.string(), z.unknown()).optional(),
  tools: z.array(AppToolSchema).max(200),
});

export type AppTool = z.infer<typeof AppToolSchema>;
export type AppToolsDoc = z.infer<typeof AppToolsDocSchema>;

/** The memory key an app's tool manifest lives under (PUBLIC record, app owner's GHII). */
export const appToolsKey = (appId: string): string => `apps.${appId}.tools`;

/** Whether this manifest waits for a removed app: nobody else reads it and none of its tools is listed. A later write that makes it public ends that. */
export const toolsOfRemovedApp = (rec: { tags?: readonly string[]; visibility: string }): boolean =>
  (rec.visibility === 'owner' || rec.visibility === 'private') && (rec.tags ?? []).some(t => t.startsWith(APP_REMOVED_TAG));

/** The app id back out of that key, or null when the key is not a tool manifest. */
export const appIdFromToolsKey = (key: string): string | null => {
  const m = /^apps\.(.+)\.tools$/.exec(key);
  return m ? m[1]! : null;
};

/**
 * The input a tool actually runs with: what the caller sent, with the tool's own fixed fields laid
 * over the top. Locked LAST on purpose — a caller must not be able to talk their way into a
 * neighbouring product by sending the field themselves.
 */
export function applyLockedInput(
  tool: { lockedInput?: Record<string, unknown> },
  input: Record<string, unknown>,
): Record<string, unknown> {
  return tool.lockedInput ? { ...input, ...tool.lockedInput } : input;
}

/**
 * Does this tool carry a MONEY price, in either place a manifest may state one?
 *
 * One definition, because there were two and they disagreed: the app-tool route ignored `pricesMoney`,
 * so a tool sold only in USD reached the free invoke path and was then billed in morsels against an
 * unrelated contract. "Is this priced" is a property of the manifest, so it belongs beside the schema
 * rather than in each route that happens to ask.
 *
 * Money only since 2026-10-11 (ruling decision-morseli-on-tahdistus-ei-hinta-tarjouksen-kaksi-arvoa):
 * a morsel is pacing, never a price, so a tool with only `price.morsels` or `tollMorsels` is FREE and
 * paced (toolTollMorsels). Whether a tool is offered to other owners at all is isToolOffered.
 */
export function isToolPriced(t: {
  priceMoney?: { amount?: number } | null;
  pricesMoney?: Array<{ amount?: number }> | null;
}): boolean {
  if (t.priceMoney && typeof t.priceMoney.amount === 'number' && t.priceMoney.amount > 0) return true;
  return (t.pricesMoney ?? []).some(m => typeof m?.amount === 'number' && m.amount > 0);
}

/**
 * The pacing amount a tool declares, in morsels per call: `tollMorsels` plus a deprecated
 * `price.morsels`, capped at TOLL_MORSELS_MAX (the node's per-use ceiling still applies when it is
 * charged). 0 when it declares neither; the node's default then applies where the call is metered.
 */
export function toolTollMorsels(t: { tollMorsels?: number | null; price?: { morsels?: number; deprecated?: string } | null }): number {
  const declared = typeof t.tollMorsels === 'number' && Number.isInteger(t.tollMorsels) && t.tollMorsels > 0 ? t.tollMorsels : 0;
  // A price marked `deprecated` is the read mirror of the pacing amount, sent back: it is not added again.
  if (t.price?.deprecated) return Math.min(declared || (t.price.morsels ?? 0), TOLL_MORSELS_MAX);
  const legacy = t.price && typeof t.price.morsels === 'number' && Number.isInteger(t.price.morsels) && t.price.morsels > 0 ? t.price.morsels : 0;
  return Math.min(declared + legacy, TOLL_MORSELS_MAX);
}

/**
 * Is this tool offered to other owners: a money price, or a pacing amount on a free tool. A tool with
 * neither belongs to its owner, as it always did, and lists only as the owner's own.
 */
export function isToolOffered(t: Parameters<typeof isToolPriced>[0] & Parameters<typeof toolTollMorsels>[0]): boolean {
  return isToolPriced(t) || toolTollMorsels(t) > 0;
}

/**
 * Does the owner sell this tool to others: it has a money price, or its manifest says `exchange: true`.
 * A listing made by hand is not asked: its own public offering names the tool and its schema. Such a tool is named to everybody by its owner's own choice, also when the app opens for some only
 * (services/app-rights/tools-manifest-reach.ts).
 */
export function isToolForSale(t: Parameters<typeof isToolPriced>[0] & { exchange?: boolean | null }): boolean {
  return t.exchange === true || isToolPriced(t);
}

/**
 * A tool as the pacing model stores it: a deprecated `price.morsels` folded into `tollMorsels` and
 * `price` dropped, like normalizeOfferPacing. For the writes that store a manifest (they live outside
 * this file); a tool with no old price comes back unchanged.
 */
export function normalizeToolPacing<T extends { tollMorsels?: number; price?: { morsels: number; unit?: string } }>(tool: T): T {
  if (tool.price === undefined) return tool;
  const toll = toolTollMorsels(tool);
  const rest: Partial<T> = { ...tool };
  delete rest.price;
  delete rest.tollMorsels;
  return (toll > 0 ? { ...rest, tollMorsels: toll } : rest) as T;
}

/**
 * The write-side refusal for a manifest: the 400 MORSEL_PRICE_REMOVED to answer when any tool sends
 * `price.morsels`, else null.
 */
export function legacyToolPriceRefusal(doc: { tools?: Array<{ name?: string; price?: { morsels?: number } | null }> }):
  { status: 400; code: 'MORSEL_PRICE_REMOVED'; message: string } | null {
  const named = (doc.tools ?? []).filter(t => t.price && typeof t.price.morsels === 'number')
    .map(t => {
      const n = t.price!.morsels as number;
      return `${t.name ?? '?'} (${n > 0 ? `price.morsels ${n} becomes tollMorsels ${n}` : 'price.morsels 0: remove price'})`;
    });
  if (!named.length) return null;
  return {
    status: 400, code: 'MORSEL_PRICE_REMOVED',
    message: `price.morsels was removed in ${MORSEL_PRICE_FIELDS_REMOVED_IN}: a morsel is pacing, not a price. `
      + 'The manifest is refused while any tool in it sends price.morsels, also a tool this write did not change, so change every one '
      + 'of them in the same write: price.morsels N above 0 becomes tollMorsels N (the pacing amount per use), and price.morsels 0 is '
      + `removed with its price. The tools: ${named.join(', ')}.`,
  };
}

/**
 * Every money price a tool is sold at, `priceMoney` first, one per currency. A tool may state its
 * money price in `priceMoney`, in `pricesMoney`, or in both, so a reader that looks at `priceMoney`
 * alone misses a tool sold only in `pricesMoney` and every currency after the first.
 */
export function toolMoneyPrices(t: Pick<AppTool, 'priceMoney' | 'pricesMoney'>): Array<{ amount: number; currency: string }> {
  return moneyPricesOf(t.priceMoney, t.pricesMoney);
}
