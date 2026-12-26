/**
 * @file src/services/kyc/screening/internal/name-parts.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The comparison of two names part by part, for the names the whole-name comparison of
 *   match.ts does not find: one name has a part the other does not, or the parts stand in another order
 *   and one of them is spelled differently.
 *
 *   WHY. match.ts sorts the parts of a name and compares the two joined strings. One more part that
 *   sorts first moves everything after it, so "Ivan Petrov" and "Ivan Aleksandrovich Petrov" scored
 *   0.72 and a listed person who left the patronymic out was "clear" (F-7629658bdc).
 *
 *   THE RULE. The two names are a candidate when every part of the name with fewer parts has its own
 *   part in the other name, at least two parts agree, and the agreeing parts are alike on average
 *   (MIN_MEAN). One agreeing part is never enough: half the world is called Ivan. When each name has a
 *   part the other lacks (two different patronymics), they are two people and no candidate.
 *   - Two parts agree at PART_SIMILARITY of Jaro-Winkler; a part of up to three letters must be equal.
 *   - An initial agrees with a part that starts with it, and does not count toward the two.
 *   - Particles (al, bin, van, de) and, for a company, joining words are read past.
 *   - For a company at least one agreeing part must say something of its own: "International Trading"
 *     is nobody's name.
 *
 *   SPEED. The distinct parts of a whole list are compared once per part of the customer's name, behind
 *   an exact bound (partBound), and an index from part to names gives the few names that share two.
 * @structure isLatinOnly · partsOf · PartsIndex · buildPartsIndex · findByParts
 * @usage const index = buildPartsIndex(normalisedNames, 'person'); findByParts(index, 'ivan petrov')
 * @version-history
 *   v1.0.0 — 2026-12-23 — Initial (security review portion 44, F-7629658bdc).
 */

export type NameKind = 'person' | 'entity';
/** The similarity function of two strings, 0..1 (match.ts jaroWinkler; handed in so that this file imports nothing). */
export type Similarity = (a: string, b: string) => number;

/**
 * The least similarity of two parts that agree. A person's name is spelled in many ways ("aleksandr" and
 * "alexander" are 0.90, "mohammed" and "muhammad" 0.85); a company's coined word is not, and at 0.85
 * "Baltic" agreed with every "Baltline" and "Balttika" of the list.
 */
export const PART_SIMILARITY: Readonly<Record<NameKind, number>> = { person: 0.85, entity: 0.92 };
/** The least mean similarity of the agreeing parts of two names. */
export const MIN_MEAN = 0.9;
/** A part up to this length must be equal: one letter of three is another name. */
const EXACT_LENGTH = 3;

const PARTICLES: Readonly<Record<NameKind, ReadonlySet<string>>> = {
  person: new Set(['al', 'el', 'ul', 'ud', 'bin', 'ibn', 'bint', 'ben', 'abu', 'van', 'von', 'der', 'den', 'de', 'da', 'di', 'dos', 'du', 'la', 'le', 'af']),
  entity: new Set(['the', 'of', 'and', 'for', 'al', 'el', 'de', 'la', 'le', 'du', 'ja', 'jsc', 'ojsc', 'pjsc', 'cjsc', 'ao', 'oao', 'ooo', 'pao', 'zao', 'fze', 'fzco', 'dmcc', 'llp', 'sarl', 'spa', 'srl', 'pte', 'pty']),
};

/** Words of a company's name that say what it does, not which company it is. */
const GENERIC = new Set([
  'trading', 'trade', 'shipping', 'maritime', 'marine', 'group', 'holding', 'holdings', 'international', 'general', 'service', 'services',
  'industry', 'industries', 'industrial', 'bank', 'energy', 'oil', 'gas', 'petroleum', 'engineering', 'technology', 'technologies', 'tech',
  'investment', 'investments', 'invest', 'construction', 'transport', 'logistics', 'foundation', 'association', 'organization', 'organisation',
  'enterprise', 'enterprises', 'center', 'centre', 'institute', 'national', 'state', 'global', 'finance', 'financial', 'capital', 'management',
  'consulting', 'solutions', 'systems', 'products', 'production', 'import', 'export', 'development', 'research', 'plant', 'factory',
]);

const OTHER_SCRIPT = /(?=\p{L})[^\p{Script=Latin}\p{Script=Common}\p{Script=Inherited}]/u;
const LETTER_OR_DIGIT = /[\p{L}\p{N}]/u;

/** Whether a name can be compared with the lists' Latin names: it has a letter or a digit, and every letter is Latin. */
export function isLatinOnly(name: string): boolean {
  return LETTER_OR_DIGIT.test(name) && !OTHER_SCRIPT.test(name);
}

/** The parts of a normalised name that are compared, particles left out. */
export function partsOf(norm: string, kind: NameKind): string[] {
  const parts = norm.split(' ').filter(p => p !== '' && !PARTICLES[kind].has(p));
  return kind === 'person' ? parts.map(oneSpelling) : parts;
}

/** The letters that German, French and English spellings of one Slavic or Arabic name differ by: "Iwanoff" is "Ivanov". */
function oneSpelling(part: string): string {
  return part.replace(/w/g, 'v').replace(/ff$/, 'v');
}

/** The index of a list's names of one kind. */
export interface PartsIndex {
  kind: NameKind;
  /** The compared parts of each name, by the name's position in the input. */
  names: string[][];
  /** Every distinct part of two letters or more, with what the bound reads. */
  parts: Array<{ part: string; letters: number; names: number[] }>;
}

