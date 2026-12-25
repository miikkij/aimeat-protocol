/**
 * @file auth/theme.js
 * @description aimeat-auth presentation helpers (SDK-libs migration Phase 3): the light/dark theme
 *   toggle that travels INSIDE the login pill (so every embedding app inherits it for free — reads/
 *   writes the same 'aimeat-theme' localStorage key + <html data-theme> the SPA uses, and fires an
 *   'aimeat-theme-change' window event), plus escHtml, the compact-pill CSS injector, and the
 *   two-letter pill initials. Extracted from auth-lib-part2.ts.
 * @structure escHtml · aimeatReadTheme/aimeatApplyTheme · aimeatFixedLight ·
 *   modeSwitchHtml/wireModeSwitch · ensureAuthPillStyles · pillInitials.
 * @usage import { escHtml, modeSwitchHtml, wireModeSwitch } from './theme.js';
 * @version-history
 *   v2.4.0 — 2026-12-25 — The signed-out row gets the page's paper behind it where its ink would not read on
 *     the bar (ink.js guardGround).
 *   v2.3.0 — 2026-12-24 — On a phone the account button, Sign in and every control in the panel they
 *     open are at least 44px high and wide, the size a finger needs and the size of the Atelier
 *     bar's own buttons; they were 26 to 33px. The button's arrow is 11px everywhere.
 *   v2.2.1 — 2026-12-20 — The account name reads --accent-text before --accent: on the node it is #C13A2E (5.1:1),
 *     where the coral measured 3.4:1 at 13px; an app that sets only --accent keeps its own colour.
 *   v2.2.0 — 2026-11-30 — On a phone the account panel is as wide as the screen allows, up to 360px; it
 *     shrank to its content and broke the AI detail's every line in two.
 *   v2.1.0 — 2026-11-28 — The signed-out Sign in control is a framed word in the page's ink, no fill and no
 *     shadow, in both modes: the ink slab was a white block in dark mode and outshouted the page's one loud
 *     action. --aimeat-pill-cta-bg and -fg still set a fill for a page that wants one.
 *   v2.0.1 — 2026-11-21 — escHtml is the shared escape (_core/escape.js), the one apps reach as AIMEAT.escapeHtml.
 *   v2.0.0 — 2026-11-07 — The light/dark switch is ONE button that shows the mode in effect and turns to
 *     the other (Jouni's review of the sign-in pill); "Automatic" moves to the look picker's first row
 *     (wireAutoMode). Sign-out is an icon button (`.aimeat-icon-btn`), no longer an underlined word.
 *   v1.9.1 — 2026-11-04 — The name as a link (pill.js opts.nameHref) looks like the plain name, and
 *     underlines on hover and on keyboard focus.
 *   v1.9.0 — 2026-10-31 — aimeatReadTheme() is light when nothing is chosen; the OS preference
 *     counts only when the stored choice is 'auto' (Jouni, v31 K65). The mode switch has a third
 *     button, "Auto", which stores 'auto' and follows the device, live; aimeatThemeChoice() reads the
 *     choice, and the change event carries `choice` beside the mode shown.
 *   v1.8.1 — 2026-10-05 — escHtml escapes all five characters, quotes included, for the attributes
 *     the sign-in form fills (secaudit 2026-10, C8).
 *   v1.8.0 — 2026-09-26 — The pill's frames, its label's and its actions' letter case and spacing read the
 *     page theme's shape values (--shape-frame, --shape-frame-colour, --shape-case-label and -action,
 *     --shape-tracking-label and -action), each falling back to the value it replaces. The AIMEAT theme
 *     draws the pill as before (a move); a theme such as Pebble now reaches it.
 *   v1.7.0 — 2026-09-24 — A style with one mode only (Themes & Styles): the switch stands down as on a
 *     fixed-light page, shows the mode the style keeps, and says the style is why. The kept mode
 *     carries the word "only" beside its icon, so the reason shows without a hover.
 *   v1.6.0 — 2026-09-13 — The signed-out pill has a compact form. At ≤600px its language, light/dark
 *     and palette controls fold into a popover behind a settings button, hung from the row's right
 *     edge, and Sign In stays in the row. Signed out had no small-screen rule at all, so a visitor
 *     on a phone got the full row (appdev pitfall login-pill-is-295px-and-will-not-shrink).
 *   v1.5.0 — 2026-09-06 — THE PAGE DECLARES ITS OWN LIGHT. v1.4.0 read the register prefix, and
 *     that was the wrong question: the register names what a page IS, while keeping a hardcoded
 *     palette is a separate fact about how it was built. The two came apart on the first genre
 *     whose every colour is a token (genre-living), whose switch was disabled for naming a
 *     register, and on an app forked from it, which lost the control it needed and left the
 *     operating system deciding. The signal is now `<meta name="aimeat-light" content="fixed">`,
 *     which a page states about itself and a fork inherits; absent or `content="follows"` means
 *     the switch works. Nothing about the disabled rendering or its wording changed.
 *   v1.4.0 — 2026-09-05 — A REGISTER THAT KEEPS ITS OWN LIGHT. A page declaring
 *     `<meta name="aimeat-register" content="genre-…">` is a world with its own palette, and the
 *     light/dark control on one of the twenty-two genre bodies had never done anything. It now
 *     renders disabled and says why, in the pill's own three languages, and it binds nothing —
 *     the stored preference and the operating system's setting are untouched.
 *   v1.3.1 — 2026-08-29 — The pill's ink and paper come from ink.js: the page's --text / --bg first, then
 *     a fallback that follows the theme. On a dark app page that named --text but not --bg the pill was
 *     a pale slab with pale words (KOTILO).
 *   v1.3.0 — 2026-08-29 — ensureAuthPillStyles carries the whole pill (signed in, signed out, compact),
 *     class-based and drawn from the page's tokens with fallbacks, in place of the gold gradients
 *     that were inline in pill.js.
 *   v1.2.0 — 2026-07-26 — ?mode= is read first and applied at parse time (aimeatRestoreMode), the
 *     same door ?palette= and ?lang= use, so an embedded app follows the embedding page's light/
 *     dark instead of its own origin's storage. Not persisted.
 *   v1.1.0 — 2026-07-25 — The lone ☾/☀ toggle becomes a segmented ☀|☾ mode switch (both options
 *     visible, active marked), styled by cluster.js instead of inline styles.
 *   v1.0.0 — 2026-07-19 — Extracted from src/routes/libs/auth-lib-part2.ts (SDK-libs migration Phase 3).
 */

