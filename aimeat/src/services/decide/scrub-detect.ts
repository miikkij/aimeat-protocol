/**
 * @file src/services/decide/scrub-detect.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The detectors behind the decide scrubber (TARGET-080, Module A). Pure functions and
 *   regular expressions, no state and no I/O: each pass takes a piece of text that holds no
 *   placeholder and a callback that turns an original value into its placeholder. The stateful half
 *   (which placeholder a value got, the report, restore) lives in scrub.ts.
 *
 *   CHECKSUMS DECIDE, NOT SHAPES. An IBAN counts only when mod-97 gives 1 and a henkilötunnus only
 *   when its date is real and its check character is right, so an order number or a reference that
 *   looks similar stays in the text. A Y-tunnus (business id) is public and is never touched.
 *
 *   BOUNDARIES ARE UNICODE. `\b` treats `ä` as a non-word character, so "Mäkelä" would split at the
 *   umlaut. Every pattern here uses a `(?<![\p{L}\p{N}])` style look-around instead.
 * @structure
 *   - PiiClass, PII_CLASSES     — the six classes, in detection order
 *   - PLACEHOLDER_SPLIT         — splits text into plain runs and existing placeholders
 *   - ibanValid, hetuValid      — checksum validators
 *   - scrubEmails … scrubAddresses — one pass per pattern class
 *   - buildNameMatchers, scrubNames — the person pass, built from the known names
 *   - buildLiterals, scrubLiterals — exact values learnt from field-name hints
 * @usage
 *   import { scrubEmails } from './scrub-detect.js';
 *   const out = scrubEmails('mail me at a@b.fi', (orig) => '[EMAIL_1]');
 * @version-history
 *   v1.1.1 — 2026-12-23 — A phone no longer takes the house number of an English address after it, so the
 *     street is found (change prover of portion 42). Only a number the address pass takes is left to it.
 *   v1.1.0 — 2026-12-23 — Security review portion 42. The phone and street passes read a text in one pass
 *     (F-bb9eca5a92); known names and values are looked up in one tree (scrub-known.ts, F-58894af79e); a
 *     phone after `:`, `,`, `/` or `Puh.`, with `(0)` or with dots, a second phone beside the first, a
 *     henkilötunnus and an IBAN in small letters and an IBAN with dashes are replaced (F-497d01fdb9).
 *   v1.0.0 — 2026-09-19 — TARGET-080 Module A, initial.
 */

import { knownValues, replaceKnown, type KnownValues } from './internal/scrub-known.js';

/** A kind of personal data the scrubber replaces. */
export type PiiClass = 'email' | 'phone' | 'hetu' | 'iban' | 'address' | 'person';

/** Every class, in the order the passes run (earlier wins). */
export const PII_CLASSES: readonly PiiClass[] = Object.freeze(
  ['email', 'iban', 'hetu', 'phone', 'address', 'person'] as PiiClass[],
);

/** Turns an original value into the placeholder that replaces it. */
export type Replacer = (original: string) => string;

/** Capturing split: odd indexes of `s.split(PLACEHOLDER_SPLIT)` are placeholders. */
export const PLACEHOLDER_SPLIT = /(\[(?:EMAIL|PHONE|HETU|IBAN|ADDRESS|PERSON)_\d+\])/;

/** Global form, for restore. */
export const PLACEHOLDER_GLOBAL = /\[(?:EMAIL|PHONE|HETU|IBAN|ADDRESS|PERSON)_\d+\]/g;

const NOT_BEFORE = '(?<![\\p{L}\\p{N}_])';
const NOT_AFTER = '(?![\\p{L}\\p{N}_])';

// ── email ─────────────────────────────────────────────────────────────────────────────────────────

const EMAIL_RE =
  /(?<![\p{L}\p{N}._%+-])[\p{L}\p{N}._%+-]+@[\p{L}\p{N}-]+(?:\.[\p{L}\p{N}-]+)*\.[A-Za-z]{2,}(?![\p{L}\p{N}])/gu;

