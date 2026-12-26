/**
 * @file src/services/themes/selkea-dark.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The dark grounds of the Selkeä theme. Selkeä has three styles that share its light
 *   look and differ in the dark: Luumu (a dark plum ground, the default style), Yösini (a midnight
 *   blue) and Petrooli (a dark petrol green). The ground is a colour, never a grey-black, and the
 *   sun and the coral accent stay the same in all three (Jouni, 2026-12-07, after three proposals
 *   were tried as theme copies on a sandbox).
 *
 *   A DARK MAP SETS THE SAME TOKENS AS THE LIGHT ONE. selkea.ts builds the light map from
 *   SELKEA_COLOURS; selkeaDarkTokens() here builds a dark one from a palette, token for token, so a
 *   page reads the same names in both modes and only the values change. Boxes keep a frame: in the
 *   dark it is a light line (`frame`), as the ink frame is on paper.
 * @structure SELKEA_DARK · SelkeaDarkName · selkeaDarkTokens
 * @usage import { SELKEA_DARK, selkeaDarkTokens } from './selkea-dark.js';
 * @version-history
 *   v1.0.0 — 2026-12-07 — Initial: Luumu, Yösini and Petrooli.
 */
import type { TokenMap } from './internal/builtin.js';

/** One dark palette: a name per colour, as SELKEA_COLOURS names the light ones. */
export interface SelkeaDarkPalette {
    /** The style's name in the look picker. */
    name: string;
    bg: string; surface: string; soft: string; card: string; cardHover: string;
    text: string; muted: string; rule: string; ruleSoft: string; frame: string;
    accent: string; accentBright: string; accentDeep: string;
    sun: string; onSun: string; inkGround: string; scrollbar: string;
}

/** The three dark grounds, Luumu first: it is the default style. test/unit/themes-selkea-dark.test.ts holds their contrast. */
export const SELKEA_DARK = {
    luumu: {
        name: 'Luumu',
        bg: '#241A2C', surface: '#2C2035', soft: '#31243B', card: '#2F2238', cardHover: '#3A2B43',
        text: '#F5EEF4', muted: '#C3B1C6', rule: '#4E3C58', ruleSoft: '#3E2F47', frame: '#D7C7DA',
        accent: '#FF7A6B', accentBright: '#FF8E80', accentDeep: '#E8564A',
        sun: '#FFB52E', onSun: '#1A1A2E', inkGround: '#160F1C', scrollbar: '#6E5A76',
    },
    yosini: {
        name: 'Yösini',
        bg: '#142033', surface: '#1A2840', soft: '#1E2D47', card: '#1C2B44', cardHover: '#243552',
        text: '#EEF2F8', muted: '#A8B3C7', rule: '#34466A', ruleSoft: '#2A3A58', frame: '#C5D0E3',
        accent: '#FF7A6B', accentBright: '#FF8E80', accentDeep: '#E8564A',
        sun: '#FFB52E', onSun: '#1A1A2E', inkGround: '#0B1322', scrollbar: '#5B6B88',
    },
    petrooli: {
        name: 'Petrooli',
        bg: '#0F2A2C', surface: '#143235', soft: '#18393C', card: '#173739', cardHover: '#1E4447',
        text: '#EAF5F2', muted: '#A3C2BD', rule: '#2C5658', ruleSoft: '#224649', frame: '#C2DCD7',
        accent: '#FF8270', accentBright: '#FF968A', accentDeep: '#E8564A',
        sun: '#FFB52E', onSun: '#1A1A2E', inkGround: '#071A1B', scrollbar: '#4D7774',
    },
} as const satisfies Record<string, SelkeaDarkPalette>;

export type SelkeaDarkName = keyof typeof SELKEA_DARK;

const thinned = (colour: string, percent: number) => `color-mix(in srgb, ${colour} ${percent}%, transparent)`;

/** Every token a style sets, for one dark palette: the same names selkea.ts sets in the light. */
export function selkeaDarkTokens(name: SelkeaDarkName): TokenMap {
    const p: SelkeaDarkPalette = SELKEA_DARK[name];
    return {
        '--bg': p.bg, '--bg-surface': p.surface, '--bg-elevated': p.card,
        '--card-bg': p.card, '--card-bg-hover': p.cardHover, '--card-bg-solid': p.card, '--card-bg-alt': p.soft, '--card-border': p.frame,
        '--accent': p.accent, '--accent-bright': p.accentBright, '--accent-deep': p.accentDeep,
        '--accent-glow': thinned(p.accent, 30), '--accent-subtle': thinned(p.accent, 12), '--accent-border': thinned(p.accent, 36),
        '--love1': p.accentBright, '--love2': p.sun, '--love3': p.accentBright, '--love4': p.sun, '--love5': p.accentBright,
        '--text': p.text, '--text-bright': p.text, '--text-dim': p.muted, '--text-muted': p.muted,
        '--border': p.rule, '--border-subtle': p.ruleSoft, '--border-focus': p.frame,
        '--bg-input': p.card, '--bg-input-focus': p.cardHover, '--control-bg': p.card, '--control-border': p.frame,
        '--code-bg': p.surface, '--scrollbar-thumb': p.scrollbar,
        '--morsel-bg': p.soft, '--pf-hero-gradient': p.bg, '--pf-cta-gradient': p.soft, '--pf-callout-gradient': p.soft,
        '--sun': p.sun, '--on-sun': p.onSun,
        '--ink-ground': p.inkGround, '--on-ink-ground': p.text,
    };
}
