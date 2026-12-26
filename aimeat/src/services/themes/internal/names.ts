/**
 * @file src/services/themes/internal/names.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The names of the shipped themes and their styles in each language the pages speak.
 *   A theme record holds one name (selkea.ts, tiilitaivas.ts, selkea-dark.ts write the Finnish one),
 *   and an English or Spanish page showed "Selkeä", "Luumu" and "Yösini". The offered list and the
 *   catalogue (service.ts) carry these as `names`, and every place that shows a theme's name (the
 *   look picker in spa.html, the admin Themes tab, the account pill in sdk-libs/auth/palette.js)
 *   picks the reader's language and falls back to the record's own name. An operator's own theme
 *   has no row here and keeps the name its maker gave it. Poster is a proper name in every language.
 *   GET /v1/themes/:id gives the same names on the theme and its styles (withNames, service.ts).
 * @structure ThemeNames · THEME_NAMES · STYLE_NAMES
 * @usage import { THEME_NAMES, STYLE_NAMES } from './names.js';
 * @version-history
 *   v1.0.0 — 2026-12-13 — Initial: Selkeä, Tiilitaivas, Poster and every style of the three in en,
 *     fi and es.
 */

/** One name per language the locales hold. */
export interface ThemeNames { en: string; fi: string; es: string }

/** By theme id. */
export const THEME_NAMES: Readonly<Record<string, ThemeNames>> = {
    // Spanish "Claro" would sit next to the light mode's "Claro" in the look picker: Nítido.
    selkea: { en: 'Clear', fi: 'Selkeä', es: 'Nítido' },
    tiilitaivas: { en: 'Brick sky', fi: 'Tiilitaivas', es: 'Cielo de ladrillo' },
    aimeat: { en: 'Poster', fi: 'Poster', es: 'Poster' },
};

/** By style id, of the themes above only. Luumu keeps the id `selkea` (selkea.ts). */
export const STYLE_NAMES: Readonly<Record<string, ThemeNames>> = {
    selkea: { en: 'Plum', fi: 'Luumu', es: 'Ciruela' },
    'selkea-yosini': { en: 'Midnight blue', fi: 'Yösini', es: 'Azul medianoche' },
    'selkea-petrooli': { en: 'Petrol', fi: 'Petrooli', es: 'Petróleo' },
    tiilitaivas: { en: 'Brick sky', fi: 'Tiilitaivas', es: 'Cielo de ladrillo' },
    // Poster's styles (builtin.ts BUILTIN_NAMES); its first keeps the product's name.
    aimeat: { en: 'AIMEAT', fi: 'AIMEAT', es: 'AIMEAT' },
    paper: { en: 'Paper', fi: 'Paperi', es: 'Papel' },
    circuit: { en: 'Circuit', fi: 'Piiri', es: 'Circuito' },
    contrast: { en: 'Contrast', fi: 'Kontrasti', es: 'Contraste' },
    mist: { en: 'Mist', fi: 'Usva', es: 'Niebla' },
    voltage: { en: 'Voltage', fi: 'Jännite', es: 'Voltaje' },
};
