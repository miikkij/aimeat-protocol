/**
 * @file src/services/exchange/internal/market-records.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The one reader of each stored EXCHANGE record: a listing, a need, a bid and a price plan.
 *
 *   WHY. The records of the market are memory records, and the holder of an account may write one of
 *   their own through the memory routes (utils/reserved-keys.ts MARKET_KEY_PREFIXES). Every browse reads
 *   the records of every account, so a field of another type in one of them stopped the list for
 *   everybody. Each reader takes a field only in its own type and size:
 *     - what a record is found, sold or priced by (its ids, its coordinate, its surface, its price, its
 *       state) has to be there and right, else the value is no such record (null);
 *     - what only describes it reads as absent when it is of another type, and a text that is only shown
 *       is cut at its limit;
 *     - a field this version does not know is kept as it was stored.
 *   The stored value itself is not changed. A field that is newer than old records (`kind`, `surface`,
 *   `plans`, `usageTerms`, `tags`, `spec`, `price`, `matchedBid`) may be absent.
 * @structure readPlan(raw) · readOffering(raw, storedAt) · readNeed(raw, storedAt) · readBid(raw, storedAt)
 * @usage const o = readOffering(rec.value, rec.createdAt); if (!o) continue;   // ../market.ts
 * @version-history
 *   2027-01-02 — A pacing amount is stored in a field of its own, never in the price (Core PACE-05;
 *     services/metered/per-call-amount.ts); a listing in the older form is read as before.
 *   v1.0.1 — 2026-12-31 — A listing by hand that states no price, no owner name or no interface version is read, as
 *     before v1.0.0; a value of the wrong type still hides it.
 *   v1.0.0 — 2026-12-30 — Initial (security review portion 98, V2-1, V2-2, V2-6, V2-9).
 */
import { MONEY_CURRENCIES } from '../../../commerce/money.js';
import { INPUT_LIMITS, isStorableText } from '../../../models/input-limits.js';
import { OdpsExtrasSchema, ProvenanceSchema } from '../../../models/odps-schemas.js';
import { localAccountName } from '../../../utils/gaii.js';
import {
  cutText, dateValue, flagValue, listValue, numberValue, objectValue, oneOfValue, textList, textValue as textOf, wholeValue,
} from '../../../utils/stored-value.js';
import type { SellableSurface } from '../../metered/entitlements.js';
import { offeringFields } from '../../metered/per-call-amount.js';
import type { Bid, Need, NeedSpec, Offering, UsageTerms } from '../market.js';
import { MARKET_LIMITS, MARKET_PRICE_MAX, PLAN_SECONDS_MAX } from '../market-limits.js';
import type { OfferingPlan } from './action-pricing.js';

type Fields = Record<string, unknown>;

const KINDS = ['ext-action', 'app-tool', 'agent-work', 'datapackage', 'ai-function'] as const;
/** The tags read of one listing: a data package's keywords, whose publish limit counts characters, and not entries. */
const TAGS_READ = 1_000;

/** An id, a key or a name. Each may end up in an address, and `encodeURIComponent` throws on half of a surrogate pair. */
function textValue(raw: unknown, max: number): string | undefined {
  const text = textOf(raw, max);
  return text !== undefined && isStorableText(text) ? text : undefined;
}

/** A field that may be absent: undefined when it is, null when it is there and wrong. */
const optional = <T>(raw: unknown, read: (v: unknown) => T | undefined): T | null | undefined =>
  (raw === undefined || raw === null ? undefined : read(raw) ?? null);

/** A stored time, else the time the row itself was stored. */
function timeOf(raw: unknown, storedAt: string | Date | undefined): string {
  const own = dateValue(raw);
  if (own) return own;
  return storedAt instanceof Date ? storedAt.toISOString() : dateValue(storedAt) ?? new Date(0).toISOString();
}

/** One price plan with whole, positive numbers in their limits, or null. An id of an extension's plan has no limit of its own at the install. */
export function readPlan(raw: unknown): OfferingPlan | null {
  const v = objectValue(raw);
  const id = textValue(v?.id, INPUT_LIMITS.id);
  if (!v || !id) return null;
  const seconds = (x: unknown): number | undefined => wholeValue(x, 1, PLAN_SECONDS_MAX);
  if (v.model === 'per_call') return { ...v, id, model: 'per_call' };
  if (v.model === 'bundle') {
    const blockSize = wholeValue(v.blockSize, 1), blockPrice = wholeValue(v.blockPrice, 1, MARKET_PRICE_MAX);
    return blockSize && blockPrice ? { ...v, id, model: 'bundle', blockSize, blockPrice } : null;
  }
  if (v.model !== 'subscription') return null;
  const periodSeconds = seconds(v.periodSeconds), windowSeconds = seconds(v.windowSeconds);
  const periodPrice = wholeValue(v.periodPrice, 1, MARKET_PRICE_MAX), callsPerWindow = wholeValue(v.callsPerWindow, 1);
  if (!periodSeconds || !windowSeconds || !periodPrice || !callsPerWindow) return null;
  return { ...v, id, model: 'subscription', periodSeconds, periodPrice, callsPerWindow, windowSeconds };
}

