/**
 * @file src/services/content/internal/risk-text.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The words of a value as the content risk marks read them, one function for every point
 *   (risk-intake.ts, the pipeline's `risk` stage, risk-read.ts), so a mark's hash and offsets mean the
 *   same thing wherever it was made.
 *
 *   NOT JSON. A JSON text escapes a line break as the two characters `\n`, so the word after it follows
 *   a letter and no word rule matches it; a receiver's `{ "text": "Report.\nIgnore all previous
 *   instructions" }` read as JSON carried no ai-instruction mark (seen in e2e-content-risk, 2026-11-21).
 *   An object is read as its string values, one per line in key order (Postgres reorders a stored
 *   object's keys, and a row hashed from its request must hash the same when read back); a document as
 *   its title and markdown first; a person's context as its name, summary, core and material first; a
 *   string as it is.
 *
 *   EVERY WORD THE READER GETS. An AI receives the whole value, so the words of every other field follow
 *   the main ones, at any depth, and so does an object key that holds words and not a field's name. A
 *   field beside `markdown` was once left out, and an instruction in it carried no mark, no warning and
 *   no hold. The length is limited in one place only, risk-rules.ts MAX_SCAN_CHARS, which says so.
 * @structure isTextFile · riskTextOf · olderRiskTextOf
 * @usage const text = riskTextOf(record.value);
 * @version-history
 *   2026-12-23 — olderRiskTextOf: the words as they were read before v1.1.0, to recognise an entry of an
 *     item that did not change (security review portion 41).
 *   v1.1.0 — 2026-12-23 — Every string of a value and the keys that hold words are read, at any depth
 *     (security review portion 41).
 *   v1.0.0 — 2026-11-21 — Initial (wish-sis-ll-n-riskimerkinn-t-merkit-n-metadatalla-alkuper-ist-ei-).
 */

const TEXT_TYPES = /^(?:text\/|application\/(?:json|xml|xhtml\+xml|ld\+json|x-ndjson|javascript)|message\/rfc822)/iu;

/**
 * Whether a stored file's bytes are its words. Asked by the write, the read and the decider's list: if
 * they differed, a mark would get a hash that the read does not find. Another file (a PDF, a picture)
 * has its words taken out by the content pipeline.
 */
export function isTextFile(mimeType: string | null | undefined): boolean {
  return TEXT_TYPES.test(mimeType ?? '');
}

/** An object key that is a field's name or an id, not words. */
const FIELD_NAME = /^[\w.\-:@/#~+]{1,120}$/u;

/** The string values under a value, in key order, with the keys that hold words. `skip`: keys of the value itself. */
function strings(value: unknown, skip: ReadonlySet<string> = new Set()): string[] {
  const out: string[] = [];
  // A list of what is left to read and not a recursion: a value from outside decides its own depth.
  const left: unknown[] = [value];
  while (left.length) {
    const v = left.pop();
    if (typeof v === 'string') { if (v.trim()) out.push(v); continue; }
    if (!v || typeof v !== 'object') continue;
    if (Array.isArray(v)) { for (let i = v.length - 1; i >= 0; i -= 1) left.push(v[i]); continue; }
    // In key order: Postgres stores a JSON object with its keys in an order of its own, so a value read
    // back is not in the order it was written, and its words must hash the same either way.
    const o = v as Record<string, unknown>;
    const keys = Object.keys(o).sort();
    for (let i = keys.length - 1; i >= 0; i -= 1) {
      const k = keys[i]!;
      if (v === value && skip.has(k)) continue;
      left.push(o[k]);
      if (!FIELD_NAME.test(k)) left.push(k);
    }
  }
  return out;
}

const DOC = new Set(['title', 'markdown']);
const CONTEXT = new Set(['type', 'name', 'summary', 'core', 'material']);

/** The words of a value: see the file header. */
export function riskTextOf(value: unknown): string {
  if (typeof value === 'string') return value;
  if (value && typeof value === 'object' && !Array.isArray(value)) {
    const v = value as Record<string, unknown>;
    const s = (k: string) => (typeof v[k] === 'string' ? (v[k] as string).trim() : '');
    /** The other fields' words, and those of a main field that is not a string. */
    const rest = (main: ReadonlySet<string>): string => strings(v, new Set([...main].filter((k) => typeof v[k] === 'string'))).join('\n');
    if (typeof v.markdown === 'string') return [s('title'), v.markdown, rest(DOC)].filter(Boolean).join('\n\n');
    if (v.type === 'aimeat.context/v1' && typeof v.core === 'string') {
      return [s('name') ? `# ${s('name')}` : '', s('summary'), s('core'), s('material'), rest(CONTEXT)].filter(Boolean).join('\n\n');
    }
  }
  return strings(value).join('\n');
}

/** How deep into an object, and how many strings of it, were read before 2026-12-23. */
const OLDER_DEPTH = 8;
const OLDER_PARTS = 20_000;

/**
 * The words of a value as they were read before 2026-12-23, and `added`: the words riskTextOf reads in
 * addition. A marks entry from before then has the hash of the older words, so an item nobody changed is
 * recognised by them (risk-entry.ts). For a value that is not an object the two are the same.
 */
export function olderRiskTextOf(value: unknown): { text: string; added: string } {
  if (!value || typeof value !== 'object') return { text: riskTextOf(value), added: '' };
  if (!Array.isArray(value)) {
    const v = value as Record<string, unknown>;
    const s = (k: string) => (typeof v[k] === 'string' ? (v[k] as string).trim() : '');
    const older = typeof v.markdown === 'string' ? [s('title'), v.markdown]
      : v.type === 'aimeat.context/v1' && typeof v.core === 'string' ? [s('name') ? `# ${s('name')}` : '', s('summary'), s('core'), s('material')] : null;
    if (older) {
      const text = older.filter(Boolean).join('\n\n');
      return { text, added: riskTextOf(value).slice(text.length).trim() };
    }
  }
  const read: string[] = [];
  const leaves = (v: unknown, depth: number): void => {
    if (read.length >= OLDER_PARTS) return;
    if (typeof v === 'string') { if (v.trim()) read.push(v); return; }
    if (depth >= OLDER_DEPTH || !v || typeof v !== 'object') return;
    if (Array.isArray(v)) { for (const x of v) leaves(x, depth + 1); return; }
    const o = v as Record<string, unknown>;
    for (const k of Object.keys(o).sort()) leaves(o[k], depth + 1);
  };
  leaves(value, 0);
  const had = new Map<string, number>();
  for (const x of read) had.set(x, (had.get(x) ?? 0) + 1);
  const added = strings(value).filter((x) => {
    const n = had.get(x) ?? 0;
    if (n) had.set(x, n - 1);
    return !n;
  });
  return { text: read.join('\n'), added: added.join('\n') };
}
