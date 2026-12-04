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
 *   A JOB THE APP'S OWN CODE DOES is marked the same way, above that code, when the builder wrote it
 *   by hand because no part did it:
 *
 *       cultivar:wrote <job> <one sentence about what the code does>
 *
 *   The job's name is chosen after a Cultivar search, which lists the jobs other apps marked, so two
 *   apps that wrote the same job carry the same name. That equality is what the app's sign reads:
 *   a builder's AI read both descriptions and judged them one job (sign.ts, same-thing.ts).
 *
 *   The format was settled in two trial lifts before this file existed, and a command-line tool
 *   outside this repository prints the same hashes; `normalise` and `hashOf` are held to its
 *   output by test/unit/cultivar-marks.test.ts. Change neither without changing both.
 *
 *   The marks are read with `indexOf`, never with one lazy pattern over the whole source: a source
 *   with many opening marks and no closing one would make such a pattern read the text once per
 *   mark. The count of blocks read from one source is capped for the same reason.
 * @structure normalise · hashOf · blocksIn · jobsIn · wrapInMarks · CultivarBlock · WrittenJob · PART_NAME_RE · HASH_RE
 * @usage
 *   const blocks = blocksIn(html);            // every copied part in one source
 *   const jobs = jobsIn(html);                // every job the app's own code does, as marked
 *   const name = hashOf(partText);            // the version's name
 * @version-history
 *   v1.1.0 — 2026-12-04 — jobsIn: the `cultivar:wrote` mark, the source of the same-job sign.
 *   v1.0.0 — 2026-12-04 — Initial.
 */
import { createHash } from 'node:crypto';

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
  const lines = text.replace(/\r\n/g, '\n').split('\n').map((l) => l.replace(/[ \t]+$/, ''));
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
const CHANGED_OPEN = '/* cultivar:changed ';
const COMMENT_CLOSE = ' */';

/** Every copied part in a source text, in the order they stand. */
export function blocksIn(text: string): CultivarBlock[] {
  const out: CultivarBlock[] = [];
  // Part names whose closing mark stands nowhere after a point already searched from: a later
  // opening mark of the same name has none either, so the text is searched once per name.
  const neverCloses = new Set<string>();
  let opened = 0;
  BEGIN_RE.lastIndex = 0;
  for (let m = BEGIN_RE.exec(text); m && out.length < MAX_BLOCKS_PER_SOURCE && opened < MAX_OPENING_MARKS; m = BEGIN_RE.exec(text)) {
    opened++;
    const part = m[1]!;
    if (neverCloses.has(part)) continue;
    const bodyStart = m.index + m[0].length;
    const endMark = `/* cultivar:end ${part} */`;
    const bodyEnd = text.indexOf(endMark, bodyStart);
    // An opening mark with no closing one is not a copy: the next opening mark is read on its own.
    if (bodyEnd < 0) { neverCloses.add(part); continue; }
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

/** One job an app's own code does, as its builder marked it above that code. */
export interface WrittenJob {
  /** The job's name: a part's name shape, and the SAME name another app used for the same job. */
  job: string;
  /** The builder's one sentence about what the code does. */
  what: string;
}

/** How many jobs one source is read for, and how long the sentence of one is kept. */
export const MAX_JOBS_PER_SOURCE = 50;
export const MAX_JOB_SENTENCE = 300;
const WROTE_OPEN = '/* cultivar:wrote ';

/**
 * Every job an app's own code does for which no part was taken, as its builder marked it:
 * `cultivar:wrote <job> <one sentence>` in a block comment of its own, above that code. Read with
 * `indexOf` like the copy marks. A job named twice in one source counts once, the first time.
 */
export function jobsIn(text: string): WrittenJob[] {
  const out: WrittenJob[] = [];
  let from = 0;
  let seen = 0;
  while (out.length < MAX_JOBS_PER_SOURCE && seen < MAX_OPENING_MARKS) {
    const at = text.indexOf(WROTE_OPEN, from);
    if (at < 0) break;
    seen++;
    const start = at + WROTE_OPEN.length;
    const close = text.indexOf(COMMENT_CLOSE, start);
    if (close < 0) break;
    from = close + COMMENT_CLOSE.length;
    const inner = text.slice(start, Math.min(close, start + 64 + 1 + MAX_JOB_SENTENCE * 2)).replace(/\s+/g, ' ').trim();
    const space = inner.indexOf(' ');
    const job = space < 0 ? inner : inner.slice(0, space);
    const what = space < 0 ? '' : inner.slice(space + 1).trim().slice(0, MAX_JOB_SENTENCE);
    if (!PART_NAME_RE.test(job) || !what || out.some((j) => j.job === job)) continue;
    out.push({ job, what });
  }
  return out;
}

/** A version's text between its two marks: what a builder copies into the app's script. */
export function wrapInMarks(part: string, hash: string, text: string): string {
  return `/* cultivar:begin ${part} ${hash} */\n${normalise(text)}\n/* cultivar:end ${part} */`;
}
