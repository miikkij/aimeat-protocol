/**
 * @file src/services/text-match/purpose-match.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description How well a thing answers a sentence that says what somebody wants to get done. The one
 *   text match of the master directory: every source picks its candidates with it and runDiscovery()
 *   orders the joined answer with it, so an app, a skill, a tool and a note are compared on one scale.
 *
 *   WHY. Six sources each asked for every word of the query, or for the whole query as one piece of
 *   text, and gave each hit the score 0. "Research a company and prepare a tailored environment for
 *   them" therefore found no app and no capability, whatever their descriptions said, while the
 *   node's own tool list, the one source that took a partial match, filled the answer.
 *
 *   THE RULE.
 *   - Words that say nothing about the job (and, a, for, oma, että) are left out, in English, Finnish
 *     and Spanish. A query made only of them is searched with them.
 *   - A word meets its inflected form: "scheduling" and "schedule", "asiakkaalle" and "asiakas". A
 *     looser likeness counts for less.
 *   - A word few candidates have weighs more than a word most of them have, so no list of the words
 *     that are common on one node is needed.
 *   - The name outweighs the tags, the tags outweigh the description, and the description outweighs
 *     the text behind it.
 *   - The query written out in the name comes first: a person who types the name wants that thing.
 *
 *   NO MODEL AND NO COST. It compares words, so it does not translate. An AI that searches gives the
 *   purpose in the person's language and in English in one query: a word that meets nothing lowers
 *   every candidate alike.
 * @structure
 *   - PurposeText — what a candidate is matched on
 *   - purposeQuery(q) — the query's words, or null when it has none
 *   - prepareText(text) — the words of one candidate, kept by a source whose list never changes
 *   - rankByPurpose(items, query, textOf) — every item with its score, best first
 *   - pickByPurpose(items, q, textOf, limit) — what a source answers with
 * @usage
 *   const apps = pickByPurpose(all, ctx.filters.q, a => ({ name: a.manifest.name, lead: a.manifest.description }), limit);
 * @version-history
 *   2026-12-30 — The name, the tags and the description of a candidate are read up to a length, as its body was, and a
 *     field that is no text meets no word: a stored record of 1 MB took 250 ms of every search (security review portion 98).
 *   v1.0.2 — 2026-12-29 — wordsOf, stem and likeness are exported for ./asked-words.ts and the file names of shared folders (security review portion 90).
 *   v1.0.1 — 2026-12-24 — isCommonWord is exported for the comparison of apps (services/app/similar.ts).
 *   v1.0.0 — 2026-12-23 — Initial.
 */
import { INPUT_LIMITS } from '../../models/input-limits.js';

/** What a candidate is matched on, most telling first. */
export interface PurposeText {
  /** Its name, title and id. */
  name: string;
  tags?: readonly string[];
  /** Its description. */
  lead?: string;
  /** The text behind the description; only the start is read (BODY_CHARS). */
  body?: string;
}

/** The words of one candidate, by field. */
export interface PreparedText {
  nameText: string;
  fields: Array<{ weight: number; words: ReadonlySet<string> }>;
}

export interface PurposeQuery {
  words: string[];
  /** The whole query, lowercased and with single spaces. */
  phrase: string;
}

export interface Ranked<T> { item: T; score: number }

const NAME_WEIGHT = 3;
const TAG_WEIGHT = 2;
const LEAD_WEIGHT = 1.5;
const BODY_WEIGHT = 0.5;
/** How much of a long text is read: enough for its opening, and a bound on the work per candidate. */
const BODY_CHARS = 2000;
/** A name here is a title and an id or a key: the longest of each together. */
const NAME_CHARS = INPUT_LIMITS.title + INPUT_LIMITS.key;
/** Three times the 20 tags of 64 characters that a memory write gives a record. */
const TAG_CHARS = 4000;
/** A whole description of the longest kind, so a thing is found by its last word too. */
const LEAD_CHARS = INPUT_LIMITS.description;
/** A query longer than this says nothing more about the job, and each word costs a pass over the text. */
const MAX_WORDS = 24;

