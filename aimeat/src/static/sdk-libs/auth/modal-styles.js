/**
 * @file auth/modal-styles.js
 * @description The sign-in modal's stylesheet, in the poster face the home, the front page and the
 *   profile wear: the wordmark and the node's domain as a crumb, the sentence as a masthead in the
 *   poster face, a 3px ink frame with the sun's offset shadow, underlined fields, small coral labels,
 *   the open tab on the sun, one ink slab for the loud action and an underlined word for the quiet
 *   one. Every colour and face is a page token with a fallback, the same rule the pill follows in
 *   theme.js, so the modal is ink on paper in the shell, light on a dark page, and whatever a
 *   palette says on an app origin. Class-based: nothing in modal.js is styled inline.
 * @structure HEART_SVG, RULE_MARKS (the dialog's two marks) · MODAL_CSS (one string, injected by modal.js into its own <style>).
 * @usage import { MODAL_CSS } from './modal-styles.js';
 * @version-history
 *   v1.11.1 — 2026-12-23 — Labels, errors, numbers and hover words use --accent-text: the accent on paper gave small text 3.4:1.
 *   v1.11.0 — 2026-12-22 — The sentence that stays on every step (.aimeat-notice, modal.js opts.notice).
 *   v1.10.0 — 2026-12-22 — The line that says a second Escape closes (.aimeat-esc-note, modal-speech.js).
 *   v1.9.0 — 2026-12-21 — The scrim's top and height follow the visual viewport (modal-focus.js): on an
 *     iPhone the keyboard covered the username field and the dialog could not scroll it into view.
 *   v1.8.0 — 2026-12-14 — The "or" line under the provider buttons, which now open the body, sits closer
 *     to them (.aimeat-providers .aimeat-or).
 *   v1.7.0 — 2026-11-28 — Nothing under a field moves when it loses focus: the hints are always shown and
 *     the username rules stay while there is a value (the create button moved under the press). At
 *     360 px: the action row wraps, the X stays beside the wordmark (the brand takes flex-basis 0), the
 *     frame's padding is smaller, and the passkey hint has space under it. A link in a hint is
 *     underlined ink (the reset step's contact address).
 *   v1.6.1 — 2026-11-28 — The crumb and the brand wrap, and the brand keeps at least 14 characters'
 *     width: at 360 px the address stood one character a line beside the language switch and the X.
 *   v1.6.0 — 2026-11-02 — The two-step enrolment step's QR code, key and backup-code list (.aimeat-ts-*).
 *     The QR stands on white whatever the theme, because an authenticator app reads dark on light.
 *     The key wraps between its groups of four (overflow-wrap only when one group cannot fit).
 *   v1.5.0 — 2026-11-01 — The node's address in the crumb is shown whole and wraps when long, not cut
 *     with an ellipsis (Jouni's review of v33, K24).
 *   v1.4.0 — 2026-10-31 — HEART_SVG and RULE_MARKS moved here from modal.js unchanged (pure extraction,
 *     for the line ceiling).
 *   v1.3.0 — 2026-09-29 — The link row under the sign-in form wraps: with the third link (the emailed
 *     sign-in link) the Finnish row ran past the dialog's right edge.
 *   v1.2.0 — 2026-08-29 — The wordmark reads --font-wordmark (Archivo Black) rather than the headline
 *     face, and the headline reads the poster tracking and leading tokens, so Fjalla One is set with
 *     the room it needs.
 *   v1.1.1 — 2026-08-29 — A hint and the username rules show only while the field has focus; leaving
 *     the field folds them away, so the form stays as short as its labels.
 *   v1.1.0 — 2026-08-29 — The close control (.aimeat-close): a 26px ink-framed X beside the language switch.
 *   v1.0.2 — 2026-08-29 — A field's hint waits for focus or a value (.has-value), so the create form is
 *     not a wall of small print.
 *   v1.0.1 — 2026-08-29 — Ink and paper through ink.js, so the fallback follows the theme on an app
 *     page that named --text but not --bg.
 *   v1.0.0 — 2026-08-29 — Extracted from modal.js and redrawn on the design canvas "AIMEAT Sign-in
 *     Dialog" (headline-led): replaces the DM Sans, 10px radii and coral-gradient skin.
 */
