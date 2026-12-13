/**
 * @file src/services/themes/selkea-public.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The part of the Selkeä theme CSS that reaches the node's public pages and the parts of
 *   the inner pages its first rules did not: the front page and the showroom pages (how it works,
 *   for your business, the build and connect stories, help, members, the change log, everything, the
 *   glossary, transparency, start), the classic pages (classic, aimeat-os) and the account controls
 *   in the top bar, and inside the app the operator menu of the admin pages, the fleet page title and
 *   the shut card. Every page of the node follows Selkeä (Jouni, 2026-12-13), and until then the
 *   page sheets' poster shapes (capitals with an offset text shadow, 3 to 4 px frames, offset block
 *   shadows, underlined-word links, ink bands) reached these pages unchanged.
 *
 *   The rules say only what Selkeä says elsewhere: white boxes with a thin ink frame and a small
 *   corner, no offset shadows, headings in sentence case at the face's own weight, labels in capitals
 *   with a little tracking, the sun as a solid colour on a label, a number tile and the chosen item,
 *   every button and field 40 px high, an action a filled or an outlined button, and a dark ground
 *   only for a strip of figures. Every value is a token or a shape value, so the dark styles follow.
 *   Each selector starts at :root, so it outweighs the page sheet's own rule for the same class
 *   whatever order the sheets load in; the Poster theme never loads this sheet, so its look stays.
 *
 *   ORDER MATTERS, as in selkea.ts: the groups go from the general (tokens, headings, boxes) to the
 *   particular (one page's parts), and a later rule overrides an earlier one on purpose.
 * @structure publicCss
 * @usage import { publicCss } from './selkea-public.js'; selkea.ts appends publicCss() to its theme CSS.
 * @version-history
 *   v1.0.0 — 2026-12-13 — Initial: the public pages, the classic shell's corners and shadows, the account
 *     controls, the operator menu, the fleet page title and the shut card; the how-it-works map
 *     (.hiw-box, .hiw-part, .hiw-gate, .hiw-life-step) and the hero's product film.
 */

