/**
 * @file src/config/list-text.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What text stands for a list setting in an environment variable or a file, in both
 *   directions. A list of texts is comma-separated, as .env.example states, and a JSON array is read as
 *   the array it is. The writing half uses commas while every entry survives them, and JSON for the
 *   rest: an entry with a comma, or a list of objects. Every loader line of a list setting reads with
 *   textList, so a file `aimeat config export` wrote, now or in an earlier version, starts the node
 *   with the values it was written from.
 * @structure textList · scopeCeiling · listAsText
 * @usage corsAllowedOrigins: textList(process.env.AIMEAT_CORS_ALLOWED_ORIGINS ?? '*'),
 * @version-history
 *   2026-12-26 — scopeCeiling moved here unchanged from config.ts, which passed the 800-line limit.
 *   v1.0.0 — 2026-12-23 — Initial: the export wrote a JSON array for the rows without the `list` mark,
 *     and the start split it at its commas (security review portion 50, C1).
 */

import { listFromText } from '../services/config/schema-validators.js';
import { logger } from '../utils/logger.js';

/** The JSON array a text holds, or null when it is not one. */
function arrayIn(text: string): unknown[] | null {
  if (!text.startsWith('[')) return null;
  try {
    const parsed: unknown = JSON.parse(text);
    return Array.isArray(parsed) ? parsed : null;
  } catch (err) {
    // Without the text: the error's message would quote it.
    logger.debug('config: a list starts with [ and is no JSON; it is read as comma-separated text', { error: (err as Error).name });
    return null;
  }
}

/** A list setting's text as its entries, from either form; unset is an empty list. */
export function textList(raw: string | undefined): string[] {
  const text = (raw ?? '').trim();
  const array = arrayIn(text);
  return array ? array.filter((s): s is string => typeof s === 'string').map(s => s.trim()).filter(Boolean) : listFromText(text);
}

/** The most a scope list may hold. Set and empty admits no word; an empty array would read as no ceiling. */
export function scopeCeiling(raw: string | undefined): string[] {
  const words = textList(raw ?? '*');
  return words.length > 0 ? words : [''];
}

/** A list as the text textList reads back unchanged: commas when every entry survives them, else JSON. */
export function listAsText(values: readonly unknown[]): string {
  const text = values.join(',');
  const back = values.every(v => typeof v === 'string') && !text.startsWith('[') ? listFromText(text) : null;
  return back?.length === values.length && back.every((v, i) => v === values[i]) ? text : JSON.stringify(values);
}