import { inkVarsCss } from './ink.js';

// Ink and paper are defined on the scrim by ink.js: the page's --text / --bg first, then a
// fallback that follows the theme, so the dialog is never pale-on-pale on a dark app page.
var ink = 'var(--aimeat-ink)';
var paper = 'var(--aimeat-paper)';
var dim = 'var(--text-dim,#6B7280)';
var line = 'var(--border,#E5E7EB)';
var accent = 'var(--accent,#E8564A)';
// The accent as words: small text needs 4.5:1, which the coral of the rules and marks does not give on paper.
var accentText = 'var(--accent-text,var(--accent,#E8564A))';
var sun = 'var(--sun,#FFB52E)';
var onSun = 'var(--on-sun,#1A1A2E)';
var okc = 'var(--success-fg,#047857)';
var font = "var(--font-showroom-body,'Archivo','DM Sans',system-ui,sans-serif)";
var poster = "var(--font-poster,'Archivo Black','Archivo',system-ui,sans-serif)";
// The wordmark is a mark, not a headline: it keeps Archivo Black whatever face the headlines wear.
var wordmark = "var(--font-wordmark,'Archivo Black','Archivo',system-ui,sans-serif)";
var section = "var(--font-poster-section,'Archivo','DM Sans',system-ui,sans-serif)";
var mono = "var(--font-mono,'JetBrains Mono','SF Mono',monospace)";

export const HEART_SVG = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 21s-7.5-4.6-9.6-9.2C.8 8.2 3 4.5 6.7 4.5c2 0 3.6 1.1 4.5 2.6.9-1.5 2.5-2.6 4.5-2.6 3.7 0 5.9 3.7 4.3 7.3C19.5 16.4 12 21 12 21z"></path></svg>';
export const RULE_MARKS = '<svg class="r-ok" viewBox="0 0 12 12" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="square" aria-hidden="true"><path d="M2 6.5 5 9.5 10 3"></path></svg>'
  + '<svg class="r-no" viewBox="0 0 12 12" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><rect x="2" y="2" width="8" height="8"></rect></svg>';

