/**
 * @file src/utils/regex-safety.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Keeps a detection rule's regular expression from stopping the node (TARGET-082, the
 *   review of 2026-09-29: a rule pattern ran synchronously on up to 200 kB in the main process, on
 *   the write worker and on the scan request path, so one pattern with a nested repeat hung it).
 *   Two defences, and a caller uses both:
 *
 *   1. unsafeRegexReason(pattern, flags): a conservative static check, run where a policy is
 *      stored (levels.ts validateNodePolicy and validateLayer) and again before a stored rule is
 *      compiled (detect.ts), so a rule stored before the check existed matches nothing instead of
 *      hanging. It refuses three shapes:
 *      - a repeat inside a repeat, such as (a+)+, (a*)* or (\w+\s?)*, unless every pass of the
 *        outer repeat starts with a character that none of the inner repeats can match, which is
 *        what makes (?:\.[a-z0-9-]+)* in the default e-mail rule safe;
 *      - alternatives under a repeat that can start with the same character, such as (a|a)+ or
 *        (\w|\d)+, and an empty alternative under a repeat;
 *      - two repeats of overlapping characters side by side, with only optional parts between
 *        them, such as \d+\d+, .*.* or \w+\s*\w+.
 *      It errs towards refusing: a refused pattern that was safe costs the owner a rewrite, an
 *      accepted pattern that was not costs every write on the node.
 *
 *   2. testWithin(re, text, ms): runs one match with a real time limit. A regular expression in V8
 *      cannot be interrupted from the same thread, but a script run through node:vm with `timeout`
 *      is interrupted by V8's watchdog, and that includes a match in progress (measured
 *      2026-09-29: (a+)+$ on 40 characters stopped at 59 ms with a 50 ms limit; 0.23 ms overhead a
 *      call). This is the backstop for the polynomial shapes the static check lets through: the
 *      default e-mail rule takes 342 ms on 20 000 letters with no @ and 35 s on 200 000, which is
 *      what a base64 image in a JSON value looks like.
 *
 *   3. regexDegree(pattern, flags): the power of the input length that bounds one match of a pattern
 *      the static check passes, so a caller can run a short input natively and a longer one under
 *      testWithin (utils/schema-pattern.ts, for a JSON schema's `pattern`).
 *      regexChoiceFactor(pattern, flags) is the other half of that bound: what the pattern itself
 *      multiplies the work by, whatever the input's length. regexStepBound(pattern, flags) counts the
 *      steps of a pattern with no open repeat directly, so a date or an address is never timed.
 * @structure unsafeRegexReason() · testWithin() · regexDegree() · regexChoiceFactor() · regexStepBound() ·
 *   regexBackReferences() · internal: Ranges, Atom, parser, checks
 * @usage
 *   const why = unsafeRegexReason(rule.pattern, rule.flags); if (why) problems.push(why);
 *   const hit = testWithin(re, text, 25);   // true, false, or null when the limit was reached
 * @version-history
 *   2026-12-26 — regexChoiceFactor() and regexStepBound(): whether a schema pattern runs without a time limit
 *     depends on the choices written in it, and not on the input's length for one of fixed size (portion 76).
 *   2026-12-17 — Moved from services/classification/ to utils/ unchanged; classification/regex-safety.ts
 *     re-exports it, so the classification family and utils/schema-pattern.ts share it without a cycle.
 *   2026-12-17 — regexDegree() and regexBackReferences(), read by utils/schema-pattern.ts, which runs
 *     a JSON schema's `pattern` (secaudit 2026-12, portion 25, F-266b9b6454).
 *   v1.0.2 — 2026-10-27 — The parser throws when a closing character it moves to is missing (\k<, \p{,
 *     \u{, (?< and (? without a closer) and when a pass of alts() or klass() reads nothing, so the check
 *     refuses such a pattern instead of reading it again from the start without end
 *     (secaudit2026oct26, regex-safety.ts:Parser:unterminated-escape-cursor-reset).
 *   v1.0.1 — 2026-09-30 — unsafeRegexReason(): an invalid pattern's reason carries the engine's own
 *     message, and a valid pattern the parser cannot read is logged as a parser gap before it is
 *     refused (aimeat/no-silent-catch, substitutes).
 *   v1.0.0 — 2026-09-29 — Initial (TARGET-082 review, ReDoS).
 */
import vm from 'node:vm';
import { logger } from './logger.js';

// ─── Character sets as code point ranges ────────────────────────────────────────────────────────

type Ranges = Array<[number, number]>;
const MAX_CP = 0x10ffff;

