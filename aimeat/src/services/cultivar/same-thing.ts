/**
 * @file src/services/cultivar/same-thing.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Which apps wrote the same thing by hand, read from what their builders wrote down
 *   (the Design Book's record of things made by hand, design-book/reasons.ts). Code is never
 *   compared. Three answers come out of one pass over the rows:
 *
 *   - A PAIR: two apps that stand together (one owner, or one closed organism) each wrote the same
 *     thing, and nobody else did. This is what lights an app's sign "the same job elsewhere"
 *     (sign.ts): one part could do the job for both.
 *   - IN MANY: the same thing in three or more apps. That is no sign. A thing every app writes
 *     again is a role of the app builder's kit, not a part, so it goes to the operator as its own
 *     list and lights nothing on an app.
 *   - VARIANTS: two apps that share three or more things are one app in two forms (a test copy, a
 *     next version, a sibling). Neither is "elsewhere" to the other, so they light nothing.
 *
 *   THE RULE WAS MEASURED, not guessed (2026-12-04, a node with 469 rows from 112 apps). The first
 *   rule compared name and description together at three shared words, and lit the sign on 37
 *   apps: 36 of its 73 pairs were one sentence block in nine apps, about 26 were an app and its
 *   own variant, and about six were chance ("card", "map", "facts" in the names). Descriptions
 *   only, at four shared words and 60 % of the shorter one, removed the chance matches.
 * @structure sameJob · sameThings · SAME_RULES · SameJob · SameThings
 * @usage
 *   const map = await sameThings(rows, togetherReader(deps));
 *   map.byApp.get('alice/quotes.html');   // what lights that app's sign
 * @version-history
 *   v1.0.0 — 2026-12-04 — Initial: moved out of sign.ts and measured on real rows.
 */
import type { MadeRow } from '../design-book/reasons.js';
import { situationWords, wordsMatch } from './search.js';

/** The thresholds of the rule, in one place. */
export const SAME_RULES = {
  /** Words two descriptions must share. */
  sharedWords: 4,
  /** And that share of the shorter description's words. */
  share: 0.6,
  /** From this many apps a thing is the kit's, not a part's. */
  manyApps: 3,
  /** From this many shared things two apps are variants of one another. */
  variantThings: 3,
} as const;

export interface SameJob { app: string; name: string; what: string; mine: string }

export interface SameThings {
  /** What lights each app's sign: the other app and both names. */
  byApp: Map<string, SameJob[]>;
  /** Each pair once, for the operator. */
  pairs: Array<{ a: string; b: string; job_a: string; job_b: string }>;
  /** A thing written in three or more apps: the kit's, not a part's. */
  inMany: Array<{ name: string; what: string; apps: string[] }>;
  /** App pairs left out because they share so much that they are one app in two forms. */
  variants: Array<{ a: string; b: string; things: number }>;
}

const shared = (a: string[], b: string[]): number => a.filter((w) => b.some((x) => wordsMatch(w, x))).length;
const sameWords = (wa: string[], wb: string[]): boolean => {
  if (!wa.length || !wb.length) return false;
  const n = shared(wa, wb);
  return n >= SAME_RULES.sharedWords && n / Math.min(wa.length, wb.length) >= SAME_RULES.share;
};

/** Whether two things made by hand are the same job, by the words their builders described them with. */
export function sameJob(a: { what?: string }, b: { what?: string }): boolean {
  return sameWords(situationWords(a.what ?? ''), situationWords(b.what ?? ''));
}

const ownerOf = (appRef: string): string => appRef.slice(0, appRef.indexOf('/'));
const pairKey = (a: string, b: string): string => (a < b ? `${a}|${b}` : `${b}|${a}`);
const PAIRS_MAX = 50;
const SIGN_MATCHES_MAX = 5;

