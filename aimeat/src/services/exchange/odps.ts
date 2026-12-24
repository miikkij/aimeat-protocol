/**
 * @file src/services/exchange/odps.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Projects an EXCHANGE offering into an **Open Data Product Specification v4.2** document
 *   (opendataproducts.org, Linux Foundation, Apache-2.0) — the interoperable, machine-parsable descriptor a
 *   negotiating agent or an outside catalogue can read without knowing AIMEAT. This is a PROJECTION, exactly
 *   like the listing itself is a projection of its source (TARGET-050): nothing is stored in ODPS form, the
 *   document is derived on read from what the node already knows (title, kind, price + plans, usage licence,
 *   provider, observed usage) plus the provider's optional ODPS authoring block (models/odps-schemas.ts).
 *
 *   Two rules keep it honest:
 *   1. **Nothing is invented.** A field the node cannot know is omitted, never filled with a plausible value.
 *      An unstated SLA is an absent SLA block, not a promise of 99.9 %.
 *   ODPS keeps text multilingual: `product.details`, `product.dataHolder` and
 *   `product.pricingPlans.declarative` are keyed by ISO 639-1 language code, and several name/description
 *   fields are language maps. AIMEAT listings carry
 *   ONE free-text title/description in whatever language the provider wrote, so everything is emitted under
 *   a single key — `odps.language` when the provider declares it, `en` otherwise. We never duplicate the
 *   same string under a second language: a claimed translation that does not exist is worse than none.
 *
 *   2. **AIMEAT-specific truth lives under `product.x-aimeat`** — the metered coordinate, the pinned interface
 *      + I/O schema, the call recipe, provenance, the projection source and the OBSERVED reputation. The ODPS
 *      root forbids unknown keys (`additionalProperties: false`), `product` does not, so the extension sits
 *      there and the document still validates against the official schema.
 * @structure ODPS_VERSION/ODPS_SCHEMA_URL · OdpsDocument types · offeringToOdps() · odpsToYaml() ·
 *   mergeOdpsExtras/mergeProvenance (app-level defaults → tool) ·
 *   helpers (product type · price plans · licence rights · data access · payment gateway) ·
 *   ODPS_TEXT_LIMITS · odpsCappedTexts() · odpsLengthOverruns() · offeringOdpsOverruns()
 * @usage
 *   const doc = offeringToOdps({ offering, iface, callRecipe, stats, rakePercent, baseUrl, nodeId });
 *   res.type('text/yaml').send(odpsToYaml(doc));
 *   const tooLong = odpsLengthOverruns(doc);   // listing warnings; the write refusal is exchange-odps-write.ts
 * @version-history
 *   2026-12-24 — The licence restrictions say when publication, commercial use or AI training is refused (content reuse).
 *   v1.6.1 — 2026-12-22 — OfferingStats is read from ./offering-stats.ts, where it moved. No change of the document.
 *   v1.6.0 — 2026-11-18 — ODPS v4.2 (released 2026-10-26). The SLA and data-quality `declarative` blocks
 *     are named mappings with a `default` entry, the quality block's title is `displaytitle` (v4.2 refuses
 *     `displayTitle`), and `dataHolder` is keyed by language, as v4.1 already was after its own schema
 *     fix. A data package's OData port names OData in its description, because `specification` takes
 *     only OAS, RAML, Slate and MCP, and its CSV port points at the package sheet, which has one address
 *     per resource, instead of a `{resource}` template that is not a URI. The two length caps on the
 *     data holder moved with it (`product.dataHolder.*`).
 *   v1.5.0 — 2026-11-01 — A datapackage offering projects as a dataset: its plans (a month, or per read),
 *     its OData and CSV ports, the purchase address of an outside buyer as a second payment gateway, and
 *     x-aimeat.package with the package's own read-time sheet. x-aimeat.delivers_data on every offering.
 *     pricingPlans and paymentGateways are exported for the package's sheet (plan D5.1, D5.4, D5.5, D1.2).
 *   v1.4.0 — 2026-10-11 — A morsel is pacing, never a price (decision-morseli-on-tahdistus-ei-hinta-
 *     tarjouksen-kaksi-arvoa): a morsel-rail offering is free at price "0" with its pacing in the note,
 *     the payment gateway says no money moves, and `x-aimeat.economics` carries `toll_morsels` (the
 *     morsel `unit`/`base_price` stay as deprecated mirrors until 4.0.0).
 *   v1.3.0 — 2026-09-13 — The developer decided that a write which makes a generated document break a
 *     cap is refused, so ODPS_TEXT_LIMITS names the authoring fields behind each cap (`fields`) and
 *     odpsCappedTexts() hands the texts to services/exchange-odps-write.ts. The listing warning stays
 *     for text a stored source already carried, and its message says a changing write is refused.
 *   v1.2.0 — 2026-09-13 — Length check against the schema's maxLength values. The authoring schemas
 *     accept far more text than ODPS allows in a few fields, so a long usageTerms.note produced a
 *     document an outside validator refused (restrictions is capped at 255, and the node's own usage
 *     sentences take up to 120 of it) while the node said nothing. The check names every overrun as a
 *     warning; the document keeps the text as written, because a shortened legal restriction says
 *     something the provider did not.
 *   v1.1.0 — 2026-07-25 — Pinned to ODPS **v4.1** (what the addendum's Q2 actually named; v4.0 was a
 *     miss on my part). v4.1 is structural, not cosmetic: language-keyed `details` + `pricingPlans`,
 *     `Languages` maps on access/gateway/SLA labels, `governanceProfile`/`portfolioPriority`, TOON format.
 *   v1.0.0 — 2026-07-25 — Initial ODPS projection (TARGET-045 §4 + addendum Q2): the listing format
 *     decision from the spec, implemented as a mapping over the native offering record.
 */