function norm(r: Ranges): Ranges {
  const s = r.filter(([a, b]) => a <= b).sort((x, y) => x[0] - y[0]);
  const out: Ranges = [];
  for (const [a, b] of s) {
    const last = out[out.length - 1];
    if (last && a <= last[1] + 1) last[1] = Math.max(last[1], b);
    else out.push([a, b]);
  }
  return out;
}
const union = (a: Ranges, b: Ranges): Ranges => norm([...a, ...b]);
function complement(r: Ranges): Ranges {
  const out: Ranges = [];
  let next = 0;
  for (const [a, b] of norm(r)) {
    if (a > next) out.push([next, a - 1]);
    next = b + 1;
  }
  if (next <= MAX_CP) out.push([next, MAX_CP]);
  return out;
}
function intersects(a: Ranges, b: Ranges): boolean {
  for (const [x1, x2] of a) for (const [y1, y2] of b) if (x1 <= y2 && y1 <= x2) return true;
  return false;
}

const ALL: Ranges = [[0, MAX_CP]];
const DIGIT: Ranges = [[48, 57]];
const WORD: Ranges = [[48, 57], [65, 90], [95, 95], [97, 122]];
const SPACE: Ranges = norm([[9, 13], [32, 32], [160, 160], [0x1680, 0x1680], [0x2000, 0x200a],
  [0x2028, 0x2029], [0x202f, 0x202f], [0x205f, 0x205f], [0x3000, 0x3000], [0xfeff, 0xfeff]]);
const LINE_ENDS: Ranges = [[10, 10], [13, 13], [0x2028, 0x2029]];

/** Case-insensitive: ASCII letters in both cases, and any non-ASCII as overlapping everything
 *  non-ASCII, because folding outside ASCII is not modelled here (conservative). */
function foldCase(r: Ranges): Ranges {
  const extra: Ranges = [];
  for (const [a, b] of r) {
    const lo = Math.max(a, 65), hi = Math.min(b, 90);
    if (lo <= hi) extra.push([lo + 32, hi + 32]);
    const lo2 = Math.max(a, 97), hi2 = Math.min(b, 122);
    if (lo2 <= hi2) extra.push([lo2 - 32, hi2 - 32]);
    if (b > 127) extra.push([128, MAX_CP]);
  }
  return union(r, extra);
}

// ─── The parsed pattern ─────────────────────────────────────────────────────────────────────────

interface Quant { min: number; max: number }
type Atom =
  | { t: 'set'; set: Ranges; q: Quant }
  | { t: 'group'; alts: Atom[][]; q: Quant; look: boolean; behind?: boolean }
  | { t: 'ref'; q: Quant }
  | { t: 'zero' };

const ONCE: Quant = { min: 1, max: 1 };

class Parser {
  i = 0;
  constructor(private readonly src: string, private readonly flags: string) {}

  private get ci(): boolean { return this.flags.includes('i'); }
  private peek(o = 0): string { return this.src[this.i + o] ?? ''; }
  private cp(): number {
    const c = this.src.codePointAt(this.i) ?? 0;
    this.i += c > 0xffff && this.flags.includes('u') ? 2 : 1;
    return c;
  }
  private lit(c: number): Ranges { return this.ci ? foldCase([[c, c]]) : [[c, c]]; }

  /**
   * The position after the next `closer` from the cursor. Without the u flag `\p{`, `\u{` and `\k<a`
   * are valid patterns with no closer; indexOf then answers -1, and a cursor set to 0 read the pattern
   * again from the start without end. A missing closer throws, and the check refuses the pattern.
   */
  private past(closer: string): number {
    const at = this.src.indexOf(closer, this.i);
    if (at < 0) throw new Error(`no closing ${closer}`);
    return at + 1;
  }

  /** Throws when a pass of a loop read nothing: the loop would otherwise run without end. */
  private advanced(from: number): void {
    if (this.i <= from) throw new Error('the reader did not move');
  }

  alts(): Atom[][] {
    const out: Atom[][] = [[]];
    while (this.i < this.src.length && this.peek() !== ')') {
      const from = this.i;
      if (this.peek() === '|') { this.i++; out.push([]); continue; }
      const a = this.atom();
      if (a) out[out.length - 1]!.push(a);
      this.advanced(from);
    }
    return out;
  }

  private atom(): Atom | null {
    const c = this.peek();
    let a: Atom;
    if (c === '(') a = this.group();
    else if (c === '[') a = { t: 'set', set: this.klass(), q: ONCE };
    else if (c === '.') { this.i++; a = { t: 'set', set: this.flags.includes('s') ? ALL : complement(LINE_ENDS), q: ONCE }; }
    else if (c === '^' || c === '$') { this.i++; a = { t: 'zero' }; }
    else if (c === '\\') a = this.escape();
    else a = { t: 'set', set: this.lit(this.cp()), q: ONCE };
    const q = this.quant();
    if (q && a.t !== 'zero') a.q = q;
    return a;
  }

