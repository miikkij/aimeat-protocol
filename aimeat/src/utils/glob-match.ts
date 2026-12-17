/**
 * @file src/utils/glob-match.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Matching a glob against a whole string by walking the glob's positions over the string
 *   once: the work is at most the glob's length times the string's, whatever the glob holds.
 *
 *   WHY. A glob turned into a RegExp (`*` as `.*`) backtracks over every way to split the string among
 *   the stars, so a glob of many stars and a missing literal held the node's event loop for seconds:
 *   the workflow's key globs until secaudit2026oct26, and until 2026-12-17 a data map family
 *   (`a*a*a*a*a*a*b` against a key of 100 characters took 5.3 s) and a consent's `domain:` glob
 *   (secaudit 2026-12, portion 25, coherence review C2). The walk was written for the workflow
 *   (services/workflow/signal-eval.ts globToRegExp) and moved here so the three use one.
 *
 *   A glob is a list of parts: a literal character, one character of a set, or a run (zero or more)
 *   of characters of a set. `*` in every caller is a run of anything but a line end, which is what
 *   the RegExp `.` matched; a data map's `<x>` and `{x}` are one or more characters but `.`.
 * @structure GlobPart · LINE_END · starPart · notDot · walkGlob(parts, s, opts)
 * @usage
 *   const parts = [...'news.'].map(lit).concat(starPart);
 *   walkGlob(parts, key)                     // the whole key matches
 *   walkGlob(parts, key, { dottedTail: true }) // or the key goes on with `.` and anything after it
 * @version-history
 *   v1.0.0 — 2026-12-17 — Initial: the walk of signal-eval.ts globToRegExp, shared with
 *     familyMatches and globMatchSimple (secaudit 2026-12, portion 25, coherence review C2).
 */

/** One part of a glob: a literal character, one character of a set, or a run of characters of a set. */
export type GlobPart =
  | { kind: 'char'; ch: string }
  | { kind: 'one'; ok: (ch: string) => boolean }
  | { kind: 'run'; ok: (ch: string) => boolean };

/** The characters a RegExp `.` does not match without the `s` flag. */
export const LINE_END = new Set(['\n', '\r', ' ', ' ']);

const notLineEnd = (ch: string): boolean => !LINE_END.has(ch);
const notDotChar = (ch: string): boolean => ch !== '.';

/** `*`: any run of characters but a line end, as `.*` matched. */
export const starPart: GlobPart = { kind: 'run', ok: notLineEnd };
/** One or more characters but `.`, as `[^.]+` matched: two parts. */
export const notDot: GlobPart[] = [{ kind: 'one', ok: notDotChar }, { kind: 'run', ok: notDotChar }];
/** A literal character. */
export const lit = (ch: string): GlobPart => ({ kind: 'char', ch });

/**
 * Whether `s` matches the glob `parts` from its first character to its last. With `dottedTail`, it
 * also matches when the glob ends where `s` goes on with `.` followed by characters that are not line
 * ends, as the RegExp suffix `(\..*)?$` did. Characters are UTF-16 code units, as a RegExp without
 * the `u` flag reads them.
 */
export function walkGlob(parts: readonly GlobPart[], s: string, opts: { dottedTail?: boolean } = {}): boolean {
  const m = parts.length;
  let live = new Array<boolean>(m + 1).fill(false);
  let next = new Array<boolean>(m + 1).fill(false);
  // A run may match nothing, so a position before a run also makes the position after it live.
  const close = (set: boolean[]): void => { for (let i = 0; i < m; i++) if (set[i] && parts[i]!.kind === 'run') set[i + 1] = true; };
  // Where the last line end of `s` is, so "nothing but non-line-ends from here on" is one comparison.
  let lastLineEnd = -1;
  if (opts.dottedTail) for (let j = s.length - 1; j >= 0; j--) if (LINE_END.has(s[j]!)) { lastLineEnd = j; break; }
  const tailFrom = (j: number): boolean => j === s.length || (s[j] === '.' && lastLineEnd < j + 1);

  live[0] = true;
  close(live);
  for (let j = 0; j < s.length; j++) {
    if (opts.dottedTail && live[m] && tailFrom(j)) return true;
    const ch = s[j]!;
    next.fill(false);
    let any = false;
    for (let i = 0; i < m; i++) {
      if (!live[i]) continue;
      const p = parts[i]!;
      if (p.kind === 'run') { if (p.ok(ch)) { next[i] = true; any = true; } }
      else if (p.kind === 'one' ? p.ok(ch) : p.ch === ch) { next[i + 1] = true; any = true; }
    }
    if (!any) return false;
    close(next);
    [live, next] = [next, live];
  }
  return live[m] === true;
}