import { stringify as yamlStringify } from 'yaml';
import { formatMoneyMajor } from '../../commerce/money.js';
import type { Offering } from './market.js';
import type { OfferingStats } from './offering-stats.js';
import type { OdpsExtras, OdpsSlaDimension, OdpsQualityDimension, Provenance } from '../../models/odps-schemas.js';
import { AiProvenanceSchema } from '../../models/ai-provenance-schemas.js';
import { legacyMorselFieldsLive, MORSEL_PRICE_DEPRECATION } from '../../config/pacing.js';

/** The ODPS version this node speaks. Pinned per the TARGET-045 addendum (Q2: pin ODPS v4.x, the current one). */
export const ODPS_VERSION = '4.2';
export const ODPS_SCHEMA_URL = 'https://opendataproducts.org/v4.2/schema/odps.json';
/** The same schema in YAML. A YAML document points at the YAML schema, as the spec's own examples do. */
export const ODPS_SCHEMA_URL_YAML = 'https://opendataproducts.org/v4.2/schema/odps.yaml';

/** ISO 639-1 code used when a provider has not declared what language its listing text is in. */
const DEFAULT_LANGUAGE = 'en';

/** ODPS wraps several free-text fields in a language-keyed object (`$defs.Languages`). */
function localized(lang: string, text: string): Json {
  return { [lang]: text };
}

type Json = Record<string, unknown>;

/** An ODPS v4.2 document. Loosely typed on purpose — the authority is the published JSON Schema, which the
 *  tests validate the generated document against (test/fixtures/odps-v4.2.schema.json). */
export interface OdpsDocument {
  schema: string;
  version: string;
  product: Json;
}

export interface OdpsProjectionInput {
  offering: Offering;
  /** The capability's published I/O schema (pinned snapshot for an app-tool, live action schema otherwise). */
  iface?: { inputSchema?: Json; outputSchema?: Json } | null;
  /** How a contracted consumer actually calls this — mirrored from the offering DETAIL surface. */
  callRecipe?: { method: string; url: string; mcp?: string; note?: string } | null;
  /** Observed usage, offered as evidence — never as an SLA commitment. */
  stats?: OfferingStats | null;
  /** The node's platform fee on each metered call, in percent. */
  rakePercent: number;
  /** The pacing per call in morsels, as the node charges it (offeringTollMorsels). Absent: read from the listing. */
  tollMorsels?: number;
  baseUrl: string;
  nodeId: string;
}

/**
 * Inherit an app-level ODPS block into one of its tools. The app carries what is the same for every
 * capability it sells (data holder, logo, brand, governance profile, jurisdiction); the tool overrides
 * what is its own (value proposition, use cases, SLA commitments). Field by field, so a tool can restate
 * one thing without losing the rest. Returns null when neither side says anything.
 */
export function mergeOdpsExtras(base: OdpsExtras | null | undefined, own: OdpsExtras | null | undefined): OdpsExtras | null {
  if (!base && !own) return null;
  const merged = { ...(base ?? {}), ...(own ?? {}) } as OdpsExtras;
  return Object.keys(merged).length ? merged : null;
}

/** Same inheritance for the provenance attestation (the app states its source once, a tool may refine it). */
export function mergeProvenance(base: Provenance | null | undefined, own: Provenance | null | undefined): Provenance | null {
  if (!base && !own) return null;
  const merged = { ...(base ?? {}), ...(own ?? {}) } as Provenance;
  return Object.keys(merged).length ? merged : null;
}

/**
 * The AI-provenance document a listing carries: what a buyer is told about whether the OUTPUT they
 * are purchasing was written by a model (TARGET-058). Distinct from `mergeProvenance` above, which is
 * the ODPS attestation about the DATA the capability draws on.
 *
 * NOT a field merge, unlike its two neighbours. This one is a self-describing document with its own
 * `spec`, and half a v1 record laid over half a v2 record is a document that claims to be something
 * it is not. So a tool's own statement REPLACES the app-level default wholesale, and the app-level
 * default applies only to tools that state nothing.
 *
 * SOFT-FAILING, DELIBERATELY. The manifest is all-or-nothing — one field a validator rejects silently
 * delists every offering the app has — so an unparseable block is dropped from the listing and the
 * offering still lists. Returning `null` here costs a buyer one piece of metadata; throwing would
 * cost the provider their entire shelf.
 */
export function inheritAiProvenance(
  appLevel: unknown, toolLevel: unknown,
): Record<string, unknown> | null {
  const chosen = isNonEmptyObject(toolLevel) ? toolLevel : (isNonEmptyObject(appLevel) ? appLevel : null);
  if (!chosen) return null;
  const parsed = AiProvenanceSchema.safeParse(chosen);
  // Not `logger.warn` — this module is pure (no clock, no storage, no I/O) so the same offering always
  // yields the same document. The caller decides whether a dropped block is worth reporting.
  return parsed.success ? (parsed.data as unknown as Record<string, unknown>) : null;
}