  private quant(): Quant | null {
    const c = this.peek();
    let q: Quant | null = null;
    if (c === '*') { this.i++; q = { min: 0, max: Infinity }; }
    else if (c === '+') { this.i++; q = { min: 1, max: Infinity }; }
    else if (c === '?') { this.i++; q = { min: 0, max: 1 }; }
    else if (c === '{') {
      const m = /^\{(\d+)(,(\d*))?\}/.exec(this.src.slice(this.i));
      if (m) {
        this.i += m[0].length;
        const min = Number(m[1]);
        q = { min, max: m[2] === undefined ? min : m[3] ? Number(m[3]) : Infinity };
      }
    }
    if (q && this.peek() === '?') this.i++;   // lazy: the same search space
    return q;
  }

  private group(): Atom {
    this.i++;   // (
    let look = false;
    let behind = false;
    if (this.peek() === '?') {
      const rest = this.src.slice(this.i + 1);
      if (rest.startsWith('=') || rest.startsWith('!')) { look = true; this.i += 2; }
      else if (rest.startsWith('<=') || rest.startsWith('<!')) { look = true; behind = true; this.i += 3; }
      else if (rest.startsWith('<')) this.i = this.past('>');
      else this.i = this.past(':');   // (?: and the (?i:) modifiers
    }
    const alts = this.alts();
    this.i++;   // )
    return { t: 'group', alts, q: ONCE, look, ...(behind ? { behind } : {}) };
  }

  /** One escape outside a class: a set, a zero-width assertion or a back reference. */
  private escape(): Atom {
    this.i++;   // backslash
    const c = this.peek();
    if (c === 'b' || c === 'B') { this.i++; return { t: 'zero' }; }
    if (/[1-9]/.test(c)) { while (/\d/.test(this.peek())) this.i++; return { t: 'ref', q: ONCE }; }
    if (c === 'k' && this.peek(1) === '<') { this.i = this.past('>'); return { t: 'ref', q: ONCE }; }
    return { t: 'set', set: this.escapeSet(false), q: ONCE };
  }

  /** The set of one escape (the backslash already read). In a class, \b is a backspace. */
  private escapeSet(inClass: boolean): Ranges {
    const c = this.src[this.i++] ?? '';
    switch (c) {
      case 'd': return DIGIT;
      case 'D': return complement(DIGIT);
      case 'w': return this.ci ? foldCase(WORD) : WORD;
      case 'W': return complement(WORD);
      case 's': return SPACE;
      case 'S': return complement(SPACE);
      case 't': return [[9, 9]];
      case 'n': return [[10, 10]];
      case 'v': return [[11, 11]];
      case 'f': return [[12, 12]];
      case 'r': return [[13, 13]];
      case '0': return [[0, 0]];
      case 'b': return inClass ? [[8, 8]] : ALL;
      case 'p': case 'P':
        if (this.peek() === '{') this.i = this.past('}');
        return ALL;   // a Unicode property: taken as overlapping everything (conservative)
      case 'c': { const x = this.src.charCodeAt(this.i++); return [[x % 32, x % 32]]; }
      case 'x': { const h = parseInt(this.src.slice(this.i, this.i + 2), 16); this.i += 2; return this.lit(h); }
      case 'u': {
        if (this.peek() === '{') {
          const next = this.past('}');
          const h = parseInt(this.src.slice(this.i + 1, next - 1), 16);
          this.i = next;
          return this.lit(h);
        }
        const h = parseInt(this.src.slice(this.i, this.i + 4), 16);
        this.i += 4;
        return this.lit(h);
      }
      default: {
        this.i--;
        return this.lit(this.cp());
      }
    }
  }

  private klass(): Ranges {
    this.i++;   // [
    const negate = this.peek() === '^';
    if (negate) this.i++;
    let set: Ranges = [];
    // In JavaScript a `]` right after `[` closes the class (an empty class), so no special case.
    while (this.i < this.src.length && this.peek() !== ']') {
      const from = this.i;
      const lo = this.classAtom();
      this.advanced(from);
      if (this.peek() === '-' && this.peek(1) !== ']' && this.peek(1) !== '' && lo.length === 1 && lo[0]![0] === lo[0]![1]) {
        this.i++;
        const hi = this.classAtom();
        if (hi.length === 1 && hi[0]![0] === hi[0]![1]) {
          const r: Ranges = [[lo[0]![0], hi[0]![0]]];
          set = union(set, this.ci ? foldCase(r) : r);
          continue;
        }
        set = union(set, union(lo, union(hi, [[45, 45]])));
        continue;
      }
      set = union(set, lo);
    }
    this.i++;   // ]
    return negate ? complement(set) : set;
  }