/** Replace every e-mail address. */
export function scrubEmails(s: string, rep: Replacer): string {
  return s.replace(EMAIL_RE, (m) => rep(m));
}

// ── iban ──────────────────────────────────────────────────────────────────────────────────────────

/** True when the IBAN, its spaces and dashes left out, passes the ISO 13616 mod-97 check. */
export function ibanValid(raw: string): boolean {
  const s = raw.replace(/[\s-]+/g, '').toUpperCase();
  if (!/^[A-Z]{2}\d{2}[A-Z0-9]{11,30}$/.test(s)) return false;
  const moved = s.slice(4) + s.slice(0, 4);
  let rem = 0;
  for (const ch of moved) {
    const code = ch.charCodeAt(0);
    const digits = code >= 65 ? String(code - 55) : ch;
    for (const d of digits) rem = (rem * 10 + (d.charCodeAt(0) - 48)) % 97;
  }
  return rem === 1;
}

const IBAN_RE = /(?<![\p{L}\p{N}])[A-Z]{2}\d{2}(?: ?[A-Z0-9]){11,30}/gu;

/** The length of an IBAN in each country of the ISO 13616 registry, spaces left out. */
const IBAN_LENGTH: Readonly<Record<string, number>> = {
  AD: 24, AE: 23, AL: 28, AT: 20, AZ: 28, BA: 20, BE: 16, BG: 22, BH: 22, BR: 29, BY: 28, CH: 21, CR: 22, CY: 28, CZ: 24,
  DE: 22, DK: 18, DO: 28, EE: 20, EG: 29, ES: 24, FI: 18, FO: 18, FR: 27, GB: 22, GE: 22, GI: 23, GL: 18, GR: 27, GT: 28,
  HR: 21, HU: 28, IE: 22, IL: 23, IQ: 23, IS: 26, IT: 27, JO: 30, KW: 30, KZ: 20, LB: 28, LC: 32, LI: 21, LT: 20, LU: 20,
  LV: 21, MC: 27, MD: 24, ME: 22, MK: 19, MR: 27, MT: 31, MU: 30, NL: 18, NO: 15, PK: 24, PL: 28, PS: 29, PT: 25, QA: 29,
  RO: 24, RS: 22, SA: 24, SC: 31, SE: 24, SI: 19, SK: 24, SM: 27, ST: 25, SV: 28, TL: 23, TN: 24, TR: 26, UA: 29, VA: 22,
  VG: 24, XK: 20,
};
const IBAN_ANY_CASE_RE = /(?<![\p{L}\p{N}])[A-Z]{2}\d{2}(?:[ -]?[A-Z0-9]){11,30}/giu;
/** How an IBAN is written: in one piece, in groups of four, or digits only after the country. */
const IBAN_LAYOUT = /^(?:[A-Z]{2}[A-Z0-9]+|[A-Z0-9]{4}([ -])(?:[A-Z0-9]{4}\1)*[A-Z0-9]{1,4}|[A-Z]{2}[\d -]+)$/i;

/**
 * An IBAN in small letters or with dashes. Ordinary words can take this shape, so it counts only at
 * its country's own length, in a layout an IBAN is written in, and with the right check digits.
 */
function scrubIbansAnyCase(s: string, rep: Replacer): string {
  let out = '';
  let done = 0;
  IBAN_ANY_CASE_RE.lastIndex = 0;
  for (let m = IBAN_ANY_CASE_RE.exec(s); m; m = IBAN_ANY_CASE_RE.exec(s)) {
    const length = IBAN_LENGTH[m[0].slice(0, 2).toUpperCase()] ?? 0;
    let end = 0;
    for (let taken = 0; taken < length && end < m[0].length; end++) if (/[^ -]/.test(m[0][end])) taken++;
    const cand = m[0].slice(0, end);
    const next = s[m.index + end];
    if (length && cand.replace(/[ -]/g, '').length === length && !(next && /[\p{L}\p{N}]/u.test(next))
      && IBAN_LAYOUT.test(cand) && ibanValid(cand)) {
      out += s.slice(done, m.index) + rep(cand);
      done = IBAN_ANY_CASE_RE.lastIndex = m.index + end;
    } else {
      IBAN_ANY_CASE_RE.lastIndex = m.index + 1;
    }
  }
  return out + s.slice(done);
}

