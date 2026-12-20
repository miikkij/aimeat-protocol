/**
 * @file format.js
 * @description Shared SDK-libs core — the one place a served browser library writes a number, a
 *   date or a time for a person to read.
 *
 *   THREE SETTINGS, NOT ONE. Which words a person reads, how their numbers and dates are WRITTEN,
 *   and which clock they keep are three separate things, and they mix them freely the way an
 *   operating system lets them. Twelve of these libraries decided it themselves: some took the
 *   browser's default, some took the app's LANGUAGE and turned it into a format tag, and the
 *   copies disagreed with each other about what English meant.
 *   → decision "Kieli, esitysmuoto ja aikavyöhyke ovat kolme erillistä asetusta", 2026-09-12
 *
 *   HOW IT ANSWERS, in this order. (1) `AIMEAT.fmt` (cortex aimeat-i18n, 1.2.0 and after), when
 *   the app installed that pack: it decides, as it always has. (2) The signed-in person's own
 *   `region` and `timezone`, read from their profile by aimeat-auth (auth/display-prefs.js) and
 *   asked here through `AIMEAT.auth.displayPrefs()`. (3) The reader's browser, which is what every
 *   reader had before any of this existed, and what (2) falls back to for each setting the person
 *   left unset, for a signed-out reader, and for a value the browser refuses. Nothing is ever
 *   derived from the language.
 *
 *   A DATE IS NOT ALWAYS A MOMENT. A calendar square — a chart's day column, a heat map, the day a
 *   row was counted into — must not be re-read in the reader's zone, or it labels itself the day
 *   before for anyone west of the node. `calendar()` pins those.
 * @structure fmt() · num · money · duration · relative · date · time · dateTime · calendar · coreFmt
 * @usage import { num, dateTime } from '../_core/format.js';
 * @version-history
 *   v1.3.0 — 2026-12-20 — coreFmt: these functions as one object, which _core/namespace.js puts on
 *     the page as AIMEAT.fmt when no aimeat-i18n pack is there, so every app writes a date in the
 *     person's format without installing the pack (97 of 283 public apps wrote dates by hand, 5 used
 *     AIMEAT.fmt). fmt() does not ask that object back (wish-aimeat-fmt-ja-aimeat-id-jokaisen-kirjaston-mukaan-ja-sanoill).
 *   v1.2.0 — 2026-11-05 — Without AIMEAT.fmt, a date, a time and a number follow the signed-in
 *     person's own region and clock (AIMEAT.auth.displayPrefs()) before the browser; a clock the
 *     caller names (calendar()'s UTC) is kept. Codebase analysis 2026-11-03, decision 10b of
 *     2026-11-05.
 *   v1.1.0 — 2026-09-13 — duration() and relative(): a LENGTH of time and a POINT in the past, both
 *     in the reader's words. Four surfaces built the first by hand out of 'd', 'h' and 'min', which
 *     is plain English hardcoded into a page that may be Finnish.
 *   v1.0.0 — 2026-09-12 — Initial, with the sweep that gave the SDK one formatter instead of twelve.
 */

/**
 * The person's formatter, when the app installed aimeat-i18n. Null otherwise.
 *
 * Read off `window.AIMEAT`, which is the namespace every served library attaches to and the one
 * the cortex packs write into. It is deliberately not assumed to exist: an app may install none of
 * them, and then every formatter below falls through to the browser.
 */
function fmt() {
  const ns = typeof window !== 'undefined' ? window.AIMEAT : null;
  // The formatter _core/namespace.js puts on the page is THIS file (coreFmt below), so it is not
  // asked: asking it would call back into itself.
  return ns && ns.fmt && !ns.fmt.core ? ns.fmt : null;
}

/**
 * The signed-in person's own settings, `{ region, timezone }`, each null when not set.
 *
 * Asked of aimeat-auth (`AIMEAT.auth.displayPrefs()`), which holds the session and reads the
 * person's profile once. Every served library bundles its own copy of this file, so the answer
 * lives on the shared `window.AIMEAT` namespace and never in this module. No aimeat-auth, no
 * session, or nothing chosen: both null, and every call below passes `undefined` to Intl, which is
 * the reader's browser. displayPrefs() handles its own failures and does not throw.
 * @returns {{ region: string|null, timezone: string|null }}
 */
