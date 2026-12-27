/**
 * @file src/services/content/internal/meta-text.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The words an item says about itself (XMP, EXIF, the PDF Info dictionary, ffprobe tags):
 *   how a value becomes one string, and how much of it is kept.
 *
 *   The person who made the file chooses these values and their length, and the facts of about one item
 *   in 32 share one record of at most 900 kB (facts-store.ts). So one value is kept to META_TEXT_MAX
 *   characters, one list to META_LIST_MAX entries, and the technical facts of one item to
 *   TECHNICAL_MAX_BYTES; `cut` in the facts says that something was longer. The file itself is untouched.
 * @structure META_TEXT_MAX · META_LIST_MAX · TECHNICAL_MAX_BYTES · metaText · boundTechnical
 * @usage const title = metaText(xmp.title); const kept = boundTechnical(technical);
 * @version-history
 *   v1.0.0 — 2026-12-23 — Initial (security review portion 41, F-f520882a6c): metaText was written in
 *     extract-image.ts and extract-pdf.ts, and neither had a limit.
 */
import type { TechnicalFacts } from '../../content-record/types.js';

/** The longest value kept. A caption or an alt text of ordinary length fits whole. */
export const META_TEXT_MAX = 1000;
/** The most entries kept of one list (signers, C2PA actions). */
export const META_LIST_MAX = 50;
/** The most room the technical facts of one item take in their shared record. */
export const TECHNICAL_MAX_BYTES = 64 * 1024;

/**
 * A metadata value as one string: a string or number as is, an XMP language alternative's value, an
 * XMP list joined with ", ". Anything else gives undefined.
 */
export function metaText(v: unknown): string | undefined {
  if (v === null || v === undefined) return undefined;
  if (typeof v === 'string') return v.trim() || undefined;
  if (typeof v === 'number') return String(v);
  if (Array.isArray(v)) {
    const parts = v.map(metaText).filter((x): x is string => !!x);
    return parts.length ? parts.join(', ') : undefined;
  }
  if (typeof v === 'object' && 'value' in v) return metaText((v as { value: unknown }).value);
  return undefined;
}

/** `v` with every string and list in it cut to these limits; `did.cut` says whether one was. */
function limited(v: unknown, text: number, list: number, did: { cut: boolean }): unknown {
  if (typeof v === 'string') {
    if (v.length <= text) return v;
    did.cut = true;
    // A cut between the two halves of a surrogate pair takes the first half too.
    return `${v.slice(0, text - 1).replace(/[\uD800-\uDBFF]$/, '')}…`;
  }
  if (Array.isArray(v)) {
    if (v.length > list) did.cut = true;
    return v.slice(0, list).map((x) => limited(x, text, list, did));
  }
  if (v && typeof v === 'object') {
    return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, limited(x, text, list, did)]));
  }
  return v;
}

/** An item's technical facts within the limits, with `cut` set when a value was longer. */
export function boundTechnical(t: TechnicalFacts): TechnicalFacts {
  const did = { cut: false };
  let out = limited(t, META_TEXT_MAX, META_LIST_MAX, did) as TechnicalFacts;
  // Many values of full length: shorter ones and fewer of them, until the item fits its room.
  for (const [text, list] of [[200, 20], [80, 5]] as const) {
    if (Buffer.byteLength(JSON.stringify(out), 'utf8') <= TECHNICAL_MAX_BYTES) break;
    out = limited(out, text, list, did) as TechnicalFacts;
  }
  return did.cut ? { ...out, cut: true } : out;
}