import { inkVarsCss } from './ink.js';
import { escapeHtml } from '../_core/escape.js';

/** HTML-escape a string for text and for a quoted attribute: all five characters. The DOM form
 *  (textContent → innerHTML) left `"` and `'` as they were, and the sign-in form puts the result in
 *  placeholder="…" and aria-label="…" (secaudit 2026-10, C8). */
export function escHtml(s) {
  return escapeHtml(s);
}

// ── Theme toggle (travels with the login pill) ──
var AIMEAT_THEME_KEY = 'aimeat-theme';

export function aimeatReadTheme() {
  // ?mode= first, the same door ?palette= and ?lang= use: an app embedded by another page cannot
  // read the choice made on the embedder's origin, so the embedder says it and the app follows.
  // Deliberately not persisted — being embedded in a dark page is not a decision about the app.
  try {
    var u = new URLSearchParams(location.search).get('mode');
    if (u === 'light' || u === 'dark') return u;
  } catch { /* no location */ }
  var s = aimeatThemeChoice();
  if (s === 'light' || s === 'dark') return s;
  var attr = document.documentElement.dataset.theme;
  if (attr === 'light' || attr === 'dark') return attr;
  // Light unless the person chose "automatic" ('auto'): AIMEAT's own look (Jouni, v31 K65).
  return (s === 'auto' && window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches) ? 'dark' : 'light';
}

/** The device's own mode, for the "automatic" choice. */
function osMode() {
  return (window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches) ? 'dark' : 'light';
}

/** The person's stored choice: 'light', 'dark', 'auto', or '' when they have not chosen. */
export function aimeatThemeChoice() {
  var s = null;
  try { s = localStorage.getItem(AIMEAT_THEME_KEY); } catch { /* storage blocked */ }
  return s === 'light' || s === 'dark' || s === 'auto' ? s : '';
}

/**
 * Apply a choice: 'light', 'dark', or 'auto' ("automatic"), which stores 'auto' and shows the
 * device's mode. The page attribute and the event carry the mode actually shown, so every listener
 * keeps reading 'light' or 'dark'; `choice` says what was chosen (v31 K65).
 */
export function aimeatApplyTheme(t) {
  var shown = t === 'auto' ? osMode() : (t === 'dark' ? 'dark' : 'light');
  document.documentElement.dataset.theme = shown;
  try { localStorage.setItem(AIMEAT_THEME_KEY, t === 'auto' ? 'auto' : shown); } catch { /* storage blocked */ }
  try { window.dispatchEvent(new CustomEvent('aimeat-theme-change', { detail: { theme: shown, choice: t === 'auto' ? 'auto' : shown } })); } catch { /* no window */ }
}