  private classAtom(): Ranges {
    if (this.peek() === '\\') { this.i++; return this.escapeSet(true); }
    return this.lit(this.cp());
  }
}

// ─── The checks ─────────────────────────────────────────────────────────────────────────────────

const zeroWidth = (a: Atom) => a.t === 'zero' || (a.t === 'group' && a.look);
const quantOf = (a: Atom): Quant => (a.t === 'zero' ? { min: 0, max: 0 } : a.q);

/** Every character the atom may consume anywhere. */
function allOf(a: Atom): Ranges {
  if (a.t === 'set') return a.set;
  if (a.t === 'ref') return ALL;
  if (a.t === 'zero' || a.look) return [];
  return a.alts.flat().reduce<Ranges>((acc, x) => union(acc, allOf(x)), []);
}

function nullable(a: Atom): boolean {
  if (a.t === 'zero' || a.t === 'ref') return true;
  if (a.q.min === 0) return true;
  if (a.t === 'set') return false;
  if (a.look) return true;
  return a.alts.some(seq => seq.every(nullable));
}

/** The characters a sequence may start with: the leading atoms up to the first that cannot be empty. */
function firstOfSeq(seq: Atom[]): Ranges {
  let out: Ranges = [];
  for (const a of seq) {
    if (zeroWidth(a)) continue;
    out = union(out, firstOf(a));
    if (!nullable(a)) return out;
  }
  return ALL;   // the sequence can match nothing, so whatever follows it comes first
}

function firstOf(a: Atom): Ranges {
  if (a.t === 'set') return a.set;
  if (a.t === 'ref') return ALL;
  if (a.t === 'zero' || a.look) return [];
  return a.alts.reduce<Ranges>((acc, seq) => union(acc, firstOfSeq(seq)), []);
}

/** The atoms inside a group, at any depth, whose length varies: the inner repeats. */
function innerVariables(alts: Atom[][], out: Atom[] = []): Atom[] {
  for (const a of alts.flat()) {
    if (a.t === 'zero') continue;
    if (a.t === 'group' && a.look) continue;
    if (a.t === 'ref' || a.q.min !== a.q.max) out.push(a);
    if (a.t === 'group') innerVariables(a.alts, out);
  }
  return out;
}

const NESTED = 'can take exponential time: it repeats something that itself repeats, as (a+)+ or (\\w+\\s?)* do. '
  + 'Start each pass of the outer repeat with a character the inner repeat cannot match, as (?:\\.[a-z0-9-]+)* does, or use a keyword rule.';
const OVERLAP = 'can take exponential time: alternatives under a repeat can start with the same character, as (a|a)+ or (\\w|\\d)+ do. '
  + 'Make each alternative start with a different character, or use a keyword rule.';
const ADJACENT = 'can take a very long time: two repeats of the same characters stand side by side, as \\d+\\d+ or \\w+\\s*\\w+ do. '
  + 'Put a character between them that the first cannot match, or merge them into one repeat.';

function checkGroup(g: Extract<Atom, { t: 'group' }>): string | null {
  if (g.look || g.q.max <= 1) return null;
  // The character each pass must start with, when an alternative starts with one exactly once.
  const heads = g.alts.map(seq => {
    const head = seq.find(a => !zeroWidth(a));
    return head && head.t === 'set' && head.q.min === 1 && head.q.max === 1 ? head.set : null;
  });
  if (g.alts.length > 1) {
    if (heads.some(h => !h)) return OVERLAP;
    for (let i = 0; i < heads.length; i++) {
      for (let j = i + 1; j < heads.length; j++) if (intersects(heads[i]!, heads[j]!)) return OVERLAP;
    }
  }
  const inner = innerVariables(g.alts);
  if (inner.length === 0) return null;
  if (heads.some(h => !h)) return NESTED;
  const starts = heads.reduce<Ranges>((acc, h) => union(acc, h!), []);
  for (const v of inner) {
    if (v.t !== 'set' || intersects(v.set, starts)) return NESTED;
  }
  return null;
}

function checkSeq(seq: Atom[]): string | null {
  let open: Ranges | null = null;
  for (const a of seq) {
    if (zeroWidth(a)) continue;
    const q = quantOf(a);
    if (q.max === Infinity) {
      if (open && intersects(open, firstOf(a))) return ADJACENT;
      open = union(open ?? [], allOf(a));
    } else if (q.min > 0 && !nullable(a)) {
      open = null;   // a part that must match stands between two repeats
    }
  }
  return null;
}

