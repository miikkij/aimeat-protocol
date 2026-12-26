/**
 * @file src/utils/quoted-runs.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Quoted runs read in linear time: a string literal in page script, a quoted display name
 *   in a mail address, a string value in a PDF dictionary. Each is what a pattern of the shape
 *   `O(?:[^C\\\n]|\\.)*C` matches (open character, then any character but the close character and a
 *   backslash, or a backslash and the character after it, then the close character), without that
 *   pattern's cost.
 *
 *   WHY. Run with the `g` flag, or by `exec` until a match, such a pattern tries every open character,
 *   and from one whose run never closes it reads to the end of the run (to the end of the line, or of
 *   the text when a line feed does not end it) before it tries the next. A text of open-backslash
 *   pairs therefore cost the square of its size: 128 kB took 1 to 6 s on each of the three code paths
 *   that used one (secaudit 2026-12, portion 24, F-943ecf5717 and the two of the same shape it led
 *   to). The reader here remembers where a run failed: an open character before that point is the
 *   escaped half of a `\C` pair or a plain character inside the failed run, so a run from it reads
 *   the same characters in the same state and fails at the same point, and it is refused without a
 *   read. Each stretch of text is read at most once per kind of quote.
 * @structure quotedRunReader(text, close, lineFeedEnds) · blankQuotedRuns(text, kinds, replacement)
 * @usage
 *   blankQuotedRuns(code, { '"': true, "'": true, '`': false })   // each literal becomes ""
 *   const end = quotedRunReader(dict, ')', false); const close = end(openIndex);
 * @version-history
 *   v1.0.1 — 2026-12-18 — blankQuotedRuns finds a quote character's reader by comparison, not by a map
 *     lookup keyed by the text's character (code scanning #1896).
 *   v1.0.0 — 2026-12-17 — Initial: services/app/hand-rolled.ts withoutStrings's one-pass reader, moved
 *     here by extraction and given the open and close characters as arguments, for
 *     services/extension/internal/email.ts and services/provenance-embed/internal/pdf.ts (secaudit 2026-12, portion 24).
 */

/** A character `.` in a pattern does not match: `\n`, `\r`, U+2028, U+2029. */
const isLineEnd = (c: number): boolean => c === 10 || c === 13 || c === 0x2028 || c === 0x2029;

/**
 * A reader of the runs that close with `close` in `text`. `end(open)` answers the index of the
 * character that closes the run opened at `open` (the run is `text.slice(open, end + 1)`), or -1 when
 * the run does not close: the end of the text came first, a backslash stood before a line end or the
 * end of the text, or a line feed came first and `lineFeedEnds` is true.
 *
 * The character at `open` is not read, so the open and the close character may differ (`(` and `)`).
 * Call it with `open` growing; a later call inside a run that failed is answered without a read.
 */
export function quotedRunReader(text: string, close: string, lineFeedEnds: boolean): (open: number) => number {
  const n = text.length;
  const closeCode = close.charCodeAt(0);
  let failedFrom = -1;
  let failedUntil = -1;
  return (open: number): number => {
    if (open > failedFrom && open < failedUntil) return -1;
    let p = open + 1;
    while (p < n) {
      const c = text.charCodeAt(p);
      if (c === closeCode) return p;
      if (c === 92) {
        // `\\.`: a backslash takes the next character unless that ends a line.
        if (p + 1 < n && !isLineEnd(text.charCodeAt(p + 1))) { p += 2; continue; }
        break;
      }
      if (c === 10 && lineFeedEnds) break;
      p++;
    }
    failedFrom = open;
    failedUntil = p;
    return -1;
  };
}

/**
 * `text` with each quoted run replaced by `replacement`, exactly as
 * `text.replace(/"(?:[^"\\\n]|\\.)*"|'(?:[^'\\\n]|\\.)*'|`(?:[^`\\]|\\.)*`/g, '""')` does for
 * `kinds` = `{ '"': true, "'": true, '`': false }`: one alternative per quote character, which opens
 * and closes its run, and `true` when an unescaped line feed ends the run (it fails there).
 */
export function blankQuotedRuns(text: string, kinds: Record<string, boolean>, replacement = '""'): string {
  // The quote characters are compared one by one, never looked up by the text's own character, so no
  // character of the text chooses which function runs (code scanning #1896).
  const readers = Object.entries(kinds).map(([q, lineFeedEnds]) => ({ q, read: quotedRunReader(text, q, lineFeedEnds) }));
  let out = '';
  let at = 0;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    const read = readers.find(r => r.q === ch)?.read;
    if (!read) continue;
    const close = read(i);
    if (close < 0) continue;
    out += text.slice(at, i) + replacement;
    at = close + 1;
    i = close;
  }
  return out + text.slice(at);
}