/**
 * Adopt an embedder's ?mode= onto <html> at parse time, without persisting it. The app's own
 * light/dark snippet reads localStorage and cannot know it is inside someone else's page; this
 * runs after it and lets the embedding page win for as long as the embed lasts. No URL param
 * means no opinion, so a normally-opened app is untouched.
 */
export function aimeatRestoreMode() {
  try {
    var u = new URLSearchParams(location.search).get('mode');
    if (u === 'light' || u === 'dark') document.documentElement.dataset.theme = u;
  } catch { /* no location */ }
}

/**
 * A PAGE THAT KEEPS ITS OWN LIGHT (2026-09-05, the developer's decision; the signal replaced
 * 2026-09-06).
 *
 * Most genre bodies are theme-blind by design: a night radio studio is dark because it is night,
 * a receipt is paper because it is paper, and pressing light/dark on one of them changed nothing
 * at all. A control that does nothing is worse than no control, so the switch SAYS so and stands
 * down.
 *
 * The page states it about itself: `<meta name="aimeat-light" content="fixed">`. Absent, or
 * `content="follows"`, means the switch works.
 *
 * The first signal read the register prefix — `<meta name="aimeat-register" content="genre-…">`
 * — and misfired within a day. The register names what a page IS; whether it hardcodes its
 * palette is a different fact, about how the page was built, and the two came apart the moment a
 * genre followed the theme (genre-living, every colour an `--ak-*` token). An app forked from it
 * inherited the prefix, lost the switch, and left the operating system deciding light or dark
 * with no way to argue. Declaring it in the body is what makes a fork inherit the right answer:
 * it keeps the line while it keeps the palette, and deletes it when it moves to tokens.
 * `data-ak-look` was a third candidate and is still wrong — a look is a costume any app may wear.
 */
var FIXED_LIGHT = 'fixed';

/** 'light' or 'dark' while the node's own page wears a style with one mode only, else null. */
function styleOnlyMode() {
  try {
    var m = document.querySelector('meta[name="aimeat-light"][data-look]');
    var v = m && m.getAttribute('data-look');
    return v === 'light' || v === 'dark' ? v : null;
  } catch { return null; }
}

export function aimeatFixedLight() {
  try {
    var m = document.querySelector('meta[name="aimeat-light"]');
    var v = m && m.getAttribute('content');
    return !!v && v.trim().toLowerCase() === FIXED_LIGHT;
  } catch { return false; }
}

// The two icons of the one-button switch: the button shows the mode the page is in (sun in the
// light, moon in the dark), the most common convention, and a press turns to the other.
var SUN_SVG = '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true">'
  + '<circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4"/></svg>';
var MOON_SVG = '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">'
  + '<path d="M21 12.8A9 9 0 1 1 11.2 3a7 7 0 0 0 9.8 9.8z"/></svg>';

/** The button's inner markup and words for the mode shown now. */
function modeButtonParts(i) {
  var shown = aimeatReadTheme();
  var target = shown === 'dark' ? 'light' : 'dark';
  var label = target === 'dark' ? (i.toDark || 'Switch to dark') : (i.toLight || 'Switch to light');
  return { shown: shown, target: target, label: label, icon: shown === 'dark' ? MOON_SVG : SUN_SVG };
}

/**
 * The MODE control: ONE button (Jouni, 2026-11-07). It shows the mode the page is in and a press turns to the other.
 * "Automatic" (follow the device) is no longer a third segment: it is the first row of the look
 * picker (palette.js autoRow), where the rest of the look is chosen.
 *
 * On a fixed-light page, and under a style with one mode, the button is `disabled` and its wrapper
 * carries the reason as its title, because a native tooltip on a disabled button is not shown. The
 * button keeps the `#aimeat-mode-switch button[data-mode]` shape so the Atelier shell's iris
 * interceptor still recognises (and harmlessly ignores) it; `data-mode` is the mode a press gives.
 */