function walk(alts: Atom[][]): string | null {
  for (const seq of alts) {
    const s = checkSeq(seq);
    if (s) return s;
    for (const a of seq) {
      if (a.t !== 'group') continue;
      const g = checkGroup(a) ?? walk(a.alts);
      if (g) return g;
    }
  }
  return null;
}

/** The longest pattern a detection rule may have; levels.ts stores at most the same. */
const MAX_PATTERN = 1000;

/**
 * Why a detection rule's pattern may not run on this node, as a sentence, or null when it may.
 * Conservative: a pattern it cannot read with certainty is refused rather than run.
 */
export function unsafeRegexReason(pattern: string, flags = ''): string | null {
  if (typeof pattern !== 'string' || !pattern) return 'is empty.';
  if (pattern.length > MAX_PATTERN) return `is longer than ${MAX_PATTERN} characters.`;
  if (!/^[imsu]*$/.test(flags)) return 'uses a flag other than i, m, s and u.';
  try {
    new RegExp(pattern, flags);
  } catch (e) {
    // The engine's own words say what is wrong with the pattern, so the person who wrote it can fix it.
    return `is not a valid regular expression (${(e as Error).message}).`;
  }
  let alts: Atom[][];
  try {
    const p = new Parser(pattern, flags);
    alts = p.alts();
    if (p.i < pattern.length) return 'could not be read by the safety check, so it is not run.';
  } catch (e) {
    // The engine accepted the pattern and this parser did not: a gap in the parser, worth a line in
    // the log. The pattern is refused (fail closed), never run.
    logger.warn('classification: the regex safety check could not read a valid pattern', {
      length: pattern.length, flags, error: (e as Error).message,
    });
    return 'could not be read by the safety check, so it is not run.';
  }
  return walk(alts);
}

// ─── How fast the work of a match can grow ──────────────────────────────────────────────────────

/** Every atom inside `alts`, at any depth, whose length varies (lookarounds included): each counts. */
function variablesWithin(alts: Atom[][]): number {
  let n = 0;
  for (const a of alts.flat()) {
    if (a.t === 'zero') continue;
    if (a.t === 'ref' || a.q.min !== a.q.max) n++;
    if (a.t === 'group') n += variablesWithin(a.alts);
  }
  return n;
}

/** The characters that can come right after atom `i` of `seq`: the first of the rest, up to one that must match. */
function nextOf(seq: Atom[], i: number): Ranges {
  let out: Ranges = [];
  for (const a of seq.slice(i + 1)) {
    if (zeroWidth(a)) continue;
    out = union(out, firstOf(a));
    if (!nullable(a)) return out;
  }
  return out;   // the end of the pattern: no character follows
}

/**
 * The power of the input length that bounds the work of one match, for a pattern unsafeRegexReason
 * lets through, or null when the pattern cannot be read. That check refuses the exponential shapes;
 * a pattern it passes can still be polynomial (`.*a.*a.*b` took 24 s on 1 024 characters, measured
 * 2026-12-17), and the power is what tells a caller how long an input may run without a time limit.
 *
 * Conservative: one for the scan, one more when the pattern is not anchored at its start (each start
 * is tried), and one per part of varying length, except a repeat of the top-level sequence whose
 * characters none of the next characters share (`[^@]+@`): it cannot give back anything the next
 * part could use, so its retreat adds to the work instead of multiplying it.
 */
export function regexDegree(pattern: string, flags = ''): number | null {
  let alts: Atom[][];
  try {
    const p = new Parser(pattern, flags);
    alts = p.alts();
    if (p.i < pattern.length) return null;
  } catch (e) {
    logger.debug('regex-safety: the degree of a pattern could not be read', { length: pattern.length, error: (e as Error).message });
    return null;
  }
  // Anchored: one alternative that starts with `^`, and no m flag (with it, every line start is a start).
  const single = alts.length === 1;
  const anchored = single && !flags.includes('m') && pattern.startsWith('^');
  let degree = 1 + (anchored ? 0 : 1);
  for (const seq of alts) {
    seq.forEach((a, i) => {
      if (a.t === 'zero') return;
      if (a.t === 'ref') { degree++; return; }
      if (a.t === 'group') {
        const retreatAdds = single && !a.look && !intersects(firstOf(a), nextOf(seq, i));
        if (a.q.min !== a.q.max && !retreatAdds) degree++;
        degree += variablesWithin(a.alts);
        return;
      }
      if (a.q.min === a.q.max) return;
      if (single && !intersects(a.set, nextOf(seq, i))) return;
      degree++;
    });
  }
  return degree;
}

// ─── How many ways one place of the input can match ─────────────────────────────────────────────

/**
 * What a part of a pattern adds to the work beside the input length: `ways`, the number of ways it can
 * match from one position that the rest of the pattern may each be tried after, and `cost`, the
 * factor on the work of one entry into it (never less than `ways`).
 */