/**
 * Replace every valid IBAN. A greedy candidate may run into a following code ("… 85 EUR"), so the
 * longest prefix that ends at a group edge before that code and passes the checksum wins; the rest
 * stays as text.
 */
export function scrubIbans(s: string, rep: Replacer): string {
  return scrubIbansAnyCase(s, rep).replace(IBAN_RE, (m, offset: number, whole: string) => {
    for (let end = m.length; end >= 15; end--) {
      const next = end < m.length ? m[end] : whole[offset + end];
      if (next !== undefined && /[\p{L}\p{N}]/u.test(next)) continue;
      // Shorten only past a letter group ("… 85 EUR"); cutting digits off an invalid IBAN would
      // find a valid-looking prefix about once in 97 tries.
      if (end < m.length && !/^ [A-Z]/.test(m.slice(end))) continue;
      const cand = m.slice(0, end).trimEnd();
      if (cand.length !== end) continue;
      if (ibanValid(cand)) return rep(cand) + m.slice(end);
    }
    return m;
  });
}

// ── hetu ──────────────────────────────────────────────────────────────────────────────────────────

const HETU_CHECK = '0123456789ABCDEFHJKLMNPRSTUVWXY';
const HETU_RE = /(?<![\p{L}\p{N}])(\d{2})(\d{2})(\d{2})([-+A-FUVWXY])(\d{3})([0-9A-Y])(?![\p{L}\p{N}])/giu;

/** True when `s` is a Finnish henkilötunnus with a real date and the right check character. */
export function hetuValid(s: string): boolean {
  const m = /^(\d{2})(\d{2})(\d{2})([-+A-FUVWXY])(\d{3})([0-9A-Y])$/.exec(s.toUpperCase());
  if (!m) return false;
  const [, dd, mm, yy, sep, nnn, check] = m;
  const century = sep === '+' ? 1800 : /[A-F]/.test(sep) ? 2000 : 1900;
  const year = century + Number(yy);
  const month = Number(mm);
  const day = Number(dd);
  const date = new Date(Date.UTC(year, month - 1, day));
  if (date.getUTCFullYear() !== year || date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day) return false;
  return HETU_CHECK[Number(dd + mm + yy + nnn) % 31] === check;
}

/** Replace every valid henkilötunnus; an invalid one stays. */
export function scrubHetus(s: string, rep: Replacer): string {
  return s.replace(HETU_RE, (m) => (hetuValid(m) ? rep(m) : m));
}

// ── phone ─────────────────────────────────────────────────────────────────────────────────────────

/**
 * Candidate: optional `+`, digit groups joined by one space or dash. A group may be parenthesised, and
 * then the next group may follow it at once, as in `(040)1234567` and `+358(0)401234567`.
 */
const PHONE_RE = /(?<![\p{L}\p{N}+])(?:\+ ?)?\(?\d+\)?(?:[ -]\(?\d+\)?|\(0\)|(?<=\))\d+\)?)*/gu;
const PHONE_GROUP_RE = /(?:\+ ?)?\(?(\d+)\)?/g;

/** A phone written with dots, `040.123.4567`: a trunk or a country code, then groups of two to four digits. */
const DOTTED_PHONE_RE =
  /(?<![\p{L}\p{N}+\-./_]|\d[,:])(?:\+\d{1,3}[ .](?:\(0\))?\d{1,3}|0[1-9]\d{0,2})(?:\.\d{2,4}){2,4}(?![\p{L}\p{N}]|\.\d)/gu;