function isNonEmptyObject(v: unknown): v is Record<string, unknown> {
  return !!v && typeof v === 'object' && !Array.isArray(v) && Object.keys(v).length > 0;
}

/** ODPS `details.type` for an offering that did not declare one: what the surface actually is. */
function defaultProductType(o: Offering): string {
  if (o.kind === 'agent-work') return 'automated decision-making';
  if (o.kind === 'datapackage') return 'dataset';
  return 'data-driven service';
}

/**
 * A price as ODPS wants it: a decimal STRING plus a currency. A morsel-rail offering has no money price
 * (ruling decision-morseli-on-tahdistus-ei-hinta-tarjouksen-kaksi-arvoa: a morsel is pacing, never a
 * price), so it is free at "0" and the note states the morsels of pacing the call or block carries.
 */
function priceFields(o: Offering, amount: number): { price: string; priceCurrency?: string; note?: string } {
  if (o.unit === 'money') return { price: formatMoneyMajor(amount), priceCurrency: o.currency ?? 'EUR' };
  return {
    price: '0',
    note: `Free: no money price. Carries ${amount} morsels of pacing, the AIMEAT node’s rate limit (plain integers), which is not a currency.`,
  };
}

/** The pacing per call the document states: the input's resolved figure, else what the listing itself says. */
function tollOf(input: OdpsProjectionInput): number {
  if (typeof input.tollMorsels === 'number') return input.tollMorsels;
  const o = input.offering;
  const toll = typeof o.tollMorsels === 'number' && o.tollMorsels > 0 ? o.tollMorsels : 0;
  return o.unit === 'morsels' ? Math.max(0, o.basePrice) + toll : toll;
}

/** ODPS billing durations are calendar words; a subscription plan carries exact seconds. Pick the closest. */
function billingDuration(periodSeconds: number): 'day' | 'week' | 'month' | 'year' {
  const days = periodSeconds / 86_400;
  if (days < 2) return 'day';
  if (days < 14) return 'week';
  if (days < 120) return 'month';
  return 'year';
}

/**
 * The pricing plans block: the per-call base price plus every volume/subscription plan on the listing.
 * A data package sold by the month states the month only: its per-call figure is the month's price,
 * which no read is charged (plan D5.2). Exported for the package's own read-time sheet (D1.2).
 */
export function pricingPlans(o: Offering, extras: OdpsExtras | null, lang: string): Json {
  const monthly = o.kind === 'datapackage' && o.surface?.kind === 'datapackage' && o.surface.model === 'per_month' && o.plans.length > 0;
  const base = priceFields(o, o.basePrice);
  // The listed price is the one in force since the listing last changed — ODPS states that as a validity window.
  const validity: Json = {
    validFrom: o.updatedAt,   // `format: date-time` here, unlike details.created/updated (`format: date`)
    ...(extras?.valueAddedTaxIncluded !== undefined ? { valueAddedTaxIncluded: extras.valueAddedTaxIncluded } : {}),
    ...(extras?.valueAddedTaxPercentage !== undefined ? { valueAddedTaxPercentage: extras.valueAddedTaxPercentage } : {}),
  };
  const declarative: Json[] = monthly ? [] : [{
    ...validity,
    name: o.kind === 'agent-work' ? 'Per delivered task' : o.kind === 'datapackage' ? 'Per read' : 'Per call',
    unit: 'Pay-per-use',
    billingDuration: 'instant',
    price: base.price,
    ...(base.priceCurrency ? { priceCurrency: base.priceCurrency } : {}),
    ...(base.note ? { notes: base.note } : {}),
  }];
  for (const plan of o.plans) {
    if (plan.model === 'bundle') {
      const p = priceFields(o, plan.blockPrice);
      declarative.push({
        ...validity,
        name: plan.id,
        unit: 'One-time-payment',
        billingDuration: 'instant',
        price: p.price,
        ...(p.priceCurrency ? { priceCurrency: p.priceCurrency } : {}),
        maxTransactionQuantity: plan.blockSize,
        notes: `Prepaid block of ${plan.blockSize} calls.${p.note ? ` ${p.note}` : ''}`,
      });
    } else if (plan.model === 'subscription') {
      const p = priceFields(o, plan.periodPrice);
      declarative.push({
        ...validity,
        name: plan.id,
        unit: 'Recurring',
        billingDuration: billingDuration(plan.periodSeconds),
        price: p.price,
        ...(p.priceCurrency ? { priceCurrency: p.priceCurrency } : {}),
        maxTransactionQuantity: plan.callsPerWindow,
        notes: `Subscription: period ${plan.periodSeconds}s, ${plan.callsPerWindow} calls per ${plan.windowSeconds}s window.${p.note ? ` ${p.note}` : ''}`,
      });
    }
  }
  return { declarative: { [lang]: declarative } };   // ODPS keys pricing declarative by language
}

