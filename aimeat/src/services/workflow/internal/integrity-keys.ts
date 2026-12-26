/**
 * @file src/services/workflow/internal/integrity-keys.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Whether two key templates can name the same record, for the integrity check (integrity.ts; workflow
 *   pipelines plan 5.6, landing L6). Each `{var}` and `*` stands for any text, so a template is a glob, and two globs
 *   meet when some key matches both: a two-row dynamic programme over the two patterns, (|a|+1) x (|b|+1) states.
 *
 *   BOUNDED. A definition is at most what its schema lets through, and a few hundred long templates on each side
 *   made the check of one save take seconds on the event loop (security review of L6, finding 2). So one KeyMatcher
 *   serves one whole check: it turns each template into its pattern once, answers a pair it has computed from a cache,
 *   and counts the pairs and the states it computes. Past MATCH_MAX_PAIRS pairs or MATCH_MAX_STATES states it stops
 *   computing and answers "they may meet" for every pair it would compute (which hides findings and never invents one).
 *   A pair that the literal start, the literal end or plain equality decides is counted too, and is never kept: past
 *   MATCH_MAX_QUICK comparisons in all, every answer is "they may meet". `exhausted` says so in each case, so the check
 *   reports CHECK_TOO_LARGE and decides no refusal on what it did not compute.
 *
 *   Pure: it reads only the strings it is given.
 * @structure MATCH_MAX_PAIRS · MATCH_MAX_STATES · MATCH_MAX_QUICK · KeyMatcher · keysMayMeet
 * @usage const m = new KeyMatcher(); if (!m.meet(read, write)) ...; if (m.exhausted) ...
 * @version-history
 *   v1.1.0 -- 2026-12-23 -- Every comparison counts, and only a pair the dynamic programme compared is kept: pairs decided
 *     by their literal text filled the memory with no limit (F-3e8daf6d77, security review portion 40).
 *   v1.0.0 -- 2026-12-09 -- Moved out of integrity.ts with a pattern cache, a pair cache, a typed-array programme and a
 *     budget (security review of L6, finding 2).
 */

/** The most distinct pairs of templates one check compares. */
export const MATCH_MAX_PAIRS = 20_000;
/** The most states of the dynamic programme one check computes, over all its pairs. */
export const MATCH_MAX_STATES = 50_000_000;
/** The most comparisons one check makes at all, the ones decided by the templates' literal text included. */
export const MATCH_MAX_QUICK = 1_000_000;

interface Pattern { p: string; head: string; tail: string; glob: boolean }

/** A key template as a pattern: every `{var}` is a `*`, and runs of `*` are one. */
function patternOf(t: string): Pattern {
  const p = t.replace(/\{[a-zA-Z0-9_]+\}/g, '*').replace(/\*+/g, '*');
  const star = p.indexOf('*');
  return { p, head: star < 0 ? p : p.slice(0, star), tail: p.slice(p.lastIndexOf('*') + 1), glob: star >= 0 };
}

/** Whether some text matches both globs, `*` being the only wildcard: suffixes of `p` and `q`, the last row first. */
function intersect(p: string, q: string): boolean {
  const P = p.length, Q = q.length;
  // next[j]: whether p[i+1..] and q[j..] meet; cur[j]: whether p[i..] and q[j..] meet.
  let next = new Uint8Array(Q + 1);
  let cur = new Uint8Array(Q + 1);
  for (let i = P; i >= 0; i--) {
    for (let j = Q; j >= 0; j--) {
      let r = 0;
      if (i === P && j === Q) r = 1;
      else if (i < P && p.charCodeAt(i) === 42) r = next[j]! || (j < Q ? cur[j + 1]! : 0);
      else if (j < Q && q.charCodeAt(j) === 42) r = cur[j + 1]! || (i < P ? next[j]! : 0);
      else if (i < P && j < Q && p.charCodeAt(i) === q.charCodeAt(j)) r = next[j + 1]!;
      cur[j] = r;
    }
    const t = next; next = cur; cur = t;
  }
  return next[0] === 1;
}

/** Compares key templates for one check, within its budget (see the file comment). */
export class KeyMatcher {
  /** The pairs the dynamic programme compared. */
  pairs = 0;
  states = 0;
  /** The comparisons decided by the literal text of the two templates, each time one is asked. */
  quick = 0;
  exhausted = false;
  /** The check stopped for its sub-workflows' versions and not for the keys (`stop`). */
  stopped = false;
  private readonly patterns = new Map<string, Pattern>();
  private readonly seen = new Map<string, boolean>();

  constructor(private readonly maxPairs = MATCH_MAX_PAIRS, private readonly maxStates = MATCH_MAX_STATES, private readonly maxQuick = MATCH_MAX_QUICK) {}

  /** The pairs kept in memory: never more than the pairs the dynamic programme compared. */
  get kept(): number { return this.seen.size; }

  /** End the comparing: the check could not read everything the keys are compared with. */
  stop(): void { this.exhausted = true; this.stopped = true; }

  private pattern(t: string): Pattern {
    let p = this.patterns.get(t);
    if (!p) { p = patternOf(t); this.patterns.set(t, p); }
    return p;
  }

  /** Whether some key matches both templates; past a budget, true for every pair that budget is for. */
  meet(a: string, b: string): boolean {
    if (a === b) return true;
    if (this.stopped || this.quick >= this.maxQuick) { this.exhausted = true; return true; }
    this.quick++;
    const x = this.pattern(a), y = this.pattern(b);
    // The literal text before the first `*` and after the last must agree, or no key fits both. A pair decided here
    // is not kept: deciding it again costs less than the memory of it.
    if (!x.head.startsWith(y.head) && !y.head.startsWith(x.head)) return false;
    if (!x.tail.endsWith(y.tail) && !y.tail.endsWith(x.tail)) return false;
    if (!x.glob && !y.glob) return x.p === y.p;
    const id = a < b ? `${a}\u0000${b}` : `${b}\u0000${a}`;
    const hit = this.seen.get(id);
    if (hit !== undefined) return hit;
    const cost = (x.p.length + 1) * (y.p.length + 1);
    if (this.exhausted || this.pairs + 1 > this.maxPairs || this.states + cost > this.maxStates) { this.exhausted = true; return true; }
    this.pairs++;
    this.states += cost;
    const r = intersect(x.p, y.p);
    this.seen.set(id, r);
    return r;
  }
}

/** Whether some key matches both templates, with no budget: for one pair. */
export function keysMayMeet(a: string, b: string): boolean {
  return new KeyMatcher(Infinity, Infinity, Infinity).meet(a, b);
}