/** Dotted numbers that are no phone: a date, with or without more after it, and a zero-padded IP address. */
const NOT_DOTTED_PHONE = /^\d{2}\.\d{2}\.\d{4}|^\d{3}(?:\.\d{3}){3}$/;

/** Shapes that look like a number run but are not phones. */
const NOT_PHONE: readonly RegExp[] = [
  /^\d{7}-\d$/,                       // Y-tunnus
  /^\d{4}-\d{4}$/,                    // year range
  /^\d{4}-\d{1,2}-\d{1,2}$/,          // ISO date
  /^\d{1,2}-\d{1,2}-\d{2,4}$/,        // dd-mm-yyyy
];

function phoneOk(c: string): boolean {
  if (NOT_PHONE.some((re) => re.test(c))) return false;
  const digits = c.replace(/\D/g, '').length;
  if (c.startsWith('+')) return digits >= 7 && digits <= 15;
  // `00` in place of the `+` makes it two digits longer. A long number in one piece may be a reference.
  const most = /^00358/.test(c) || (/^00[1-9]/.test(c) && /[ -]/.test(c)) ? 15 : 13;
  if (c.replace(/^\(/, '').startsWith('0')) return digits >= 7 && digits <= most;
  return false;
}

/**
 * Whether a phone may start at `at`, by what stands before it. After `.`, `/`, `,`, `:` and `-` most
 * numbers are a part of a date, a price, a path or a reference, so there only a form that is a
 * phone and little else counts: `tel:0401234567`, `Puh.0401234567`, a CSV cell `Aino,0401234567`.
 */
function mayStartPhone(s: string, at: number, run: string): boolean {
  if (!afterMark(s, at)) return true;
  const before = s[at - 1];
  const earlier = s[at - 2];
  if (before === '-' && !run.startsWith('(')) return (earlier === undefined || /\s/.test(earlier)) && /^(?:\+|0[45])/.test(run);
  if (/^[+(]/.test(run)) return true;
  const national = /^(?:0[1-9]|00358)/.test(run);
  const afterDigit = earlier !== undefined && /\d/.test(earlier);
  if (before === '.') return national && earlier !== undefined && /\p{L}/u.test(earlier);
  if (before === ':') return national && !afterDigit;
  // A whole mobile number after a digit is a cell of a list, but "0,0512345678" is a decimal.
  const mobile = /^0[45]\d{8}(?!\d)/.test(run);
  if (before === '/') return afterDigit ? mobile : /^0[45]/.test(run);
  return afterDigit ? mobile && !/(?:^|\D)0$/.test(s.slice(Math.max(0, at - 3), at - 1)) : national;
}

/** Whether `at` stands right after one of the marks that join numbers. */
function afterMark(s: string, at: number): boolean {
  return at > 0 && '.,/:-'.includes(s[at - 1]);
}

interface DigitGroup { start: number; end: number; digits: number }

/**
 * The last group of the longest phone that starts at group `i`, or -1. At most 15 digits are looked
 * at. A phone that is already whole ends where the next group starts another one, and before the last
 * group when that is the number of an English street address (`houseNumberLast`).
 */
function phoneEnd(run: string, groups: readonly DigitGroup[], i: number, atLeast: number, houseNumberLast: boolean): number {
  let best = -1;
  let digits = 0;
  for (let j = i; j < groups.length; j++) {
    if (houseNumberLast && j === groups.length - 1 && best >= 0 && digits >= 9) break;
    digits += groups[j].digits;
    if (digits > 15) break;
    if (digits < atLeast || !phoneOk(run.slice(groups[i].start, groups[j].end))) continue;
    best = j;
    if (digits >= 9 && startsPhone(run, groups, j + 1)) break;
  }
  return best;
}

/** Whether group `i` starts a national number of nine digits or more. */
function startsPhone(run: string, groups: readonly DigitGroup[], i: number): boolean {
  if (i >= groups.length || !/^\(?0[1-9]/.test(run.slice(groups[i].start, groups[i].start + 3))) return false;
  let digits = 0;
  for (let j = i; j < groups.length && digits < 9; j++) digits += groups[j].digits;
  return digits >= 9 && digits <= 13;
}

/** One run of digit groups with its phones replaced, in one pass over the groups. `s` holds it at `at`. */
function scrubPhoneRun(run: string, at: number, s: string, rep: Replacer): string {
  const groups: DigitGroup[] = [];
  for (const g of run.matchAll(PHONE_GROUP_RE)) groups.push({ start: g.index, end: g.index + g[0].length, digits: g[1].length });
  let out = '';
  let done = 0;
  // `fresh`: this group stands as the first number of a run does. `follows`: a phone ended just before it.
  // `joined`: this group still belongs to the number or the word before the run ("19.9.2026 …").
  let fresh = mayStartPhone(s, at, run);
  let follows = false;
  let joined = afterMark(s, at);
  // As the address pass takes it: one to five digits after a space, with no brackets.
  const houseNumberLast = groups.length > 1 && / \d{1,5}$/.test(run) && STREET_NAME_RE.test(s.slice(at + run.length, at + run.length + 120));
  for (let i = 0; i < groups.length;) {
    const { start } = groups[i];
    if (fresh && NOT_PHONE.some((re) => re.test(run.slice(start)))) break;
    // Inside a run of numbers only a whole national number in one group is a phone: "1 020 300 400" is an amount.
    const listed = start > 1 && run[start - 1] === ' ' && run[start - 2] === ')';
    const alone = !joined && /^\(?0[1-9]/.test(run.slice(start, start + 3)) && groups[i].digits >= 9 && groups[i].digits <= 12;
    const end = fresh ? phoneEnd(run, groups, i, 7, houseNumberLast)
      : (follows || listed) && startsPhone(run, groups, i) ? phoneEnd(run, groups, i, 9, houseNumberLast)
        : alone ? i : -1;
    if (end < 0) {
      // The groups that belong to what stands before the run say nothing of the one after a space.
      const separator = run[(groups[i + 1]?.start ?? 0) - 1];
      fresh = (joined && separator === ' ') || separator === ')';
      if (fresh) joined = false;
      follows = false;
      i++;
      continue;
    }
    out += run.slice(done, start) + rep(run.slice(start, groups[end].end));
    done = groups[end].end;
    i = end + 1;
    fresh = false;
    follows = true;
  }
  return out + run.slice(done);
}

/**
 * Replace international (`+…`) and Finnish national (`0…`) phone numbers. Of the digit groups that
 * follow each other, the most that fit the digit limits are taken.
 */
export function scrubPhones(s: string, rep: Replacer): string {
  return s
    .replace(DOTTED_PHONE_RE, (m) => {
      const digits = m.replace(/\D/g, '').length;
      return digits >= 9 && digits <= (m.startsWith('+') ? 15 : 12) && !NOT_DOTTED_PHONE.test(m) ? rep(m) : m;
    })
    .replace(PHONE_RE, (m, at: number, whole: string) => scrubPhoneRun(m, at, whole, rep));
}

// ── address ───────────────────────────────────────────────────────────────────────────────────────

const FI_SUFFIX =
  '(?:katu|tie|kuja|polku|väylä|ranta|puisto|raitti|kaari|rinne|mäki|tori|aukio|piha|tanhua|kaarre|portti)';
const POSTCODE_TAIL = '(?:,?\\s+\\d{5}\\s+\\p{Lu}\\p{Ll}+)?';
const FI_STREET_RE = new RegExp(
  // The word has a length limit: "A-A-A-…" may start a street at every letter, and each start read to the end.
  `${NOT_BEFORE}\\p{Lu}[\\p{L}-]{0,60}${FI_SUFFIX}\\s+\\d{1,4}(?:\\s?-\\s?\\d{1,4})?(?:\\s?[a-zåäö](?![\\p{L}]))?` +
    `(?:\\s+(?:as\\.?\\s?\\d{1,4}|[A-ZÅÄÖ](?![\\p{L}])(?:\\s?\\d{1,3}(?!\\d))?))?${POSTCODE_TAIL}`,
  'gu',
);
const EN_STREET_NAME = "(?:\\p{Lu}[\\p{L}'-]*\\s+){1,3}(?:Street|St\\.|Road|Rd\\.|Avenue|Ave\\.|Lane|Drive|Way|Boulevard)(?![\\p{L}])";
const EN_STREET_RE = new RegExp(`${NOT_BEFORE}\\d{1,5}[A-Za-z]?\\s+${EN_STREET_NAME}`, 'gu');
/** What stands after the house number of an English address. */
const STREET_NAME_RE = new RegExp(`^\\s+${EN_STREET_NAME}`, 'u');
const POSTCODE_RE = new RegExp(`${NOT_BEFORE}\\d{5}[ \\t]+\\p{Lu}\\p{Ll}+${NOT_AFTER}`, 'gu');

/** Replace Finnish and English street addresses, then a standalone `00100 Helsinki`. */
export function scrubAddresses(s: string, rep: Replacer): string {
  return s
    .replace(FI_STREET_RE, (m) => rep(m))
    .replace(EN_STREET_RE, (m) => rep(m))
    .replace(POSTCODE_RE, (m) => rep(m));
}

// ── person ────────────────────────────────────────────────────────────────────────────────────────

/** Finnish case endings (and an English possessive) a name may carry; longest first. */
const NAME_SUFFIX =
  "(?:[:']?(?:lla|llä|lle|lta|ltä|ssa|ssä|sta|stä|han|hen|hin|ksi|kin|ta|tä|na|nä|in|ni|si|s|n|a|ä))?";

/** Read at the end of a name: a case ending, and then the end of the word. */
const NAME_ENDING = new RegExp(`${NAME_SUFFIX}${NOT_AFTER}`, 'iuy');

/** The searches for one set of known names: full names (any case) and single tokens (Capitalised). */
export interface NameMatchers { full: KnownValues | null; token: KnownValues | null }

/** Build the person matchers. The longest name or token at a place of the text wins. */
export function buildNameMatchers(names: Iterable<string>): NameMatchers {
  const full = new Set<string>();
  const tokens = new Set<string>();
  for (const raw of names) {
    const n = raw.trim().replace(/\s+/g, ' ');
    if (n.length < 2) continue;
    full.add(n.toLowerCase());
    for (const t of n.split(/[\s-]+/)) if (t.length >= 3) tokens.add(t.toLowerCase());
  }
  return {
    full: knownValues(full, { anySpace: true, ending: NAME_ENDING }),
    token: knownValues(tokens, { anySpace: true, ending: NAME_ENDING }),
  };
}

/** Replace full names in any case, then single name tokens only where written Capitalised. */
export function scrubNames(s: string, rep: Replacer, m: NameMatchers, pass: 'full' | 'token'): string {
  if (pass === 'full') return replaceKnown(s, m.full, rep);
  return replaceKnown(s, m.token, (x) => (/^\p{Lu}/u.test(x) ? rep(x) : x));
}

// ── literals from field-name hints ────────────────────────────────────────────────────────────────

/** Build the search for values already known to be personal data; the scrubber keeps it for every string. */
export function buildLiterals(literals: Iterable<string>): KnownValues | null {
  return knownValues([...literals].filter((x) => x.length >= 3));
}

/** Replace exact occurrences of those values (case-insensitive). */
export function scrubLiterals(s: string, rep: Replacer, literals: KnownValues | null): string {
  return replaceKnown(s, literals, rep);
}