function person() {
  if (chosen) return chosen;
  const ns = typeof window !== 'undefined' ? window.AIMEAT : null;
  const auth = ns && ns.auth;
  const p = auth && typeof auth.displayPrefs === 'function' ? auth.displayPrefs() : null;
  return { region: (p && p.region) || null, timezone: (p && p.timezone) || null };
}

/**
 * The settings an app set with AIMEAT.fmt.use(), which win over the profile; null until then.
 * @type {{ region: string|null, timezone: string|null } | null}
 */
let chosen = null;

/** The settings the browser refused, already reported once, so a page of dates logs one line. */
let refusedReported = '';

/**
 * Run one Intl call with the person's settings, or with the browser's.
 *
 * `clock` says the call writes a time, so the person's zone joins the options, unless the caller
 * named a `timeZone` itself (calendar() pins UTC so no zone moves a day). A tag or a zone the
 * runtime refuses is retried as the browser's call, which is exactly the call made before the
 * person's settings were read here; that call's own failure goes to the caller as before.
 * @param {(tag: string|undefined, opts: any) => string} call
 * @param {any} opts
 * @param {boolean} clock
 * @returns {string}
 */
function asPerson(call, opts, clock) {
  const p = person();
  const zone = clock && p.timezone && !(opts && opts.timeZone) ? p.timezone : null;
  if (!p.region && !zone) return call(undefined, opts);
  try {
    return call(p.region || undefined, zone ? Object.assign({}, opts, { timeZone: zone }) : opts);
  } catch (e) {
    const which = (p.region || '') + '|' + (zone || '');
    if (refusedReported !== which) {
      refusedReported = which;
      console.warn('[aimeat] This browser cannot write dates with the region "' + (p.region || '') + '" and the time zone "'
        + (zone || '') + '" of the person\'s settings; the browser\'s own format is used:', e && /** @type {Error} */ (e).message);
    }
    return call(undefined, opts);
  }
}

/** A number, written the way this reader writes numbers. Non-numbers pass through. */
export function num(n, opts) {
  if (typeof n !== 'number' || !Number.isFinite(n)) return String(n == null ? '' : n);
  const f = fmt();
  if (f && typeof f.num === 'function') return f.num(n, opts);
  try { return asPerson((tag, o) => n.toLocaleString(tag, o), opts, false); } catch { return String(n); }
}

/**
 * AN AMOUNT OF MONEY, and it refuses morsels when AIMEAT.fmt is there to refuse them.
 *
 * A morsel is a pacer: it paces what agents may push into a person's store, it accrues while they
 * are idle, and it buys nothing. Money is a separate matter with its own rails and sits beside it.
 * A formatter that took both would print "625 €" over a morsel balance, because the two are
 * numbers of the same size on the same screens.
 */
export function money(n, currency, opts) {
  const f = fmt();
  if (f && typeof f.money === 'function') return f.money(n, currency, opts);
  if (typeof n !== 'number' || !Number.isFinite(n)) return String(n == null ? '' : n);
  const code = String(currency || 'USD').toUpperCase();
  const digits = (n !== 0 && Math.abs(n) < 0.01) ? 4 : 2;
  const o = Object.assign(
    { style: 'currency', currency: code, minimumFractionDigits: digits, maximumFractionDigits: digits },
    opts,
  );
  try { return asPerson((tag, oo) => n.toLocaleString(tag, oo), o, false); } catch { return num(n) + ' ' + code; }
}

/** A date alone, on the reader's clock (the day depends on it). */
export function date(v, opts) {
  const f = fmt();
  if (f && typeof f.date === 'function') return f.date(v, opts);
  const d = new Date(v);
  if (!Number.isFinite(d.getTime())) return String(v == null ? '' : v);
  try { return asPerson((tag, o) => d.toLocaleDateString(tag, o), opts, true); } catch { return String(v); }
}

