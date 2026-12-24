/**
 * @file js/services/reuse.js
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The browser's calls for content reuse: find material others offer, take it into use, the
 *   account's receipts, who uses its own material, a request for what is missing, and the permission of
 *   its agents. Each one is one REST call to the endpoint the MCP tool aimeat_reuse uses too. Errors
 *   throw with the node's code and message (js/api.js).
 * @structure findMaterial · takeMaterial · myUses · myUsers · wantMaterial · getRule · setRule · clearRule
 * @usage import * as reuse from '/js/services/reuse.js';
 * @version-history
 *   v1.0.0 — 2026-12-24 — Initial (content reuse).
 */
import { apiGet, apiPost, apiPut, apiDelete } from '/js/api.js';

const data = (r) => r?.data ?? null;

/** `{ items, total, asked, unreached }` from every place, for the words and the uses. */
export async function findMaterial({ q, uses = [], free = false, limit = 30 }) {
  const p = new URLSearchParams({ q, limit: String(limit) });
  if (uses.length) p.set('uses', uses.join(','));
  if (free) p.set('free', '1');
  return data(await apiGet(`/v1/reuse/find?${p.toString()}`));
}
/** `{ receipt, credit, read }`; with a price, `accept_price` and `accept_currency` are what the person read. */
export async function takeMaterial(body) { return data(await apiPost('/v1/reuse/uses', body)); }
/** `{ uses, total, credits }`. */
export async function myUses() { return data(await apiGet('/v1/reuse/uses?limit=200')); }
/** `{ materials }`: each of the account's materials somebody used. */
export async function myUsers() { return data(await apiGet('/v1/reuse/users')); }
export async function wantMaterial(body) { return data(await apiPost('/v1/reuse/wants', body)); }
/** `{ rule, asked }`. */
export async function getRule() { return data(await apiGet('/v1/reuse/rule')); }
export async function setRule(body) { return data(await apiPut('/v1/reuse/rule', body)); }
export async function clearRule() { return data(await apiDelete('/v1/reuse/rule')); }
