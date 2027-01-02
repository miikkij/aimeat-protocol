/**
 * @file auth/ink.js
 * @description The two colours every served auth surface (the pill, its control cluster, the
 *   sign-in dialog) is drawn with: --aimeat-ink for words and frames, --aimeat-paper for the
 *   ground behind them. Each reads the page's own token first (--text / --bg), then a fallback
 *   THAT FOLLOWS THE THEME: ink on paper in the light, paper-dark and light words in the dark.
 *   The fallback used to be light whatever the theme, and an app that set --text for its dark
 *   theme but never named --bg got a pale slab with pale words on it (the KOTILO case, 2026-08-29).
 *   Dark is read from <html data-theme="dark"> first, then from the system preference when the
 *   page has not said either way.
 *
 *   THE PAIR CAN STILL BREAK, and CSS cannot see it: a page that sets one of the two tokens and not
 *   the other. A light-only page that names --bg (cream) but not --text, opened by a person in dark
 *   mode, gave the dark theme's pale --text on the page's cream: the account pill and its AI panel
 *   read as blank (aimeat.io's root page on a phone, 2026-11-30). guardInk measures the colours as
 *   the browser resolved them and, when words would not read, keeps the page's paper and gives the
 *   ink that reads on it (--aimeat-pill-fg on the host, marked so the next measure can take it back);
 *   the AI panel's green and red state words the same way (--aimeat-pill-ok, --aimeat-pill-bad).
 *   The signed-out row has no paper of its own: its words sit on the page's bar. guardGround reads the
 *   colour behind it and marks the row (data-aimeat-on-paper, drawn in theme.js) when they would not read.
 *   watchInk measures again when the page's light, palette or theme changes.
 * @structure inkVarsCss(roots) — the rules that define both variables on the given root selectors ·
 *   guardGround(at) · guardInk(at, host) · watchInk(at, host) → stop
 * @usage import { inkVarsCss, guardInk, watchInk } from './ink.js';  st.textContent = inkVarsCss(['.aimeat-auth-wrap']) + …
 *        guardInk(pillEl, container);  const stop = watchInk(() => pillEl, container);
 * @version-history
 *   v1.3.0 — 2027-01-02 — The account name is measured too. On an app page that sets no --accent-text the
 *     name took the page's accent, and the coral read 3.4:1 on a light page at 13px.
 *   v1.2.0 — 2026-12-25 — guardGround: signed out on a dark app bar, the language and Sign in controls
 *     were dark on dark; the row now gets the page's paper behind it.
 *   v1.1.0 — 2026-11-30 — guardInk and watchInk: a page that breaks the ink and paper pair gets the
 *     ink that reads on its paper (contrast below 4.5:1).
 *   v1.0.0 — 2026-08-29 — Initial.
 */

var LIGHT = '--aimeat-ink:var(--aimeat-pill-fg,var(--text,#1A1A2E));--aimeat-paper:var(--aimeat-pill-bg,var(--bg,#FAFAF8))';
var DARK = '--aimeat-ink:var(--aimeat-pill-fg,var(--text,#EDEEF2));--aimeat-paper:var(--aimeat-pill-bg,var(--bg,#14151A))';

/**
 * @param {string[]} roots CSS selectors of the elements the variables are defined on.
 * @returns {string} CSS text.
 */
export function inkVarsCss(roots) {
  var light = roots.join(',');
  var dark = roots.map(function (r) { return 'html[data-theme="dark"] ' + r; }).join(',');
  var system = roots.map(function (r) { return 'html:not([data-theme="light"]) ' + r; }).join(',');
  return light + '{' + LIGHT + '}'
    + dark + '{' + DARK + '}'
    + '@media (prefers-color-scheme:dark){' + system + '{' + DARK + '}}';
}

/**
 * What the guard measures against the paper: the words, the account name in the accent, and the two
 * state words of the AI panel ("on" in green, "off" in red), each as the expression the pill's sheets
 * draw it with, the variable the guard sets when it does not read, and the colour it then sets: one for
 * a light paper, one for a dark paper (the words' fallbacks above, and the accent for words and the
 * state colours of the light and the dark theme).
 */
var INKS = [
  { draw: 'var(--aimeat-ink)', set: '--aimeat-pill-fg', onLight: '#1A1A2E', onDark: '#EDEEF2' },
  { draw: 'var(--aimeat-pill-name,var(--accent-text,var(--accent,#E8564A)))', set: '--aimeat-pill-name', onLight: '#C13A2E', onDark: '#FF7A6E' },
  { draw: 'var(--aimeat-pill-ok,var(--success-fg,#047857))', set: '--aimeat-pill-ok', onLight: '#047857', onDark: '#34D399' },
  { draw: 'var(--aimeat-pill-bad,var(--danger-fg,#C8322A))', set: '--aimeat-pill-bad', onLight: '#B42318', onDark: '#F87171' },
];
/** WCAG AA for the pill's 13px words. */
var MIN_CONTRAST = 4.5;
/** Set on the host while the guard holds its colours there, so a later measure takes them back first. */
var MARK = 'data-aimeat-ink-guard';

/** @type {CanvasRenderingContext2D|null|undefined} */
var pen;
/**
 * Any CSS colour the browser resolved (rgb(), oklch(), color(srgb …), a name) as [r, g, b, a] in
 * 0..255 and 0..1, read back through a 1×1 canvas so every colour syntax a page uses is covered.
 * @param {string} css
 * @returns {number[]|null}
 */
