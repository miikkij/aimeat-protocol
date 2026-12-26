/**
 * @file src/services/kyc/screening/internal/match.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Name screening of one customer (a person or a legal entity) against parsed
 *   targeted-financial-sanctions lists (lists.ts), for customer due diligence under Regulation (EU)
 *   2024/1624 (AMLR). Pure: no I/O, no storage, no dependency beyond the standard library.
 *
 *   SCORING. Every subject name and alias is compared with every name of every entry of the same
 *   kind, after normaliseName (diacritics stripped, transliteration variants folded, punctuation
 *   dropped; for entities also the legal-form tokens):
 *   - equal normalised strings score 1 ("name exact");
 *   - the same token multiset in another order scores 0.97 ("name tokens reordered");
 *   - otherwise the Jaro-Winkler similarity of the sorted-token strings ("name similar 0.93").
 *   For a person with a birth date, an equal full date raises the score to at least 0.99 when the
 *   name already reached the threshold, and a birth year that matches none of the listed ones
 *   lowers it by 0.15. Only the best name pair per entry is kept, and only scores at or above the
 *   threshold (default 0.88) are returned. A hit is a candidate for a person to review, never a
 *   decision.
 *
 *   SPEED. A list is prepared once (normalised names, sorted tokens, a bitmask of the tokens' first
 *   letters) and the prepared form is cached by source and version in a module-level Map holding at
 *   most PREPARED_CACHE_MAX lists. A name pair is scored only when the two first-letter masks share
 *   at least half of the smaller mask's bits, which skips most of the list before Jaro-Winkler runs,
 *   and only when the highest score the two names' character counts allow reaches the threshold
 *   (jwUpperBound, exact: it skips no pair that could be a hit).
 *
 *   TWO FUNCTIONS. screen() is the whole-name comparison above. screenSubject() is what a customer card
 *   is screened with, and it never loses a listed person without a word:
 *   - it also compares the names part by part (name-parts.ts), so a part that is missing, added or
 *     spelled in another way gives a hit, "name parts equal, 1 missing or added";
 *   - a birth year that differs lowers the score and is said on the hit; it never removes the hit, since
 *     the year comes from the customer and one wrong digit is no ground to clear anyone;
 *   - it answers `compared: false` when no name of the subject is in Latin letters. The lists give every
 *     name in Latin letters and few in another script, so "no hit" would say nothing there.
 * @structure Subject · Hit · ScreenOptions · LEGAL_FORM_TOKENS · normaliseName · jaroWinkler ·
 *   screen · SubjectScreening · screenSubject · _clearScreeningCache (test seam)
 * @usage const { hits, compared } = screenSubject({ kind: 'person', name: 'Ivan Petrovski', birthDate: '1971-04-12' }, [euList, unList]);
 * @version-history
 *   v1.2.0 — 2026-12-23 — screenSubject for the customer cards: part-by-part comparison, a differing
 *     birth year keeps the hit, a name in another script is not compared (security review portion 44,
 *     F-7629658bdc, F-1599a2d2e4, F-b9a5756897). normaliseName drops invisible characters and the
 *     modifier letters that transliterations write for ayn and hamza.
 *   v1.1.0 — 2026-12-11 — jwUpperBound: a pair whose character counts cannot reach the threshold is
 *     not scored. A card whose names start with every letter had every listed name scored, seconds per
 *     save (secaudit2026nov23 round 1, services/kyc/screening/internal/match.ts:screen:p).
 *   v1.0.0 — 2026-11-19 — Initial.
 */
import { countryCode } from '../../internal/country.js';
import type { SanctionsEntry, SanctionsList, SanctionsSource } from './lists.js';
import { buildPartsIndex, findByParts, isLatinOnly, type PartsIndex } from './name-parts.js';

/** The customer being screened. */
export interface Subject {
  kind: 'person' | 'entity';
  name: string;
  aliases?: string[];
  /** YYYY or YYYY-MM-DD. Read only for persons. */
  birthDate?: string;
  /** ISO2 or a country name. Reported as a reason when a listed country equals it; not scored. */
  country?: string;
}

/** One candidate match of the subject against one list entry. */
export interface Hit {
  source: SanctionsSource;
  id: string;
  kind: 'person' | 'entity';
  /** The subject's name or alias that matched, as given. */
  matchedName: string;
  /** The entry's name that matched, as written in the list. */
  listedName: string;
  /** 0..1, rounded to three decimals. */
  score: number;
  /** Why the score is what it is, e.g. 'name exact', 'name similar 0.93', 'birth year differs'. */
  reasons: string[];
  programme: string;
}

