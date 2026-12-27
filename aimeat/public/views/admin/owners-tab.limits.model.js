/**
 * @file public/views/admin/owners-tab.limits.model.js
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What the dialog of one account's limits sends (owners-tab.limits.js), with no import.
 * @structure ZERO_IS_NO_LIMIT · limitChanges(limits, typed)
 * @usage import { limitChanges } from './owners-tab.limits.model.js';
 * @version-history
 *   v1.0.0 — 2026-12-27 — Initial (consumer accounts phase 6).
 */

/**
 * The limits in which 0 means that there is none. In ai_monthly_usd 0 is no monthly amount, and in the others
 * it is a limit like any number.
 */
export const ZERO_IS_NO_LIMIT = new Set(['agents', 'schedules', 'apps', 'new_people_per_day']);

/**
 * What a save sends: for each field the person changed, its number, or null for an empty one.
 * `errors` names each field whose text is not a number the limit takes.
 * @param {Record<string, { own: number|null, min: number, max: number }>} limits
 * @param {Record<string, string>} typed
 */
export function limitChanges(limits, typed) {
  const changes = {};
  const errors = {};
  for (const [name, text] of Object.entries(typed)) {
    const limit = limits[name];
    const words = String(text).trim().replace(',', '.');
    const value = words === '' ? null : Number(words);
    if (value !== null && !(value >= limit.min && value <= limit.max && (name === 'ai_monthly_usd' || Number.isInteger(value)))) errors[name] = true;
    else if (value !== limit.own) changes[name] = value;
  }
  return { changes, errors };
}