/**
 * What a listing sells, with every name a text and the version a number; undefined when it is no surface of a kind this node sells.
 * An early listing by hand may leave out the owner's name, which is then the seller's, and the version, which then stays out.
 */
function surfaceOf(raw: unknown, seller: string): SellableSurface | undefined {
  const v = objectValue(raw);
  if (!v) return undefined;
  const name = (x: unknown): string | undefined => textValue(x, INPUT_LIMITS.key);
  const ownerName = v.ownerName === undefined ? seller : textValue(v.ownerName, INPUT_LIMITS.id);
  const versionFits = v.ifaceVersion === undefined || wholeValue(v.ifaceVersion) !== undefined;
  if (!ownerName) return undefined;
  if (v.kind === 'app-tool') {
    const appId = name(v.appId), tool = name(v.tool);
    return appId && tool && versionFits ? { ...v, kind: 'app-tool', ownerName, appId, tool } as SellableSurface : undefined;
  }
  if (v.kind === 'agent-work') {
    const agentName = name(v.agentName), taskType = name(v.taskType);
    return agentName && taskType ? { ...v, kind: 'agent-work', ownerName, agentName, taskType, appId: name(v.appId) } : undefined;
  }
  if (v.kind === 'datapackage') {
    const packageName = name(v.packageName), model = oneOfValue(v.model, ['per_month', 'per_read'] as const);
    return packageName && model && versionFits ? { ...v, kind: 'datapackage', ownerName, packageName, model } as SellableSurface : undefined;
  }
  if (v.kind === 'ai-function') {
    const fn = name(v.name), version = name(v.version);
    return fn && version ? { ...v, kind: 'ai-function', ownerName, name: fn, version } : undefined;
  }
  return undefined;
}

/** The licence as its writer stated it. A flag of another type is left out, and a flag left out is no permission. */
function usageTermsOf(raw: unknown): UsageTerms | null {
  const v = objectValue(raw);
  if (!v) return null;
  const out: Fields = { ...v };
  for (const flag of ['derivatives', 'resale', 'attribution', 'publish', 'commercial', 'ai_training']) {
    if (flag in out && flagValue(out[flag]) === undefined) delete out[flag];
  }
  if ('note' in out) {
    const note = cutText(out.note, MARKET_LIMITS.description);
    if (note === undefined) delete out.note; else out.note = note;
  }
  return out as unknown as UsageTerms;
}

/**
 * A described block (the ODPS fields, the provenance) with each known field in its own type: one that does
 * not fit is left out alone, and a field the schema does not name is kept.
 */
function blockOf(raw: unknown, shape: Record<string, { safeParse(v: unknown): { success: boolean } }>): Fields | null {
  const v = objectValue(raw);
  if (!v) return null;
  return Object.fromEntries(Object.entries(v).filter(([field, value]) => !Object.hasOwn(shape, field) || shape[field]!.safeParse(value).success));
}

/** The money or the pacing side of a listing, or null when its amount or its currency is none this node sells in. */
function priceOf(v: Fields): Pick<Offering, 'unit' | 'basePrice' | 'currency'> | null {
  // A listing that states no price is read: an extension action's price comes from the extension at the sale,
  // and any other kind makes no contract at 0 (action-pricing.ts, NOT_PRICED).
  if (v.unit === undefined && v.basePrice === undefined) return { unit: 'morsels', basePrice: 0, currency: null };
  const unit = oneOfValue(v.unit, ['morsels', 'money'] as const);
  const basePrice = wholeValue(v.basePrice, 0, MARKET_PRICE_MAX);
  if (!unit || basePrice === undefined) return null;
  // An absent currency of a money price reads as EUR where the price is read (market.ts offeringToCommercial).
  // Listings by hand from before 2026-12-22 may have it in small letters.
  const currency = optional(v.currency, c => oneOfValue(typeof c === 'string' && c.length <= 8 ? c.toUpperCase() : c, MONEY_CURRENCIES));
  return currency === null && unit === 'money' ? null : { unit, basePrice, currency: currency ?? null };
}

