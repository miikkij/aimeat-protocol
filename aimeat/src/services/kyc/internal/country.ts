/**
 * @file src/services/kyc/internal/country.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The ISO 3166-1 code of a country a person wrote. A customer card's country is free text
 *   ("FI", "Finland", "Suomi"), and an organism's list of high-risk third countries holds two-letter
 *   codes, so the two are compared as codes: a name in English, Finnish or Swedish is read with the
 *   runtime's own region names, and the forms official papers use come from the short list here. A text
 *   that is no country answers null, and the caller says so instead of comparing words.
 * @structure ALIASES · fold · countryCode
 * @usage countryCode('Iran, Islamic Republic of') // 'IR'
 * @version-history
 *   v1.0.0 — 2026-12-23 — Initial (security review portion 44, F-71dc9fbd03).
 */

/** Names the runtime does not have, folded: the official long forms, common short ones and older names. */
const ALIASES: Readonly<Record<string, string>> = Object.freeze({
  'islamic republic of iran': 'IR', 'iran islamic republic of': 'IR', 'iranin islamilainen tasavalta': 'IR', persia: 'IR',
  'russian federation': 'RU', 'venajan federaatio': 'RU', 'ryska federationen': 'RU',
  'democratic peoples republic of korea': 'KP', 'korea democratic peoples republic of': 'KP', dprk: 'KP',
  'korean demokraattinen kansantasavalta': 'KP', 'republic of korea': 'KR', 'korea republic of': 'KR', 'korean tasavalta': 'KR',
  'syrian arab republic': 'SY', 'syyrian arabitasavalta': 'SY', burma: 'MM',
  'democratic republic of the congo': 'CD', 'congo the democratic republic of the': 'CD', 'dr congo': 'CD', drc: 'CD',
  'republic of the congo': 'CG', congo: 'CG', 'ivory coast': 'CI', turkey: 'TR', 'czech republic': 'CZ', 'republic of belarus': 'BY',
  'republic of moldova': 'MD', 'united republic of tanzania': 'TZ', 'lao peoples democratic republic': 'LA', 'viet nam': 'VN',
  'bolivarian republic of venezuela': 'VE', 'venezuela bolivarian republic of': 'VE', 'peoples republic of china': 'CN',
  'united states of america': 'US', 'amerikan yhdysvallat': 'US', usa: 'US', america: 'US',
  'great britain': 'GB', england: 'GB', scotland: 'GB', wales: 'GB', 'northern ireland': 'GB', 'yhdistynyt kuningaskunta': 'GB', englanti: 'GB',
  holland: 'NL', hollanti: 'NL', 'the netherlands': 'NL', palestine: 'PS', palestiina: 'PS', 'state of palestine': 'PS',
});

/** Lower case, no diacritics, no apostrophes, one space between words. */
function fold(s: string): string {
  return s.toLowerCase().normalize('NFKD').replace(/\p{M}+/gu, '').replace(/['’‘`.]/g, '').replace(/[^\p{L}]+/gu, ' ').trim();
}

/** Region codes the runtime names that are no country. */
const NO_COUNTRY = new Set(['EU', 'EZ', 'UN', 'ZZ', 'QO', 'XA', 'XB']);

/** The canonical code of two letters (UK is GB, an ended state its successor), or null when they are no country. */
function canonical(code: string): string | null {
  const names = new Intl.DisplayNames(['en'], { type: 'region', fallback: 'none' });
  const c = new Intl.Locale(`und-${code}`).region ?? code;
  return !NO_COUNTRY.has(c) && names.of(c) ? c : null;
}

/** Every folded name to its code, built once. */
const BY_NAME: ReadonlyMap<string, string> = (() => {
  const out = new Map<string, string>(Object.entries(ALIASES));
  const langs = ['en', 'fi', 'sv'].map(l => new Intl.DisplayNames([l], { type: 'region', fallback: 'none' }));
  for (let a = 65; a <= 90; a++) {
    for (let b = 65; b <= 90; b++) {
      const code = String.fromCharCode(a, b);
      if (canonical(code) !== code) continue;
      for (const names of langs) {
        const name = names.of(code);
        if (!name) continue;
        out.set(fold(name), code);
        // "Myanmar (Burma)" is also written without the second name.
        const short = fold(name.replace(/\([^)]*\)/g, ''));
        if (short && !out.has(short)) out.set(short, code);
      }
    }
  }
  return out;
})();

/** The two-letter code of a country written as a code or as a name; null when it is neither. */
export function countryCode(text: string): string | null {
  const t = text.trim();
  if (/^[A-Za-z]{2}$/.test(t)) return canonical(t.toUpperCase());
  return BY_NAME.get(fold(t)) ?? BY_NAME.get(fold(t.replace(/\([^)]*\)/g, ''))) ?? null;
}
