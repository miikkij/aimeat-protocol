/**
 * @file src/storage/providers/postgres-kysely/json-text.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The JSON text of a value on its way to a jsonb column. PostgreSQL refuses two texts that
 *   JSON.stringify writes: `\u0000`, and half of a surrogate pair (`\ud83d` alone). One such character
 *   anywhere in a value fails the whole write. Requests that hold one are refused at the start
 *   (middleware/input-junk.ts); this is for text the node made itself, such as a preview cut in the
 *   middle of an emoji, or text read from a mail, a file or a model. Each of the two becomes U+FFFD, the
 *   character that stands for one that could not be read, and the rest of the value is stored as it is.
 * @structure storableParams(params) · jsonText(value)
 * @usage body: jsonText(row.body)
 * @version-history
 *   2026-12-30 — Initial.
 */

/** A NUL or a surrogate as JSON.stringify writes it. A whole pair is never written so; a text that holds
 *  the six characters themselves is found too, and passes the second step unchanged. */
const REFUSED_ESCAPE = /\\u(?:0000|d[89a-f])/;

// eslint-disable-next-line no-control-regex -- NUL is the character to replace
const NUL = /\u0000/g;
/** Written as UTF-8 and read back, half a pair is U+FFFD. */
const readable = (text: string): string => Buffer.from(text, 'utf8').toString('utf8').replace(NUL, '\uFFFD');

const withoutNul = (p: unknown): unknown => {
  if (typeof p === 'string') return p.includes('\u0000') ? p.replace(NUL, '\uFFFD') : p;
  return Array.isArray(p) && p.some(v => typeof v === 'string' && v.includes('\u0000')) ? p.map(withoutNul) : p;
};

/**
 * A statement's parameters without a NUL, which a text column refuses too ("invalid byte sequence").
 * Asked for every statement (read-retry.ts), so the search text beside a value and a text[] are covered.
 * Half a surrogate pair needs nothing here: UTF-8 writes it as U+FFFD.
 */
export function storableParams(params: readonly unknown[]): readonly unknown[] {
  return params.some(p => withoutNul(p) !== p) ? params.map(withoutNul) : params;
}

/** JSON.stringify(value) without the two characters a jsonb column refuses. */
export function jsonText(value: unknown): string {
  const text = JSON.stringify(value);
  if (text === undefined || !REFUSED_ESCAPE.test(text)) return text;
  return JSON.stringify(value, (_key, v: unknown) => {
    if (typeof v === 'string') return readable(v);
    if (v === null || typeof v !== 'object' || Array.isArray(v)) return v;
    return Object.fromEntries(Object.entries(v).map(([k, inner]) => [readable(k), inner]));
  });
}