/** Options for screen(). */
export interface ScreenOptions {
  /** The lowest score returned. Default DEFAULT_THRESHOLD. */
  threshold?: number;
}

/** The default lowest score returned by screen(). */
export const DEFAULT_THRESHOLD = 0.88;

/** Tokens dropped from entity names when legal forms are ignored. */
export const LEGAL_FORM_TOKENS: ReadonlySet<string> = new Set([
  'oy', 'ab', 'llc', 'ltd', 'gmbh', 'inc', 'oyj', 'sa', 'ag', 'bv', 'plc', 'co', 'company', 'corp',
  'limited', 'corporation', 'incorporated',
]);

/** Letters NFKD does not decompose into a base letter plus a combining mark. */
const FOLD: Readonly<Record<string, string>> = {
  'ß': 'ss', 'ø': 'o', 'æ': 'ae', 'œ': 'oe', 'đ': 'd', 'ł': 'l', 'þ': 'th', 'ð': 'd', 'ı': 'i', 'ħ': 'h', 'ə': 'a',
};
const FOLD_RE = /[ßøæœđłþðıħə]/g;

/**
 * Normalises a name for comparison: lowercase, folded transliteration variants, NFKD with the
 * combining marks removed, dots, apostrophes, modifier letters (ʿ, ʼ) and invisible characters
 * dropped, other punctuation turned into spaces, and spaces collapsed. Non-Latin letters are kept as
 * they are.
 * @param s The name as written.
 * @param opts dropLegalForms: remove LEGAL_FORM_TOKENS (for entity names). When that would leave
 *   nothing, the tokens are kept.
 */