interface Load { ways: number; cost: number }

const LIGHT: Load = { ways: 1, cost: 1 };

/** The characters that can come after a part whose rest is `seq`, `after` once `seq` is passed. ALL
 *  when a lookaround or a back reference stands there: it does work of its own before a character decides. */
function comingAfter(seq: Atom[], after: Ranges): Ranges {
  let out: Ranges = [];
  for (const a of seq) {
    if (a.t === 'zero') continue;
    if (a.t === 'ref' || (a.t === 'group' && a.look)) return ALL;
    out = union(out, a.t === 'set' ? a.set : a.alts.reduce<Ranges>((acc, s) => union(acc, comingAfter(s, [])), []));
    if (!nullable(a)) return out;
  }
  return union(out, after);
}

/** The atoms as one set per position, as far as that is fixed, then the characters after them. */
function positions(seq: Atom[], after: Ranges): Ranges[] {
  const out: Ranges[] = [];
  for (const [i, a] of seq.entries()) {
    if (a.t === 'zero') continue;
    if (a.t !== 'set' || a.q.min !== a.q.max || a.q.min > 64 || out.length > 256) {
      out.push(comingAfter(seq.slice(i), after));
      return out;
    }
    for (let n = 0; n < a.q.min; n++) out.push(a.set);
  }
  out.push(after);
  return out;
}

/** Whether at most one of the two can lead to a match: a position both reach has no character in common. */
function exclusive(a: Ranges[], b: Ranges[]): boolean {
  for (let i = 0; i < Math.min(a.length, b.length); i++) if (!intersects(a[i]!, b[i]!)) return true;
  return false;
}

/** The fewest characters the alternatives consume, the largest of them. */
function fixedLength(alts: Atom[][]): number {
  return Math.max(0, ...alts.map(seq => seq.reduce((n, a) => {
    if (zeroWidth(a) || a.t === 'zero' || a.t === 'ref') return n;
    return n + a.q.min * (a.t === 'set' ? 1 : fixedLength(a.alts));
  }, 0)));
}

/** Where a part stands: what follows it, whether a repeat runs it, whether it is read right to left. */
interface Place { after: Ranges; repeated: boolean; behind: boolean }

/**
 * Whether part `i` of a repeated sequence, whose length varies, can end one pass in more than one place.
 * It cannot when the characters after it are not its own, or when only a fixed text follows it and the
 * next pass starts with a character neither of them holds: that character's place decides the end.
 */
function endsVary(seq: Atom[], i: number, set: Ranges, place: Place): boolean {
  if (place.behind) return true;
  const rest = seq.slice(i + 1);
  if (!intersects(set, comingAfter(rest, place.after))) return false;
  return !rest.every(a => a.t === 'zero' || (a.t === 'set' && a.q.min === a.q.max && !intersects(a.set, place.after)))
    || intersects(set, place.after);
}

/** The most texts a part is written out as, and the most characters of one. */
const MAX_SHAPES = 32;
const MAX_SHAPE_LENGTH = 64;

/**
 * The alternatives written out: one set per position for each way of taking the optional parts, the
 * bounded repeats and the inner alternatives. Null when a part is open, looks around or refers back, or
 * when there are more than MAX_SHAPES of them.
 */
function shapesOf(alts: Atom[][]): Ranges[][] | null {
  const out: Ranges[][] = [];
  for (const seq of alts) {
    let shapes: Ranges[][] = [[]];
    for (const a of seq) {
      if (a.t === 'zero') continue;
      if (a.t === 'ref' || (a.t === 'group' && a.look) || a.q.max > MAX_SHAPE_LENGTH) return null;
      const one = a.t === 'set' ? [[a.set]] : shapesOf(a.alts);
      if (!one) return null;
      let passes = shapes;
      let ended: Ranges[][] = a.q.min === 0 ? shapes : [];
      for (let n = 1; n <= a.q.max; n++) {
        if (passes.length * one.length + ended.length > MAX_SHAPES) return null;
        passes = passes.flatMap(s => one.map(o => [...s, ...o]));
        if (passes.some(s => s.length > MAX_SHAPE_LENGTH)) return null;
        if (n >= a.q.min) ended = [...ended, ...passes];
      }
      shapes = ended;
    }
    out.push(...shapes);
    if (out.length > MAX_SHAPES) return null;
  }
  return out;
}

/** Of texts that each lead on in `weights[i]` ways, the most one input can lead on in: those no position tells apart. */
function together(texts: Ranges[][], weights: number[]): number {
  return Math.max(1, ...weights.map((w, i) => weights.reduce((n, other, j) => (i === j || exclusive(texts[i]!, texts[j]!) ? n : n + other), w)));
}