/** A data package sold by the month names the month's price as its base too, so without its plan every read would cost a month. */
const monthWithoutPlan = (surface: SellableSurface | undefined, unit: string, plans: readonly OfferingPlan[]): boolean =>
  surface?.kind === 'datapackage' && surface.model === 'per_month' && unit === 'money' && !plans.some(p => p.id === 'per_month');

/** A stored listing, or null when the value does not say what is sold, by whom and at what price. */
export function readOffering(raw: unknown, storedAt?: string | Date): Offering | null {
  const stored = objectValue(raw);
  if (!stored) return null;
  const v = offeringFields(stored);
  const offeringId = textValue(v.offeringId, INPUT_LIMITS.id);
  const providerGhii = textValue(v.providerGhii, INPUT_LIMITS.key);
  const providerOwner = optional(v.providerOwner, x => textValue(x, INPUT_LIMITS.key));
  const ext = textValue(v.ext, INPUT_LIMITS.key), action = textValue(v.action, INPUT_LIMITS.key);
  const kind = optional(v.kind, x => oneOfValue(x, KINDS));
  const surface = optional(v.surface, x => surfaceOf(x, providerOwner ?? (providerGhii ? localAccountName(providerGhii) : '')));
  const price = priceOf(v);
  if (!offeringId || !providerGhii || providerOwner === null || !ext || !action || kind === null || surface === null || !price) return null;
  const plans = listValue(v.plans, MARKET_LIMITS.plans, p => readPlan(p) ?? undefined) ?? [];
  if (monthWithoutPlan(surface, price.unit, plans)) return null;
  const task = objectValue(v.taskSpec), input = objectValue(task?.inputSchema), output = objectValue(task?.outputSchema);
  const out = {
    ...v, ...price,
    offeringId, providerGhii, providerOwner: providerOwner ?? localAccountName(providerGhii), ext, action,
    surface: surface ?? null, plans,
    title: cutText(v.title, INPUT_LIMITS.line) ?? '',
    description: cutText(v.description, MARKET_LIMITS.description) ?? '',
    deliversData: flagValue(v.deliversData),
    buyersWithoutAccount: flagValue(v.buyersWithoutAccount),
    perBuyerDailyLimit: wholeValue(v.perBuyerDailyLimit, 1) ?? null,
    taskSpec: input && output ? { ...task, inputSchema: input, outputSchema: output } : null,
    capabilityBinding: textValue(v.capabilityBinding, INPUT_LIMITS.key) ?? null,
    provenance: blockOf(v.provenance, ProvenanceSchema.shape),
    aiProvenance: objectValue(v.aiProvenance) ?? null,
    odps: blockOf(v.odps, OdpsExtrasSchema.shape),
    usageTerms: usageTermsOf(v.usageTerms),
    tollMorsels: wholeValue(v.tollMorsels) ?? null,
    tags: textList(v.tags, TAGS_READ, INPUT_LIMITS.line) ?? [],
    state: v.state === 'listed' ? 'listed' : 'delisted',
    auto: flagValue(v.auto), sourceHash: textValue(v.sourceHash, INPUT_LIMITS.id) ?? null,
    createdAt: timeOf(v.createdAt, storedAt), updatedAt: timeOf(v.updatedAt, storedAt),
  } as Fields;
  // A listing from before the kinds has none, and it stays without one (./offering-source.ts reads it as an extension action).
  if (kind) out.kind = kind; else delete out.kind;
  // What the record does not carry is not added to it, so an answer shows the fields it always showed.
  for (const f of ['deliversData', 'buyersWithoutAccount', 'perBuyerDailyLimit', 'taskSpec', 'capabilityBinding', 'aiProvenance', 'odps', 'tollMorsels', 'auto', 'sourceHash']) {
    if (!(f in v) || out[f] === undefined) delete out[f];
  }
  return out as unknown as Offering;
}

/**
 * The interface a need asks for, from a request or a record: the shape the app sends and expects, plus light
 * hints, each in its own type; null when it states none. The REST route and the MCP tool share it, because it
 * decides what a bid has to satisfy.
 */
export function readNeedSpec(raw: unknown): NeedSpec | null {
  const o = objectValue(raw);
  if (!o) return null;
  const text = (v: unknown): string | undefined => (typeof v === 'string' ? v : undefined);
  const requiredFields = listValue(o.requiredFields, Infinity, text) ?? [];
  const spec: NeedSpec = { requiredFields };
  for (const f of ['format', 'sample', 'notes'] as const) { const t = text(o[f]); if (t !== undefined) spec[f] = t; }
  for (const f of ['inputSchema', 'outputSchema'] as const) { const s = objectValue(o[f]); if (s) spec[f] = s; }
  return (requiredFields.length || spec.format || spec.sample || spec.notes || spec.inputSchema || spec.outputSchema) ? spec : null;
}