/** A time alone, on the reader's clock. */
export function time(v, opts) {
  const f = fmt();
  if (f && typeof f.time === 'function') return f.time(v, opts);
  const d = new Date(v);
  if (!Number.isFinite(d.getTime())) return String(v == null ? '' : v);
  try { return asPerson((tag, o) => d.toLocaleTimeString(tag, o), opts, true); } catch { return String(v); }
}

/** A date and a time together. */
export function dateTime(v, opts) {
  const f = fmt();
  if (f && typeof f.dateTime === 'function') return f.dateTime(v, opts);
  const d = new Date(v);
  if (!Number.isFinite(d.getTime())) return String(v == null ? '' : v);
  try { return asPerson((tag, o) => d.toLocaleString(tag, o), opts, true); } catch { return String(v); }
}

/**
 * The units a span is broken into, biggest first, with how many milliseconds each holds.
 * @type {Array<[keyof Intl.DurationInput, number]>}
 */
const SPAN_UNITS = [['days', 86400000], ['hours', 3600000], ['minutes', 60000], ['seconds', 1000]];

/**
 * A LENGTH OF TIME — "1pv 23t 26min" — in the reader's own language and their own shorthand.
 *
 * A different question from `relative()`, which says how long AGO something was. This is a span.
 *
 * NOT A TRANSLATION KEY, and the reason is worth carrying into every app: `{n} pv` survives Finnish
 * only because `pv` does not inflect, one `{n}` cannot carry a language whose noun changes with the
 * number, and no key can produce "eilen". CLDR holds those rules already.
 *
 * @param {number} ms how long, in milliseconds; a negative span is read as its length
 * @param {Object} [opts] `max` is how many units may appear (default 3); the rest goes to Intl.
 */
export function duration(ms, opts) {
  const n = Math.abs(Number(ms));
  if (!Number.isFinite(n)) return '—';
  const f = fmt();
  if (f && typeof f.duration === 'function') return f.duration(ms, opts);
  const { max = 3, ...rest } = opts || {};
  const parts = {};
  let left = Math.round(n / 1000) * 1000;
  let used = 0;
  for (const [unit, size] of SPAN_UNITS) {
    const v = Math.floor(left / size);
    if (v > 0 || used > 0) {
      if (v > 0) { parts[unit] = v; used++; }
      if (used >= max) break;
    }
    left -= v * size;
  }
  const zero = used === 0;
  if (zero) parts.seconds = 0;
  try {
    return new Intl.DurationFormat(wordTag(), {
      style: 'narrow', ...(zero ? { secondsDisplay: 'always' } : {}), ...rest,
    }).format(parts);
  } catch {
    // Intl.DurationFormat is Baseline since March 2025; an older browser lands here.
    return Object.entries(parts).map(([u, v]) => `${v}${u[0]}`).join(' ');
  }
}

/**
 * The tag to write WORDS with: the page's language, off `<html lang>`.
 *
 * A relative phrase and a duration's unit names are words, and words follow the language a person
 * chose to read rather than the regional format they chose to see numbers in. When aimeat-i18n is
 * installed this never runs — the pack answers from its own locale state — so this is the fallback
 * for an app that has no i18n pack and only the document to ask.
 */
function wordTag() {
  try {
    return (typeof document !== 'undefined' && document.documentElement.getAttribute('lang')) || undefined;
  } catch { return undefined; }
}

/** How long ago, in words. "3 days ago", "eilen" — never a hand-built "3d". */
export function relative(v) {
  const f = fmt();
  if (f && typeof f.relative === 'function') return f.relative(v);
  const d = new Date(v);
  if (!Number.isFinite(d.getTime())) return String(v == null ? '' : v);
  let value = Math.round((d.getTime() - Date.now()) / 1000);
  /** @type {Array<[Intl.RelativeTimeFormatUnit, number]>} */
  const steps = [['second', 60], ['minute', 60], ['hour', 24], ['day', 7], ['week', 4.345], ['month', 12], ['year', Infinity]];
  let unit = steps[0][0];
  for (const [u, span] of steps) {
    unit = u;
    if (Math.abs(value) < span) break;
    value = Math.round(value / span);
  }
  try {
    return new Intl.RelativeTimeFormat(wordTag(), { numeric: 'auto' }).format(value, unit);
  } catch {
    return dateTime(d);
  }
}