export function modeSwitchHtml(i) {
  var p = modeButtonParts(i);
  var fixed = aimeatFixedLight();
  var why = i.fixedRegister || 'This page has a light mode only';
  // A style with one mode only (Themes & Styles): the node's look script says which mode it keeps.
  var only = styleOnlyMode();
  if (only) {
    why = only === 'light' ? (i.styleLightOnly || 'This style has a light mode only') : (i.styleDarkOnly || 'This style has a dark mode only');
    p.icon = only === 'dark' ? MOON_SVG : SUN_SVG;
  }
  var stood = fixed || !!only;
  return '<span id="aimeat-mode-switch" class="aimeat-mode-one' + (stood ? ' aimeat-seg--fixed' : '') + '"'
    + (stood ? ' title="' + escHtml(why) + '"' : '') + '>'
    + '<button type="button" class="aimeat-icon-btn" data-mode="' + p.target + '"'
    + (stood ? ' disabled aria-disabled="true" aria-label="' + escHtml(why) + '"' : ' title="' + escHtml(p.label) + '" aria-label="' + escHtml(p.label) + '"')
    + '>' + p.icon + '</button></span>';
}

export function wireModeSwitch(container, i) {
  var root = container.querySelector('#aimeat-mode-switch');
  if (!root) return;
  // A fixed-light page binds nothing: no click handler, no follower. The stored preference and the
  // operating system's setting are left exactly as they were — standing down means standing down.
  if (aimeatFixedLight() || styleOnlyMode()) return;
  var btn = /** @type {HTMLElement|null} */ (root.querySelector('button[data-mode]'));
  if (!btn) return;
  var words = i || {};
  function sync() {
    var p = modeButtonParts(words);
    btn.setAttribute('data-mode', p.target);
    btn.setAttribute('title', p.label);
    btn.setAttribute('aria-label', p.label);
    btn.innerHTML = p.icon;
  }
  btn.addEventListener('click', function () { aimeatApplyTheme(btn.getAttribute('data-mode')); sync(); });
  // Follow out-of-band changes (the app's own logic, another control instance, the SPA, the device
  // while "automatic" is on).
  window.addEventListener('aimeat-theme-change', sync);
  // On "automatic", a change of the device's setting changes the page at once.
  if (window.matchMedia) {
    var mq = window.matchMedia('(prefers-color-scheme: dark)');
    var onOs = function () { if (aimeatThemeChoice() === 'auto') aimeatApplyTheme('auto'); };
    if (mq.addEventListener) mq.addEventListener('change', onOs);
  }
}

/**
 * The look picker's "Automatic: follows your device" row (palette.js autoRowHtml): a press turns
 * automatic on, a second press turns it off and keeps the mode shown now. Bound here because
 * palette.js must not import from this file.
 * @param {Element} container
 */
export function wireAutoMode(container) {
  var b = container.querySelector('button[data-mode-auto]');
  if (!b || aimeatFixedLight() || styleOnlyMode()) return;
  var sync = function () { b.setAttribute('aria-pressed', String(aimeatThemeChoice() === 'auto')); };
  b.addEventListener('click', function () {
    aimeatApplyTheme(aimeatThemeChoice() === 'auto' ? aimeatReadTheme() : 'auto');
    sync();
  });
  window.addEventListener('aimeat-theme-change', sync);
}

/** Whether "automatic" is the person's choice, for the picker's row. */
export function aimeatAutoChosen() { return aimeatThemeChoice() === 'auto'; }

