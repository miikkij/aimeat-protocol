/**
 * @file src/services/themes/selkea.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The shipped theme Selkeä: a businesslike look for Settings & Controls and every inner
 *   page. A paper ground, white boxes with an ink frame, corners of 3 to 4 px, the sun as a solid
 *   colour (a number tile, a label, the chosen item), one height (40 px) for every button and field,
 *   and outlined and filled buttons instead of underlined words. Its light values were tried as a
 *   custom theme record before it shipped and are ported here as they were saved. It is the
 *   default theme: first in the list a node with an empty themes.offered offers, before Poster (id
 *   aimeat) and Tiilitaivas.
 *
 *   IT GOES THROUGH THE THEME SYSTEM, like Tiilitaivas. The colours become the tokens a style sets
 *   (tokens.ts), the corners, frames and shadows the theme's shape values (shapes.ts), and the rest the
 *   theme CSS served in its sheet (sheet.ts), so no component carries a Selkeä value. Read only, like
 *   the Poster theme; an operator who wants it changed copies it and edits the copy.
 *
 *   THREE STYLES, ONE LIGHT LOOK. The styles share the light map and differ in the dark, each on a
 *   coloured ground (selkea-dark.ts): Luumu, the default under the id `selkea` that people already
 *   chose, Yösini and Petrooli. All three are offered in the look picker (Jouni, 2026-12-07). Until
 *   then the one style was light only, its dark map the light map.
 *
 *   THE CASCADE ORDER OF THE THEME CSS IS DELIBERATE. Later rules override earlier ones on purpose (the
 *   one-height rule for buttons comes after the rules that give each button its shape, the narrow-
 *   screen rules after both), so a rule is never moved or merged without checking what it overrides.
 * @structure SELKEA_ID · SELKEA_COLOURS · styleTokens · SHAPES · themeCss · selkeaTheme
 * @usage import { selkeaTheme, SELKEA_ID } from './selkea.js';
 * @version-history
 *   v1.6.3 — 2026-12-25 — The same for every list that keeps its heading row on a narrow screen (List keepHead).
 *   v1.6.2 — 2026-12-24 — On a narrow screen the figure heads of the app catalogue's Statistics end where their figures end.
 *   v1.6.1 — 2026-12-23 — In the dark, a chosen card's action and the masthead's button under the
 *     pointer have words that read (1.1:1 and 4.2:1 before), and a choice card under the pointer has the
 *     sun's dark words in both modes.
 *   v1.6.0 — 2026-12-13 — The theme reaches every page (service.ts INNER_PATHS), so the theme CSS ends
 *     with the rules for the public pages, the classic shell, the account controls and the operator
 *     menu (selkea-public.ts publicCss), appended last so they override what comes before.
 *   v1.5.1 — 2026-12-12 — A deleting action's slab (.poster-slab--danger) is red with light words, the red
 *     darkened a fifth so the words reach 4.5:1: the
 *     rule that fills every slab with ink came later and covered it, so every delete dialog asked in ink.
 *   v1.5.0 — 2026-12-07 — A dark mode on a coloured ground: three styles with the light look and their
 *     own dark (Luumu the default, Yösini, Petrooli; selkea-dark.ts), all offered. The section number
 *     tile reads --on-sun under the page sheet's `.pf .og .og-sec h2 small`, which painted it in the
 *     accent at 3.2:1 on the sun in both modes.
 *   v1.4.4 — 2026-12-07 — A soft action has ink words and a grey frame. Its hairline-grey frame and
 *     grey words were the look of a disabled button, so a working "Open" read as one that cannot be
 *     pressed. It stays the third weight by its lighter words and frame.
 *   v1.4.3 — 2026-12-06 — A list that keeps its columns sets --listing-gap to 0 with its column gap, so
 *     the shared listing sheet's rule across the gap (listing.css v1.42.0) is as wide as the gap.
 *   v1.4.2 — 2026-12-05 — The line under a list's column heads is one grid item across the list
 *     (the head row's ::after), not a part per head cell that reached 4rem past the cell: with the
 *     last head hidden or the heads stacked, the line ran out of the section's box.
 *   v1.4.1 — 2026-12-03 — Header: this is the default theme now (service.ts v2.8.0).
 *   v1.4.0 — 2026-12-02 — Five places where the base sheets' poster values broke this theme's boxes:
 *     a list's section and a chapter (the app catalogue) are whole cards with padding, not three
 *     sides with the words on the frame; a row in the column of marks is the column's width; an
 *     opened catalogue row's actions and a tab row under a heavy rule get air; an opened row's box
 *     keeps its right padding.
 *   v1.3.4 — 2026-11-28 — A word action in a low page head's doors and a tab in a caption row get
 *     the framed action's padding: the base sheets zero it for the underlined word (page-head.css,
 *     tab-row.css), so under this theme's frame the words touched the line (the app catalogue's
 *     More and its sort tabs).
 *   v1.3.3 — 2026-11-27 — The column heads' line runs unbroken under the whole head row (it broke at
 *     every column gap on lists without listing--cols); the closed page start is one light row with
 *     no box on every page, not only in a head's row.
 *   v1.3.2 — 2026-11-27 — A list row's name stands 14px from its mark (it touched it), and the column
 *     heads end in an ink line so the list visibly starts under them.
 *   v1.3.1 — 2026-11-27 — The start closed in a head's row (PageStart inline) has no box: the
 *     messenger's head showed an empty framed box with a sun offset around one word.
 *   v1.3.0 — 2026-11-27 — A soft action is a third weight: a hairline frame and lighter words. It was
 *     drawn as the outlined action with a greyer frame, so a page head with one main action and four
 *     others showed five buttons of the same weight.
 *   v1.2.0 — 2026-11-26 — The Settings overview: its totals are the dark state band of a Settings
 *     page (the poster's tilted coral band was the largest thing on the page), and a list group's
 *     title the contents rail lists carries the number tile.
 *   v1.1.0 — 2026-11-26 — The Settings menu: a group that folds has the bold name the others have,
 *     rows have no rule between them, the row under the pointer gets a ground and the open row is
 *     the one filled box. "Show all tools" is an outlined button, as every action of the theme is.
 *   v1.0.1 — 2026-11-25 — The boards list's visibility column rule left the theme: listing.css now
 *     sizes that column to its tag in every theme.
 *   v1.0.0 — 2026-11-25 — Initial.
 */
