/**
 * @file equivalence.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Which ids name one model across provider types (System 2 plan, V4; plan 11,
 *   section 6): a call that named `anthropic:claude-opus-5-5` may fall back only to that same model,
 *   and OpenRouter lists it as `anthropic/claude-opus-5.5`. Both reduce to one key: the id without
 *   its vendor prefix, lower-cased, dots as dashes, a trailing date left out. Only models the
 *   catalogue lists are matched, so a key never invents a model. The key names the model; whether one
 *   id may answer for another also asks the date and `:free` (answersAsSameModel).
 * @structure canonicalModelKey · answersAsSameModel · equivalentModels
 * @version-history
 *   v1.2.0 — 2026-12-24 — A call that named a `:free` variant is answered by a `:free` variant only: another
 *     provider's paid model of the same name would bill a call that asked for the free one.
 *   v1.1.0 — 2026-12-23 — A call that named one dated version is not answered by another date, nor by
 *     a `:free` variant it did not name; the closest version is tried first (security review portion
 *     38, F-53615d6e54).
 *   v1.0.0 — 2026-09-28 — Initial (V4 of the System 2 plan).
 */
import { catalogModels } from '../../ai-catalog/store.js';
import type { CatalogModel } from '../../ai-catalog/types.js';

/** `anthropic/claude-opus-5.5` and `claude-opus-5-5` → `claude-opus-5-5`; `…-20260921` loses the date. */
export function canonicalModelKey(id: string): string {
  const bare = id.includes('/') ? id.slice(id.lastIndexOf('/') + 1) : id;
  return bare.toLowerCase().replace(/:free$/, '').replace(/\./g, '-').replace(/-20\d{6}$/, '').replace(/-\d{4}-\d{2}-\d{2}$/, '');
}

const isFree = (id: string): boolean => /:free$/i.test(id);

/** The date an id ends with, as eight digits (`-20260921` and `-2026-09-21`), '' when it has none. */
function versionDate(id: string): string {
  const hit = /-(20\d{2})-?(\d{2})-?(\d{2})$/.exec(id.replace(/:free$/i, ''));
  return hit ? hit.slice(1).join('') : '';
}

/**
 * Whether a call that named `named` may be answered by `candidate` as the same model. One key, and:
 * two different dates are two versions of the model, with their own price and answers; a `:free`
 * variant is another offer, with other terms for the data and no price, so it answers only a call that
 * named one, and such a call is answered by nothing else.
 */
export function answersAsSameModel(named: string, candidate: string): boolean {
  if (canonicalModelKey(named) !== canonicalModelKey(candidate)) return false;
  const [a, b] = [versionDate(named), versionDate(candidate)];
  if (a && b && a !== b) return false;
  return isFree(candidate) === isFree(named);
}

/**
 * The catalogued models on OTHER types that are the same model as `type:id`, not retired, the closest
 * first: the same date, then an id without a date, then the newest date.
 */
export function equivalentModels(type: string, id: string): CatalogModel[] {
  const date = versionDate(id);
  const rank = (m: CatalogModel): number => {
    const d = versionDate(m.id);
    return d === date ? 0 : !d ? 1 : 2;
  };
  return catalogModels()
    .filter(m => m.type !== type && m.status !== 'retired' && answersAsSameModel(id, m.id))
    .sort((a, b) => rank(a) - rank(b) || versionDate(b.id).localeCompare(versionDate(a.id)));
}