/** AIMEAT's three usage flags expressed as ODPS licence rights (what the buyer MAY do with the output). */
function licenceRights(o: Offering): string[] {
  const rights = ['Reproduction', 'Display'];
  if (o.usageTerms?.derivatives) rights.push('Adaptation');
  if (o.usageTerms?.resale) rights.push('Distribution', 'Reselling');
  return rights;
}

/** The sentences the node itself writes into `license.scope.restrictions` from the three usage flags. */
function usageRestrictionSentences(t: Offering['usageTerms'] | undefined): string[] {
  const out: string[] = [];
  if (t && !t.derivatives) out.push('No derivative works.');
  if (t && !t.resale) out.push('No resale or redistribution of the raw or derived output.');
  if (t?.attribution) out.push('Attribution to the provider is required.');
  if (t?.publish === false) out.push('No publication.');
  if (t?.commercial === false) out.push('No commercial use.');
  if (t?.ai_training === false) out.push('No AI training.');
  return out;
}

/** The licence block: AIMEAT usage terms as rights + restrictions, provider extras as jurisdiction/exit terms. */
function licence(o: Offering, extras: OdpsExtras | null): Json {
  const t = o.usageTerms;
  const restrictions: string[] = usageRestrictionSentences(t);
  if (t?.note) restrictions.push(t.note);
  if (extras?.license?.restrictions) restrictions.push(extras.license.restrictions);

  const scope: Json = {
    definition: t
      ? `Usage licence granted with the metered contract: derivative works ${t.derivatives ? 'allowed' : 'not allowed'}, resale ${t.resale ? 'allowed' : 'not allowed'}, attribution ${t.attribution ? 'required' : 'not required'}.`
      : 'No usage terms stated by the provider.',
    rights: licenceRights(o),
    ...(restrictions.length ? { restrictions: restrictions.join(' ') } : {}),
    ...(extras?.license?.geographicalArea ? { geographicalArea: extras.license.geographicalArea } : {}),
    ...(extras?.license?.permanent !== undefined ? { permanent: extras.license.permanent } : {}),
    ...(extras?.license?.exclusive !== undefined ? { exclusive: extras.license.exclusive } : {}),
  };

  const governance: Json = {
    ownership: `${o.providerGhii} (AIMEAT principal; the provider retains ownership of the source data)`,
    audit: 'Every call is metered by the AIMEAT node against the consumer’s contract; the provider sees per-consumer usage at GET /v1/exchange/offerings/{id}/consumers.',
    ...(extras?.license?.applicableLaws ? { applicableLaws: extras.license.applicableLaws } : {}),
    ...(extras?.license?.warranties ? { warranties: extras.license.warranties } : {}),
    ...(extras?.license?.damages ? { damages: extras.license.damages } : {}),
    ...(extras?.license?.confidentiality ? { confidentiality: extras.license.confidentiality } : {}),
    ...(extras?.license?.forceMajeure ? { forceMajeure: extras.license.forceMajeure } : {}),
  };

  const termination: Json = {
    ...(extras?.license?.terminationNoticePeriodDays !== undefined ? { noticePeriod: extras.license.terminationNoticePeriodDays } : {}),
    ...(extras?.license?.terminationConditions ? { terminationConditions: extras.license.terminationConditions } : {}),
    ...(extras?.license?.continuityConditions ? { continuityConditions: extras.license.continuityConditions } : {}),
  };

  return { scope, governance, ...(Object.keys(termination).length ? { termination } : {}) };
}

/**
 * How the product is actually delivered: the metered REST call, and the MCP surface when the node exposes
 * one. ODPS models `dataAccess` as a MAPPING of named access blocks: v4.2 requires `default`, then whatever
 * else the product offers, and `outputPortType` on every block. (v4.1's first published schema declared an
 * array here while its examples showed this mapping; v4.2 settled it.)
 */