/** The theme CSS for the public pages and the parts of the inner pages selkea.ts does not reach. */
export function publicCss(): string {
    return `
/* ── The public pages (selkea-public.ts) ── */

/* The classic shell's corners and soft shadows come from tokens, so one rule takes them to the theme's
   corner and to no shadow. The account pill reads its corner from its own token. */
html:root { --radius: 4px; --radius-md: 4px; --radius-lg: 4px; --radius-xl: 4px; --radius-sm: 3px; --radius-xs: 3px; --shadow-sm: none; --shadow-md: none; --aimeat-pill-radius: var(--shape-corner-control); }

/* A heading is in sentence case at the face's own weight, with no offset shadow. */
:root :is(.ld-sh-title, .ld-sh-h2, .ld-sh-h3, h2.ld-sh-box-label, .ld-sh-trust-title, .ld-h1, .ld-h2, .ld-path h3, .ld-stats-line, .ld-casegroup-title, .ld-v2-close-line, .ld-v2-stage, .ld-v2-slide-page, .ld-v2-card-shot-ph, .ld-v2-self-ph, .hiw-block-title,
  .bs-title, .chg-title, .chg-month, .ev-title, .ev-h2, .hlp-title, .hlp-human .section-title, .hlp-agent .section-title, .mbr-title, .gl-area-title, .contact-card-title, .signed-out-door-title, h1.poster-intro-title) {
  text-transform: none; text-shadow: none; letter-spacing: var(--font-poster-tracking); font-family: var(--font-headline); font-weight: var(--font-poster-weight); line-height: var(--font-poster-leading);
}
:root :is(.ld-sh-title, .bs-title, .chg-title, .ev-title, .hlp-title, .mbr-title, .ld-bhero .ld-h1, h1.poster-intro-title) { font-size: clamp(2rem, 4.4vw, 3.25rem); }
:root :is(.ld-h1, .ld-sh-h2, .ev-h2, .ld-casegroup-title, .ld-sh-trust-title, h2.ld-sh-box-label, .ld-h2) { font-size: clamp(1.4rem, 2.4vw, 1.875rem); }
:root :is(.ld-sh-h3, .ld-path h3, .ld-stats-line, .hlp-human .section-title, .hlp-agent .section-title, .gl-area-title, .contact-card-title, .ld-v2-close-line, .chg-month) { font-size: 1.25rem; }
:root .chg-month { color: var(--text); }
:root h2.ld-sh-box-label { color: var(--text); }
:root .ld-v2-close-line span:last-child { color: var(--accent); }

/* A label is in capitals with the theme's tracking, in the body face. */
:root :is(.ld-sh-box-label:not(h2),.ld-sh-tier-name, .ld-v2-slide-where, .ld-v2-counter, .ld-v2-cloud-groupname, .ld-v2-card-facts dt, .ld-v2-slide-note, .ld-gen-preview-label, .ld-log-label, .ld-log-dogfood-label, .st-verdict-label,
  .bs-rail-label, .cs-address-label, .chg-more-row, .chg-group-label, .chg-rail-label, .chg-kind, .chg-entry-impact b, .chg-close-label, .ev-stamp, .ev-count, .ev-label, .ev-mark, .ev-table th, .bs-track-name, .bs-door-title) {
  font-family: var(--font-body); font-weight: 700; text-transform: var(--shape-case-label); letter-spacing: var(--shape-tracking-label); text-shadow: none;
}
/* The line under the front page's headline is a sentence, so it reads as one: no capitals, in ink. */
:root .ld-sh-position { font-family: var(--font-body); font-weight: 600; text-transform: none; letter-spacing: 0; color: var(--text); font-size: clamp(1rem, 1.4vw, 1.2rem); }
/* The kicker over a headline and the sticker on a picture are labels on the sun. */
:root :is(.ld-sh-kicker, .ld-sh-sticker) { background: var(--sun); color: var(--on-sun); border: 0; border-radius: var(--shape-corner-control); box-shadow: none; padding: 6px 10px; font-family: var(--font-body); font-size: .8rem; font-weight: 700; text-transform: var(--shape-case-label); letter-spacing: var(--shape-tracking-label); }
/* A card's own name is a short heading, not a label. */
:root :is(.bs-track-name, .bs-door-title) { text-transform: none; letter-spacing: 0; font-size: 1.05rem; font-weight: 800; }

/* A box is white with a thin ink frame and the theme's corner: no offset shadow and no tilt. */
:root :is(.showroom-section, .ld-path, .hiw-box, .hiw-part, .ld-app-card, .ld-case, .ld-sh-tier, .ld-v2-card, .ld-v2-stage, .bs-ideabox, .bs-track, .bs-promptbox, .bs-door, .bs-card, .bs-builder, .cs-step, .cs-door, .chg-entry, .mbr-card, .hlp-questions .collapsible,
  .ld-invite .collapsible, .mgd-note, .os-step, .tp-limits, .st-opt, .st-verdict-card, .st-pb-section, .st-door, .cl-welcome-section, .cl-board-list, .cl-card, .cl-prompt-box, .cl-return-section, .cl-connect-section, .ld-askai-box, .ld-gen-idea, .ld-gen-preview, .ld-gen-trackcard) {
  border: var(--shape-frame) solid var(--card-border); border-radius: var(--shape-corner); box-shadow: none; transform: none;
}
:root :is(.ld-app-card, .mbr-card, .chg-entry):is(:hover, :focus-visible, :nth-child(n), :nth-of-type(n)) { box-shadow: none; transform: none; }
:root .chg-entry.is-highlight { border-width: var(--shape-frame-heavy); }
:root :is(.tp-facts, .tp-code, .gl-form, .cl-anon-banner, .cl-card-icon, .cl-launcher-cta, .ld-loop, .pa-panel, .collapsible) { border-radius: var(--shape-corner); box-shadow: none; }
:root .cl-anon-banner { color: var(--text); }
:root .os-step:hover { box-shadow: none; }
/* How it works: the approval box is a thin dashed accent frame, the life of knowledge a thin rule. */
:root .hiw-gate { border: var(--shape-frame) dashed var(--accent); border-radius: var(--shape-corner); }
:root .hiw-life-step { border-top-width: var(--shape-frame); }

/* A picture has the thin ink frame and the corner, standing straight with no offset shadow. */
:root :is(.ld-sh-picture-img, .ld-sh-wallintro-img, .ld-sh-store-img, .ld-sh-room-img, .bs-picture, .bs-card-shot, .ld-app-shot, .ld-bhero-img, .ld-example-img, .ld-v2-signage-iframe, .ld-hero2-shot, .ld-v2-slide-frame, .ld-v2-card-shot) {
  border: var(--shape-frame) solid var(--card-border); border-radius: var(--shape-corner); box-shadow: none; transform: none;
}
:root :is(.ld-bhero-img, .ld-example-img) { width: 100%; margin: 0; }
:root .ld-v2-slide-frame { background: var(--bg-surface); }

/* A band of words is a box on the page ground, not an ink or a sun ground. Only a strip of figures
   keeps a dark ground. */
:root :is(.showroom-band, .ld-sh-close, .ld-band--ink, .showroom-band--sun, .ld-band--sun, .ld-sh-store, .chg-close, .ld-log-dogfood) {
  background: var(--card-bg); color: var(--text); border: var(--shape-frame) solid var(--card-border); border-radius: var(--shape-corner); box-shadow: none;
}
:root :is(.ld-band--ink, .ld-band--sun) { margin-left: 0; margin-right: 0; }
:root :is(.ld-sh-store, .ld-band--sun, .showroom-band--sun, .chg-close, .ld-log-dogfood) { background: var(--bg-surface); }
:root :is(.ld-sh-trust-title, .ld-sh-trust-item-title, .ld-band--ink .ld-casegroup-title, .chg-close-label) { color: var(--text); }
/* The sun band's words were --on-sun, which stays dark in the dark mode; on the surface ground they are the page's words. */
:root :is(.ld-band--sun, .showroom-band--sun) :is(.ld-casegroup-title, .ld-sov-list li, .ld-path-cta), :root .ld-log-dogfood-label { color: var(--text); }
:root .ld-band--sun .ld-sov-list li::before { background: var(--text); }
:root .ld-band--sun .ld-path-cta { border-bottom-color: var(--text); }
:root :is(.ld-sh-trust-item, .ld-band--ink .ld-sov-list li) { border: 1px solid var(--border); border-radius: var(--shape-corner-control); color: var(--text); }
:root .ld-sh-trust-line { color: var(--text-dim); }
:root :is(.ld-sh-trust-line a, .chg-close a) { color: var(--accent); }
/* The live figures are the dark strip of a Settings page: ink ground, sun figures, no frame. */
:root .nt-strip { background: var(--ink-ground); color: var(--on-ink-ground); border: 0; border-radius: var(--shape-corner); }
:root .nt-value { font-family: var(--font-headline); font-weight: var(--font-poster-weight); }
/* The story's contents is a light rail with number tiles; the chosen beat's tile is the sun. */
:root .bs-rail { background: var(--card-bg); color: var(--text); border: var(--shape-frame) solid var(--card-border); border-radius: var(--shape-corner); box-shadow: none; }
:root .bs-rail-label { color: var(--text-dim); }
:root .bs-rail-item { color: var(--text-dim); opacity: 1; }
:root :is(.bs-rail-item:hover, .bs-rail-item.is-on) { color: var(--text); }
:root .bs-rail-num { border: 0; border-radius: var(--shape-corner-control); background: var(--bg-surface); color: var(--text); font-family: var(--font-mono); }
:root .bs-rail-item.is-on .bs-rail-num { background: var(--sun); color: var(--on-sun); }
/* A beat's number is a sun tile, as a section's number is on a Settings page. */
:root .bs-num { display: inline-flex; align-items: center; justify-content: center; min-width: 56px; height: 56px; padding: 0 12px; box-sizing: border-box; border-radius: var(--shape-corner-control); background: var(--sun); color: var(--on-sun); font-family: var(--font-mono); font-size: 1.5rem; text-shadow: none; }
:root .ev-num { box-shadow: none; border-radius: var(--shape-corner-control); }
:root .ev-mark { border-radius: var(--shape-corner-control); }
/* A table's head row is ink words on the surface ground over an ink line, as a list's heads are. */
:root .ev-table th { background: var(--bg-surface); color: var(--text); border-bottom: 1.5px solid var(--text); }
:root .ev-tablebox { box-shadow: none; border: var(--shape-frame) solid var(--card-border); border-radius: var(--shape-corner); }
:root .chg-kind { border-width: var(--shape-frame); border-radius: var(--shape-corner-control); }
:root:not([data-theme="dark"]) .chg-kind-security { color: color-mix(in srgb, var(--danger) 80%, black); border-color: currentColor; }
/* A new feature's tag: the card's ground as its words, which reach 4.5:1 on the accent in both modes. */
:root .chg-kind-feature { color: var(--card-bg); }
:root[data-theme="dark"] .chg-kind-security { color: color-mix(in srgb, var(--danger) 70%, white); border-color: currentColor; }
/* The ink foot (InkFoot) draws its ground in --text, which is light in the dark mode, under sun links;
   the ink ground stays dark in both modes. */
:root .poster-foot { background: var(--ink-ground); color: var(--on-ink-ground); }
:root .md-body blockquote { border-left-width: var(--shape-frame-heavy); }
:root .ld-v2-opens-item.poster-panel { border-left: var(--shape-frame-heavy) solid var(--text); border-radius: 0; }
:root .ld-v2-card-prompt { border-width: var(--shape-frame); border-radius: var(--shape-corner-control); }
:root :is(.ld-sh-close, .ld-band--ink + .ld-band--sun) { margin-top: 20px; }
:root .bs-card--mine { outline-width: var(--shape-frame-heavy); }
:root .ld-v2-dot { border-width: var(--shape-frame); border-radius: 3px; }
:root :is(.ld-v2-stage--more, .ld-v2-frame--more, .ld-v2-stage--self) { background: var(--bg-surface); color: var(--text); }

/* Every action is a button 40px high: filled (ink, the accent under the pointer) for the main one,
   outlined (an ink frame, the sun under the pointer) for the rest. No capitals, no underline, no offset shadow. */
:root :is(.showroom-slab, .ld-sh-btn, .showroom-door, .ld-sh-door, .hlp-door, .ld-wish-go, .ld-v2-arrow, .og-door, .og-doors > .og-crumb-link--inline, .cl-save-btn, .cl-register-btn, .cl-launcher-cta, .chg-chip, .hlp-tab) {
  box-sizing: border-box; display: inline-flex; align-items: center; justify-content: center; gap: 8px; min-height: 40px; height: auto; padding: 9px 18px;
  border: 1.5px solid var(--text); border-radius: var(--shape-corner-control); background: var(--card-bg); color: var(--text);
  font-family: var(--font-body); font-size: .95rem; font-weight: 700; line-height: 19px; text-transform: none; letter-spacing: 0; text-decoration: none; text-shadow: none; box-shadow: none; transform: none; max-width: 100%; white-space: normal; text-align: center;
}
:root :is(.showroom-slab, .ld-sh-btn, .showroom-door, .ld-sh-door, .hlp-door, .ld-wish-go, .ld-v2-arrow, .og-door, .og-doors > .og-crumb-link--inline, .chg-chip, .hlp-tab):hover { background: var(--sun); color: var(--on-sun); border-color: var(--text); box-shadow: none; transform: none; }
:root :is(.showroom-slab:not(.showroom-slab--sun), .ld-sh-btn--hot, .ld-sh-btn--ink, .ld-wish-go, .cl-save-btn, .cl-register-btn, .cl-launcher-cta) { background: var(--text); color: var(--card-bg); border-color: var(--text); }
:root :is(.showroom-slab:not(.showroom-slab--sun), .ld-sh-btn--hot, .ld-sh-btn--ink, .ld-wish-go, .cl-save-btn, .cl-register-btn, .cl-launcher-cta):hover { background: var(--accent); color: var(--card-bg); border-color: var(--accent); }
:root .ld-wish--quiet .ld-wish-go { background: var(--card-bg); color: var(--text); border-color: var(--text); }
:root .ld-wish--quiet .ld-wish-go:hover { background: var(--sun); color: var(--on-sun); }
:root .ld-sh-close .ld-sh-btn { border-color: var(--text); box-shadow: none; }
:root .showroom-door.store-soon { border-bottom-color: var(--text); }
:root :is(.og-door--danger) { color: var(--accent); border-color: var(--accent); }
/* The chosen chip or tab stands on the sun. */
:root :is(.chg-chip.is-on, .hlp-tab.active, .ev-toggle.is-on, .ld-v2-autobtn.is-on, .ld-wall-sort-btn.is-on) { background: var(--sun); color: var(--on-sun); border-color: var(--text); }
:root .chg-chip:disabled { box-shadow: none; }
:root .hlp-tabs { gap: 8px; flex-wrap: wrap; }
:root .kp-desk .og-choice-btn { text-transform: none; letter-spacing: 0; font-size: .875rem; }
/* The words of the cloud are buttons too: a frame, the corner, the sun when lit, no growth. */
:root .ld-v2-word { min-height: 40px; border-width: var(--shape-frame); border-radius: var(--shape-corner-control); box-shadow: none; }
:root .ld-v2-word.is-lit { border-color: var(--text); box-shadow: none; transform: none; }
:root .ld-v2-bigbutton { border: var(--shape-frame-heavy) solid var(--text); border-radius: var(--shape-corner); box-shadow: none; text-transform: none; letter-spacing: 0; font-family: var(--font-body); font-weight: 800; }
:root .ld-v2-bigbutton:active { box-shadow: none; transform: translateY(2px); }
:root .ld-v2-bigbutton-cap { text-transform: none; letter-spacing: 0; }
/* The classic buttons of these pages keep the theme's case and frame where a poster sheet set capitals. */
:root :is(.pf .btn-outline, .pf .btn-ghost, .pf .btn-danger) { text-transform: none; letter-spacing: 0; border-width: 1.5px; border-radius: var(--shape-corner-control); box-shadow: none; }
:root :is(.btn-outline, .btn-ghost) { box-shadow: none; min-height: 40px; }
/* The portfolio's quiet button is the soft action: a hairline frame all round, not a rule under a word. */
:root :is(.pf, .portfolio-container, .portfolio-viewer-full) .btn-ghost { box-sizing: border-box; border: 1.5px solid var(--text-dim); border-radius: var(--shape-corner-control); text-transform: none; letter-spacing: 0; padding: 9px 14px; }

/* A field is a box as high as a button, with the ink frame and the corner. */
:root :is(.ld-wish-input, .chg-search, .ev-search-input, .gl-filter, .ld-wall-search, .cl-memory-input, .kp-field, .og-textarea, .portfolio-container textarea.input-field, .portfolio-paste-area, .signed-out-door-address) {
  box-sizing: border-box; min-height: 40px; border: 1.5px solid var(--text); border-radius: var(--shape-corner-control); background: var(--card-bg); color: var(--text); box-shadow: none; font-family: var(--font-body);
}
:root :is(input.ld-wish-input, input.chg-search, input.ev-search-input, input.gl-filter, input.ld-wall-search, input.kp-field) { height: 40px; padding: 0 12px; font-size: 1rem; }
:root :is(.ld-wish-input, .chg-search, .ev-search-input, .gl-filter, .ld-wall-search, .kp-field, .og-textarea):focus { outline: 2px solid var(--sun); outline-offset: 1px; box-shadow: none; }
:root .og-textarea { padding: 8px 12px; }
:root .kp-desk { border-bottom-width: var(--shape-frame-heavy); }
:root .portfolio-upload-zone { border: 1.5px dashed var(--text); border-radius: var(--shape-corner); }

/* A link that names a thing is bold with no line under it until the pointer is on it. */
:root :is(.hlp-toc a, .ev a.ev-feature) { text-decoration: none; }
:root :is(.hlp-toc a, .ev a.ev-feature):hover { text-decoration: underline; color: var(--accent); }
:root .hlp-steps a { color: var(--accent); border-bottom: 0; }
/* The change log's months are a light rail like the Settings menu: a ground under the pointer, no rule. */
:root .chg-rail-month { border: 0; border-radius: var(--shape-corner-control); padding: .4rem .6rem; color: var(--text); }
:root .chg-rail-month:hover { background: var(--bg-surface); color: var(--text); }

/* ── Inside the app ── */

/* The operator menu is a light rail like the Settings menu: group names in ink and sentence case, a
   ground under the pointer, and the open page the one filled box on the sun. */
:root :is(.operator-menu, .menu-find--operator) { --operator-menu-ground: var(--card-bg); --operator-menu-ink: var(--text); --operator-menu-dim: var(--text-dim); --operator-menu-hover: var(--bg-surface); }
:root .operator-menu { border-right: 1px solid var(--border); }
:root .operator-menu-group, :root .menu-find--operator .menu-find-title { color: var(--text); text-transform: none; letter-spacing: 0; font-size: .9rem; font-weight: 800; margin-top: 1.1rem; }
:root .operator-menu-item, :root .menu-find--operator .menu-find-row, :root .menu-find--operator .menu-find-row.is-sel { box-sizing: border-box; width: calc(100% - 16px); margin: 0 8px; padding: 6px 10px; border-radius: var(--shape-corner-control); }
:root .operator-menu-item:hover { background: var(--bg-surface); }
:root .operator-menu-item--active, :root .operator-menu-item--active:hover { background: var(--sun); color: var(--on-sun); }
:root .menu-find--operator :is(.menu-find-label, .menu-find-num) { color: var(--text); }
:root .menu-find--operator .menu-find-box { border-bottom: 1px solid var(--border); }
/* The contents folded into one row on a narrow screen is a light box like the menu. */
:root .og-rail-fold { background: var(--card-bg); color: var(--text); border: var(--shape-frame) solid var(--card-border); box-shadow: none; }
:root .og-rail-fold :is(.og-rail-label, .og-rail-link) { color: var(--text); }
:root .og-rail-fold .og-rail-link { opacity: 1; }
:root .og-rail-fold :is(.og-rail-fold-head em, .og-rail-link i, .og-rail-link em) { color: var(--accent); }
:root .og-rail-fold-head::after { border-color: var(--text); }
:root .og-rail-fold .og-rail hr { border-top-color: var(--border); }
/* A section's number keeps the words of the sun on the admin pages too: operator-frame.css paints it
   in the accent, 3:1 on the sun. */
:root .operator-frame-page .og-sec-h h2.poster-section-title small.og-sec-num, :root .og-kp--public .og-sec h2.poster-section-title small.og-sec-num { color: var(--on-sun); }
/* A danger tag's words reach 4.5:1 on its pale ground in the light mode. */
:root:not([data-theme="dark"]) .poster-status--danger { color: color-mix(in srgb, var(--danger) 80%, black); }
/* The fleet's list stands in a white card like a list on a Settings page. */
:root .poster-page > .layout-below--section:has(> .list-group-head) { background: var(--card-bg); border: 1px solid var(--card-border); border-radius: var(--shape-corner); padding: 20px 24px; margin-top: 20px; }
/* The card that says a page is shut is a white box, not a rule. */
:root .operator-frame-shut-card { background: var(--card-bg); border: 1px solid var(--card-border); border-radius: var(--shape-corner); padding: 24px; }

/* The account controls in the top bar: the theme's corner, and a button 40px high. */
:root :is(.aimeat-icon-btn, .aimeat-pop-btn) { width: 40px; min-width: 40px; height: 40px; border-radius: var(--shape-corner-control); }
:root :is(.aimeat-sign-btn, .aimeat-auth-compact) { box-sizing: border-box; min-height: 40px; padding: 0 14px; border-radius: var(--shape-corner-control); text-transform: none; letter-spacing: 0; font-family: var(--font-body); font-size: .875rem; font-weight: 700; }
:root .aimeat-auth-pill { border-radius: var(--shape-corner-control); padding: 3px 3px 3px 11px; }
:root .aimeat-auth-label { text-transform: var(--shape-case-label); letter-spacing: var(--shape-tracking-label); }
:root .aimeat-auth-dot { border-radius: 2px; }
:root .topnav-center { border-radius: var(--shape-corner-control); }
/* The page the person is on stands on the sun in the top bar's links, with no line under it. */
:root :is(.topnav-right a.active, .topnav-menu > a.active) { box-sizing: border-box; display: inline-flex; align-items: center; min-height: 40px; text-decoration: none; background: var(--sun); color: var(--on-sun); border-radius: var(--shape-corner-control); }
:root .lang-btn { min-height: 40px; min-width: 40px; border-radius: var(--shape-corner-control); }
:root .topnav-burger { box-sizing: border-box; min-width: 40px; min-height: 40px; border-radius: var(--shape-corner-control); }
:root .topnav-right a.topnav-home { width: 40px; height: 40px; border-radius: var(--shape-corner-control); }

@media (max-width: 700px) {
  :root :is(.showroom-band, .ld-sh-close, .ld-band--ink, .ld-band--sun, .ld-sh-store, .chg-close) { padding-left: 16px; padding-right: 16px; }
  :root .poster-page > .layout-below--section:has(> .list-group-head) { padding: 14px 12px; }
}
`;
}