export var MODAL_CSS = [
  inkVarsCss(['.aimeat-scrim']),
  // The scrim covers the part of the window a person sees: modal-focus.js sets --aimeat-vv-top and
  // --aimeat-vv-height from the visual viewport, which a phone's keyboard shrinks while the layout
  // viewport stays, so the dialog scrolls above the keyboard instead of under it.
  '.aimeat-scrim{position:fixed;left:0;right:0;top:var(--aimeat-vv-top,0px);height:var(--aimeat-vv-height,100%);background:rgba(26,26,46,.4);backdrop-filter:blur(8px);display:flex;',
    'align-items:flex-start;justify-content:center;overflow-y:auto;z-index:99999;padding:24px;font-family:' + font + '}',
  '.aimeat-dlg{background:' + paper + ';color:' + ink + ';border:3px solid ' + ink + ';box-shadow:12px 12px 0 ' + sun + ';',
    'max-width:420px;width:100%;margin:auto;box-sizing:border-box}',
  '.aimeat-dlg.aimeat-in{animation:aimeatModalIn .3s ease}',
  '@keyframes aimeatModalIn{from{opacity:0;transform:translateY(12px)}to{opacity:1;transform:translateY(0)}}',
  /* The head: the crumb, the masthead, the tabs. */
  '.aimeat-head{padding:22px 28px 0}',
  // The crumb wraps as a whole: on a phone the address goes under the wordmark, and the right-hand
  // controls under both when they do not fit beside them, so the address never stands one character
  // a line (usability review 2026-11-28, 360 px).
  '.aimeat-crumb{display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:8px 12px}',
  // The brand takes what the right-hand controls leave (flex-basis 0), so the X stays on the first
  // line and the address wraps inside the brand instead (360 px review, 2026-11-28).
  '.aimeat-brand{display:flex;flex-wrap:wrap;align-items:baseline;gap:2px 10px;min-width:min(100%,14ch);flex:1 1 0}',
  '.aimeat-mark{display:inline-flex;align-items:center;gap:1px;font-family:' + wordmark + ';font-weight:400;',
    'font-size:15px;letter-spacing:-.01em;line-height:1;color:' + ink + '}',
  '.aimeat-mark svg{width:13px;height:13px;fill:' + accent + '}',
  '.aimeat-mark b{font-weight:inherit;color:' + accent + '}',
  // The whole address, wrapped when it is long, never cut to "koeajo-uusi4172…" (review of v33, K24).
  '.aimeat-host{font:400 12px/1.3 ' + mono + ';color:' + dim + ';overflow-wrap:anywhere;min-width:0}',
  '.aimeat-crumb-right{display:flex;align-items:center;gap:8px;flex:0 0 auto}',
  '.aimeat-close{appearance:none;width:26px;height:26px;padding:0;margin:0;display:inline-flex;align-items:center;justify-content:center;',
    'border:2px solid ' + ink + ';background:transparent;color:' + ink + ';cursor:pointer;transition:color .12s,border-color .12s}',
  '.aimeat-close svg{width:12px;height:12px;stroke:currentColor;stroke-width:2.5;fill:none;stroke-linecap:square}',
  '.aimeat-close:hover{color:' + accentText + ';border-color:' + accent + '}',
  '.aimeat-langsw{display:inline-flex;align-items:stretch;height:26px;flex:0 0 auto;border:2px solid ' + ink + '}',
  '.aimeat-lang{appearance:none;border:0;background:transparent;color:' + ink + ';opacity:.75;font:700 11px/1 ' + font + ';',
    'letter-spacing:.4px;padding:0 10px;margin:0;cursor:pointer;display:inline-flex;align-items:center;transition:opacity .12s}',
  '.aimeat-lang:hover{opacity:.9}',
  '.aimeat-lang.active{opacity:1;background:' + ink + ';color:' + paper + ';cursor:default}',
  '.aimeat-headline{margin:18px 0 0;font-family:' + poster + ';font-weight:var(--font-poster-weight,400);font-size:34px;',
    'line-height:var(--font-poster-leading,1);letter-spacing:var(--font-poster-tracking,.01em);color:' + ink + ';text-wrap:pretty}',
  '.aimeat-notice{margin:16px 0 0;padding:8px 12px;border:2px solid ' + ink + ';border-left:6px solid ' + accent + ';font-size:14px;line-height:1.45;font-weight:600;color:' + ink + '}',
  '.aimeat-line{margin:10px 0 0;font-size:14px;line-height:1.5;font-weight:400;color:' + dim + '}',
  '.aimeat-tabs{display:flex;margin-top:18px;border-top:3px solid ' + ink + '}',
  '.aimeat-tab{appearance:none;flex:1;background:none;border:0;border-bottom:2px solid transparent;border-radius:0;padding:10px 12px;',
    'cursor:pointer;font:600 13px/1.4 ' + font + ';text-transform:uppercase;letter-spacing:.04em;color:' + dim + ';transition:color .15s}',
  '.aimeat-tab:hover{color:' + ink + '}',
  '.aimeat-tab.active{background:' + sun + ';color:' + onSun + ';border-bottom-color:' + ink + ';cursor:default}',
  /* The body and the sub-views share one padding; fields are underlines. */
  '.aimeat-body{padding:22px 28px 26px}',
  '.aimeat-field{margin-bottom:18px}',
  '.aimeat-label{display:flex;align-items:baseline;gap:8px;margin:0 0 2px;font:700 11.5px/1.4 ' + font + ';',
    'letter-spacing:.1em;text-transform:uppercase;color:' + accentText + '}',
  '.aimeat-opt{font:400 11px/1.4 ' + mono + ';letter-spacing:0;text-transform:none;color:' + dim + '}',
  '.aimeat-inp{display:block;width:100%;box-sizing:border-box;background:transparent;border:0;border-bottom:3px solid ' + ink + ';',
    'border-radius:0;padding:9px 0;font:400 16px/1.4 ' + font + ';color:' + ink + ';outline:none;transition:border-color .15s}',
  '.aimeat-inp:focus{border-bottom-color:' + accent + '}',
  '.aimeat-inp::placeholder{color:' + dim + ';font-weight:600}',
  /* A field's hint is always shown. Shown only on focus, it folded away when the field lost focus,
     and the button under the form moved 25 to 43 px while it was being pressed, so the first press
     missed it (usability review, 2026-11-28). */
  '.aimeat-hint{margin:7px 0 0;font:400 12.5px/1.45 ' + font + ';color:' + dim + '}',
  '.aimeat-hint a{color:' + ink + ';text-decoration:underline;overflow-wrap:anywhere}',
  '.aimeat-hint a:hover{color:' + accentText + '}',
  /* The passkey's hint stands between its button and the first field: space under it. */
  '.aimeat-oauth-btn + .aimeat-hint{margin:0 0 22px}',
  /* The username rules: shown from the first typed character, each turning green as it is met, and
     kept while there is a value, so leaving the field moves nothing under it. */
  '.aimeat-rules{display:none;margin-top:8px;flex-direction:column;gap:3px}',
  '.aimeat-rules.on{display:flex}',
  '.aimeat-rule{display:flex;align-items:center;gap:7px;font:400 12.5px/1.45 ' + font + ';color:' + dim + '}',
  '.aimeat-rule svg{width:12px;height:12px;flex:0 0 auto}',
  '.aimeat-rule .r-ok{display:none}',
  '.aimeat-rule.ok{color:' + okc + '}',
  '.aimeat-rule.ok .r-ok{display:block}',
  '.aimeat-rule.ok .r-no{display:none}',
  /* The loud action is an ink slab; the quiet ones are underlined words. */
  // The row wraps, and a long quiet action ("Takaisin kirjautumiseen") goes under the slab rather
  // than past the dialog's edge (360 px review, 2026-11-28).
  '.aimeat-actions{display:flex;flex-wrap:wrap;align-items:center;gap:14px 22px;margin-top:4px}',
  '.aimeat-go{appearance:none;background:' + ink + ';color:' + paper + ';border:0;border-radius:0;padding:13px 20px;cursor:pointer;',
    'font:600 13px/1.4 ' + font + ';text-transform:uppercase;letter-spacing:.04em;box-shadow:4px 4px 0 ' + sun + ';',
    'transition:transform .12s,box-shadow .12s}',
  '.aimeat-go:hover{transform:translate(2px,2px);box-shadow:2px 2px 0 ' + sun + '}',
  '.aimeat-go:disabled{opacity:.45;transform:none;cursor:default}',
  '.aimeat-cancel{appearance:none;background:none;border:0;border-bottom:2px solid ' + ink + ';border-radius:0;padding:0 0 1px;',
    'cursor:pointer;font:600 12.5px/1.5 ' + font + ';text-transform:uppercase;letter-spacing:.04em;color:' + ink + ';',
    'max-width:100%;text-align:left}',
  '.aimeat-cancel:hover{color:' + accentText + ';border-bottom-color:' + accent + '}',
  '.aimeat-links{display:flex;flex-wrap:wrap;align-items:center;gap:10px 18px;margin-top:16px}',
  '.aimeat-link{font:600 11.5px/1.5 ' + font + ';text-transform:uppercase;letter-spacing:.04em;color:' + dim + ';',
    'text-decoration:none;border-bottom:2px solid ' + dim + ';padding-bottom:1px;cursor:pointer}',
  '.aimeat-link:hover{color:' + accentText + ';border-bottom-color:' + accent + '}',
  '.aimeat-err{margin:10px 0 0;font:600 13px/1.45 ' + font + ';color:' + accentText + ';display:none}',
  '.aimeat-msg{margin:10px 0 0;font:600 13px/1.45 ' + font + ';color:' + okc + ';display:none}',
  // Never display:none while empty: a screen reader reads a change only in a line it already knows.
  '.aimeat-esc-note{margin:0;font:600 13px/1.45 ' + font + ';color:' + ink + '}',
  '.aimeat-esc-note:not(:empty){margin:12px 0 0}',
  /* Social sign-in: a mono "or" between hairlines, then ink-framed boxes. */
  '.aimeat-or{display:flex;align-items:center;gap:12px;margin:22px 0 18px}',
  '.aimeat-or span{flex:1;height:1px;background:' + line + '}',
  '.aimeat-or b{flex:0 0 auto;font:500 11px/1 ' + mono + ';letter-spacing:.1em;text-transform:uppercase;color:' + accentText + '}',
  '.aimeat-oauth-btn{appearance:none;width:100%;box-sizing:border-box;min-height:44px;display:flex;align-items:center;justify-content:center;',
    'gap:10px;margin-bottom:8px;padding:8px 12px;background:transparent;border:2px solid ' + ink + ';border-radius:0;color:' + ink + ';',
    'cursor:pointer;font:600 14px/1.2 ' + font + ';transition:border-color .15s,color .15s}',
  '.aimeat-oauth-btn:hover{border-color:' + accent + ';color:' + accentText + '}',
  /* The provider buttons open the body; the "or" line under them parts them from the form. */
  '.aimeat-providers .aimeat-or{margin:14px 0 18px}',
  /* The sub-views (reset, recover, email code) open with a section headline. */
  '.aimeat-sub-title{margin:0 0 8px;font-family:' + section + ';font-weight:var(--font-poster-section-weight,400);font-size:21px;',
    'line-height:.95;text-transform:uppercase;letter-spacing:-.02em;color:' + ink + '}',
  '.aimeat-sub-desc{margin:0 0 16px;font:400 13.5px/1.5 ' + font + ';color:' + dim + '}',
  /* What you get: a numbered index under an ink rule, the last line in bold. */
  '.aimeat-why{padding:18px 28px 22px;border-top:3px solid ' + ink + '}',
  '.aimeat-why-title{margin:0 0 6px;font-family:' + section + ';font-weight:var(--font-poster-section-weight,400);font-size:21px;',
    'line-height:.95;text-transform:uppercase;letter-spacing:-.02em;color:' + ink + '}',
  '.aimeat-why-row{display:grid;grid-template-columns:28px minmax(0,1fr);gap:0 8px;align-items:baseline;padding:9px 0;',
    'border-bottom:1px solid ' + line + ';font:400 13.5px/1.45 ' + font + ';color:' + ink + '}',
  '.aimeat-why-row:last-child{border-bottom:0}',
  '.aimeat-why-row.strong{font-weight:600}',
  '.aimeat-why-num{font:400 12px/1.45 ' + mono + ';color:' + accentText + '}',
  /* The two-step enrolment step (modal-two-step.js): the QR on paper with a quiet zone, the key in the
     mono face so a hand-typed copy is legible, and the backup codes as a two-column list. */
  '.aimeat-ts-qr{display:block;width:180px;height:180px;margin:0 0 12px;padding:8px;background:#fff;border:2px solid ' + ink + '}',
  '.aimeat-ts-secret{font:400 12.5px/1.45 ' + mono + ';color:' + ink + ';overflow-wrap:anywhere}',
  '.aimeat-ts-codes{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:6px 12px;margin:0 0 16px;padding:0;list-style:none;',
    'font:400 14px/1.45 ' + mono + ';color:' + ink + '}',
  /* A phone: less padding around and inside the frame, so the crumb's controls and the action row
     fit at 360 px with a scroll bar beside the dialog. */
  '@media (max-width:440px){.aimeat-scrim{padding:12px}.aimeat-head{padding:18px 18px 0}',
    '.aimeat-body{padding:18px 18px 22px}.aimeat-why{padding:16px 18px 20px}.aimeat-dlg{box-shadow:8px 8px 0 ' + sun + '}}',
].join('');