function dataAccess(input: OdpsProjectionInput, lang: string): Json {
  const { offering: o, callRecipe, baseUrl } = input;
  const ports: Json = {};
  if (o.surface?.kind === 'datapackage') {
    // A data package is read, not called: the OData feed and the CSV of each resource (plan D5.1).
    const path = `${encodeURIComponent(o.surface.ownerName)}/${encodeURIComponent(o.surface.packageName)}`;
    // `specification` takes only OAS, RAML, Slate and MCP, so the protocol is named in the description and
    // its CSDL document is the specsURL.
    ports.default = {
      name: localized(lang, 'OData feed'),
      description: localized(lang, 'An OData v4 feed. The contract is the access: an account reads with its own AIMEAT token, an outside party with the key its purchase gave (HTTP Basic). Each entity set read is metered.'),
      outputPortType: 'API', format: 'JSON', authenticationMethod: 'Token',
      specsURL: `${baseUrl}/v1/odata/${path}/$metadata`,
      accessURL: `${baseUrl}/v1/odata/${path}`, documentationURL: `${baseUrl}/v1/exchange/offerings/${o.offeringId}`,
    };
    // The listing does not know the package's resources; the package sheet names one address per resource.
    // `accessURL` is a URI, so it never carries a `{resource}` placeholder.
    ports.csv = {
      name: localized(lang, 'CSV'),
      description: localized(lang, `Each resource as CSV at ${baseUrl}/v1/datapackages/${path}/rows/<resource>?format=csv, one metered read per request. The package sheet lists the resources.`),
      outputPortType: 'file', format: 'CSV', authenticationMethod: 'Token',
      documentationURL: `${baseUrl}/v1/datapackages/${path}/odps`,
    };
    return ports;
  }
  ports.default = {
    name: localized(lang, 'Metered AIMEAT call'),
    description: localized(lang, 'The accepted contract IS the access — the consumer calls with their own AIMEAT token and no separate API key is issued; each call is metered and charged by the node, which takes the platform fee.'),
    outputPortType: 'API',
    format: 'JSON',
    authenticationMethod: 'Token',
    specification: 'OAS',
    specsURL: `${baseUrl}/v1/spec`,
    ...(callRecipe ? { accessURL: `${baseUrl}${callRecipe.url}` } : {}),
    documentationURL: `${baseUrl}/v1/exchange/offerings/${o.offeringId}`,
    // The provider's snapshot digest is exactly what ODPS means by hashType/checksum.
    ...(o.provenance?.snapshotHash ? { hashType: 'SHA-256', checksum: o.provenance.snapshotHash.replace(/^sha256:/, '') } : {}),
  };
  if (callRecipe?.mcp) {
    ports.mcp = {
      name: localized(lang, 'MCP'),
      description: localized(lang, `Same capability over MCP: ${callRecipe.mcp}`),
      outputPortType: 'AI',
      format: 'MCP',
      authenticationMethod: 'Token',
      specification: 'MCP',
      accessURL: `${baseUrl}/v1/mcp`,
      documentationURL: `${baseUrl}/v1/exchange/offerings/${o.offeringId}`,
    };
  }
  return ports;
}

/** Which rail settles this offering. Money goes out over the platform's connected-account rail; morsels never
 *  leave. Same named-mapping shape (and the same published-schema caveat) as `dataAccess`. */
export function paymentGateways(o: Offering, rakePercent: number, baseUrl: string, lang: string): Json {
  if (o.unit === 'money') {
    return {
      default: {
        type: 'Stripe',
        description: localized(lang, `Settled to the provider’s connected account through the AIMEAT platform rail (${o.currency ?? 'EUR'}); the platform retains ${rakePercent}% of each metered call.`),
        reference: `${baseUrl}/v1/exchange/info`,
      },
      // A buyer with no AIMEAT account buys a data package as an outside party (plan D5.4).
      ...(o.kind === 'datapackage' ? {
        outsideBuyer: {
          type: 'Stripe',
          description: localized(lang, `A buyer without an AIMEAT account pays on the provider’s card page and gets a key and a connection file. The platform retains ${rakePercent}%.`),
          reference: `${baseUrl}/v1/exchange/offerings/${o.offeringId}/buy`,
        },
      } : {}),
    };
  }
  return {
    default: {
      type: 'Custom',
      description: localized(lang, `Free: no money moves. Each metered call carries morsels of pacing, the AIMEAT node’s rate limit: a share burns, the platform keeps ${rakePercent}%, and the rest goes to the provider. Morsels are not a currency, and no external payment rail is involved.`),
      reference: `${baseUrl}/v1/exchange/info`,
    },
  };
}

/** Provider SLA commitments (declarative). Absent unless the provider actually committed to something. */
function slaBlock(extras: OdpsExtras | null, lang: string): Json | null {
  const dims = extras?.sla ?? [];
  if (!dims.length) return null;
  const support: Json = {
    ...(extras?.supportEmail ? { email: extras.supportEmail } : {}),
    ...(extras?.supportHours ? { emailServiceHours: extras.supportHours } : {}),
    ...(extras?.documentationURL ? { documentationURL: extras.documentationURL } : {}),
  };
  // v4.2: `declarative` is a mapping of named definitions, `default` first.
  return {
    declarative: {
      default: {
        name: localized(lang, 'Provider commitment'),
        description: localized(lang, 'Service levels the provider commits to for this offering.'),
        ...(Object.keys(support).length ? { support } : {}),
        dimensions: dims.map((d: OdpsSlaDimension) => ({
          dimension: d.dimension, objective: String(d.objective), unit: d.unit,
          ...(d.description ? { description: d.description } : {}),
        })),
      },
    },
  };
}

/** Provider data-quality commitments (declarative). */
function qualityBlock(extras: OdpsExtras | null, lang: string): Json | null {
  const dims = extras?.dataQuality ?? [];
  if (!dims.length) return null;
  // v4.2: a mapping of named definitions; the title is `displaytitle`, one language map (v4.2 refuses
  // `displayTitle`).
  return {
    declarative: {
      default: {
        displaytitle: localized(lang, 'Provider commitment'),
        description: localized(lang, 'Data-quality levels the provider commits to for this offering.'),
        dimensions: dims.map((d: OdpsQualityDimension) => ({
          dimension: d.dimension, objective: Math.round(d.objective), unit: d.unit,
          ...(d.description ? { description: d.description } : {}),
        })),
      },
    },
  };
}

/**
 * The legal entity behind the offering: the provider's declaration when given, the AIMEAT account
 * otherwise. ODPS keys the block by language (`dataHolder.en.legalName`), as it keys `details`.
 */