function rgbaOf(css) {
  if (!css) return null;
  if (pen === undefined) {
    // Without a canvas the guard cannot measure, and the pill keeps the page's colours as before.
    try { var c = document.createElement('canvas'); c.width = 1; c.height = 1; pen = c.getContext('2d', { willReadFrequently: true }); }
    catch (err) { console.debug('aimeat-auth: no canvas, the pill keeps the page colours', err); pen = null; }
  }
  if (!pen) return null;
  try {
    pen.clearRect(0, 0, 1, 1);
    pen.fillStyle = '#000';
    pen.fillStyle = css;
    pen.fillRect(0, 0, 1, 1);
    var d = pen.getImageData(0, 0, 1, 1).data;
    return [d[0], d[1], d[2], d[3] / 255];
  } catch (err) { console.debug('aimeat-auth: a colour could not be read, the pill keeps it', css, err); return null; }
}

/** WCAG relative luminance of an [r, g, b] in 0..255. */
function luminance(c) {
  var ch = c.slice(0, 3).map(function (v) { v /= 255; return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); });
  return 0.2126 * ch[0] + 0.7152 * ch[1] + 0.0722 * ch[2];
}
function contrast(a, b) {
  var la = luminance(a), lb = luminance(b);
  return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
}

/** On the signed-out row while it needs its own paper; theme.js draws it. */
var ON_PAPER = 'data-aimeat-on-paper';
/**
 * The signed-out row's words against the first solid colour behind the row. A picture or a gradient on the
 * way is left alone: what shows there is not one colour.
 * @param {Element|null} at
 */
export function guardGround(at) {
  if (!at || !at.isConnected || !at.classList.contains('aimeat-auth-out') || typeof getComputedStyle !== 'function') return;
  at.removeAttribute(ON_PAPER);
  var ink = rgbaOf(getComputedStyle(at).color);
  for (var el = at.parentElement; ink && el; el = el.parentElement) {
    var seen = getComputedStyle(el);
    if (seen.backgroundImage && seen.backgroundImage !== 'none') return;
    var ground = rgbaOf(seen.backgroundColor);
    if (!ground || ground[3] < 0.6) continue;
    if (contrast(ink, ground) < MIN_CONTRAST) at.setAttribute(ON_PAPER, '');
    return;
  }
}

/**
 * Measure the words and the AI panel's state words against the paper as they resolve inside `at`,
 * and set each one that would not read (below 4.5:1) on `host` (an ancestor of `at`, or `at` itself)
 * in the colour made for that paper: the light one's on a light paper, the dark one's on a dark one.
 * A paper the page made see-through is left alone: what shows behind it is not known here. The
 * guard's own earlier colours are taken back first, so a change of light measures afresh.
 * @param {Element|null} at   where --aimeat-ink and --aimeat-paper are defined (the pill, the dialog's scrim)
 * @param {HTMLElement} [host] where the corrected colours are set; defaults to `at`
 */
export function guardInk(at, host) {
  var h = /** @type {HTMLElement|null} */ (host || at);
  if (!at || !h || !at.isConnected || typeof getComputedStyle !== 'function') return;
  if (h.hasAttribute(MARK)) {
    INKS.forEach(function (k) { h.style.removeProperty(k.set); });
    h.removeAttribute(MARK);
  }
  var probes = INKS.map(function (k) {
    var s = document.createElement('span');
    s.setAttribute('aria-hidden', 'true');
    s.style.cssText = 'position:absolute;width:0;height:0;overflow:hidden;color:' + k.draw + ';background-color:var(--aimeat-paper)';
    at.appendChild(s);
    return s;
  });
  var paper = rgbaOf(getComputedStyle(probes[0]).backgroundColor);
  var drawn = probes.map(function (s) { return rgbaOf(getComputedStyle(s).color); });
  probes.forEach(function (s) { at.removeChild(s); });
  if (!paper || paper[3] < 0.6) return;
  var dark = rgbaOf(INKS[0].onLight), light = rgbaOf(INKS[0].onDark);
  if (!dark || !light) return;
  var paperIsLight = contrast(dark, paper) >= contrast(light, paper);
  var fixed = false;
  INKS.forEach(function (k, n) {
    var c = drawn[n];
    if (!c || contrast(c, paper) >= MIN_CONTRAST) return;
    h.style.setProperty(k.set, paperIsLight ? k.onLight : k.onDark);
    fixed = true;
  });
  if (fixed) h.setAttribute(MARK, '1');
  guardGround(at);
}

/**
 * Run guardInk again whenever the page's light, palette or theme changes (the attributes on <html>
 * that carry them, and the system's light when the page follows it). `at` is a function, because
 * the element it names is redrawn. Returns the function that stops watching.
 * @param {() => Element|null} at
 * @param {HTMLElement} host
 * @returns {() => void}
 */
export function watchInk(at, host) {
  var queued = 0;
  var again = function () {
    if (queued) return;
    queued = requestAnimationFrame(function () { queued = 0; guardInk(at(), host); });
  };
  var obs = typeof MutationObserver === 'function' ? new MutationObserver(again) : null;
  if (obs) obs.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme', 'data-palette', 'data-aimeat-theme', 'style', 'class'] });
  var mq = typeof matchMedia === 'function' ? matchMedia('(prefers-color-scheme: dark)') : null;
  if (mq && mq.addEventListener) mq.addEventListener('change', again);
  // A theme's sheet arrives after the attribute that asked for it: measure once it has loaded too.
  var onLoad = function (/** @type {Event} */ e) { var t = /** @type {any} */ (e.target); if (t && t.tagName === 'LINK') again(); };
  document.addEventListener('load', onLoad, true);
  return function () {
    if (obs) obs.disconnect();
    if (mq && mq.removeEventListener) mq.removeEventListener('change', again);
    document.removeEventListener('load', onLoad, true);
    if (queued) cancelAnimationFrame(queued);
  };
}