import type { Style } from './styles.js';
import type { TokenMap } from './internal/builtin.js';
import type { ShippedTheme } from './tiilitaivas.js';
import { SELKEA_DARK, selkeaDarkTokens, type SelkeaDarkName } from './selkea-dark.js';
import { publicCss } from './internal/selkea-public.js';

export const SELKEA_ID = 'selkea';

/** The palette, one name per colour. test/unit/themes-selkea.test.ts holds its contrast pairs. */
export const SELKEA_COLOURS = {
    paper: '#FAFAF8', paperDeep: '#F1EFE8', paperSoft: '#F7F6F1', white: '#FFFFFF',
    ink: '#1A1A2E', textMuted: '#5A5F6E',
    accent: '#C13A2E', accentBright: '#E8564A', accentDeep: '#A8321F',
    sun: '#FFB52E', chosen: '#FFF1D0',
    rule: '#D5D2C8', ruleSoft: '#E6E3DB', scrollbar: '#8E8B82',
} as const;

const thinned = (colour: string, percent: number) => `color-mix(in srgb, ${colour} ${percent}%, transparent)`;

/** Every token a style sets. The style is light only, so one map serves both modes. */
function styleTokens(): TokenMap {
    const c = SELKEA_COLOURS;
    return {
        '--bg': c.paper, '--bg-surface': c.paperDeep, '--bg-elevated': c.white,
        '--card-bg': c.white, '--card-bg-hover': c.paperSoft, '--card-bg-solid': c.white, '--card-bg-alt': c.paperSoft, '--card-border': c.ink,
        '--accent': c.accent, '--accent-bright': c.accentBright, '--accent-deep': c.accentDeep,
        '--accent-glow': thinned(c.accent, 30), '--accent-subtle': thinned(c.accent, 8), '--accent-border': thinned(c.accent, 28),
        '--love1': c.accentBright, '--love2': c.sun, '--love3': c.accentBright, '--love4': c.sun, '--love5': c.accentBright,
        '--text': c.ink, '--text-bright': c.ink, '--text-dim': c.textMuted, '--text-muted': c.textMuted,
        '--border': c.rule, '--border-subtle': c.ruleSoft, '--border-focus': c.ink,
        '--bg-input': c.white, '--bg-input-focus': c.white, '--control-bg': c.white, '--control-border': c.ink,
        '--code-bg': c.paperDeep, '--scrollbar-thumb': c.scrollbar,
        '--morsel-bg': c.paperSoft, '--pf-hero-gradient': c.paper, '--pf-cta-gradient': c.paperSoft, '--pf-callout-gradient': c.paperSoft,
        '--sun': c.sun, '--on-sun': c.ink,
        '--ink-ground': c.ink, '--on-ink-ground': c.white,
    };
}

