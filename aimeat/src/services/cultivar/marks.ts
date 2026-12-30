/**
 * @file src/services/cultivar/marks.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The two things every other Cultivar module rests on: the name of a version, and the
 *   marks a copied part stands between in an app's source.
 *
 *   A VERSION IS NAMED BY ITS TEXT. The name is the first 12 hex characters of the sha256 of the
 *   text after line ends are made LF, the indentation every line shares is removed, trailing spaces
 *   are removed and empty lines at both ends are dropped. So a version never changes under its
 *   name, and a copy that an editor re-indented is still the version that was taken.
 *
 *   A COPY STANDS BETWEEN TWO MARKS, each a block comment of its own:
 *
 *       cultivar:begin <part> <hash of the version taken>
 *       cultivar:changed <why this copy differs>      (only when the app changed its copy)
 *       ...the part's code...
 *       cultivar:end <part>
 *
 *   The format was settled in two trial lifts before this file existed, and a command-line tool
 *   outside this repository prints the same hashes; `normalise` and `hashOf` are held to its
 *   output by test/unit/cultivar-marks.test.ts. Change neither without changing both.
 *
 *   The marks are read one mark at a time, never with one lazy pattern over the whole source: a source
 *   with many opening marks and no closing one would make such a pattern read the text once per
 *   mark. The count of blocks read from one source is capped for the same reason. The closing marks
 *   are found in one pass before the opening marks are read, so the whole read is linear in the text.
 * @structure normalise · hashOf · blocksIn · wrapInMarks · CultivarBlock · PART_NAME_RE · HASH_RE
 * @usage
 *   const blocks = blocksIn(html);            // every copied part in one source
 *   const name = hashOf(partText);            // the version's name
 * @version-history
 *   2026-12-30 — Reads a long run of spaces or marks in one pass (utils/trim-end.ts; security review portion 98).
 *   2026-12-26 — blocksIn finds every closing mark in one pass: it searched the rest of the source once
 *     per name of an unclosed opening mark, up to 2000 times (security review portion 71, F-ed7e23b51a).
 *   v1.2.0 — 2026-12-04 — jobsIn and the `cultivar:wrote` mark are gone with the pair mechanism.
 *   v1.1.0 — 2026-12-04 — jobsIn: the `cultivar:wrote` mark, the source of the same-job sign.
 *   v1.0.0 — 2026-12-04 — Initial.
 */
import { createHash } from 'node:crypto';
import { trimEndOf } from '../../utils/trim-end.js';

/** A part's name: lower-case letters, digits and hyphens. */
export const PART_NAME_RE = /^[a-z0-9][a-z0-9-]{1,60}$/;
/** A version's name: 12 hex characters. */
export const HASH_RE = /^[0-9a-f]{12}$/;

/** How many copied parts one source is read for. An app holds a handful. */
export const MAX_BLOCKS_PER_SOURCE = 200;
/** How many opening marks one source is read for, closed or not, so a source of nothing but marks costs bounded work. */
export const MAX_OPENING_MARKS = 2000;

/** The text a hash is taken from: LF line ends, no shared indentation, no trailing spaces. */
export function normalise(text: string): string {
  const lines = text.replace(/\r\n/g, '\n').split('\n').map((l) => trimEndOf(l, ' \t'));
  while (lines.length && !lines[0]) lines.shift();
  while (lines.length && !lines[lines.length - 1]) lines.pop();
  let indent = Infinity;
  for (const l of lines) {
    if (!l) continue;
    let n = 0;
    while (n < l.length && (l[n] === ' ' || l[n] === '\t')) n++;
    if (n < indent) indent = n;
  }
  const cut = Number.isFinite(indent) ? indent : 0;
  return lines.map((l) => l.slice(cut)).join('\n');
}

/** The name of the version this text is. */
export function hashOf(text: string): string {
  return createHash('sha256').update(normalise(text)).digest('hex').slice(0, 12);
}