/**
 * A CALENDAR DATE rather than a moment: pinned to noon UTC so no zone can move the day.
 * Takes a `YYYY-MM-DD` string or a Date whose LOCAL year-month-day is the day meant.
 */
export function calendar(v, opts) {
  if (v == null || v === '') return '';
  let y, m, d;
  if (v instanceof Date) {
    if (!Number.isFinite(v.getTime())) return String(v);
    [y, m, d] = [v.getFullYear(), v.getMonth(), v.getDate()];
  } else {
    const parts = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(v));
    if (!parts) return String(v);
    [y, m, d] = [Number(parts[1]), Number(parts[2]) - 1, Number(parts[3])];
  }
  const at = new Date(Date.UTC(y, m, d, 12));
  const f = fmt();
  const withUtc = Object.assign({}, opts, { timeZone: 'UTC' });
  if (f && typeof f.date === 'function') return f.date(at, withUtc);
  try { return asPerson((tag, o) => at.toLocaleDateString(tag, o), withUtc, true); } catch { return String(v); }
}

/** The currency codes a morsel goes by, which money() refuses: a morsel paces agent work and buys nothing. */
const MORSEL_CODES = new Set(['MORSEL', 'MORSELS', 'MRSL']);

/**
 * THE FORMATTER EVERY APP HAS: AIMEAT.fmt as _core/namespace.js puts it on the page when no other
 * is there. The same names as the aimeat-i18n cortex pack's AIMEAT.fmt (number and num, date, time,
 * dateTime, relative, duration, money, morsels, use, useProfile, region, timezone), plus calendar
 * for a day that no zone may move; the pack, when an app installs it, replaces this one. Each call
 * follows the region and clock set with use(), else the signed-in person's own, then the browser,
 * and never the language.
 * `core: true` marks it, so the functions above do not ask it back.
 */
export const coreFmt = Object.freeze({
  core: true,
  num,
  number: num,
  date,
  time,
  dateTime,
  relative,
  duration,
  calendar,
  /**
   * @param {number} n
   * @param {string} [currency]  an ISO 4217 code, default USD
   * @param {Intl.NumberFormatOptions} [opts]
   */
  money(n, currency, opts) {
    if (MORSEL_CODES.has(String(currency || '').toUpperCase())) {
      throw new TypeError('AIMEAT.fmt.money does not write morsels: a morsel paces agent work and is not money. Use AIMEAT.fmt.morsels(n).');
    }
    return money(n, currency, opts);
  },
  /**
   * @param {number} n
   * @param {string} [word]  the unit word, default "morsels"
   */
  morsels(n, word) { return num(n) + ' ' + (word || 'morsels'); },
  /**
   * Set the region and the time zone every call writes with, over the profile's.
   * @param {{ region?: string|null, timezone?: string|null }} [o]
   * @returns {{ region: string|null, timezone: string|null }}
   */
  use(o) {
    chosen = { region: (o && o.region) || null, timezone: (o && o.timezone) || null };
    return chosen;
  },
  /**
   * The signed-in person's region and time zone, which aimeat-auth reads from their profile and
   * every call follows already; kept so an app written for the aimeat-i18n pack runs unchanged.
   * @returns {Promise<{ region: string|null, timezone: string|null }>}
   */
  useProfile() { chosen = null; return Promise.resolve(person()); },
  /** @returns {string|null} the region in force, or null while the browser decides */
  region() { return person().region; },
  /** @returns {string|null} the time zone in force, or null while the browser decides */
  timezone() { return person().timezone; },
});