/** Small corners, thin ink frames, no shadows, labels in capitals with a little tracking. */
const SHAPES: Readonly<Record<string, string>> = {
    '--shape-corner': '4px', '--shape-corner-control': '3px', '--shape-corner-pill': '3px', '--shape-corner-dialog': '4px',
    '--shape-corner-soft': '3px', '--shape-corner-card': '4px',
    '--shape-frame': '1.5px', '--shape-frame-heavy': '2px', '--shape-ring': '3px',
    '--shape-frame-colour': 'var(--card-border)', '--shape-rule-colour': 'var(--border)', '--shape-field-colour': 'var(--control-border)',
    '--shape-chosen-ground': SELKEA_COLOURS.chosen,
    '--shape-shadow': 'none', '--shape-shadow-raised': 'none', '--shape-shadow-dialog': 'none',
    '--shape-shadow-action': 'none', '--shape-shadow-action-pressed': 'none', '--shape-shadow-chosen': 'none',
    '--shape-case-heading': 'none', '--font-poster-weight': '800', '--font-poster-tracking': '-0.01em', '--font-poster-leading': '1.15',
    '--shape-case-action': 'none', '--shape-tracking-action': '0', '--shape-case-label': 'uppercase', '--shape-tracking-label': '0.07em',
};

/**
 * The theme CSS: what the tokens and shape values do not reach. Every value is a token, so a hex is
 * written once, in SELKEA_COLOURS. The rules stay in this order: later groups override earlier ones.
 */
