/**
 * @file src/services/subdomain/internal/lookalike.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Whether a punycode label (`xn--…`) shows a person a name of the node. A browser may show
 *   such a label in its own letters, so `xn--lgin-55d` reads as "login" written with a Cyrillic letter,
 *   and the list of node names (./node-labels.ts) holds plain ASCII only.
 *
 *   A label is compared as a person sees it: decoded, its accents dropped, and each Latin, Cyrillic, Greek
 *   or Armenian letter that looks like an ASCII one read as that one. A letter of those scripts with no
 *   ASCII twin in the table may stand for any letter, for a third of the name at most. A label in any
 *   other script, or one that spells an ordinary word (`xn--jkalenteri-q5aa`, jääkalenteri), is nobody's
 *   lookalike.
 * @structure shownLetters(label) · readsLikeAny(label, names)
 * @usage if (readsLikeAny(label, NODE_APEX_LABELS)) → the label is not given to an app by itself
 * @version-history
 *   v1.0.0 — 2026-12-22 — Initial (security review portion 30, F-3543b5f2eb).
 */
import { domainToUnicode } from 'node:url';

/** Letters a person takes for an ASCII one, after accents are dropped (NFKD). */
const TWINS: Readonly<Record<string, string>> = {
  // Cyrillic
  а: 'a', в: 'b', с: 'c', ԁ: 'd', е: 'e', ё: 'e', г: 'r', һ: 'h', н: 'h', і: 'i', ј: 'j', к: 'k', ӏ: 'l', м: 'm',
  п: 'n', о: 'o', р: 'p', ԛ: 'q', ѕ: 's', т: 't', и: 'u', ѵ: 'v', ԝ: 'w', х: 'x', у: 'y', ү: 'y', ь: 'b',
  // Greek
  α: 'a', β: 'b', ϲ: 'c', ε: 'e', η: 'n', ι: 'i', ϳ: 'j', κ: 'k', μ: 'u', ν: 'v', ο: 'o', ρ: 'p', σ: 'o', τ: 't',
  υ: 'u', χ: 'x', γ: 'y', ω: 'w',
  // Latin letters with no decomposition
  ı: 'i', ɩ: 'i', ɪ: 'i', ł: 'l', ƚ: 'l', ø: 'o', đ: 'd', ð: 'd', ɖ: 'd', ħ: 'h', ŧ: 't', ɡ: 'g', ɑ: 'a', ß: 'b', ƅ: 'b',
  þ: 'p', ƿ: 'p', ŋ: 'n', ɲ: 'n', ĸ: 'k', ʏ: 'y', ʋ: 'u',
  // Armenian
  օ: 'o', ո: 'n', ս: 'u', հ: 'h', ց: 'g', զ: 'q',
  // Digits read as letters
  0: 'o',
};
const CLOSE_SCRIPT = /\p{Script=Latin}|\p{Script=Cyrillic}|\p{Script=Greek}|\p{Script=Armenian}/u;
/** Any letter: a letter of a close script that the table does not name, and the digit read as i or l. */
const ANY = '?';

/** The label's letters as a person reads them, one entry a character, or null when it is not punycode a browser decodes. */
export function shownLetters(label: string): string[] | null {
  if (!label.startsWith('xn--')) return null;
  const shown = domainToUnicode(label);
  if (!shown || shown === label) return null;
  return [...shown.normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase()].map(ch => {
    const twin = Object.hasOwn(TWINS, ch) ? TWINS[ch] : undefined;
    if (twin) return twin;
    if (/[a-z2-9-]/.test(ch)) return ch;
    return ch === '1' || CLOSE_SCRIPT.test(ch) ? ANY : ' ';
  });
}

/** Whether a person may read `label` as one of `names`. Always false for a label that is not punycode. */
export function readsLikeAny(label: string, names: Iterable<string>): boolean {
  const letters = shownLetters(label);
  if (!letters) return false;
  const guesses = letters.filter(l => l === ANY).length;
  if (guesses > Math.floor(letters.length / 3)) return false;
  for (const name of names) {
    if (name.length === letters.length && letters.every((l, i) => l === ANY || l === name[i])) return true;
  }
  return false;
}