/**
 * How many ways through the alternatives one input can take and still have its next character fit:
 * `[1-9]?\d|1\d\d|25[0-5]` before a dot is one, because the place of the dot says which. Null when the
 * alternatives cannot be written out or are read right to left.
 */
function waysPast(alts: Atom[][], place: Place): number | null {
  const shapes = place.behind ? null : shapesOf(alts);
  return shapes && together(shapes.map(s => [...s, place.after]), shapes.map(() => 1));
}

function seqLoad(seq: Atom[], place: Place): Load {
  let ways = 1;
  let cost = 1;
  seq.forEach((a, i) => {
    let one = LIGHT;
    if (a.t === 'group') one = groupLoad(a, { ...place, after: comingAfter(seq.slice(i + 1), place.after) });
    else if (a.t === 'set' && a.q.min !== a.q.max && place.repeated && endsVary(seq, i, a.set, place)) {
      const w = Math.min(a.q.max - a.q.min + 1, MAX_PATTERN * MAX_PATTERN);
      one = { ways: w, cost: w };
    }
    cost = Math.max(cost, one.cost);
    ways *= one.ways;
  });
  return { ways, cost: ways * cost };
}

function groupLoad(g: Extract<Atom, { t: 'group' }>, place: Place): Load {
  const behind = place.behind || g.behind === true;
  const many = g.q.max > 1;
  const again = many ? comingAfter([g], []) : [];
  const inside: Place = { after: g.look ? [] : union(again, place.after), repeated: place.repeated || many, behind };
  const loads = g.alts.map(seq => seqLoad(seq, inside));
  const cost = Math.max(1, ...loads.map(l => l.cost));
  const emptyPasses = nullable({ ...g, q: ONCE }) ? Math.max(1, g.q.min) : 1;
  // A lookaround gives one answer and is not entered again from behind; under a repeat it reads its
  // own text once for each pass.
  if (g.look) return { ways: 1, cost: cost * emptyPasses * (inside.repeated ? Math.max(1, fixedLength(g.alts)) : 1) };
  const ways = behind
    ? Math.max(1, loads.reduce((n, l) => n + l.ways, 0))
    : Math.min(together(g.alts.map(seq => positions(seq, inside.after)), loads.map(l => l.ways)), waysPast(g.alts, inside) ?? Infinity);
  const all = ways === 1 ? 1 : ways ** Math.max(1, g.q.max);
  return { ways: all, cost: all * cost * emptyPasses };
}

/**
 * The factor on regexDegree's bound that comes from the pattern itself and not from the input's length:
 * the product of the choices that can each match the same text (`(?:a|[ab])` written forty times is
 * 2^40) and of counted repeats round a part that consumes nothing. Infinity when an open repeat runs
 * such a choice, 1 for an ordinary pattern (alternatives that no text can match together, `item|image`,
 * or that the next character tells apart are one choice), and null when the pattern cannot be read.
 */
export function regexChoiceFactor(pattern: string, flags = ''): number | null {
  try {
    const p = new Parser(pattern, flags);
    const alts = p.alts();
    if (p.i < pattern.length) return null;
    // The alternatives of the whole pattern are tried one after another, so the heaviest decides.
    const factor = Math.max(...alts.map(seq => seqLoad(seq, { after: [], repeated: false, behind: false }).cost));
    return Number.isNaN(factor) ? Infinity : factor;
  } catch (e) {
    logger.debug('regex-safety: the choices of a pattern could not be read', { length: pattern.length, error: (e as Error).message });
    return null;
  }
}

// ─── The most steps of one match, whatever the input's length ───────────────────────────────────

/** `ways`: the ends of a part the rest is tried after. `steps`: what one entry into the part costs. */
interface Steps { ways: number; steps: number }

const UNBOUNDED: Steps = { ways: Infinity, steps: Infinity };
/** Past this many the bound is of no use to a caller, and the count stops. */
const MAX_STEPS = 1_000_000;

function seqSteps(seq: Atom[], place: Place, size: number): Steps {
  let ways = 1;
  let steps = 0;
  for (const [i, a] of seq.entries()) {
    const one = atomSteps(a, { ...place, after: comingAfter(seq.slice(i + 1), place.after) }, size);
    steps += ways * one.steps;
    ways *= one.ways;
    if (!(steps <= MAX_STEPS && ways <= MAX_STEPS)) return UNBOUNDED;
  }
  return { ways, steps };
}