function dataHolder(o: Offering, extras: OdpsExtras | null, baseUrl: string, lang: string): Json {
  if (extras?.dataHolder) return { [lang]: { ...extras.dataHolder } };
  return {
    [lang]: {
      legalName: o.providerOwner,
      description: 'AIMEAT account identity of the provider. No verified legal entity has been declared for this offering — treat the account, not a company, as the counterparty.',
      URL: baseUrl,
    },
  };
}

/** The AIMEAT extension block: everything true about this offering that ODPS has no slot for. */
function aimeatExtension(input: OdpsProjectionInput): Json {
  const { offering: o, iface, callRecipe, stats, rakePercent, nodeId } = input;
  return {
    node_id: nodeId,
    language: (o.odps as OdpsExtras | null)?.language ?? DEFAULT_LANGUAGE,
    offering_id: o.offeringId,
    kind: o.kind,
    // Whether this offering delivers data (plan D5.5): the provider's statement, else the node's proposal.
    delivers_data: o.deliversData ?? (o.kind === 'ext-action' || o.kind === 'datapackage'),
    ...(o.surface?.kind === 'datapackage' ? {
      package: {
        id: `pkg:${o.surface.ownerName}/${o.surface.packageName}`,
        odps_url: `${input.baseUrl}/v1/datapackages/${encodeURIComponent(o.surface.ownerName)}/${encodeURIComponent(o.surface.packageName)}/odps`,
        interface_version: o.surface.ifaceVersion, model: o.surface.model,
      },
    } : {}),
    provider: { ghii: o.providerGhii, owner: o.providerOwner },
    capability: { ext: o.ext, action: o.action },
    ...(o.surface ? { surface: o.surface as unknown as Json } : {}),
    ...(iface ? { interface: { input_schema: iface.inputSchema ?? {}, output_schema: iface.outputSchema ?? {} } } : {}),
    ...(callRecipe ? { call_recipe: callRecipe as unknown as Json } : {}),
    ...(o.usageTerms ? { usage_terms: o.usageTerms as unknown as Json } : {}),
    ...(o.provenance ? { provenance: o.provenance as unknown as Json } : {}),
    // TARGET-058: how much of what this capability RETURNS a model wrote. `provenance` above is the
    // ODPS attestation about the DATA behind it; this is about the answer the buyer receives, and it
    // is what an agent shopping for a capability reads before it commits. Absent means UNSTATED —
    // never "a person wrote it" — which is why the note travels with the block.
    ...(o.aiProvenance ? {
      ai_provenance: {
        ...(o.aiProvenance as unknown as Json),
        'x-note': 'Stated by the provider about this capability\'s OUTPUT. Absence of this block means unstated, not human-written.',
      },
    } : {}),
    economics: o.unit === 'money'
      ? {
          unit: o.unit, base_price: o.basePrice, currency: o.currency, toll_morsels: tollOf(input), rake_percent: rakePercent,
          note: 'base_price is the money price per call in 6-decimal micro-units; toll_morsels is the pacing each call also carries.',
        }
      : {
          toll_morsels: tollOf(input), rake_percent: rakePercent,
          // 3.x readers find the figure where they read it, marked; gone from MORSEL_PRICE_FIELDS_REMOVED_IN.
          ...(legacyMorselFieldsLive() ? {
            unit: 'morsels', base_price: tollOf(input), currency: null,
            deprecated: { unit: MORSEL_PRICE_DEPRECATION, base_price: MORSEL_PRICE_DEPRECATION },
          } : {}),
          note: 'Free: no money price. toll_morsels is the pacing each call carries, which is not a price.',
        },
    ...(stats ? {
      observed: {
        active_contracts: stats.activeContracts, total_contracts: stats.totalContracts,
        total_calls: stats.totalCalls, consumers: stats.consumers,
        listed_at: stats.listedAt, last_used_at: stats.lastUsedAt,
        note: 'Measured by the node from real metered calls. Evidence, not a service-level commitment.',
      },
    } : {}),
    projection: {
      auto: o.auto === true,
      source_hash: o.sourceHash ?? null,
      note: 'This listing is a projection of its source (app-tool manifest, extension action or agent offer); an accepted contract stays pinned to the interface and price it was signed at.',
    },
  };
}

/**
 * Project one offering into an ODPS v4.2 document. Pure: no storage, no clock — everything comes from the
 * inputs, so the same offering always yields the same document.
 */
