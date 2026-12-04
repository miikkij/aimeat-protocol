/**
 * @file public/js/services/cultivar.js
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The calls the node's own pages make to Cultivar, the registry of parts taken out of
 *   apps that settled in use (routes/cultivar/cultivar.ts): what one app has to do with parts, for
 *   the app's page; the registry's health, for the operator's page; and a part's status change.
 *   One file, so the two pages ask the same routes the same way.
 * @structure getAppParts(owner, filename) · getCultivarHealth() · setPartStatus(name, status)
 * @usage import { getAppParts } from '/js/services/cultivar.js';
 * @version-history
 *   v1.0.0 — 2026-12-04 — Initial.
 */
import { apiGet, apiPost } from '/js/api.js';

const enc = encodeURIComponent;

/** One app: the parts it holds a copy of, the parts taken out of it, and its sign. */
export function getAppParts(owner, filename) {
  return apiGet(`/v1/cultivar/apps/${enc(owner)}/${enc(filename)}`);
}

/** Every part with its tests and holders, the apps waiting for a reading, the apps behind, the pairs. Operator only. */
export function getCultivarHealth() {
  return apiGet('/v1/admin/cultivar');
}

/** Move a part to `offered`, `proposed` or `retired`. */
export function setPartStatus(name, status) {
  return apiPost(`/v1/cultivar/parts/${enc(name)}/status`, { status });
}