/** An end that the next character does not fit still costs up to `size` steps: each optional part after it is tried. */
function atomSteps(a: Atom, place: Place, size: number): Steps {
  if (a.t === 'zero') return { ways: 1, steps: 1 };
  if (a.t === 'ref' || a.q.max > MAX_STEPS) return UNBOUNDED;
  const { min, max } = a.q;
  if (a.t === 'set') {
    const ends = max - min + 1;
    return { ways: place.behind || intersects(a.set, place.after) ? ends : 1, steps: max + ends * size };
  }
  const behind = place.behind || a.behind === true;
  const again = max > 1 ? comingAfter([a], []) : [];
  const inside: Place = { after: a.look ? [] : union(again, place.after), repeated: place.repeated || max > 1, behind };
  const loads = a.alts.map(seq => seqSteps(seq, inside, size));
  const steps = loads.reduce((n, l) => n + l.steps, size);
  // A lookaround gives one answer: nothing is tried again inside it.
  if (a.look) return { ways: 1, steps: Math.max(1, max) * steps };
  const each = behind
    ? loads.reduce((n, l) => n + l.ways, 0)
    : Math.min(together(a.alts.map(seq => positions(seq, inside.after)), loads.map(l => l.ways)), waysPast(a.alts, inside) ?? Infinity);
  // After each pass the next character says whether another pass or the rest follows, or both may.
  const once: Atom = { ...a, q: ONCE };
  const decided = !behind && !nullable(once) && !intersects(firstOf(once), place.after);
  let total = 0;
  let ends = min === 0 ? 1 : 0;
  let paths = 1;
  for (let n = 1; n <= max; n++) {
    total += paths * steps;
    paths *= each;
    if (n >= min) ends += paths;
    if (!(total <= MAX_STEPS && ends <= MAX_STEPS)) return UNBOUNDED;
  }
  return { ways: Math.max(1, decided ? paths : ends), steps: total + size };
}

/**
 * The most steps one match of the pattern takes from one start, whatever the input's length, or
 * Infinity when a part is open (`+`, `*`), refers back or cannot be read, or when the count passes
 * MAX_STEPS. regexDegree counts each optional part as a power of the input's length, which is far too
 * much for a pattern of fixed size: an address or a date with a time takes some hundred steps on any input.
 */
export function regexStepBound(pattern: string, flags = ''): number {
  try {
    const p = new Parser(pattern, flags);
    const alts = p.alts();
    if (p.i < pattern.length) return Infinity;
    const count = (as: Atom[][]): number => as.flat().reduce((n, a) => n + 1 + (a.t === 'group' ? count(a.alts) : 0), 0);
    const size = 1 + count(alts);
    return alts.reduce((n, seq) => n + seqSteps(seq, { after: [], repeated: false, behind: false }, size).steps, 1);
  } catch (e) {
    logger.debug('regex-safety: the steps of a pattern could not be counted', { length: pattern.length, error: (e as Error).message });
    return Infinity;
  }
}

/** How many back references a pattern holds, or null when it cannot be read. */
export function regexBackReferences(pattern: string, flags = ''): number | null {
  try {
    const p = new Parser(pattern, flags);
    const alts = p.alts();
    if (p.i < pattern.length) return null;
    const count = (as: Atom[][]): number => as.flat().reduce((n, a) => n + (a.t === 'ref' ? 1 : a.t === 'group' ? count(a.alts) : 0), 0);
    return count(alts);
  } catch (e) {
    logger.debug('regex-safety: the back references of a pattern could not be read', { length: pattern.length, error: (e as Error).message });
    return null;
  }
}

// ─── A match with a time limit ──────────────────────────────────────────────────────────────────

type Box = { __r?: RegExp; __s?: string };
const MATCH = new vm.Script('__r.lastIndex = 0; __r.test(__s)', { filename: 'classification-rule-match' });
const box: Box = {};
const ctx: vm.Context = vm.createContext(box);
// The first run of the script in a fresh context costs tens of milliseconds (measured 2026-09-29:
// a 33-character IBAN match timed out at 25 ms on the first call). Paid here, at import, so no
// rule's time limit is spent on it.
box.__r = /a/;
box.__s = 'a';
MATCH.runInContext(ctx, { timeout: 5000 });
box.__r = undefined;
box.__s = undefined;

/**
 * One `re.test(text)` that stops after `ms` milliseconds. Answers true or false, or null when the
 * limit was reached before the match finished. Anything else the match throws is rethrown.
 */
export function testWithin(re: RegExp, text: string, ms: number): boolean | null {
  box.__r = re;
  box.__s = text;
  try {
    return MATCH.runInContext(ctx, { timeout: Math.max(1, Math.ceil(ms)) }) === true;
  } catch (e) {
    if ((e as { code?: string }).code === 'ERR_SCRIPT_EXECUTION_TIMEOUT') return null;
    throw e;
  } finally {
    box.__r = undefined;
    box.__s = undefined;
  }
}
