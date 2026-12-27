/**
 * @file price-guard.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Whether a refresh may take a model's price down (secaudit 2026-10, AI-5; security review
 *   portion 38, F-0f1b49df47). The recorded cost is what the node's AI allowance and the price ceiling
 *   count, so a source that answers with a zero price, by mistake or tampered with, would let the
 *   node's key pay for a model without counting it.
 *
 *   PER FIELD. A price that was above zero and is now zero, less than a tenth, or gone is a doubt: the
 *   earlier price stays, and the source's own is kept beside it (CatalogModel.priceDoubt).
 *
 *   HOW A REAL ONE ARRIVES. A rise, and a cut to a tenth or more, at once. A model that became free, or
 *   nearly, when a later refresh, at least AGREE_AFTER_MS after the first, gives the same price, and no
 *   other source lists the model at a price that is not a doubt itself. The operator's correction
 *   (AIMEAT_AI_PRICE_OVERRIDES) is applied after this and sets any price at once, zero included.
 * @structure AGREE_AFTER_MS · keepPaidPrices
 * @version-history
 *   v1.0.0 — 2026-12-23 — keepPaidPrices from refresh.ts, per price field, with the second refresh that
 *     lets a real change arrive (security review portion 38).
 */
import { logger } from '../../../../utils/logger.js';
import { PRICE_CEILING } from './normalize.js';
import type { CatalogModel, ModelPrice, PriceField } from '../../../ai-catalog/types.js';

/** Two refreshes agree when they are this far apart: under the daily cadence, over an operator's second press. */
export const AGREE_AFTER_MS = 20 * 3_600_000;
/** A new price under this part of the earlier one is a doubt. */
const DEEP_CUT = 0.1;

const FIELDS = Object.keys(PRICE_CEILING) as PriceField[];
const refOf = (m: CatalogModel): string => `${m.type}:${m.id}`;
const doubtful = (was: number, is: number | undefined): boolean => is === undefined || is < was * DEEP_CUT;

/**
 * `fresh` with the earlier price in every field where the new one is a doubt. `stated` is what each
 * answering source says on its own, and `overrides` the operator's corrections: a model whose
 * correction was just taken back takes the sources' prices as they are.
 */
export function keepPaidPrices(
  previous: CatalogModel[], fresh: CatalogModel[], stated: CatalogModel[][],
  overrides: Record<string, Partial<ModelPrice>>, now: string,
): CatalogModel[] {
  const before = new Map(previous.map(m => [refOf(m), m]));
  const bySource = stated.map(models => new Map(models.map(m => [refOf(m), m])));
  return fresh.map(m => {
    const ref = refOf(m);
    const prev = before.get(ref);
    if (!prev || (prev.sources.includes('operator') && !overrides[ref])) return withoutDoubt(m);
    const agreed = prev.priceDoubt && Date.parse(now) - Date.parse(prev.priceDoubt.since) >= AGREE_AFTER_MS ? prev.priceDoubt.price : {};
    const price: ModelPrice = { ...m.price };
    const doubt: NonNullable<CatalogModel['priceDoubt']>['price'] = {};
    for (const f of FIELDS) {
      const was = prev.price[f];
      const is = m.price[f];
      if (!was || f in (overrides[ref] ?? {}) || !doubtful(was, is)) continue;
      const contradicted = bySource.some(s => { const v = s.get(ref)?.price[f]; return v !== undefined && !doubtful(was, v); });
      if (agreed[f] === (is ?? null) && !contradicted) continue;
      price[f] = was;
      doubt[f] = is ?? null;
    }
    if (!Object.keys(doubt).length) return withoutDoubt(m);
    // The first refresh that doubted this same price sets the time; another price starts again.
    const same = prev.priceDoubt && Object.entries(doubt).every(([f, v]) => prev.priceDoubt?.price[f as PriceField] === v);
    if (!same) logger.warn('[ai-catalog] a source priced a paid model at zero or far lower; the earlier price is kept until a later refresh says the same', { model: ref, prices: doubt });
    return { ...m, price, priceDoubt: { since: same && prev.priceDoubt ? prev.priceDoubt.since : now, price: doubt } };
  });
}

/** The row without a doubt an earlier refresh left on it (a carried row still has one). */
function withoutDoubt(m: CatalogModel): CatalogModel {
  if (!m.priceDoubt) return m;
  const row = { ...m };
  delete row.priceDoubt;
  return row;
}