// ── The pill's stylesheet (signed in, signed out, and the compact form) ──
// One injected sheet, class-based. Every colour is a page token with a fallback, so the pill is ink
// on paper in the shell, light on a dark page and whatever a palette says: --text for the frame
// and the words, --accent for the name, --success for the live dot, --sun for the sign-in slab's
// shadow. A page may override any of it through the --aimeat-pill-* variables without touching
// the lib. On viewports ≤600px (compact mode, the default wherever the pill is mounted) the row
// folds behind one small button that opens it as an anchored popover: signed in, the account
// button (dot + initials + caret) holds the whole pill; signed out, a settings button holds the
// language, light/dark and palette controls and Sign In stays in the row. The show/hide is pure CSS
// media so it reflows on rotation.
export function ensureAuthPillStyles() {
  if (document.getElementById('aimeat-auth-pill-css')) return;
  var st = document.createElement('style');
  st.id = 'aimeat-auth-pill-css';
  // Ink and paper are defined on the pill's roots by ink.js, with a fallback that follows the
  // theme; every rule below reads them, so the pill cannot end up pale-on-pale on a dark app page.
  var ink = 'var(--aimeat-ink)';
  var paper = 'var(--aimeat-paper)';
  var font = 'var(--aimeat-pill-font,var(--font-showroom-body,var(--font,system-ui,sans-serif)))';
  // The frame, the letter case and the letter spacing read the page theme's shape values
  // (theme.css --shape-*), each falling back to the value the pill always had, so a page without
  // them, and the AIMEAT theme, draw the pill exactly as before, and a theme that sets them reaches it.
  var frame = 'var(--shape-frame,2px) solid ';
  var frameInk = 'var(--shape-frame-colour,' + ink + ')';
  var frameCur = 'var(--shape-frame-colour,currentColor)';
  var hot = 'var(--aimeat-pill-name,var(--accent,#E8564A))';
  var labelCase = 'text-transform:var(--shape-case-label,uppercase);letter-spacing:calc(var(--shape-tracking-label,.1em) * .6)';
  var actionCase = 'text-transform:var(--shape-case-action,uppercase);letter-spacing:var(--shape-tracking-action,.04em)';
  st.textContent = [
    inkVarsCss(['.aimeat-auth-wrap', '.aimeat-auth-out', '.aimeat-auth-pill']),
    '.aimeat-auth-pill{display:inline-flex;align-items:center;gap:10px;padding:4px 11px;',
      'border:' + frame + frameInk + ';background:' + paper + ';color:' + ink + ';',
      'border-radius:var(--aimeat-pill-radius,0);font-family:' + font + ';font-size:13px;line-height:1.4}',
    '.aimeat-auth-dot{display:inline-block;flex:0 0 auto;width:9px;height:9px;',
      'background:var(--aimeat-pill-live,var(--success,#10B981))}',
    '.aimeat-auth-label{display:inline-flex;align-items:center;font-size:11px;font-weight:800;' + labelCase + '}',
    '.aimeat-auth-ghii{font-weight:800;font-size:13px;color:var(--aimeat-pill-name,var(--accent-text,var(--accent,#E8564A)))}',
    'a.aimeat-auth-ghii,a.aimeat-auth-ghii:visited{text-decoration:none;color:var(--aimeat-pill-name,var(--accent-text,var(--accent,#E8564A)))}',
    'a.aimeat-auth-ghii:hover,a.aimeat-auth-ghii:focus-visible{text-decoration:underline;color:var(--aimeat-pill-name,var(--accent-text,var(--accent,#E8564A)))}',
    '.aimeat-auth-fed{display:inline-flex;align-items:center;gap:3px;font-size:10px;font-weight:700;letter-spacing:.04em;',
      'padding:1px 6px;border:' + frame + frameCur + '}',
    '.aimeat-auth-gear{appearance:none;background:none;border:' + frame + frameCur + ';color:inherit;border-radius:0;',
      'padding:2px 7px;cursor:pointer;font-size:13px;line-height:1}',
    /* An icon button in the pill's row: the light/dark switch and sign-out, the size of the cluster's
       segments (cluster.js), framed like them. */
    '.aimeat-icon-btn{appearance:none;display:inline-flex;align-items:center;justify-content:center;flex:0 0 auto;',
      'width:26px;height:26px;padding:0;margin:0;background:transparent;color:inherit;cursor:pointer;',
      'border:' + frame + frameCur + ';border-radius:var(--aimeat-pill-radius,0);line-height:0}',
    '.aimeat-icon-btn:focus-visible{outline:2px solid currentColor;outline-offset:2px}',
    '.aimeat-icon-btn[disabled]{cursor:default;opacity:.55}',
    '.aimeat-mode-one{display:inline-flex}',
    '.aimeat-icon-btn:hover:not([disabled]),.aimeat-auth-gear:hover{color:' + hot + ';border-color:' + hot + '}',
    /* Signed out: the cluster beside one quiet framed control, ink on the page in both modes. A filled
       slab here (a white block in dark mode) was louder than the page's own one loud action
       (usability review 2026-11-28). A page that sets --aimeat-pill-cta-bg still gets its fill. */
    '.aimeat-auth-out{display:inline-flex;align-items:center;gap:10px;color:' + ink + '}',
    '.aimeat-auth-out[data-aimeat-on-paper]{padding:4px 6px;background:' + paper + ';border-radius:var(--aimeat-pill-radius,0)}',
    '.aimeat-sign-btn{appearance:none;padding:6px 14px;background:var(--aimeat-pill-cta-bg,transparent);',
      'color:var(--aimeat-pill-cta-fg,' + ink + ');border:' + frame + frameInk + ';border-radius:var(--aimeat-pill-radius,0);cursor:pointer;',
      'font-family:' + font + ';font-size:12px;font-weight:800;' + actionCase + ';line-height:1.4;',
      'transition:color .12s,border-color .12s}',
    '.aimeat-sign-btn:hover{color:' + hot + ';border-color:' + hot + '}',
    '.aimeat-sign-btn:focus-visible{outline:2px solid currentColor;outline-offset:2px}',
    /* Compact: the account button, and the pill as its popover. */
    '.aimeat-auth-wrap{position:relative;display:inline-flex;align-items:center}',
    '.aimeat-auth-compact{display:none;align-items:center;gap:7px;padding:5px 11px 5px 9px;cursor:pointer;',
      'background:' + paper + ';color:' + ink + ';border:' + frame + frameInk + ';border-radius:var(--aimeat-pill-radius,0);',
      'font-family:' + font + ';font-size:13px}',
    '.aimeat-auth-compact .cdot{width:8px;height:8px;flex:0 0 auto;background:var(--aimeat-pill-live,var(--success,#10B981))}',
    '.aimeat-auth-compact .cini{font-weight:800;letter-spacing:.3px;max-width:96px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}',
    '.aimeat-auth-compact .ccar{font-size:11px;opacity:.75;transition:transform .18s}',
    '.aimeat-auth-wrap.aimeat-open .aimeat-auth-compact .ccar{transform:rotate(180deg)}',
    '.aimeat-auth-compact .cico{display:block;flex:0 0 auto}',
    '@media (max-width:600px){',
      '.aimeat-auth-compact{display:inline-flex}',
      /* A finger's target: 44px, on the two buttons in the bar and on what their panel holds. */
      '.aimeat-auth-compact,.aimeat-sign-btn{min-height:44px;min-width:44px;box-sizing:border-box;justify-content:center}',
      '.aimeat-auth-wrap .aimeat-icon-btn{width:44px;height:44px}',
      '.aimeat-auth-wrap .aimeat-seg{height:44px}',
      '.aimeat-auth-wrap .aimeat-seg button,.aimeat-auth-wrap .aimeat-pop-btn,.aimeat-auth-wrap .aimeat-auth-gear{min-width:44px;min-height:44px;box-sizing:border-box;justify-content:center}',
      /* The panel is as wide as a phone allows, up to 360px: sized to its content it shrank to the
         compact button's width and broke every line of the AI detail in two (2026-11-30). */
      '.aimeat-auth-wrap>.aimeat-auth-pill{position:absolute;top:calc(100% + 8px);right:0;z-index:1000;',
        'display:none!important;flex-wrap:wrap!important;justify-content:flex-start;row-gap:9px;padding:10px 12px;box-sizing:border-box;',
        'width:min(360px,calc(100vw - 24px));box-shadow:6px 6px 0 var(--aimeat-pill-cta-shadow,var(--sun,#FFB52E))}',
      '.aimeat-auth-wrap.aimeat-open>.aimeat-auth-pill{display:flex!important}',
      /* Signed out: the controls fold behind the settings trigger and Sign In keeps its place. The
         popover hangs from the whole row's right edge (the wrap stands aside as a positioning box),
         because the trigger sits left of Sign In and a panel hung from it ran off the left edge. */
      '.aimeat-auth-out{position:relative}',
      '.aimeat-auth-out>.aimeat-auth-wrap{position:static}',
      '.aimeat-auth-wrap>.aimeat-ctl{position:absolute;top:calc(100% + 8px);right:0;z-index:1000;',
        'display:none!important;flex-wrap:wrap;gap:8px;padding:10px 12px;',
        'background:' + paper + ';color:' + ink + ';border:' + frame + frameInk + ';border-radius:var(--aimeat-pill-radius,0);',
        'max-width:calc(100vw - 24px);box-shadow:6px 6px 0 var(--aimeat-pill-cta-shadow,var(--sun,#FFB52E))}',
      '.aimeat-auth-wrap.aimeat-open>.aimeat-ctl{display:flex!important}',
    '}',
  ].join('');
  (document.head || document.documentElement).appendChild(st);
}

// Two-letter initials for the compact button, from a display name / GHII / owner (strips the
// @node and #owner suffixes so a GAII/GHII shows the person, not the node).
export function pillInitials(s) {
  s = (s || '').trim();
  if (!s) return '•'; // bullet fallback
  s = s.split('@')[0].split('#')[0].trim();
  var parts = s.split(/\s+/).filter(Boolean);
  if (parts.length >= 2) return (parts[0].charAt(0) + parts[1].charAt(0)).toUpperCase();
  return s.slice(0, 2).toUpperCase();
}