const COMMON_WORDS: ReadonlySet<string> = new Set([
  // English
  'a', 'an', 'the', 'to', 'of', 'for', 'and', 'or', 'in', 'on', 'my', 'me', 'i', 'is', 'it', 'its', 'this', 'that', 'these', 'those',
  'with', 'from', 'by', 'at', 'as', 'be', 'are', 'do', 'does', 'can', 'could', 'should', 'would', 'want', 'need', 'some', 'any', 'their',
  'them', 'they', 'he', 'she', 'his', 'her', 'we', 'us', 'our', 'you', 'your', 'please', 'how', 'what', 'which', 'who', 'into', 'so',
  // Finnish
  'ja', 'tai', 'että', 'jotta', 'kun', 'kuin', 'jos', 'on', 'ei', 'en', 'se', 'sen', 'sitä', 'tämä', 'tämän', 'tätä', 'tuo', 'tuon', 'ne', 'niitä',
  'oma', 'oman', 'omaa', 'minä', 'minun', 'mun', 'mulle', 'minulle', 'hän', 'hänen', 'me', 'meidän', 'joku', 'jokin', 'jonkun', 'jotain', 'joka', 'jonka',
  'mikä', 'mitä', 'miten', 'voi', 'voiko', 'voisitko', 'haluan', 'haluaisin', 'pitää', 'pitäisi', 'olisi', 'nyt', 'myös',
  // Spanish
  'el', 'la', 'los', 'las', 'un', 'una', 'unos', 'unas', 'de', 'del', 'al', 'y', 'o', 'que', 'con', 'para', 'por', 'mi', 'mis', 'su', 'sus', 'es', 'se',
  'lo', 'le', 'quiero', 'necesito', 'como', 'cómo', 'qué',
  // The node's own name is on most things here, so it tells none of them apart.
  'aimeat',
]);

/** Whether the word says nothing about a job: a caller that must not search with such words alone asks here. */
export const isCommonWord = (word: string): boolean => COMMON_WORDS.has(word) || word.length <= 1;

/** The words of a text, in lower case. */
export function wordsOf(text: string): string[] {
  return text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];
}

/** The query's words, or null when there is nothing to search with. */
export function purposeQuery(q: string | undefined): PurposeQuery | null {
  const all = [...new Set(wordsOf(q ?? ''))];
  if (all.length === 0) return null;
  const telling = all.filter(w => !COMMON_WORDS.has(w) && w.length > 1);
  return { words: (telling.length ? telling : all).slice(0, MAX_WORDS), phrase: (q ?? '').toLowerCase().replace(/\s+/g, ' ').trim() };
}

/** The start of a text, and nothing for a value that is no text: a stored record can hold any type. */
const start = (raw: unknown, max: number): string => (typeof raw === 'string' ? raw.slice(0, max) : '');

/** The tags one after another, up to TAG_CHARS; the rest of a longer list is not read. */
function tagText(tags: unknown): string {
  if (!Array.isArray(tags)) return '';
  let out = '';
  for (const tag of tags) {
    if (out.length >= TAG_CHARS) break;
    if (typeof tag === 'string') out += `${tag.slice(0, TAG_CHARS)} `;
  }
  return out.slice(0, TAG_CHARS);
}

/** The words of one candidate. A source whose list never changes keeps the answer. */
export function prepareText(text: PurposeText): PreparedText {
  const name = start(text.name, NAME_CHARS);
  return {
    nameText: name.toLowerCase().replace(/\s+/g, ' '),
    fields: [
      { weight: NAME_WEIGHT, words: new Set(wordsOf(name)) },
      { weight: TAG_WEIGHT, words: new Set(wordsOf(tagText(text.tags))) },
      { weight: LEAD_WEIGHT, words: new Set(wordsOf(start(text.lead, LEAD_CHARS))) },
      { weight: BODY_WEIGHT, words: new Set(wordsOf(start(text.body, BODY_CHARS))) },
    ],
  };
}

/** An English ending off, so "scheduling" and "schedules" meet "schedule". */
export function stem(word: string): string {
  return word.length <= 4 ? word : word.replace(/(ings|ing|ies|ed|es|s|e|y)$/, '');
}

