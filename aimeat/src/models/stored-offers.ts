/**
 * @file src/models/stored-offers.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The one reader of a stored offers document (`agents.<name>.offers`). A publish validates the
 *   document with OffersDocSchema; the record itself is agent memory, which a memory write also fills, so
 *   its stored shape is not certain. Every list that shows or sells offers reads them here:
 *
 *   - an item that is no object or has no text id is left out, and the document's other offers stay;
 *   - a missing title reads as the id and a missing ask as empty, and both are cut to a safe length;
 *   - any other known field is kept when it fits its own schema, else left out; unknown fields stay;
 *   - an offer that declares a money price nobody can read is private: the account that owns it sees it,
 *     and nobody else gets it for nothing.
 *
 *   Looser than OffersDocSchema on purpose, so a document from before a field existed or a limit was set
 *   keeps being shown. It never throws and never changes the stored value.
 * @structure MAX_STORED_OFFERS · storedOffer · storedOffers
 * @usage for (const offer of storedOffers(rec?.value)) { … }
 * @version-history
 *   v1.0.0 — 2026-12-30 — Initial (security review portion 98, V2-3, V2-11, V2-12).
 */
import { OfferSchema, type Offer } from './offer-schemas.js';
import { INPUT_LIMITS } from './input-limits.js';
import { moneyPricesOf } from '../commerce/money.js';
import { cutText, listValue, objectValue, textList, textValue } from '../utils/stored-value.js';

/** The most offers one document answers. A publish takes 40; a document written as plain memory may hold more. */
export const MAX_STORED_OFFERS = 1000;

/** The fields this reader decides itself; every other known field is held to its own schema. */
const READ_HERE = new Set(['id', 'title', 'ask', 'tags', 'priceMoney', 'pricesMoney', 'visibility']);
const CHECKED = Object.entries(OfferSchema.shape).filter(([field]) => !READ_HERE.has(field));

/** One stored offer, or undefined when it is none. */
export function storedOffer(raw: unknown): Offer | undefined {
  const stored = objectValue(raw);
  const id = textValue(stored?.id, INPUT_LIMITS.id);
  if (!stored || !id) return undefined;
  const out: Record<string, unknown> = {
    ...stored, id,
    title: cutText(stored.title, INPUT_LIMITS.title) || id,
    ask: cutText(stored.ask, INPUT_LIMITS.description) ?? '',
  };
  for (const [field, schema] of CHECKED) {
    if (out[field] !== undefined && !schema.safeParse(out[field]).success) delete out[field];
  }
  if (out.tags !== undefined) {
    const tags = textList(out.tags, 20, 64); // the limits of a publish
    if (tags) out.tags = tags; else delete out.tags;
  }
  if (out.visibility !== undefined && !OfferSchema.shape.visibility.safeParse(out.visibility).success) delete out.visibility;

  const prices = moneyPricesOf(stored.priceMoney, stored.pricesMoney);
  if (stored.priceMoney != null && !OfferSchema.shape.priceMoney.safeParse(stored.priceMoney).success) delete out.priceMoney;
  if (stored.pricesMoney !== undefined && !OfferSchema.shape.pricesMoney.safeParse(stored.pricesMoney).success) {
    if (prices.length > 0) out.pricesMoney = prices; else delete out.pricesMoney;
  }
  const declared = stored.priceMoney != null
    || (stored.pricesMoney != null && !(Array.isArray(stored.pricesMoney) && stored.pricesMoney.length === 0));
  if (declared && prices.length === 0) out.visibility = 'private';
  return out as unknown as Offer;
}

/** The offers of a stored document, in their order; empty for anything that is no such document. */
export function storedOffers(value: unknown): Offer[] {
  return listValue(objectValue(value)?.offers, MAX_STORED_OFFERS, storedOffer) ?? [];
}