export function normaliseName(s: string, opts?: { dropLegalForms?: boolean }): string {
  const base = s.toLowerCase()
    .replace(FOLD_RE, (c) => FOLD[c] ?? c)
    .normalize('NFKD')
    .replace(/[\p{M}\p{Cf}]+/gu, '')
    .replace(/[.'’‘`´\u02b0-\u02ff]/g, '')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();
  if (!opts?.dropLegalForms) return base;
  const kept = base.split(' ').filter((t) => t && !LEGAL_FORM_TOKENS.has(t));
  return kept.length > 0 ? kept.join(' ') : base;
}

/**
 * Jaro-Winkler similarity (prefix scale 0.1, prefix up to 4 characters).
 * @returns 0..1, 1 for equal strings.
 */
export function jaroWinkler(a: string, b: string): number {
  if (a === b) return 1;
  const la = a.length;
  const lb = b.length;
  if (la === 0 || lb === 0) return 0;
  const window = Math.max(0, Math.floor(Math.max(la, lb) / 2) - 1);
  const aFlags = new Uint8Array(la);
  const bFlags = new Uint8Array(lb);
  let matches = 0;
  for (let i = 0; i < la; i++) {
    const lo = Math.max(0, i - window);
    const hi = Math.min(lb - 1, i + window);
    const ca = a.charCodeAt(i);
    for (let j = lo; j <= hi; j++) {
      if (bFlags[j] === 0 && b.charCodeAt(j) === ca) {
        aFlags[i] = 1;
        bFlags[j] = 1;
        matches++;
        break;
      }
    }
  }
  if (matches === 0) return 0;
  let k = 0;
  let halfTranspositions = 0;
  for (let i = 0; i < la; i++) {
    if (aFlags[i] === 0) continue;
    while (bFlags[k] === 0) k++;
    if (a.charCodeAt(i) !== b.charCodeAt(k)) halfTranspositions++;
    k++;
  }
  const t = halfTranspositions / 2;
  const jaro = (matches / la + matches / lb + (matches - t) / matches) / 3;
  let prefix = 0;
  const maxPrefix = Math.min(4, la, lb);
  while (prefix < maxPrefix && a.charCodeAt(prefix) === b.charCodeAt(prefix)) prefix++;
  return jaro + prefix * 0.1 * (1 - jaro);
}

/** One name in comparable form. */
interface PreparedName {
  raw: string;
  norm: string;
  /** Tokens sorted and joined with a space. */
  sorted: string;
  /** Bit per first letter of a token: a..z are bits 0..25, a digit bit 26, any other letter bit 27. */
  mask: number;
  bits: number;
  /** How many of each character `sorted` holds, in HIST_BINS bins (charBin). */
  hist: Uint16Array;
  /** Whether dropping legal forms changed the name. */
  legalFormDropped: boolean;
}

/** a..z, 0..9, the space, and one bin for every other character. */
const HIST_BINS = 38;

/** The histogram bin of one character code of a normalised name. */
function charBin(c: number): number {
  if (c >= 97 && c <= 122) return c - 97;
  if (c >= 48 && c <= 57) return 26 + c - 48;
  if (c === 32) return 36;
  return 37;
}

/**
 * The highest Jaro-Winkler score the pair could reach, from the two names' character counts alone.
 *
 * WHY (secaudit2026nov23 round 1, services/kyc/screening/internal/match.ts:screen:p). A name whose words start
 * with every letter passes the first-letter prefilter for every listed name, and Jaro-Winkler then
 * ran on every pair: a card with such a name, 20 aliases and 50 beneficial owners held the event loop
 * for seconds on each save. The bound is exact, so no hit is lost: Jaro counts at most as many
 * matching characters m as the two names share (the sum over characters of the smaller count; one bin
 * for all other characters only raises it), the third Jaro term is at most 1, and the Winkler prefix
 * adds at most 0.4 of what is left. A pair whose bound is under the threshold cannot score at or above
 * it.
 */
function jwUpperBound(a: PreparedName, b: PreparedName): number {
  let m = 0;
  for (let i = 0; i < HIST_BINS; i++) m += Math.min(a.hist[i], b.hist[i]);
  if (m === 0) return 0;
  const la = a.sorted.length;
  const lb = b.sorted.length;
  const jaro = (Math.min(m, la) / la + Math.min(m, lb) / lb + 1) / 3;
  return jaro + 0.4 * (1 - jaro);
}

/** One entry with its names prepared. */
interface PreparedEntry {
  entry: SanctionsEntry;
  names: PreparedName[];
  years: Set<string>;
  fullDates: Set<string>;
}

/** The names of one kind of a list, flat, with the index of their parts (name-parts.ts). */
interface PreparedParts {
  index: PartsIndex;
  entries: PreparedEntry[];
  names: PreparedName[];
}

/** A list prepared for screening, split by kind. */
interface PreparedList {
  person: PreparedEntry[];
  entity: PreparedEntry[];
  /** Built on the first screenSubject() of that kind. */
  parts: Partial<Record<'person' | 'entity', PreparedParts>>;
}

/** The most prepared lists kept at once. */
const PREPARED_CACHE_MAX = 4;
// process-local: each process prepares the lists it screens against once; a second process prepares its own, nothing is lost.
const preparedCache = new Map<string, PreparedList>();

/** Number of set bits in a 32-bit integer. */
function popcount(n: number): number {
  let v = n - ((n >>> 1) & 0x55555555);
  v = (v & 0x33333333) + ((v >>> 2) & 0x33333333);
  return (((v + (v >>> 4)) & 0x0f0f0f0f) * 0x01010101) >>> 24;
}

/** The first-letter bit of a token. */
function letterBit(token: string): number {
  const c = token.charCodeAt(0);
  if (c >= 97 && c <= 122) return 1 << (c - 97);
  if (c >= 48 && c <= 57) return 1 << 26;
  return 1 << 27;
}

/** Prepares one name; null when it normalises to nothing. */
function prepareName(raw: string, kind: 'person' | 'entity'): PreparedName | null {
  const norm = normaliseName(raw, { dropLegalForms: kind === 'entity' });
  if (!norm) return null;
  const tokens = norm.split(' ');
  let mask = 0;
  for (const t of tokens) mask |= letterBit(t);
  const legalFormDropped = kind === 'entity' && norm !== normaliseName(raw);
  const sorted = tokens.slice().sort().join(' ');
  const hist = new Uint16Array(HIST_BINS);
  for (let i = 0; i < sorted.length; i++) hist[charBin(sorted.charCodeAt(i))]++;
  return { raw, norm, sorted, mask, bits: popcount(mask), hist, legalFormDropped };
}

/** The year part of a YYYY or YYYY-MM-DD date, or '' when it has none. */
function yearOf(d: string): string {
  const m = /^(\d{4})/.exec(d.trim());
  return m ? m[1] : '';
}

/** Whether a string is a full YYYY-MM-DD date. */
function isFullDate(d: string): boolean {
  return /^\d{4}-\d{2}-\d{2}$/.test(d.trim());
}

/** Prepares a list, or returns its cached prepared form. */
function prepared(list: SanctionsList): PreparedList {
  // The names too: a list stored again by a newer parser keeps the version of its bytes.
  let count = 0;
  for (const e of list.entries) count += e.names.length;
  const key = `${list.source}:${list.version}:${count}`;
  const hit = preparedCache.get(key);
  if (hit) {
    preparedCache.delete(key);
    preparedCache.set(key, hit);
    return hit;
  }
  const out: PreparedList = { person: [], entity: [], parts: {} };
  for (const entry of list.entries) {
    const names: PreparedName[] = [];
    for (const raw of entry.names) {
      const p = prepareName(raw, entry.kind);
      if (p) names.push(p);
    }
    if (names.length === 0) continue;
    const years = new Set<string>();
    const fullDates = new Set<string>();
    for (const d of entry.birthDates) {
      const y = yearOf(d);
      if (y) years.add(y);
      if (isFullDate(d)) fullDates.add(d.trim());
    }
    out[entry.kind].push({ entry, names, years, fullDates });
  }
  preparedCache.set(key, out);
  while (preparedCache.size > PREPARED_CACHE_MAX) {
    const oldest = preparedCache.keys().next().value;
    if (oldest === undefined) break;
    preparedCache.delete(oldest);
  }
  return out;
}

/** Whether two first-letter masks share at least half of the smaller mask's bits. */
function prefilter(a: PreparedName, b: PreparedName): boolean {
  const shared = popcount(a.mask & b.mask);
  return shared > 0 && shared * 2 >= Math.min(a.bits, b.bits);
}

/** Scores one name pair. */
function scorePair(s: PreparedName, e: PreparedName): { score: number; reason: string } {
  if (s.norm === e.norm) return { score: 1, reason: 'name exact' };
  if (s.sorted === e.sorted) return { score: 0.97, reason: 'name tokens reordered' };
  const score = jaroWinkler(s.sorted, e.sorted);
  return { score, reason: `name similar ${score.toFixed(2)}` };
}

/** Whether the subject's country is one of the entry's countries: the same code, or the same text when neither is a known country. */
function countryListed(country: string, entry: SanctionsEntry): boolean {
  const code = countryCode(country);
  const c = normaliseName(country);
  return c !== '' && entry.countries.some((x) => (code ? countryCode(x) === code : normaliseName(x) === c));
}

/**
 * Screens one subject against sanctions lists by the whole name (the header's SCORING).
 * @param subject The customer: kind, name, aliases, optional birth date and country.
 * @param lists Parsed lists (listOf in lists.ts).
 * @param opts threshold: the lowest score returned (default 0.88).
 * @returns The best hit per entry at or above the threshold, sorted by score, highest first.
 */
export function screen(subject: Subject, lists: SanctionsList[], opts?: ScreenOptions): Hit[] {
  return compare(subject, lists, opts?.threshold ?? DEFAULT_THRESHOLD, false);
}

/** What screening one subject of a customer card gave. */
export interface SubjectScreening {
  /** The best hit per entry, highest score first. A hit whose birth year differs may be under the threshold. */
  hits: Hit[];
  /** False when no name of the subject is in Latin letters: then an empty `hits` says nothing about it. */
  compared: boolean;
}

/** Screens one subject of a customer card: whole names and name parts, and no hit removed by a birth year. */
export function screenSubject(subject: Subject, lists: SanctionsList[]): SubjectScreening {
  return {
    hits: compare(subject, lists, DEFAULT_THRESHOLD, true),
    compared: [subject.name, ...(subject.aliases ?? [])].some(isLatinOnly),
  };
}

/** The parts of one kind of a prepared list, built once. */
function partsIndexOf(p: PreparedList, kind: 'person' | 'entity'): PreparedParts {
  const have = p.parts[kind];
  if (have) return have;
  const entries: PreparedEntry[] = [];
  const names: PreparedName[] = [];
  for (const pe of p[kind]) for (const n of pe.names) { entries.push(pe); names.push(n); }
  const made = { index: buildPartsIndex(names.map(n => n.norm), kind), entries, names };
  p.parts[kind] = made;
  return made;
}

/** One name pair that is a candidate, with its score and its ground. */
interface Best { score: number; reason: string; s: PreparedName; e: PreparedName }

/** A part-by-part match never reads as certain as the whole name in another order (0.97), and each missing part lowers it. */
const PARTS_MAX_SCORE = 0.96;
const PARTS_MISSING_STEP = 0.02;

/** The best part-by-part candidate per entry (name-parts.ts), never under the threshold. */
function bestByParts(p: PreparedList, kind: 'person' | 'entity', subjectNames: PreparedName[], threshold: number): Map<PreparedEntry, Best> {
  const out = new Map<PreparedEntry, Best>();
  const { index, entries, names } = partsIndexOf(p, kind);
  for (const s of subjectNames) {
    for (const m of findByParts(index, s.norm, jaroWinkler)) {
      const score = Math.max(threshold, Math.min(PARTS_MAX_SCORE, m.mean) - PARTS_MISSING_STEP * m.missing);
      const was = out.get(entries[m.name]);
      if (was && was.score >= score) continue;
      const alike = m.mean === 1 ? 'name parts equal' : 'name parts similar';
      out.set(entries[m.name], { score, reason: m.missing ? `${alike}, ${m.missing} missing or added` : alike, s, e: names[m.name] });
    }
  }
  return out;
}

/**
 * The comparison behind screen() and screenSubject(). `card` adds the part-by-part candidates and keeps
 * a hit whose birth year differs.
 */
function compare(subject: Subject, lists: SanctionsList[], threshold: number, card: boolean): Hit[] {
  const subjectNames: PreparedName[] = [];
  for (const raw of [subject.name, ...(subject.aliases ?? [])]) {
    const p = prepareName(raw, subject.kind);
    if (p && !subjectNames.some((x) => x.norm === p.norm)) subjectNames.push(p);
  }
  if (subjectNames.length === 0) return [];
  const birth = subject.kind === 'person' ? (subject.birthDate ?? '').trim() : '';
  const birthYear = yearOf(birth);
  const birthFull = isFullDate(birth) ? birth : '';
  const hits: Hit[] = [];

  for (const list of lists) {
    const p = prepared(list);
    const byParts = card ? bestByParts(p, subject.kind, subjectNames, threshold) : null;
    for (const pe of p[subject.kind]) {
      let best: Best | null = null;
      for (const s of subjectNames) {
        for (const e of pe.names) {
          if (!prefilter(s, e)) continue;
          // Exact: a pair under this bound cannot reach the threshold (jwUpperBound). The small
          // margin keeps a float rounding from skipping a pair that lands on the threshold itself.
          if (jwUpperBound(s, e) < threshold - 1e-9) continue;
          const r = scorePair(s, e);
          if (!best || r.score > best.score) best = { ...r, s, e };
          if (best.score === 1) break;
        }
        if (best?.score === 1) break;
      }
      const parts = byParts?.get(pe);
      if (parts && (!best || parts.score > best.score)) best = parts;
      // A birth date can only lower a name score or confirm one that reached the threshold already.
      if (!best || best.score < threshold) continue;

      let score = best.score;
      const reasons = [best.reason];
      if (best.s.legalFormDropped || best.e.legalFormDropped) reasons.push('legal form ignored');
      if (birthYear && pe.years.size > 0) {
        if (birthFull && pe.fullDates.has(birthFull)) {
          score = Math.max(score, 0.99);
          reasons.push('birth date equal');
        } else if (!pe.years.has(birthYear)) {
          score -= 0.15;
          reasons.push('birth year differs');
        } else {
          reasons.push('birth year equal');
        }
      }
      if (subject.country && countryListed(subject.country, pe.entry)) reasons.push('country listed');
      score = Math.round(Math.min(1, Math.max(0, score)) * 1000) / 1000;
      // Only the whole-name comparison drops it here; on a card a person decides (the header's TWO FUNCTIONS).
      if (score < threshold && !card) continue;
      hits.push({
        source: pe.entry.source, id: pe.entry.id, kind: pe.entry.kind,
        matchedName: best.s.raw, listedName: best.e.raw, score, reasons, programme: pe.entry.programme,
      });
    }
  }
  return hits.sort((a, b) => b.score - a.score || a.id.localeCompare(b.id));
}

/** Test seam: empties the prepared-list cache. */
export function _clearScreeningCache(): void {
  preparedCache.clear();
}
