/**
 * @file src/services/cultivar/search.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Finding a part by the situation it is for, said in plain words. A builder's AI asks
 *   "read the files inside a ZIP a person attached" and gets the part whose card says that, in the
 *   card's own words.
 *
 *   THE MATCH IS ON WHAT THE CARD SAYS THE PART IS FOR: its name, its job, when to use it, its
 *   entry points and its field. Never on the part's code: which parts are alike is found by
 *   reading, and a measurement of 500 app versions showed that code measures do not find it.
 *
 *   "DO NOT USE WHEN" NEVER COUNTS FOR A PART. A showpiece's card says "a person reads the figures
 *   every day" exactly where the part must not be used, so a word found only there is no match.
 *   The line is still in every answer, because the builder has to read it before taking the part.
 *
 *   Two words match when they are the same, or when one is the other with a different ending
 *   (attached and attaches, show and shown). The cards are written in English, so a search is too;
 *   the tool's description says so.
 * @structure situationWords · wordsMatch · scoreCard · SearchableCard · CardScore
 * @usage
 *   const s = scoreCard(card, situationWords('show a sales result to an audience with force'));
 *   if (s.fits) rows.push({ ...card, matched: s.matched });
 * @version-history
 *   v1.0.0 — 2026-12-04 — Initial.
 */

/** The card fields a search reads. */
export interface SearchableCard {
  name: string;
  job: string;
  use_when: string;
  not_when: string;
  entry_points: string[];
  domain?: string;
}

export interface CardScore {
  /** Whether enough of the situation's words are in the card for the part to be offered. */
  fits: boolean;
  /** The situation's words found in the card, as the caller wrote them. */
  matched: string[];
  /** Words found only in "do not use when": a reason to read that line with care. */
  only_in_not_when: string[];
  /** Higher is nearer; the order rows are returned in. */
  score: number;
}

/** Words that carry no situation, as one pattern: a constant, with nothing kept between calls. */
const STOP_WORD = new RegExp('^(?:' + ('a an and are as at be by can do for from has have how i in is it its of on or our so that the their them '
  + 'then there this to was we what when where which who will with you your my me need needs want wants should would '
  + 'app apps part parts thing things something some any use used using make makes give gives').split(' ').join('|') + ')$');

/** The words of a text that say something, lower-cased, each once. */
export function situationWords(text: string): string[] {
  const out: string[] = [];
  for (const raw of text.toLowerCase().split(/[^\p{L}\p{N}]+/u)) {
    if (raw.length < 2 || STOP_WORD.test(raw) || out.includes(raw)) continue;
    out.push(raw);
  }
  return out;
}

/** The same word, or the same word with another ending. Words under four letters match only whole. */
export function wordsMatch(a: string, b: string): boolean {
  if (a === b) return true;
  const short = Math.min(a.length, b.length);
  if (short < 4 || Math.abs(a.length - b.length) > 3) return false;
  let same = 0;
  while (same < short && a[same] === b[same]) same++;
  return same >= 4 && same >= short - 1;
}

const has = (words: string[], w: string): boolean => words.some((x) => wordsMatch(x, w));

/**
 * How well one card answers a situation. A word in the job or in "use when" weighs three, in the
 * name or the field two, in an entry point one. The part fits when at least two of the situation's
 * words are in the card and they are at least two fifths of them; a situation of one word fits on
 * that word.
 */
export function scoreCard(card: SearchableCard, situation: string[]): CardScore {
  const job = situationWords(card.job);
  const when = situationWords(card.use_when);
  const name = situationWords(`${card.name} ${card.domain ?? ''}`);
  const entry = situationWords(card.entry_points.join(' '));
  const notWhen = situationWords(card.not_when);
  const matched: string[] = [];
  const onlyNot: string[] = [];
  let score = 0;
  for (const w of situation) {
    const weight = has(job, w) || has(when, w) ? 3 : has(name, w) ? 2 : has(entry, w) ? 1 : 0;
    if (weight > 0) { matched.push(w); score += weight; } else if (has(notWhen, w)) onlyNot.push(w);
  }
  const need = situation.length <= 1 ? 1 : 2;
  const fits = situation.length > 0 && matched.length >= need && matched.length / situation.length >= 0.4;
  return { fits, matched, only_in_not_when: onlyNot, score: score + matched.length / Math.max(1, situation.length) };
}
