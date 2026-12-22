/**
 * @file auth/i18n.js
 * @description aimeat-auth sign-in-modal language helpers (SDK-libs migration Phase 3). The modal can
 *   be shown standalone (e.g. a custom portal page) where the canonical header + its language switcher
 *   is absent, so it owns its own EN/FI switch and loads translations itself, using the same
 *   'aimeat-lang' localStorage key + cookie the header uses so the choice stays in sync with the SPA.
 *   loadModalI18n fetches en.json (base) + <lang>.json (overrides) from the node and returns just the
 *   modal.* strings with the 'modal.' prefix stripped. Extracted from auth-lib-part2.ts.
 * @structure MODAL_LANG_KEY · MODAL_LANGS · currentModalLang() · appLang() · flattenModalI18n() · loadModalI18n(lang).
 * @usage import { currentModalLang, loadModalI18n } from './i18n.js';
 * @version-history
 *   v1.2.0 — 2026-12-22 — appLang(): the language the app's page speaks now, for the sign-in bar.
 *   v1.1.1 — 2026-10-05 — The language comes from _core/lang.js, the one resolver (secaudit 2026-10, M7).
 *   v1.1.0 — 2026-08-12 — Spanish added; the language list is one array rather than four comparisons.
 *   v1.0.0 — 2026-07-19 — Extracted from src/routes/libs/auth-lib-part2.ts (SDK-libs migration Phase 3).
 */
import { NODE_URL } from './config.js';
import { LANG_KEY, readLang } from '../_core/lang.js';

export var MODAL_LANG_KEY = LANG_KEY;

/** The languages the node ships modal text in. Mirrors LOCALES in src/i18n.ts. */
export var MODAL_LANGS = ['en', 'fi', 'es'];

/** The modal's language: ?lang=, stored choice, cookie, browser, English (_core/lang.js). */
export function currentModalLang() {
  return /** @type {string} */ (readLang(MODAL_LANGS));
}

/** What <html lang> says, as one of the modal's languages, or ''. */
function pageLangAttr() {
  if (typeof document === 'undefined' || !document.documentElement) return '';
  var v = String(document.documentElement.lang || '').slice(0, 2).toLowerCase();
  return MODAL_LANGS.indexOf(v) >= 0 ? v : '';
}
// The page's own words before any script changed them: many pages carry a language in <html lang> that
// the app then replaces, and one that never touches it may still answer ?lang=.
var servedLangAttr = pageLangAttr();

/**
 * The language the app speaks now, for what this library puts on the app's page: the one the app set on
 * <html lang>, else ?lang=, else the one the page was served in, else the reader's (currentModalLang).
 * @returns {string}
 */
export function appLang() {
  var now = pageLangAttr();
  if (now && now !== servedLangAttr) return now;
  var asked = new URLSearchParams(typeof location === 'undefined' ? '' : location.search).get('lang') || '';
  return MODAL_LANGS.indexOf(asked) >= 0 ? asked : now || currentModalLang();
}

export function flattenModalI18n(obj, prefix, out) {
  out = out || {}; prefix = prefix || '';
  for (var k in obj) {
    if (!Object.prototype.hasOwnProperty.call(obj, k)) continue;
    var key = prefix ? prefix + '.' + k : k;
    var v = obj[k];
    if (v && typeof v === 'object' && !Array.isArray(v)) flattenModalI18n(v, key, out);
    else out[key] = v;
  }
  return out;
}

// Fetch en.json (base) + <lang>.json (overrides) from the node and return just the modal.* strings
// with the 'modal.' prefix stripped — the shape the modal (and every mountLoginButton caller) expects
// for opts.i18n.
export async function loadModalI18n(lang) {
  var v = Date.now();
  var t = {};
  try {
    var enRes = await fetch(NODE_URL + '/locales/en.json?v=' + v);
    if (enRes.ok) t = flattenModalI18n(await enRes.json());
  } catch { /* offline / missing locales — fall through to fallbacks */ }
  if (lang !== 'en') {
    try {
      var locRes = await fetch(NODE_URL + '/locales/' + lang + '.json?v=' + v);
      if (locRes.ok) {
        var loc = flattenModalI18n(await locRes.json());
        for (var lk in loc) if (Object.prototype.hasOwnProperty.call(loc, lk)) t[lk] = loc[lk];
      }
    } catch { /* locale missing — English fallback stands */ }
  }
  var out = {};
  for (var k in t) {
    if (Object.prototype.hasOwnProperty.call(t, k) && k.indexOf('modal.') === 0) out[k.slice(6)] = t[k];
  }
  return out;
}
