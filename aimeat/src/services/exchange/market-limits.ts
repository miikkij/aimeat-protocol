/**
 * @file src/services/exchange/market-limits.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description How large a listing, a need and a bid may be, how many an account keeps on the market, and how
 *   the public lists are paged. A record of the market is public and every browse reads it, and it was stored
 *   as it was sent: a few hundred records of some megabytes stopped the market for everyone (security
 *   review portion 36, F-53a5663534).
 *
 *   The limits are far above what a seller or a requester writes. A text has the length the source it
 *   describes may have (a tool manifest allows a description of 10 000 characters), and a schema of 64 kB
 *   describes an interface of some hundred fields. A text over its limit is refused with the
 *   name of the field and is never cut: a cut description or schema says something its writer did not.
 * @structure MARKET_LIMITS · overLimit(fields) · listingPlans(v) · listingMoney(v) · pageOf(rows, page) · readPage(query)
 * @usage
 *   const over = overLimit([{ name: 'title', value: b.title, max: MARKET_LIMITS.title }]);
 *   if (over) → 400 TOO_LARGE with `over`
 * @version-history
 *   v1.0.2 — 2026-12-30 — PLAN_SECONDS_MAX is exported for the reader of a stored plan (./internal/market-records.ts).
 *   v1.0.1 — 2026-12-23 — The currency of a hand-written price has a length limit of its own.
 *   v1.0.0 — 2026-12-22 — Initial (F-53a5663534, F-48e59af98a).
 */
import { z } from 'zod';
import { AppToolPlanSchema } from '../../models/app-tool-schemas.js';
import { INPUT_LIMITS } from '../../models/input-limits.js';
import { MONEY_CURRENCIES } from '../../commerce/money.js';
import type { OfferingPlan } from './internal/action-pricing.js';

export const MARKET_LIMITS = {
  /** Characters of one text. */
  title: 200, description: 10_000, note: 2_000, tag: 80, name: 300, hint: 10_000,
  /** Entries of one list. */
  tags: 40, requiredFields: 200, plans: 40,
  /** Bytes of one input or output schema as JSON. */
  schemaBytes: 65_536,
  /** Listings by hand one account keeps on the market. A listing its source projects is not counted: the source has its own limit. */
  listingsPerAccount: 200,
  /** Open needs of one account, and open bids one account has on one need. */
  openNeedsPerAccount: 100, openBidsPerNeed: 10,
  /** Rows of a public list in one answer. */
  page: 200,
} as const;

/** The largest price of one charge in micro-units: a million in the currency, as for a data package. */
export const MARKET_PRICE_MAX = 1_000_000_000_000;
/** The longest paid period and rate window a listing may state: ten years. */
const TEN_YEARS_SECONDS = 315_360_000;
/** The same limit where a stored plan is read: a period past it has no date it ends on. */
export const PLAN_SECONDS_MAX = TEN_YEARS_SECONDS;

type Field =
  | { name: string; value: unknown; max: number }
  | { name: string; value: unknown; maxBytes: number }
  | { name: string; value: unknown; maxEntries: number; maxEach: number };

/** The sentence for the first field over its limit, or null. A field that is absent or of another type is not measured here. */
export function overLimit(fields: readonly Field[]): string | null {
  for (const f of fields) {
    if ('max' in f) {
      if (typeof f.value === 'string' && f.value.length > f.max) return `${f.name} has ${f.value.length} characters, and the limit is ${f.max}. Shorten it and send it again.`;
    } else if ('maxBytes' in f) {
      const bytes = f.value && typeof f.value === 'object' ? Buffer.byteLength(JSON.stringify(f.value)) : 0;
      if (bytes > f.maxBytes) return `${f.name} takes ${bytes} bytes as JSON, and the limit is ${f.maxBytes}. Describe the interface with fewer or shorter fields.`;
    } else if (Array.isArray(f.value)) {
      if (f.value.length > f.maxEntries) return `${f.name} has ${f.value.length} entries, and the limit is ${f.maxEntries}.`;
      const long = f.value.find((x): x is string => typeof x === 'string' && x.length > f.maxEach);
      if (long !== undefined) return `An entry of ${f.name} has ${long.length} characters, and the limit is ${f.maxEach}.`;
    }
  }
  return null;
}

