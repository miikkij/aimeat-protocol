/**
 * @file src/services/decide/internal/scrub-known.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The scrubber's search for values it already knows: the literals learnt from field
 *   names, and the known people's names. One lookup tree is built from all of them, and a text is
 *   read once against it, so the time does not grow with the number of values.
 *
 *   WHY NOT ONE REGULAR EXPRESSION OF ALL THE VALUES. It tried every value at every word of the
 *   text, and it was compiled again for each string and each field name: a list of 2000 contacts took
 *   seconds on the event loop (security review portion 42, F-58894af79e). The answers are the same:
 *   the first place in the text wins, the longest value there wins, letter case does not count, and a
 *   value never starts or ends inside a word.
 * @structure KnownValues · knownValues(values, opts) · replaceKnown(s, known, replace)
 * @usage
 *   const known = knownValues(['Aino Mäkelä'], { anySpace: true, ending: NAME_ENDING });
 *   const out = replaceKnown(text, known, (original) => '[PERSON_1]');
 * @version-history
 *   v1.0.0 — 2026-12-23 — Initial (security review portion 42).
 */

/** What follows a value that is no part of a longer word. Read at the value's end. */
const WORD_END = /(?![\p{L}\p{N}_])/uy;
const WORD = /[\p{L}\p{N}_]/u;
const SPACE = /\s/;

/**
 * The longest value the tree holds, and with it the most characters read at one place of a text. A
 * longer one is searched for as a whole.
 */
const TREE_MAX = 200;

interface Node { next: Map<string, Node>; end: boolean }

/** The values of one search, ready to be looked for. */
export interface KnownValues {
  root: Node;
  /** Values longer than TREE_MAX, longest first. */
  long: string[];
  anySpace: boolean;
  ending: RegExp;
}

/** The text with letter case taken out, character for character, so an index into it is an index into the text. */
function fold(s: string): string {
  const lower = s.toLowerCase();
  // A few letters (İ) become two characters; those texts are folded one character at a time.
  const same = lower.length === s.length ? lower : Array.from({ length: s.length }, (_, i) => {
    const c = s[i].toLowerCase();
    return c.length === 1 ? c : s[i];
  }).join('');
  return same.replaceAll('ς', 'σ');
}

/**
 * Build the search. `anySpace` lets a space in a value match any run of white space in the text;
 * `ending` is a sticky pattern read at the end of a value, for what may still belong to it (a case
 * ending) and for the end of the word. Null when there is nothing to look for.
 */
export function knownValues(values: Iterable<string>, opts: { anySpace?: boolean; ending?: RegExp } = {}): KnownValues | null {
  const root: Node = { next: new Map(), end: false };
  const long = new Set<string>();
  let any = false;
  for (const value of values) {
    if (!value) continue;
    any = true;
    const folded = fold(value);
    if (folded.length > TREE_MAX) { long.add(folded); continue; }
    let node = root;
    for (let i = 0; i < folded.length; i++) {
      let next = node.next.get(folded[i]);
      if (!next) { next = { next: new Map(), end: false }; node.next.set(folded[i], next); }
      node = next;
    }
    node.end = true;
  }
  if (!any) return null;
  return { root, long: [...long].sort((a, b) => b.length - a.length), anySpace: !!opts.anySpace, ending: opts.ending ?? WORD_END };
}

/** Whether a word goes on at `at`: the character before it is a letter, a digit or `_`. */
function insideWord(s: string, at: number): boolean {
  if (at === 0) return false;
  const low = s.charCodeAt(at - 1);
  const before = low >= 0xdc00 && low <= 0xdfff && at > 1 ? s.slice(at - 2, at) : s[at - 1];
  return WORD.test(before);
}

/** Where each long value stands in the folded text, by its start; the longest at one start is kept. */
function longPlaces(folded: string, long: readonly string[]): Map<number, number> {
  const out = new Map<number, number>();
  for (const value of long) {
    for (let at = folded.indexOf(value); at !== -1; at = folded.indexOf(value, at + value.length)) {
      if (!out.has(at)) out.set(at, at + value.length);
    }
  }
  return out;
}

/** Each known value in `s` put through `replace`, left to right, the longest one at each place. */
export function replaceKnown(s: string, known: KnownValues | null, replace: (original: string) => string): string {
  if (!known) return s;
  const folded = fold(s);
  const long = longPlaces(folded, known.long);
  let out = '';
  let done = 0;
  for (let i = 0; i < s.length; i++) {
    if (!known.root.next.has(folded[i]) && !long.has(i)) continue;
    if (insideWord(s, i)) continue;
    const ends: number[] = [];
    let node: Node | undefined = known.root;
    for (let j = i; j < s.length;) {
      const space: boolean = known.anySpace && SPACE.test(folded[j]);
      node = node.next.get(space ? ' ' : folded[j]);
      if (!node) break;
      j++;
      if (space) while (j < s.length && SPACE.test(folded[j])) j++;
      if (node.end) ends.push(j);
    }
    const longEnd = long.get(i);
    if (longEnd !== undefined) ends.push(longEnd);
    for (let k = ends.length - 1; k >= 0; k--) {
      known.ending.lastIndex = ends[k];
      const rest = known.ending.exec(s);
      if (!rest) continue;
      const end = ends[k] + rest[0].length;
      out += s.slice(done, i) + replace(s.slice(i, end));
      done = end;
      i = end - 1;
      break;
    }
  }
  return out + s.slice(done);
}