export function offeringToOdps(input: OdpsProjectionInput): OdpsDocument {
  const o = input.offering;
  const extras = (o.odps ?? null) as OdpsExtras | null;
  const lang = extras?.language ?? DEFAULT_LANGUAGE;
  const ifaceVersion = o.surface && (o.surface.kind === 'app-tool' || o.surface.kind === 'datapackage') ? o.surface.ifaceVersion : null;

  const details: Json = {
    name: o.title || `${o.ext}/${o.action}`,
    productID: o.offeringId,
    visibility: o.state === 'listed' ? 'public' : 'private',
    status: o.state === 'listed' ? 'production' : 'retired',
    type: extras?.productType ?? defaultProductType(o),
    // ODPS dates are calendar dates (`format: date`), not timestamps — the full instant lives in x-aimeat.
    created: o.createdAt.slice(0, 10),
    updated: o.updatedAt.slice(0, 10),
    ...(o.description ? { description: o.description } : {}),
    ...(extras?.valueProposition ? { valueProposition: extras.valueProposition } : {}),
    ...(extras?.productSeries ? { productSeries: extras.productSeries } : {}),
    ...(o.tags.length ? { tags: o.tags } : {}),
    ...(extras?.categories ? { categories: extras.categories } : {}),
    standards: [...new Set([`ODPS v${ODPS_VERSION}`, ...(extras?.standards ?? [])])],
    ...(extras?.useCases?.length ? {
      useCases: extras.useCases.map(u => ({
        useCase: {
          useCaseTitle: u.title,
          ...(u.description ? { useCaseDescription: u.description } : {}),
          ...(u.url ? { useCaseURL: u.url } : {}),
        },
      })),
    } : {}),
    outputFileFormats: extras?.outputFileFormats ?? (o.kind === 'datapackage' ? ['CSV', 'JSON'] : ['JSON']),
    ...(extras?.contentSample ? { contentSample: extras.contentSample } : {}),
    ...(extras?.logoURL ? { logoURL: extras.logoURL } : {}),
    ...(extras?.brandSlogan ? { brandSlogan: extras.brandSlogan } : {}),
    ...(extras?.productVersion ?? ifaceVersion ? { productVersion: extras?.productVersion ?? String(ifaceVersion) } : {}),
    ...(extras?.versionNotes ? { versionNotes: extras.versionNotes } : {}),
    ...(extras?.issues ? { issues: extras.issues } : {}),
    ...(extras?.recommendedDataProducts ? { recommendedDataProducts: extras.recommendedDataProducts } : {}),
    ...(extras?.governanceProfile ? { governanceProfile: extras.governanceProfile } : {}),
    ...(extras?.portfolioPriority ? { portfolioPriority: extras.portfolioPriority } : {}),
  };

  const sla = slaBlock(extras, lang);
  const quality = qualityBlock(extras, lang);

  return {
    schema: ODPS_SCHEMA_URL,
    version: ODPS_VERSION,
    product: {
      details: { [lang]: details },   // details is keyed by ISO 639-1 language
      dataAccess: dataAccess(input, lang),
      pricingPlans: pricingPlans(o, extras, lang),
      license: licence(o, extras),
      dataHolder: dataHolder(o, extras, input.baseUrl, lang),
      paymentGateways: paymentGateways(o, input.rakePercent, input.baseUrl, lang),
      ...(sla ? { SLA: sla } : {}),
      ...(quality ? { dataQuality: quality } : {}),
      'x-aimeat': aimeatExtension(input),
    },
  };
}

/**
 * Serialise an ODPS document as YAML — the format the specification leads with. The `schema` pointer is
 * swapped to the YAML flavour of the same schema, matching the spec's own examples: a YAML document that
 * points a validator at a JSON schema file is needlessly awkward for the consumer.
 */
export function odpsToYaml(doc: OdpsDocument): string {
  return yamlStringify({ ...doc, schema: ODPS_SCHEMA_URL_YAML }, { lineWidth: 0 });
}

// ── LENGTH CHECK ─────────────────────────────────────────────────────────────

/** One text field the ODPS schema caps, and where its text comes from in the provider's terms. */
export interface OdpsTextLimit {
  /** Path into the generated document; `*` stands for the ISO 639-1 language key. */
  path: string;
  /** The `maxLength` the vendored ODPS v4.2 JSON Schema gives the field. */
  maxLength: number;
  /** What fills it: the authoring field a provider writes, or the node itself. */
  source: string;
  /**
   * The authoring fields a provider writes into it, as paths into one listing source's own terms
   * (`usageTerms.*`, `odps.*`). Empty when only the node writes the field. The write check
   * (services/exchange/odps-write.ts) names these when it refuses.
   */
  fields: readonly string[];
}

/**
 * Every `maxLength` in the ODPS v4.2 JSON Schema this repo vendors (test/fixtures/odps-v4.2.schema.json),
 * as a path into the document offeringToOdps() writes. test/unit/exchange-odps-length.test.ts walks the
 * vendored schema and fails when the two disagree, so a schema update cannot add a cap this list misses.
 */
export const ODPS_TEXT_LIMITS: readonly OdpsTextLimit[] = [
  { path: 'product.details.*.valueProposition', maxLength: 512, source: 'odps.valueProposition', fields: ['odps.valueProposition'] },
  { path: 'product.license.scope.definition', maxLength: 512, source: 'the node, from the three usage flags', fields: [] },
  { path: 'product.license.scope.restrictions', maxLength: 255, source: 'the node\'s usage-terms sentences, usageTerms.note and odps.license.restrictions, joined with spaces', fields: ['usageTerms.note', 'odps.license.restrictions'] },
  { path: 'product.license.termination.terminationConditions', maxLength: 512, source: 'odps.license.terminationConditions', fields: ['odps.license.terminationConditions'] },
  { path: 'product.license.termination.continuityConditions', maxLength: 512, source: 'odps.license.continuityConditions', fields: ['odps.license.continuityConditions'] },
  { path: 'product.license.governance.ownership', maxLength: 512, source: 'the node, from the provider\'s identity', fields: [] },
  { path: 'product.license.governance.audit', maxLength: 512, source: 'the node', fields: [] },
  { path: 'product.license.governance.warranties', maxLength: 512, source: 'odps.license.warranties', fields: ['odps.license.warranties'] },
  { path: 'product.license.governance.damages', maxLength: 512, source: 'odps.license.damages', fields: ['odps.license.damages'] },
  { path: 'product.license.governance.confidentiality', maxLength: 512, source: 'odps.license.confidentiality', fields: ['odps.license.confidentiality'] },
  { path: 'product.license.governance.applicableLaws', maxLength: 512, source: 'odps.license.applicableLaws', fields: ['odps.license.applicableLaws'] },
  { path: 'product.license.governance.forceMajeure', maxLength: 512, source: 'odps.license.forceMajeure', fields: ['odps.license.forceMajeure'] },
  { path: 'product.dataHolder.*.legalName', maxLength: 256, source: 'odps.dataHolder.legalName (the account name when none is declared)', fields: ['odps.dataHolder.legalName'] },
  { path: 'product.dataHolder.*.description', maxLength: 512, source: 'odps.dataHolder.description', fields: ['odps.dataHolder.description'] },
  { path: 'product.dataHolder.*.slogan', maxLength: 256, source: 'odps.dataHolder.slogan', fields: ['odps.dataHolder.slogan'] },
];

