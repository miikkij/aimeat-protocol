/**
 * @file js/services/reuse.js
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The browser's calls for content reuse: find material others offer, take it into use, the
 *   account's receipts, who uses its own material, a request for what is missing, and the permission of
 *   its agents. Each one is one REST call to the endpoint the MCP tool aimeat_reuse uses too. Errors
 *   throw with the node's code and message (js/api.js).
 * @structure findMaterial · takeMaterial · importMaterial · myPlaces · myUses · myUsers · wantMaterial · getRule · setRule · clearRule
 * @usage import * as reuse from '/js/services/reuse.js';
 * @version-history
 *   v1.1.0 — 2026-12-24 — untakeMaterial.
 *   v1.0.0 — 2026-12-24 — Initial (content reuse).
 */
import { apiGet, apiPost, apiPut, apiDelete } from '/js/api.js';
import { swallowed } from '/js/swallowed.js';
import { getRegion } from '/js/display-prefs.js';
import { getLocale } from '/js/i18n.js';

const data = (r) => r?.data ?? null;

/**
 * The reader's country as two letters, or '' when nothing says it: the region they chose, the language of one
 * country, then the browser. A browser in American English is the default of many and says no country.
 */
function countryHere() {
  const countryOf = (tag) => (/[-_]([A-Za-z]{2})$/.exec(tag || '')?.[1] || '').toLowerCase();
  const ofLanguage = { fi: 'fi' }[getLocale()];
  return countryOf(getRegion()) || ofLanguage || (navigator.language === 'en-US' ? '' : countryOf(navigator.language));
}

/** `{ items, total, asked, unreached }` from every place, for the words and the uses; the reader's country comes first. */
export async function findMaterial({ q, uses = [], free = false, limit = 30 }) {
  const p = new URLSearchParams({ q, limit: String(limit) });
  if (uses.length) p.set('uses', uses.join(','));
  if (free) p.set('free', '1');
  const country = countryHere();
  if (country) p.set('country', country);
  return data(await apiGet(`/v1/reuse/find?${p.toString()}`));
}
/** `{ receipt, credit, read }`; with a price, `accept_price` and `accept_currency` are what the person read. */
export async function takeMaterial(body) { return data(await apiPost('/v1/reuse/uses', body)); }
/** `{ package, rows, columns, document, file, other_files, credit, receipt }`: the item is in the workspace. */
export async function importMaterial(body) { return data(await apiPost('/v1/reuse/imports', body)); }
/** The person's shared places as `{ value, label }`, for the choice of a project; empty when they cannot be read. */
export async function myPlaces() {
  try {
    const d = data(await apiGet('/v1/organisms/tab')) || {};
    return (d.mine || []).map((o) => ({ value: o.id, label: o.name || o.id }));
  } catch (err) { swallowed('reuse: places', err); return []; }
}
/** `{ uses, total, credits }`. */
/** Remove the receipt of a free material that was not used after all. */
export async function untakeMaterial(id) { return data(await apiDelete(`/v1/reuse/uses/${encodeURIComponent(id)}`)); }
export async function myUses() { return data(await apiGet('/v1/reuse/uses?limit=200')); }
/** `{ materials }`: each of the account's materials somebody used. */
export async function myUsers() { return data(await apiGet('/v1/reuse/users')); }
export async function wantMaterial(body) { return data(await apiPost('/v1/reuse/wants', body)); }
/** `{ rule, asked }`. */
export async function getRule() { return data(await apiGet('/v1/reuse/rule')); }
export async function setRule(body) { return data(await apiPut('/v1/reuse/rule', body)); }
export async function clearRule() { return data(await apiDelete('/v1/reuse/rule')); }
