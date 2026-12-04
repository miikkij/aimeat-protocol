/**
 * @file public/js/services/cultivar.js
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The calls the node's own pages make to Cultivar, the registry of parts taken out of
 *   apps that settled in use (routes/cultivar/cultivar.ts): what one app has to do with parts, for
 *   the app's page; the registry's health, for the operator's page; a part's status change; and
 *   the person's own parts with who may take each one, for the page "My parts".
 *   One file, so the pages ask the same routes the same way.
 * @structure getAppParts(owner, filename) · getCultivarHealth() · setPartStatus(name, status) ·
 *   getMyParts() · setPartReach(name, reach, organism)
 * @usage import { getAppParts } from '/js/services/cultivar.js';
 * @version-history
 *   v1.1.0 — 2026-12-04 — getMyParts and setPartReach, for the page "My parts".
 *   v1.0.0 — 2026-12-04 — Initial.
 */
import { apiGet, apiPost } from '/js/api.js';

const enc = encodeURIComponent;

/** One app: the parts it holds a copy of, the parts taken out of it, and its sign. */
export function getAppParts(owner, filename) {
  return apiGet(`/v1/cultivar/apps/${enc(owner)}/${enc(filename)}`);
}

/** Every part with its tests and the apps that use it, the apps waiting for a reading, the apps behind. Operator only. */
export function getCultivarHealth() {
  return apiGet('/v1/admin/cultivar');
}

/** Move a part to `offered`, `proposed` or `retired`. */
export function setPartStatus(name, status) {
  return apiPost(`/v1/cultivar/parts/${enc(name)}/status`, { status });
}

/** The parts the signed-in person made: who may take each one, its tests, its versions and the apps that use it. */
export function getMyParts() {
  return apiGet('/v1/cultivar/parts?view=mine');
}

/**
 * Who may take a part: "own" (its maker alone), "organism" (the members of `organism`) or "node"
 * (everyone on this server, once the operator offers it). The same offer route an AI uses, with
 * the card's name and reach only.
 */
export function setPartReach(name, reach, organism) {
  return apiPost('/v1/cultivar/parts', { part: { name, reach, ...(reach === 'organism' ? { organism } : {}) } });
}