const firstIssue = (e: z.ZodError): string => {
  const i = e.issues[0]!;
  return `${i.path.join('.') || 'the value'}: ${i.message}`;
};

/**
 * The plans of a listing written by hand, on the rule a tool manifest's plans answer to. They were stored as
 * sent, so a contract could carry a block that charged nothing, or a period whose end is no date, and the
 * delivery failed after the work was claimed (F-48e59af98a).
 */
export function listingPlans(v: unknown): { ok: true; plans: OfferingPlan[] | undefined } | { ok: false; message: string } {
  if (v === undefined || v === null) return { ok: true, plans: undefined };
  const parsed = z.array(AppToolPlanSchema).max(MARKET_LIMITS.plans).safeParse(v);
  if (!parsed.success) return { ok: false, message: `plans is not valid: ${firstIssue(parsed.error)}` };
  for (const p of parsed.data) {
    if (p.model === 'bundle' && p.blockPrice > MARKET_PRICE_MAX) return { ok: false, message: `The block price of plan "${p.id}" is above ${MARKET_PRICE_MAX} micro-units.` };
    if (p.model !== 'subscription') continue;
    if (p.periodPrice > MARKET_PRICE_MAX) return { ok: false, message: `The period price of plan "${p.id}" is above ${MARKET_PRICE_MAX} micro-units.` };
    if (p.periodSeconds > TEN_YEARS_SECONDS || p.windowSeconds > TEN_YEARS_SECONDS) {
      return { ok: false, message: `Plan "${p.id}" has a period or a window longer than ten years (${TEN_YEARS_SECONDS} seconds).` };
    }
  }
  return { ok: true, plans: parsed.data as OfferingPlan[] };
}

const MoneySchema = z.object({
  amount: z.number().int().positive().max(MARKET_PRICE_MAX),
  currency: z.string().max(INPUT_LIMITS.id).transform(c => c.toUpperCase()).pipe(z.enum(MONEY_CURRENCIES)),
});

/**
 * The money price of a listing written by hand; undefined when it states none, and an amount of 0 states none.
 * The currency was taken as any text, so a contract could be made in one that no sale settles in.
 */
export function listingMoney(v: unknown): { ok: true; money: { amount: number; currency: string } | undefined } | { ok: false; message: string } {
  if (v === undefined || v === null || (typeof v === 'object' && (v as { amount?: unknown }).amount === 0)) return { ok: true, money: undefined };
  const parsed = MoneySchema.safeParse(v);
  if (!parsed.success) {
    return { ok: false, message: `price_money is { amount, currency }: amount a whole number of 6-decimal micro-units (1 EUR = 1000000), currency ${MONEY_CURRENCIES.join(' or ')}. ${firstIssue(parsed.error)}` };
  }
  return { ok: true, money: parsed.data };
}

/** Which rows of a public list to answer. */
export interface Page { limit?: number | null; offset?: number | null }

/** `limit` and `offset` as a request states them; anything that is no positive whole number reads as absent. */
export function readPage(q: { limit?: unknown; offset?: unknown }): Page {
  const whole = (v: unknown): number | null => {
    const n = typeof v === 'number' ? v : typeof v === 'string' && v ? Number(v) : NaN;
    return Number.isInteger(n) && n >= 0 ? n : null;
  };
  return { limit: whole(q.limit) || null, offset: whole(q.offset) };
}

/** One page of a list: at most MARKET_LIMITS.page rows, how many there are in all, and where the next page starts. */
export function pageOf<T>(rows: readonly T[], page: Page | undefined): { rows: T[]; total: number; nextOffset: number | null } {
  const offset = page?.offset ?? 0;
  const limit = Math.min(page?.limit ?? MARKET_LIMITS.page, MARKET_LIMITS.page);
  const shown = rows.slice(offset, offset + limit);
  const end = offset + shown.length;
  return { rows: shown, total: rows.length, nextOffset: shown.length > 0 && end < rows.length ? end : null };
}
