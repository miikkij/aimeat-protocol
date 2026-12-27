/**
 * @file test/unit/themes-selkea-dark.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Selkeä's dark mode (decided 2026-12-07): three styles that share the light look and
 *   differ in the dark, Luumu first and the default. Each dark map sets every token a style sets with
 *   a value the node accepts, puts its ground in a colour (not a grey-black), keeps the sun and the
 *   coral accent, and passes the node's contrast rules and every pair the theme's own CSS puts words
 *   on: a filled button (card words on the text colour), the accent as a filled button ground (card
 *   words on the accent), the dark band and the frame of a box against a card.
 * @version-history
 *   v1.1.0 — 2026-12-13 — The accent on the surface ground and on a card: the public pages put links
 *     and a feature's tag there (selkea-public.ts).
 *   v1.0.0 — 2026-12-07 — Initial.
 */
import { describe, it, expect } from 'vitest';
import { ratio } from '../../src/services/atelier/atelier-color.js';
import { checkContrast } from '../../src/services/themes/internal/contrast.js';
import { THEME_TOKENS } from '../../src/services/themes/tokens.js';
import { checkValue } from '../../src/services/themes/internal/values.js';
import { SELKEA_DARK, selkeaDarkTokens, type SelkeaDarkName } from '../../src/services/themes/selkea-dark.js';
import { SELKEA_ID, selkeaTheme } from '../../src/services/themes/selkea.js';

const NAMES = Object.keys(SELKEA_DARK) as SelkeaDarkName[];

/** [words, ground, minimum, what it is] on a dark map's tokens. */
const PAIRS: ReadonlyArray<[string, string, number, string]> = [
    ['--card-bg', '--text', 4.5, 'a filled button: card words on the text colour'],
    ['--card-bg', '--accent', 4.5, 'the accent as a filled button ground'],
    ['--on-ink-ground', '--ink-ground', 4.5, 'words on the dark band'],
    ['--text', '--bg-surface', 4.5, 'text on the surface ground'],
    ['--text-dim', '--bg-surface', 4.5, 'dim text on the surface ground'],
    ['--text', '--card-bg-hover', 4.5, 'text on a row under the pointer'],
    ['--accent', '--bg-surface', 4.5, 'an accent link on a public page\'s surface band (selkea-public.ts)'],
    ['--accent', '--card-bg', 4.5, 'accent words on a card, and a new feature\'s tag (card words on the accent)'],
    ['--card-border', '--card-bg', 3, 'the frame of a box against the card'],
    ['--control-border', '--bg', 3, 'the frame of a control against the page'],
];

/** The ground is a colour: its channels differ, unlike a grey whose three channels are equal. */
const chroma = (hex: string) => {
    const n = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
    return Math.max(...n) - Math.min(...n);
};

describe.each(NAMES)('Selkeä dark: %s', (name) => {
    const map = selkeaDarkTokens(name);
    const p = SELKEA_DARK[name];

    it('sets every token a style sets with a value the node accepts', () => {
        for (const t of THEME_TOKENS) {
            expect(map[t.name], t.name).toBeDefined();
            expect(checkValue(map[t.name], t.kind), t.name).toBeNull();
        }
    });

    it('passes the node\'s contrast rules in the dark', () => {
        const light = selkeaTheme().styles[0].light;
        expect(checkContrast(light, map).filter((r) => r.mode === 'dark' && !r.ok)).toEqual([]);
    });

    it.each(PAIRS)('%s on %s reaches %s (%s)', (fg, bg, min) => {
        expect(ratio(map[fg], map[bg])).toBeGreaterThanOrEqual(min);
    });

    it('has a coloured ground, darker than its text, and keeps the sun and the coral', () => {
        expect(chroma(p.bg)).toBeGreaterThanOrEqual(10);
        expect(ratio(p.text, p.bg)).toBeGreaterThanOrEqual(7);
        expect(p.sun).toBe('#FFB52E');
        expect(p.accentDeep).toBe('#E8564A');
    });
});

describe('Selkeä offers the three dark grounds as its styles', () => {
    const theme = selkeaTheme();

    it('has Luumu as the default style, under the id people already chose', () => {
        expect(theme.id).toBe(SELKEA_ID);
        expect(theme.defaultStyle).toBe(SELKEA_ID);
        const first = theme.styles.find((s) => s.id === theme.defaultStyle)!;
        expect(first.name).toBe('Luumu');
        expect(first.dark).toEqual(selkeaDarkTokens('luumu'));
    });

    it('offers three styles, each with the same light look, its own dark and both modes', () => {
        expect(theme.styles.map((s) => s.name)).toEqual(['Luumu', 'Yösini', 'Petrooli']);
        expect(theme.offeredStyles).toEqual(theme.styles.map((s) => s.id));
        const light = theme.styles[0].light;
        for (const s of theme.styles) {
            expect(s.light, s.id).toEqual(light);
            expect(s.onlyMode, s.id).toBeNull();
            expect(s.dark, s.id).not.toEqual(s.light);
        }
    });
});