/** The interface of a stored need: a request over these limits is refused (../need-bid.ts), and a record may be older than they are. */
function storedSpec(raw: unknown): NeedSpec | null {
  const spec = readNeedSpec(raw);
  if (!spec) return null;
  spec.requiredFields = spec.requiredFields.slice(0, MARKET_LIMITS.requiredFields).map(f => cutText(f, MARKET_LIMITS.name) ?? '');
  for (const f of ['format', 'sample', 'notes'] as const) { const t = cutText(spec[f], MARKET_LIMITS.hint); if (t !== undefined) spec[f] = t; }
  return spec;
}

/** A stored need, or null when the value does not say which need it is and whose. */
export function readNeed(raw: unknown, storedAt?: string | Date): Need | null {
  const v = objectValue(raw);
  const needId = textValue(v?.needId, INPUT_LIMITS.id);
  const requesterGaii = textValue(v?.requesterGaii, INPUT_LIMITS.key);
  const requesterOwner = optional(v?.requesterOwner, x => textValue(x, INPUT_LIMITS.key));
  const state = oneOfValue(v?.state, ['open', 'matched', 'closed'] as const);
  if (!v || !needId || !requesterGaii || requesterOwner === null || !state) return null;
  const name = (x: unknown): string | null => textValue(x, INPUT_LIMITS.key) ?? null;
  const out: Need = {
    ...v, needId, requesterGaii, requesterOwner: requesterOwner ?? localAccountName(requesterGaii), state,
    appId: name(v.appId), ext: name(v.ext), action: name(v.action),
    description: cutText(v.description, MARKET_LIMITS.description) ?? '',
    spec: storedSpec(v.spec),
    usageIntent: cutText(v.usageIntent, MARKET_LIMITS.description) ?? null,
    budgetUnit: oneOfValue(v.budgetUnit, ['morsels', 'money'] as const) ?? null,
    budgetCap: wholeValue(v.budgetCap) ?? null,
    autonomy: oneOfValue(v.autonomy, ['supervised', 'auto'] as const) ?? 'supervised',
    createdAt: timeOf(v.createdAt, storedAt), updatedAt: timeOf(v.updatedAt, storedAt),
  };
  const matchedBid = textValue(v.matchedBid, INPUT_LIMITS.id);
  if (matchedBid) out.matchedBid = matchedBid; else delete out.matchedBid;
  return out;
}

/** The price a bid was placed at; undefined on a bid from before it was kept, false when it is there and no price. */
function bidPriceOf(raw: unknown): Bid['price'] | false {
  if (raw === undefined || raw === null) return raw;
  const v = objectValue(raw);
  const amount = numberValue(v?.amount, 0, MARKET_PRICE_MAX), currency = textValue(v?.currency, INPUT_LIMITS.id), plan = objectValue(v?.plan);
  return amount !== undefined && currency && plan ? { ...v, amount, currency, plan } : false;
}

/** A stored bid, or null when the value does not say which bid it is, whose, on what and at which price. */
export function readBid(raw: unknown, storedAt?: string | Date): Bid | null {
  const v = objectValue(raw);
  const bidId = textValue(v?.bidId, INPUT_LIMITS.id), needId = textValue(v?.needId, INPUT_LIMITS.id);
  const bidderGhii = textValue(v?.bidderGhii, INPUT_LIMITS.key);
  const bidderOwner = optional(v?.bidderOwner, x => textValue(x, INPUT_LIMITS.key));
  const ext = textValue(v?.ext, INPUT_LIMITS.key), action = textValue(v?.action, INPUT_LIMITS.key);
  const planId = optional(v?.planId, x => textValue(x, INPUT_LIMITS.id));
  const state = oneOfValue(v?.state, ['open', 'accepted', 'withdrawn'] as const);
  const price = bidPriceOf(v?.price);
  if (!v || !bidId || !needId || !bidderGhii || bidderOwner === null || !ext || !action || planId === null || !state || price === false) return null;
  const out: Bid = {
    ...v, bidId, needId, bidderGhii, bidderOwner: bidderOwner ?? localAccountName(bidderGhii), ext, action, state,
    planId: planId ?? null, offeringId: textValue(v.offeringId, INPUT_LIMITS.id) ?? null,
    note: cutText(v.note, MARKET_LIMITS.description) ?? '',
    createdAt: timeOf(v.createdAt, storedAt), price,
  };
  if (price === undefined) delete out.price;
  return out;
}