function sharedStart(a: string, b: string): number {
  const max = Math.min(a.length, b.length);
  let i = 0;
  while (i < max && a.charCodeAt(i) === b.charCodeAt(i)) i++;
  return i;
}

/**
 * 0 to 1: how surely the query's word and the text's word are the same word. `askedStem` is
 * stem(asked), worked out once per query word: this runs for every word of every candidate.
 * ./asked-words.ts finds its candidates by these same cases; a new case goes there too.
 */
export function likeness(asked: string, askedStem: string, found: string): number {
  if (asked === found) return 1;
  // Every likeness but the last one starts at the first letter, and most words of a text begin with
  // another one. An ending taken off never takes the first letter.
  if (asked.charCodeAt(0) !== found.charCodeAt(0)) return asked.length >= 5 && found.includes(asked) ? 0.5 : 0;
  if (askedStem === stem(found)) return 0.95;
  // The beginning of a word is how a person searches while typing, and a Finnish ending or the rest
  // of a compound follows the word itself.
  if (asked.length >= 3 && found.startsWith(asked)) return 0.85;
  if (found.length >= 4 && asked.startsWith(found) && found.length >= asked.length * 0.5) return 0.8;
  const same = sharedStart(asked, found);
  if (same >= 5 && same >= Math.min(asked.length, found.length) * 0.7) return 0.55;
  if (asked.length >= 5 && found.includes(asked)) return 0.5;
  return 0;
}

/** Per query word, the weight of the best place it was met in; 0 where it was not. */
function meets(query: PurposeQuery, text: PreparedText): number[] {
  return query.words.map(word => {
    const wordStem = stem(word);
    let best = 0;
    for (const { weight, words } of text.fields) {
      if (weight <= best) continue;
      if (words.has(word)) { best = weight; continue; }
      for (const found of words) {
        const value = weight * likeness(word, wordStem, found);
        if (value > best) best = value;
      }
    }
    return best;
  });
}

/** Every item with its score, best first; an item that meets no word has 0. The order is stable. */
export function rankByPurpose<T>(
  items: readonly T[], query: PurposeQuery, textOf: (item: T) => PurposeText | PreparedText,
): Array<Ranked<T> & { met: number }> {
  const rows = items.map(item => {
    const raw = textOf(item);
    const text = 'fields' in raw ? raw : prepareText(raw);
    return { item, nameText: text.nameText, met: meets(query, text) };
  });
  // A word one candidate in a hundred has tells more than a word half of them have.
  const rarity = query.words.map((_, w) => {
    const having = rows.reduce((n, r) => n + (r.met[w]! > 0 ? 1 : 0), 0);
    return having === 0 ? 0 : Math.log(1 + rows.length / having);
  });
  return rows.map(({ item, nameText, met }) => {
    const count = met.filter(m => m > 0).length;
    if (count === 0) return { item, score: 0, met: 0 };
    const sum = met.reduce((n, m, w) => n + m * rarity[w]!, 0);
    // Two of the asked things in one candidate are worth more than one of them met twice as well.
    const breadth = 0.5 + 0.5 * (count / query.words.length);
    const named = nameText === query.phrase ? 100 : query.phrase.length >= 3 && nameText.includes(query.phrase) ? 20 : 0;
    return { item, score: sum * breadth + named, met: count };
  }).sort((a, b) => b.score - a.score);
}

/**
 * What a source answers a query with: the best `limit` items. Without a query, the first `limit` in
 * the order they came in. A query of four telling words or more asks for two of them, so one shared
 * everyday word does not list a thing.
 */
export function pickByPurpose<T>(
  items: readonly T[], q: string | undefined, textOf: (item: T) => PurposeText | PreparedText, limit: number,
): Array<Ranked<T>> {
  const query = purposeQuery(q);
  if (!query) return items.slice(0, limit).map(item => ({ item, score: 0 }));
  const needed = query.words.length >= 4 ? 2 : 1;
  return rankByPurpose(items, query, textOf)
    .filter(r => r.met >= needed)
    .slice(0, limit)
    .map(({ item, score }) => ({ item, score }));
}