/** A bit per letter the part holds; everything outside a to z shares one bit, which only loosens the bound. */
function lettersOf(part: string): number {
  let m = 0;
  for (let i = 0; i < part.length; i++) {
    const c = part.charCodeAt(i);
    m |= c >= 97 && c <= 122 ? 1 << (c - 97) : 1 << 26;
  }
  return m;
}

function popcount(n: number): number {
  let v = n - ((n >>> 1) & 0x55555555);
  v = (v & 0x33333333) + ((v >>> 2) & 0x33333333);
  return (((v + (v >>> 4)) & 0x0f0f0f0f) * 0x01010101) >>> 24;
}

/** @param norms The normalised names of the list's entries of one kind. */
export function buildPartsIndex(norms: string[], kind: NameKind): PartsIndex {
  const names = norms.map(n => partsOf(n, kind));
  const byPart = new Map<string, number[]>();
  names.forEach((parts, i) => {
    for (const p of new Set(parts)) {
      if (p.length < 2) continue;
      const at = byPart.get(p);
      if (at) at.push(i); else byPart.set(p, [i]);
    }
  });
  return { kind, names, parts: [...byPart].map(([part, at]) => ({ part, letters: lettersOf(part), names: at })) };
}

/**
 * The highest Jaro-Winkler two parts can reach. Exact, so no pair that agrees is skipped: a letter that
 * only one of them holds matches nothing, and the prefix raises the score only when the first letters
 * are equal.
 */
function partBound(a: string, aLetters: number, b: string, bLetters: number): number {
  const m = Math.min(a.length - popcount(aLetters & ~bLetters), b.length - popcount(bLetters & ~aLetters));
  if (m <= 0) return 0;
  const jaro = (m / a.length + m / b.length + 1) / 3;
  return a.charCodeAt(0) === b.charCodeAt(0) ? jaro + 0.4 * (1 - jaro) : jaro;
}

/** How alike two parts are, or 0 when they do not agree. */
function agreement(a: string, b: string, kind: NameKind, similar: Similarity): number {
  if (a === b) return 1;
  if (a.length <= EXACT_LENGTH || b.length <= EXACT_LENGTH) return 0;
  const s = similar(a, b);
  return s >= PART_SIMILARITY[kind] ? s : 0;
}

/** One name of the list that is a candidate. */
export interface PartsMatch {
  /** The name's position in the input of buildPartsIndex. */
  name: number;
  /** The mean similarity of the agreeing parts. */
  mean: number;
  /** How many parts of the longer name the other one does not have. */
  missing: number;
}

/** Compares two names part by part; null when they are not a candidate. */
export function compareParts(a: string[], b: string[], kind: NameKind, similar: Similarity): Omit<PartsMatch, 'name'> | null {
  const [short, long] = a.length <= b.length ? [a, b] : [b, a];
  if (short.length < 2) return null;
  // The best pairs first, each part used once.
  const pairs: Array<[number, number, number]> = [];
  for (let i = 0; i < short.length; i++) {
    for (let j = 0; j < long.length; j++) {
      const s = agreement(short[i], long[j], kind, similar);
      if (s > 0) pairs.push([s, i, j]);
    }
  }
  pairs.sort((x, y) => y[0] - x[0]);
  const usedShort = new Set<number>(); const usedLong = new Set<number>();
  let sum = 0; let agreed = 0; let own = kind === 'person';
  for (const [s, i, j] of pairs) {
    if (usedShort.has(i) || usedLong.has(j)) continue;
    usedShort.add(i); usedLong.add(j);
    // A single letter that is in both names is an initial: it fits, and it is no evidence.
    if (short[i].length < 2) continue;
    sum += s; agreed++;
    if (kind === 'entity' && !GENERIC.has(short[i])) own = true;
  }
  for (let i = 0; i < short.length; i++) {
    if (usedShort.has(i)) continue;
    const j = long.findIndex((p, k) => !usedLong.has(k) && (p.length === 1 || short[i].length === 1) && p[0] === short[i][0]);
    if (j < 0) return null;
    usedLong.add(j);
  }
  if (agreed < 2 || !own) return null;
  const mean = sum / agreed;
  return mean >= MIN_MEAN ? { mean, missing: long.length - short.length } : null;
}

/** Every name of the index that is a candidate for this normalised name. */
export function findByParts(index: PartsIndex, norm: string, similar: Similarity): PartsMatch[] {
  const own = partsOf(norm, index.kind);
  const words = [...new Set(own)].filter(p => p.length >= 2);
  if (own.length < 2) return [];
  // How many parts of this name each listed name shares.
  const shared = new Uint8Array(index.names.length);
  const enough: number[] = [];
  for (const w of words) {
    // A name that says one part twice ("Nam Nam") shares it twice with a name that does too.
    const twice = own.indexOf(w) !== own.lastIndexOf(w);
    const letters = lettersOf(w);
    for (const p of index.parts) {
      if (p.part !== w) {
        if (partBound(w, letters, p.part, p.letters) < PART_SIMILARITY[index.kind] - 1e-9) continue;
        if (agreement(w, p.part, index.kind, similar) === 0) continue;
      }
      for (const n of p.names) {
        if (shared[n] >= 2) continue;
        const parts = index.names[n];
        shared[n] += twice && parts.indexOf(p.part) !== parts.lastIndexOf(p.part) ? 2 : 1;
        if (shared[n] >= 2) enough.push(n);
      }
    }
  }
  const out: PartsMatch[] = [];
  for (const n of enough) {
    const m = compareParts(own, index.names[n], index.kind, similar);
    if (m) out.push({ name: n, ...m });
  }
  return out;
}