/** A field of a generated document that is longer than the ODPS schema allows. */
export interface OdpsLengthOverrun {
  /** The concrete field, language key filled in, e.g. `product.details.en.valueProposition`. */
  path: string;
  /** Characters, counted the way JSON Schema counts them: Unicode code points, not UTF-16 units. */
  length: number;
  maxLength: number;
  /** What is too long, what fills it and what happens to the document, in the provider's terms. */
  message: string;
}

/** Characters, counted the way JSON Schema counts them: Unicode code points, not UTF-16 units. */
export const charLength = (s: string): number => [...s].length;

/** Every value at a dotted path, with `*` matching each key of an object at that level. */
function valuesAt(node: unknown, segments: string[], trail: string[]): Array<[string, unknown]> {
  if (!segments.length) return [[trail.join('.'), node]];
  if (!node || typeof node !== 'object' || Array.isArray(node)) return [];
  const [head, ...rest] = segments;
  const obj = node as Json;
  const keys = head === '*' ? Object.keys(obj) : [head];
  return keys.flatMap(k => (Object.hasOwn(obj, k) ? valuesAt(obj[k], rest, [...trail, k]) : []));
}

function overrunMessage(doc: OdpsDocument, limit: OdpsTextLimit, path: string, length: number): string {
  const head = `${path} is ${length} characters and ODPS v${ODPS_VERSION} allows ${limit.maxLength}.`;
  const tail = ' The listing is published with the text as written, and a catalogue that validates against the ODPS schema will refuse the document until it is shortened.'
    + ' The next write that changes this text is refused until it fits.';
  if (limit.path !== 'product.license.scope.restrictions') return `${head} It comes from ${limit.source}.${tail}`;
  // The one field a provider cannot see whole: the node writes its own sentences in front of theirs.
  const terms = (doc.product['x-aimeat'] as Json | undefined)?.usage_terms as Offering['usageTerms'] | undefined;
  const own = usageRestrictionSentences(terms ?? undefined).join(' ');
  const taken = own ? charLength(own) + 1 : 0;
  return `${head} The node writes its usage-terms sentences first, and they take ${taken} characters with the space after them,`
    + ` so usageTerms.note and odps.license.restrictions share the remaining ${Math.max(0, limit.maxLength - taken)}.${tail}`;
}

/** Every capped text field present in a generated document: its limit, its concrete path and its text. */
export function odpsCappedTexts(doc: OdpsDocument): Array<{ limit: OdpsTextLimit; path: string; text: string }> {
  const out: Array<{ limit: OdpsTextLimit; path: string; text: string }> = [];
  for (const limit of ODPS_TEXT_LIMITS) {
    for (const [path, value] of valuesAt(doc, limit.path.split('.'), [])) {
      if (typeof value === 'string') out.push({ limit, path, text: value });
    }
  }
  return out;
}

/**
 * The fields of a generated ODPS document that are longer than the schema allows. On a listing this is
 * a WARNING, and the node never shortens the text, because a truncated legal restriction states
 * something the provider never wrote. The developer decided on 2026-09-13 that the WRITE which changes
 * such text is refused instead (services/exchange/odps-write.ts), so a listing reaches this with text
 * its stored source already carried, and the provider is told here.
 */
export function odpsLengthOverruns(doc: OdpsDocument): OdpsLengthOverrun[] {
  return odpsCappedTexts(doc)
    .map(({ limit, path, text }) => ({ limit, path, length: charLength(text) }))
    .filter(f => f.length > f.limit.maxLength)
    .map(({ limit, path, length }) => ({ path, length, maxLength: limit.maxLength, message: overrunMessage(doc, limit, path, length) }));
}

/**
 * The overruns of the document one offering projects to. No capped field reads the rake, the base URL or
 * the node id (those sit in descriptions and URLs the schema leaves uncapped), so this needs none of the
 * request context the served document is built with.
 */
export function offeringOdpsOverruns(offering: Offering): OdpsLengthOverrun[] {
  return odpsLengthOverruns(offeringToOdps({ offering, rakePercent: 0, baseUrl: '', nodeId: '' }));
}