/**
 * One pass over the rows. A thing is counted over EVERY app on the node, so a block nine apps of
 * one owner wrote is the kit's for another owner's two apps as well. A pair lights a sign only for
 * two apps that stand together, which `together` answers; it is asked only for a thing two apps hold.
 */
export async function sameThings(rows: MadeRow[], together: (a: string, b: string) => Promise<boolean>): Promise<SameThings> {
  const words = rows.map((r) => situationWords(r.what ?? ''));
  // Two words match only when their first four letters do (wordsMatch), so the first four letters
  // of each word decide cheaply which of the n² row pairs are worth the full comparison. The record
  // holds at most 500 rows, and one app's page asks for this on every open.
  const starts = words.map((ws) => new Set(ws.map((w) => w.slice(0, 4))));
  const mayMatch = (i: number, j: number): boolean => {
    if (words[i]!.length < SAME_RULES.sharedWords || words[j]!.length < SAME_RULES.sharedWords) return false;
    // Counted per word of the one row, as the full comparison counts, so nothing it would pass is cut here.
    let n = 0;
    for (const w of words[i]!) if (starts[j]!.has(w.slice(0, 4)) && ++n >= SAME_RULES.sharedWords) return true;
    return false;
  };
  // Rows that say the same thing are one thing: a set per thing.
  const parent = rows.map((_, i) => i);
  const find = (i: number): number => { while (parent[i] !== i) { parent[i] = parent[parent[i]!]!; i = parent[i]!; } return i; };
  for (let i = 0; i < rows.length; i++) {
    for (let j = i + 1; j < rows.length; j++) {
      if (rows[i]!.app === rows[j]!.app || !mayMatch(i, j) || find(i) === find(j) || !sameWords(words[i]!, words[j]!)) continue;
      parent[find(i)] = find(j);
    }
  }
  const things = new Map<number, number[]>();
  rows.forEach((_, i) => things.set(find(i), [...(things.get(find(i)) ?? []), i]));

  const out: SameThings = { byApp: new Map(), pairs: [], inMany: [], variants: [] };
  const between = new Map<string, Array<[number, number]>>();
  for (const members of things.values()) {
    const apps = [...new Set(members.map((i) => rows[i]!.app))];
    if (apps.length < 2) continue;
    if (apps.length >= SAME_RULES.manyApps) {
      const first = rows[members[0]!]!;
      out.inMany.push({ name: first.name, what: first.what ?? '', apps: apps.sort() });
      continue;
    }
    if (!(await together(ownerOf(apps[0]!), ownerOf(apps[1]!)))) continue;
    const i = members.find((m) => rows[m]!.app === apps[0])!;
    const j = members.find((m) => rows[m]!.app === apps[1])!;
    const key = pairKey(apps[0]!, apps[1]!);
    between.set(key, [...(between.get(key) ?? []), rows[i]!.app < rows[j]!.app ? [i, j] : [j, i]]);
  }
  out.inMany.sort((x, y) => y.apps.length - x.apps.length || x.name.localeCompare(y.name));

  for (const [key, list] of [...between].sort((x, y) => x[0].localeCompare(y[0]))) {
    const [a, b] = key.split('|') as [string, string];
    if (list.length >= SAME_RULES.variantThings) { out.variants.push({ a, b, things: list.length }); continue; }
    const [i, j] = list[0]!;
    if (out.pairs.length < PAIRS_MAX) out.pairs.push({ a, b, job_a: rows[i]!.name, job_b: rows[j]!.name });
    for (const [x, y] of list) {
      const add = (app: string, mine: number, other: number): void => {
        const cur = out.byApp.get(app) ?? [];
        if (cur.length < SIGN_MATCHES_MAX) cur.push({ app: rows[other]!.app, name: rows[other]!.name, what: rows[other]!.what ?? '', mine: rows[mine]!.name });
        out.byApp.set(app, cur);
      };
      add(a, x, y);
      add(b, y, x);
    }
  }
  return out;
}