function themeCss(): string {
    return `/* Selkeä: paper ground, white boxes with an ink frame, the sun as a solid colour, one height for buttons and fields. */

/* A section is a white card on the page ground; a section inside a section is a ruled block. */
.og-sec { background: var(--card-bg); border: 1px solid var(--card-border); border-radius: var(--shape-corner); padding: 24px; margin-top: 20px; }
.og-sec .og-sec { border: 0; border-top: 1px solid var(--border); border-radius: 0; padding: 18px 0 0; margin-top: 18px; background: transparent; }
.og-sec .og-sec .poster-section-title { font-size: 1.15rem; }
.og-sec .og-sec .poster-section-title small.og-sec-num { min-width: 34px; height: 30px; font-size: .8rem; }
.og-sec .og-fold-sec { border-top: 1px solid var(--border); margin-top: 0; padding: 6px 0; }
/* A section with a sub-number (02.1) is one card with the section before it: no gap, no frame
   between them, a rule over its smaller headline. */
.og-sec:has(+ .og-sec--sub) { border-bottom: 0; border-bottom-left-radius: 0; border-bottom-right-radius: 0; padding-bottom: 8px; }
.og-sec + .og-sec--sub { margin-top: 0; border-top: 0; border-top-left-radius: 0; border-top-right-radius: 0; padding-top: 0; }
.og-main > .og-sec + .og-sec--sub { margin-top: -1.4rem; }
.og-sec--sub > .og-sec-h { border-top: 1px solid var(--border); padding-top: 18px; }
.og-sec + .og-fold-sec.og-sec--sub { padding-bottom: 10px; }
.og-fold-sec.og-sec--sub > .og-fold { border-top: 1px solid var(--border); padding-top: 12px; }
.og-sec--sub > .og-sec-h .poster-section-title { font-size: 1.15rem; }
.og-sec--sub > .og-sec-h .poster-section-title small.og-sec-num { min-width: 34px; height: 30px; font-size: .8rem; }
/* A list's section and a chapter of a long page (PageSection list and chapter, the app catalogue) are
   cards too. page-section.css takes their padding and their top rule away for the poster look, which
   left a card with three sides and its words on the frame. */
@media (min-width: 701px) {
  .og-sec.og-sec--list { border-top: 1px solid var(--card-border); padding: 24px; }
  .og-sec.og-sec--chapter, .og-sec.og-sec--chapter.og-sec--first { padding: 24px; }
}

/* A section's headline is a plain heading with its number in a sun tile, not a dark block. */
.poster-section-title { background: transparent; color: var(--text); border-bottom: 0; padding: 0; display: flex; align-items: center; gap: 12px; font-size: 1.375rem; }
.poster-section-title small.og-sec-num { order: -1; display: inline-flex; align-items: center; justify-content: center; min-width: 40px; height: 40px; padding: 0 10px; white-space: nowrap; border-radius: var(--shape-corner-control); background: var(--sun); color: var(--on-sun); font-family: var(--font-mono); font-size: .95rem; margin: 0; }
/* The number keeps the words of the sun: the page sheet's .pf .og .og-sec h2 small, stronger than the rule above, painted it in the accent. */
.pf .og .og-sec h2.poster-section-title small.og-sec-num { color: var(--on-sun); }
.poster-section-title small:not(.og-sec-num) { font-family: var(--font-mono); font-size: .8rem; font-weight: 500; color: var(--text); background: var(--bg-surface); border: 1px solid var(--border); border-radius: var(--shape-corner-control); padding: 4px 9px; margin: 0; }

/* The side menu's group names are ink words in sentence case. */
.side-menu-group-title { color: var(--text); text-transform: none; letter-spacing: 0; font-weight: 800; font-size: 1rem; }
/* A group that folds has the same name: its button inherits the face, so the weight is said here. */
.pf .side-menu-group-toggle { font-weight: 800; font-size: 1rem; }
/* The Settings menu's rows have no rule between them. The group's name and the room above it
   separate the groups, the row under the pointer gets a ground, and the open row is the one filled
   box, so a look at the menu finds where the person is and where something waits. */
.settings-frame-menu .side-menu-group { margin-top: 1.35rem; }
.settings-frame-menu .side-menu-group-title { padding-bottom: .3rem; border-bottom: 0; }
.settings-frame-menu .side-menu-item { box-sizing: border-box; width: calc(100% + 1.2rem); margin: 0 -.6rem; padding: .4rem .6rem; border-bottom: 0; border-radius: var(--shape-corner-control); }
.settings-frame-menu .side-menu-item:hover { background: var(--bg-surface); color: var(--text); }
.settings-frame-menu .side-menu-item--active, .settings-frame-menu .side-menu-item--active:hover { background: var(--sun); color: var(--on-sun); }
.settings-frame-menu .side-menu-home { margin-bottom: .6rem; }
/* In the column of marks a row is the column's width: the wider row above ran past both edges of the
   80px column, and a mark's count stood on the scrollbar. */
@media (min-width: 901px) {
  .settings-frame--marks .settings-frame-menu .side-menu-item { width: 100%; margin: 0; padding: 0; }
}
/* "Show all tools" is an action, so it is an outlined button here like every other action of the theme. */
.settings-frame-menu .side-menu-more { width: 100%; height: 40px; margin: 1.2rem 0 0; padding: 0 12px; justify-content: center; border: 1.5px solid var(--text-dim); background: var(--card-bg); color: var(--text); font-family: inherit; font-size: .875rem; font-weight: 700; text-decoration: none; }
.settings-frame-menu .side-menu-more:hover { background: var(--sun); color: var(--on-sun); }
.og-strip b.og-strip-coral { color: var(--sun); }

/* The loud action is the accent. */
.poster-slab { background: var(--accent); color: var(--card-bg); }
.poster-slab:hover { background: var(--accent-deep); }

/* The figures strip is a dark band with sun figures. */
.og-strip { background: var(--ink-ground); color: var(--on-ink-ground); border: 0; border-radius: var(--shape-corner); padding: 10px 14px; }
.og-strip > div { border-color: color-mix(in srgb, var(--on-ink-ground) 22%, transparent); }
.og-strip b, .og-strip .og-strip-coral { color: var(--sun); }
.og-strip span { color: var(--on-ink-ground); }
.og-strip small { color: color-mix(in srgb, var(--on-ink-ground) 78%, transparent); }

/* The page start is a white box with an ink frame and a solid sun offset; its label stands on the sun. */
.page-start { background: var(--card-bg); border: 2px solid var(--text); border-radius: var(--shape-corner); box-shadow: 6px 6px 0 var(--sun); padding: 16px 20px; margin-bottom: 14px; }
/* Closed, on every page, the start is one light row (a chevron and its words): no box around it. */
.page-start.page-start--folded { background: none; border: 0; box-shadow: none; padding: 0; margin: 0 0 10px; }
.page-start.page-start--inline.page-start--folded { margin: 0; }
.page-start-head .poster-label { background: var(--sun); color: var(--on-sun); padding: 4px 10px; border-radius: var(--shape-corner-control); }

/* A prompt to copy is a white box with an ink frame, and its copy action is a filled button. */
.poster-prompt { background: var(--card-bg); border: 1.5px solid var(--text); }
.poster-prompt-head { border-bottom: 1px solid var(--border); }
.poster-prompt-actions > .poster-action { background: var(--text); color: var(--card-bg); padding: 6px 14px; border: 0; border-radius: var(--shape-corner-control); text-decoration: none; }
.poster-prompt-actions > .poster-action:hover { background: var(--accent); color: var(--card-bg); }

/* A field is a box, not an underline. */
.og-input, .select-field { border: 1px solid var(--control-border); border-radius: var(--shape-corner-control); background: var(--control-bg); padding: 10px 12px; min-height: 44px; }

/* An action is a button of one shape: filled for the main one, outlined for the rest. No underlined words, no offset shadows. */
:root .poster-action { padding: 9px 16px; border: 1.5px solid var(--text); border-radius: var(--shape-corner-control); background: var(--card-bg); color: var(--text); font-weight: 700; font-size: .95rem; line-height: 1.2; text-decoration: none; text-transform: none; letter-spacing: 0; box-shadow: none; }
:root .poster-action:hover { background: var(--sun); color: var(--on-sun); }
:root .poster-action--small { padding: 6px 12px; font-size: .875rem; }
/* Three weights, so a row of actions is not five equal buttons: the filled main action, the outlined action, and the soft one (Action's \`soft\`, class --lower) in a hairline frame with lighter words. */
:root .poster-action--lower, :root .poster-action--soft { border-color: var(--text-dim); color: var(--text); font-weight: 500; }
:root .poster-slab, :root .btn-primary, :root .poster-prompt-actions > .poster-action, :root .field-row > .poster-action { padding: 12px 18px; line-height: 1.2; border: 0; border-radius: var(--shape-corner-control); background: var(--text); color: var(--card-bg); font-weight: 700; text-decoration: none; text-transform: none; letter-spacing: 0; box-shadow: none; }
:root .poster-slab:hover, :root .btn-primary:hover, :root .poster-prompt-actions > .poster-action:hover, :root .field-row > .poster-action:hover { background: var(--accent); color: var(--card-bg); }
:root .og-mast .poster-slab { background: var(--accent); }
:root .og-mast .poster-slab:hover { background: var(--accent-deep); }
/* In the dark the deeper coral gave the dark words 4.2:1, so the button goes brighter under the pointer there. */
:root[data-theme="dark"] .og-mast .poster-slab:hover { background: var(--accent-bright); }
/* An action that deletes is red with white words: the filled ink above, written for every slab, had covered the danger tone. */
:root .poster-slab--danger, :root .poster-slab--danger:hover { background: color-mix(in srgb, var(--danger) 80%, black); color: var(--on-ink-ground); }

/* A field with its action is a boxed field and a button, not an underline inside a dashed box. */
:root .field-row { display: flex; align-items: center; gap: 8px; border: 0; background: transparent; padding: 0; }
:root .field-row > .og-input, :root .search-line > .og-input { flex: 1; min-height: 44px; padding: 0 12px; border: 1.5px solid var(--text); border-radius: var(--shape-corner-control); background: var(--card-bg); }

/* A dialog is a white sheet with an ink frame; a note in it has a frame and a sun label; its foot holds the buttons. */
:root .dlg { background: var(--card-bg); border: 1.5px solid var(--text); border-radius: var(--shape-corner-dialog); box-shadow: 0 24px 64px color-mix(in srgb, var(--text) 30%, transparent); }
:root .dlg-foot { background: var(--card-bg); border-top: 1px solid var(--border); }
:root .poster-aside { border: 1.5px solid var(--text); border-left: 6px solid var(--sun); border-radius: var(--shape-corner); background: var(--card-bg); }
:root .poster-aside > .poster-label { display: block; width: fit-content; background: var(--sun); color: var(--on-sun); padding: 3px 9px; border-radius: var(--shape-corner-control); margin-bottom: 6px; }

/* A list row's line runs unbroken across its columns. */
:root .listing--cols { column-gap: 0; --listing-gap: 0; }
:root .listing--cols > .listing-row > * { padding-right: 14px; }
:root .listing--cols > .listing-row > :last-child { padding-right: 0; }
/* A row's mark (initials, a picture) fills its column, so the space after it is the name's own: the
   name stood against the mark. */
:root .listing--cols[class*="listing--mark-"] > .listing-row > :first-child { padding-right: 0; }
:root .listing--cols[class*="listing--mark-"] > .listing-row > :nth-child(2) { padding-left: 14px; }
/* Narrow, the kind and the state of mark-name-kind-state-doors stand under the name, in its column: they start where the name starts. */
:root .listing--narrow.listing--cols.listing--mark-name-kind-state-doors > .listing-row > :is(:nth-child(3), :nth-child(4)) { padding-left: 14px; }
/* The column heads end in ONE line under the whole row, so the list visibly starts under them. The row
   is display: contents, so the line is the row's own ::after: one grid item across every column, as
   wide as the list and no wider. It takes no height: its margin pulls it over the head cells' own
   bottom border, which stays 1.5px and clear, so the rows stand where they stood.
   Until 2026-12-05 each head cell drew its part and reached 4rem past its right edge to cross the
   column gap; with the last head cell hidden, or the heads stacked in one column, that part ran past
   the list and out of the section's box. A list in a tone that is not a grid (a table of counts, a
   history) keeps the cell's own line. */
:root .listing-row--head > * { padding-bottom: .5rem; border-bottom: 1.5px solid transparent; }
:root .listing:where(:not(.list--history, .list--tree, .list--switches, .list--counts, .list--entries, .list--log, .list--pages)) > .listing-row--head::after { content: ''; grid-column: 1 / -1; height: 0; margin-top: -1.5px; border-bottom: 1.5px solid var(--text); }
:root .listing:where(.list--history, .list--tree, .list--switches, .list--counts, .list--entries, .list--log, .list--pages) > .listing-row--head > * { border-bottom-color: var(--text); }
/* A tab is an outlined button; the chosen one stands on the sun. */
:root .poster-tab { padding: 7px 12px; border: 1.5px solid var(--text); border-radius: var(--shape-corner-control); background: var(--card-bg); color: var(--text); font-weight: 700; text-transform: none; letter-spacing: 0; box-shadow: none; }
:root .poster-tab:hover, :root .poster-tab.is-on { background: var(--sun); color: var(--on-sun); }
/* A choice card and the classic outline button take the ink frame. */
:root .poster-choice { border: 1.5px solid var(--text); }
:root .poster-choice:hover { background: var(--sun); }
:root .poster-choice:hover, :root .poster-choice:hover b, :root .poster-choice:hover small { color: var(--on-sun); }
/* An action in the chosen card is a button on its own card ground, so its words are the card's, not the sun's: in the dark they read 1.1:1. */
:root .road.on .poster-action:not(:hover) { color: var(--text); }
:root .btn-outline { padding: 6px 12px; border: 1.5px solid var(--text); border-radius: var(--shape-corner-control); background: var(--card-bg); color: var(--text); font-weight: 700; text-transform: none; letter-spacing: 0; text-decoration: none; }
:root .btn-outline:hover { background: var(--sun); color: var(--on-sun); }
/* The access sticker and the quick-install box: no hard shadow, the theme's corner and frame. */
:root .poster-sticker { box-shadow: none; border: 1.5px solid var(--text); border-radius: var(--shape-corner); }
:root .mcpi { border-radius: var(--shape-corner); border-color: var(--text); }
/* A status tag reads as a sentence. */
:root .poster-status { text-transform: none; letter-spacing: 0; font-size: .8rem; }
/* An opened row is a framed box. */
:root .open-card { border: 1.5px solid var(--text); border-radius: var(--shape-corner); padding: 16px 20px; }
/* The on/off switch is large enough to read and to press. */
:root .switch > i { width: 44px; height: 24px; border-radius: 4px; }
:root .switch > i::after { width: 14px; height: 14px; top: 3.5px; left: 4px; border-radius: 2px; }
:root .switch.switch--on > i::after { left: 23px; }
/* A section's state tag is white with a frame, never the page's own tone. */
.poster-section-title small:not(.og-sec-num) { background: var(--card-bg); border-color: var(--text-dim); }

/* One height for every text button: 40px, filled or outlined, large or small. */
:root .poster-action, :root .poster-action--small, :root .poster-slab, :root .btn-primary, :root .btn-outline, :root .poster-tab,
:root .poster-prompt-actions > .poster-action, :root .field-row > .poster-action {
  box-sizing: border-box; height: auto; min-height: 40px; line-height: 19px; padding-top: 9px; padding-bottom: 9px; white-space: normal; max-width: 100%; vertical-align: middle;
  border-width: 1.5px; border-style: solid; font-size: .95rem;
}
:root .poster-slab, :root .btn-primary, :root .poster-prompt-actions > .poster-action, :root .field-row > .poster-action { border-color: var(--text); padding-left: 18px; padding-right: 18px; }
:root .poster-slab:hover, :root .btn-primary:hover, :root .poster-prompt-actions > .poster-action:hover, :root .field-row > .poster-action:hover { border-color: var(--accent); }
:root .og-mast .poster-slab { border-color: var(--accent); }
:root .og-mast .poster-slab:hover { border-color: var(--accent-deep); }
:root[data-theme="dark"] .og-mast .poster-slab:hover { border-color: var(--accent-bright); }
:root .poster-slab--danger, :root .poster-slab--danger:hover { border-color: color-mix(in srgb, var(--danger) 80%, black); }
:root .poster-action, :root .poster-action--small, :root .btn-outline, :root .poster-tab { padding-left: 14px; padding-right: 14px; }
:root .og-mast--low .og-mast-actions .og-doors .poster-action, :root .tab-row.tab-row--caption > .poster-tab.poster-tab--line { padding: 6px 12px; }
/* The same for the actions of an opened row in the app catalogue's list (list.css draws them as
   underlined words with no padding): Details and Copy fix prompt had their words on the frame. */
:root .listing.list--index > .listing-row > .listing-open .og-doors .poster-action:not(.poster-action--text) { padding: 9px 14px; font-size: .875rem; line-height: 19px; }
/* The row of tabs under a heavy rule (Tabs bar) stands clear of the rule: its tabs are framed
   buttons here, and they touched it (the notebook's librarian). */
:root .tab-row--bar.poster-row--thing { padding-top: 14px; }
:root .field-row > .og-input, :root .search-line > .og-input { min-height: 40px; height: 40px; }
:root .poster-slab--control { min-height: 40px; height: auto; }
:root .tab-row--filter > .poster-tab { font-size: .85rem; }

/* A narrow screen: the boxes give their side padding back, so what is inside keeps its width. */
@media (max-width: 700px) {
  /* A section is a flat block under an ink rule: a frame inside a frame inside a frame leaves a phone no room. */
  .og-sec { border: 0; border-top: 2px solid var(--text); border-radius: 0; background: transparent; padding: 16px 0; }
  .og-sec .og-sec { border-top: 1px solid var(--border); padding: 14px 0 0; }
  :root .open-card { padding: 10px 8px; }
  /* A list cell keeps less space on its right, so a narrow column still holds its words. */
  :root .listing--cols > .listing-row > * { padding-right: 6px; }
  :root .listing--cols > .listing-row > :last-child { padding-right: 0; }
  :root .listing--cols > .listing-row--head > * { padding-right: 0; }
  /* These lists keep their heads on a phone, so a figure's head ends where its figures end. */
  :root .listing--cols:is(.listing--keep-head, .listing--name-mark-spark-n6-doors) > .listing-row--head > .listing-n:not(:last-child) { padding-right: 6px; }
  .page-start { padding: 12px 12px; box-shadow: 4px 4px 0 var(--sun); }
  .og-strip { padding: 6px 8px; }
  .poster-section-title { font-size: 1.2rem; flex-wrap: wrap; }
}

/* An action at the end of a list row is the outlined button, a little narrower than elsewhere. The list's
   action column grows to its content (listing.css v1.37.0), so the button always fits. */
:root .poster-action--row, :root .listing-row .poster-action { padding-left: 12px; padding-right: 12px; max-width: none; white-space: nowrap; }
/* The text tone of an action is plain text: a memory key or a name that opens something. */
:root .poster-action--text, :root .listing-row .poster-action--text { border-color: transparent; background: transparent; color: inherit; padding: 0; min-height: 0; font-weight: inherit; font-size: inherit; line-height: inherit; white-space: normal; text-align: left; }
:root .poster-action--text:hover { background: transparent; color: var(--accent-text, var(--accent)); text-decoration: underline; }
/* A row's actions stand in one line with a small gap. */
:root .listing-row > .listing-doors { gap: 8px; }
/* A new row is marked with a sun dot after its name, not with a bar under it. */
:root .list-flag--new::after { position: static; display: inline-block; width: 9px; height: 9px; margin-left: 8px; border-radius: 2px; background: var(--sun); vertical-align: middle; }
/* The tag filter's label stands on the middle line of its buttons. */
:root .tab-row--filter { align-items: center; }
/* A name that opens its row is bold, with no line under it until the pointer is on it. */
:root .list-name-link { border-bottom-color: transparent; }
:root .list-name-link:hover { border-bottom-color: var(--text); }

/* A list's column heads are set a little tighter: this face is wider than the built-in one, and a head stood 4px past a 4rem column. */
:root .listing-row--head > .poster-label { letter-spacing: 0.02em; }

/* A select is as high as a button, and a tick box is large enough to see and stands at its first line. */
:root .select-field { min-height: 40px; height: 40px; padding-top: 0; padding-bottom: 0; }
:root .check-line > input[type=checkbox], :root .check-line > input[type=radio] { width: 18px; height: 18px; accent-color: var(--text); flex: 0 0 auto; }
:root .check-line:not(.check--inline) { align-items: flex-start; }
:root .check-line:not(.check--inline) > input { margin-top: 4px; }

/* Every field is a box as high as a button. A button stays on one line and never shrinks on a wide screen. */
:root .og-input, :root input.og-input, :root textarea.og-input, :root input.question-desk-field, :root input.input-field { border: 1.5px solid var(--text); border-radius: var(--shape-corner-control); background: var(--card-bg); padding: 0 12px; min-height: 40px; }
:root input.og-input { height: 40px; }
:root textarea.og-input { padding: 8px 12px; }
:root .og-input:focus { outline: 2px solid var(--sun); outline-offset: 1px; }
:root .poster-action, :root .poster-slab, :root .btn-primary, :root .btn-outline, :root .poster-tab { flex-shrink: 0; white-space: nowrap; }
:root .poster-action--text { white-space: normal; flex-shrink: 1; }
:root .poster-tab--filter { height: 40px; }
:root .poster-tab--filter > * { line-height: 1; }
@media (max-width: 700px) {
  :root .poster-action, :root .poster-slab, :root .btn-primary, :root .btn-outline, :root .poster-tab { white-space: normal; flex-shrink: 1; }
  :root .poster-action--row, :root .listing-row .poster-action { white-space: nowrap; flex-shrink: 0; }
}

/* A tab is a framed button in the body face: no line under its word in any of its cuts. */
:root .poster-tab { text-decoration: none; font-family: var(--font-body); }
/* A tag inside a list cell is measured with its frame, so its own max-width keeps it inside the cell,
   and it wraps between its words. The boards list sizes its visibility column to the tag in every
   theme (css/components/listing.css, name-state-count-last-doors). */
:root .listing-row .poster-chip { box-sizing: border-box; white-space: normal; }
/* An opened row's box is the row's last cell, so the rule above that takes a last cell's right padding
   away took the box's too: its status and its times stood on its right frame (an agent's task). The
   box keeps the padding listing.css gives it on its left. */
:root .listing--cols > .listing-row > .listing-open:last-child { padding-right: 1.2rem; }
@media (max-width: 700px) {
  :root .listing--cols > .listing-row > .listing-open:last-child { padding-right: .8rem; }
}

/* The home. A band is a white card like a section of a Settings page, and its headline says the
   contents rail's number in the same sun tile (ContentsRail.js writes data-rail-n). */
.poster-band, .poster-chooser, .open-items { background: var(--card-bg); border: 1px solid var(--card-border); border-radius: var(--shape-corner); padding: 24px; margin-top: 20px; }
.poster-band .poster-band, .poster-chooser .poster-band, .poster-band .open-items { border: 0; border-radius: 0; padding: 0; background: transparent; }
:root .poster-section-title[data-rail-n]::before { display: inline-flex; align-items: center; justify-content: center; flex: none; box-sizing: border-box; min-width: 40px; height: 40px; padding: 0 10px; margin: 0; border-radius: var(--shape-corner-control); background: var(--sun); color: var(--on-sun); font-family: var(--font-mono); font-size: .95rem; font-weight: 500; }
:root .open-items-title[data-rail-n]::before, :root .list-group-title[data-rail-n]::before { display: inline-flex; align-items: center; justify-content: center; box-sizing: border-box; min-width: 40px; height: 40px; padding: 0 10px; margin: 0 12px 0 0; border-radius: var(--shape-corner-control); background: var(--sun); color: var(--on-sun); font-family: var(--font-mono); font-size: .95rem; font-weight: 500; vertical-align: middle; }
/* The sentence that says where a band stands (how many things wait) is the dark state band of a
   Settings page: ink ground, light words, never a pale tint. */
.poster-band > .state-line { margin: 0; padding: 12px 16px; border-radius: var(--shape-corner); background: var(--ink-ground); color: var(--on-ink-ground); font-size: 1.05rem; font-weight: 700; }
.poster-band > .state-line.state-line--attention { box-shadow: inset 6px 0 0 var(--sun); }
/* The block that starts the chat is the home's one loud box: the ink frame and the sun's offset shadow that a
   Settings page gives its page start. */
.poster-chooser { border: 2px solid var(--text); box-shadow: 6px 6px 0 var(--sun); }
/* The Settings overview's totals are the dark state band of a Settings page, level and as high as
   its figures: not the poster's tilted coral band, which was the largest thing on the page and said
   only how many of each thing there are. The app catalogue's fitted band keeps its own cut. */
.number-band:not(.number-band--fitted) .number-band-row { margin: 20px 0 16px; padding: 14px 20px; gap: 10px 44px; align-items: flex-start; border-radius: var(--shape-corner); background: var(--ink-ground); color: var(--on-ink-ground); }
.number-band:not(.number-band--fitted) .number-band-row::before, .number-band:not(.number-band--fitted) .number-band-row::after { content: none; }
.number-band:not(.number-band--fitted) .number-band-item { gap: 2px; color: var(--on-ink-ground); }
.number-band:not(.number-band--fitted) .number-band-value { font-size: 2rem; color: var(--sun); }
.number-band:not(.number-band--fitted) .number-band-item:hover .number-band-value { color: var(--on-ink-ground); }
.number-band:not(.number-band--fitted) .number-band-label { color: var(--on-ink-ground); }
/* The person's name on the home is a heading beside a small picture, not a poster's headline. */
.poster-masthead-name { font-size: 2.25rem; }
.poster-masthead-avatar { width: 64px; height: 64px; }
@media (max-width: 720px) {
  .poster-band, .poster-chooser, .open-items { padding: 14px 12px; }
  .poster-chooser { box-shadow: 4px 4px 0 var(--sun); }
}
${publicCss()}`;
}