/** One copied part as it stands in a source. */
export interface CultivarBlock {
  part: string;
  /** The version the opening mark says was taken. */
  taken: string;
  /** The name of the text that stands between the marks now. */
  now: string;
  /** The reason line, when the app wrote one. */
  why: string | null;
  /** The copy's code, normalised, without the reason line. */
  code: string;
}

const BEGIN_RE = /\/\* cultivar:begin ([a-z0-9-]{1,64}) ([0-9a-f]{12}) \*\//g;
const END_RE = /\/\* cultivar:end ([a-z0-9-]{1,64}) \*\//g;
const CHANGED_OPEN = '/* cultivar:changed ';
const COMMENT_CLOSE = ' */';

/**
 * Where each part's closing marks stand, by name, in the order they stand: one pass over the text.
 * Each search starts one character after the last match, so a mark that begins at the closing slash
 * of the one before is found too, as an indexOf of its text finds it.
 */
function closingMarks(text: string): Map<string, { at: number[]; next: number }> {
  const out = new Map<string, { at: number[]; next: number }>();
  END_RE.lastIndex = 0;
  for (let m = END_RE.exec(text); m; m = END_RE.exec(text)) {
    let e = out.get(m[1]!);
    if (!e) { e = { at: [], next: 0 }; out.set(m[1]!, e); }
    e.at.push(m.index);
    END_RE.lastIndex = m.index + 1;
  }
  return out;
}

/** Every copied part in a source text, in the order they stand. */
export function blocksIn(text: string): CultivarBlock[] {
  const out: CultivarBlock[] = [];
  // Every closing mark is found once, before the opening marks are read: searching the rest of the
  // text for each opening mark's name made the work grow with marks times length (F-ed7e23b51a).
  // Opening marks are read forwards, so each name's position in its list only moves forwards.
  const ends = closingMarks(text);
  let opened = 0;
  BEGIN_RE.lastIndex = 0;
  for (let m = BEGIN_RE.exec(text); m && out.length < MAX_BLOCKS_PER_SOURCE && opened < MAX_OPENING_MARKS; m = BEGIN_RE.exec(text)) {
    opened++;
    const part = m[1]!;
    const bodyStart = m.index + m[0].length;
    const endMark = `/* cultivar:end ${part} */`;
    const e = ends.get(part);
    while (e && e.next < e.at.length && e.at[e.next]! < bodyStart) e.next++;
    const bodyEnd = e && e.next < e.at.length ? e.at[e.next]! : -1;
    // An opening mark with no closing one is not a copy: the next opening mark is read on its own.
    if (bodyEnd < 0) continue;
    const inner = text.slice(bodyStart, bodyEnd);
    let why: string | null = null;
    let code = inner;
    const at = inner.indexOf(CHANGED_OPEN);
    const close = at < 0 ? -1 : inner.indexOf(COMMENT_CLOSE, at + CHANGED_OPEN.length);
    if (at >= 0 && close >= 0) {
      why = inner.slice(at + CHANGED_OPEN.length, close).replace(/\s+/g, ' ');
      let from = at;
      while (from > 0 && (inner[from - 1] === ' ' || inner[from - 1] === '\t')) from--;
      let to = close + COMMENT_CLOSE.length;
      if (inner[to] === '\r') to++;
      if (inner[to] === '\n') to++;
      code = inner.slice(0, from) + inner.slice(to);
    }
    out.push({ part, taken: m[2]!, now: hashOf(code), why, code: normalise(code) });
    BEGIN_RE.lastIndex = bodyEnd + endMark.length;
  }
  return out;
}

/** A version's text between its two marks: what a builder copies into the app's script. */
export function wrapInMarks(part: string, hash: string, text: string): string {
  return `/* cultivar:begin ${part} ${hash} */\n${normalise(text)}\n/* cultivar:end ${part} */`;
}