/** The theme as a record. `builtin` is false on the style so the theme's sheet draws it (sheet.ts). */
export function selkeaTheme(): ShippedTheme {
    const tokens = styleTokens();
    // Luumu keeps the id `selkea`, so a person who chose Selkeä before has the default style still.
    const ids: Record<SelkeaDarkName, string> = { luumu: SELKEA_ID, yosini: `${SELKEA_ID}-yosini`, petrooli: `${SELKEA_ID}-petrooli` };
    const styles: Style[] = (Object.keys(SELKEA_DARK) as SelkeaDarkName[]).map((name) => ({
        id: ids[name], name: SELKEA_DARK[name].name, builtin: false,
        light: { ...tokens }, dark: selkeaDarkTokens(name),
        faces: { headline: 'Hanken Grotesk', body: 'Hanken Grotesk', mono: 'JetBrains Mono' },
        onlyMode: null, retired: false,
    }));
    return {
        id: SELKEA_ID, name: 'Selkeä', builtin: true, styles, defaultStyle: SELKEA_ID, offeredStyles: styles.map((s) => s.id),
        shapes: { ...SHAPES }, componentCss: {}, css: themeCss(), retired: false,
        basedOn: null, createdBy: null, createdAt: null, updatedBy: null, updatedAt: null,
    };
}
