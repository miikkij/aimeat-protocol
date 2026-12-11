/**
 * @file format.js
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Canonical display formatters shared across the frontend: dates, times, numbers,
 *   money, morsels, byte counts and uptime. Every one of them writes the way THIS READER writes,
 *   and reads the clock THIS READER keeps.
 *
 *   THE FORMAT IS NOT THE LANGUAGE. The pill at the top of the page decides which words appear; it
 *   does not decide whether a date is 9/12/2026 or 12.9.2026, and it does not decide which clock
 *   the reader is looking at. Those two come from the profile. When the profile names no region,
 *   the format follows the page's language (fi-FI, en-GB, es-ES), then the node's own language,
 *   then the browser (Jouni, 2026-11-02); the clock with no zone set is the browser's.
 *   → /js/display-prefs.js, and the decision
 *   "Kieli, esitysmuoto ja aikavyöhyke ovat kolme erillistä asetusta" (2026-09-12).
 *
 *   WHAT THIS REPLACED. `dt()` called `toLocaleString()` with no arguments, so a Finnish page
 *   printed 9/12/2026, 3:11 PM to anyone whose browser was English. Six files under
 *   public/views/profile carried their own copy of
 *     const localeTag = () => (getLocale() === 'fi' ? 'fi-FI' : ... : 'en-GB');
 *   which derived the format from the LANGUAGE — the thing that was just ruled against — and the
 *   copies had already drifted apart: five gave en-GB, the money one gave en-US.
 *
 *   MORSELS ARE NOT MONEY, AND `money()` REFUSES THEM. A morsel is a pacer: it paces what agents
 *   may push into the store, it accrues on its own, and it buys nothing. Money is a separate matter
 *   with its own rails. A formatter that accepted both would print "625 €" over a morsel balance
 *   inside a month, because the two are numbers of the same size sitting next to each other on the
 *   same pages. `morsels()` is the one that formats them, and it never attaches a currency symbol.
 * @structure num · dt · date · time · dateTime · relative · duration · hoursMinutes · money · percent · compact · morsels · pacingOf ·
 *   moneyPriceOf · priceAndPacing · fmtUp · fmtBytes
 * @usage import { num, dt, money, morsels } from '/js/format.js';
 *   num(1234)                    → "1 234"      in the reader's own format
 *   dt('2026-01-02T…')           → date and time, in the reader's own clock
 *   money(12.5, 'EUR')           → "12,50 €"
 *   morsels(625)                 → "625 morsels" — never a currency symbol
 *   priceAndPacing(offer, t)     → "Free · pacing 5 morsels" / "1,00 € · pacing 5 morsels"
 * @version-history
 *   v2.13.1 — 2026-12-11 — fmtBytes() keeps one number format per locale instead of building one
 *     on every call (about 60 times faster for the 880 calls of one draw of the admin Applications page).
 *   v2.13.0 — 2026-12-08 — fmtBytes() writes a size from 1 GB up in GB, so an organisation's
 *     ceiling of 10 GB no longer reads "10,240.0 MB".
 *   v2.12.2 — 2026-12-06 — duration() in Finnish writes the unit apart from its number ("23 min",
 *     "1 pv 2 t"), as hoursMinutes() does; the narrow style gave "23min".
 *   v2.12.1 — 2026-12-05 — hoursMinutes() in Finnish writes the unit apart from its number ("6 t",
 *     "2 t 15 min"): the narrow style gave "6t" and "20min".
 *   v2.12.0 — 2026-12-05 — hoursMinutes(): working time in hours and minutes, never days, for the
 *     time the value report counts as saved (Reports, Usage, the operator's Value and rhythm page).
 *   v2.11.0 — 2026-11-28 — num(n, opts): Intl.NumberFormat options pass through, so a figure with fixed
 *     decimals is still the reader's own format (the chat's "5,00 USD" printed "5.00" on a Finnish page).
 *   v2.10.0 — 2026-11-21 — percent(): a percentage in the reader's own format, for the economy
 *     page, which picked its decimal comma by the page's language (docs/pitfalls.md §81); compact():
 *     a short count, for the home overview, which wrote "1,2 t." for every reader.
 *   v2.9.0 — 2026-11-02 — A reader with no region of their own gets the format of the PAGE's
 *     language before the node's and the browser's (Jouni, 2026-11-02). The reader's region still
 *     beats it, so the three settings of 2026-09-12 stay separate for anyone who sets one.
 *   v2.8.0 — 2026-10-29 — A reader with no region of their own gets the format of the node's own
 *     language (site.default_locale) before the browser's: the reader's answer still beats both.
 *   v2.7.0 — 2026-10-11 — An item has two values (ruling "morseli on tahdistus, ei hinta"): an optional
 *     money price and a pacing amount in morsels. pacingOf() reads tollMorsels / toll_morsels with
 *     the 3.x morsel-price fields as fallback, moneyPriceOf() the money price, priceAndPacing() says
 *     both in one line. A morsel amount is never shown as a price.
 *   v2.6.0 — 2026-09-13 — A WORD IS NOT A UNIT. `relative()` and `duration()` follow the page's
 *     LANGUAGE; everything else keeps following the regional format. They write words — "3 päivää
 *     sitten", "eilen", "1pv 23t" — and a person who sets Finnish words with British dates asked
 *     for exactly that. Until now a Finnish page showed "3 days ago" beside a Finnish "eilen" that
 *     came from a translation key, which is how the split was noticed. Ruled by Jouni, 2026-09-13.
 *   v2.5.0 — 2026-09-13 — duration() and ago(): a LENGTH of time and a POINT in the past. Four
 *     surfaces built the first out of 'd', 'h' and 'min' and four more built the second out of
 *     `{n}` keys, which cannot say "eilen" and go wrong in any language that inflects its nouns.
 *   v2.4.0 — 2026-09-12 — minutesOfDay(): what o'clock an instant is in the READER'S zone, as a
 *     number, for sorting and bucketing. The scheduler's rhythm grid bucketed by `getHours()` and
 *     so placed a row at 23:00 on a page whose own next-run card said 05:00 the next day.
 *   v2.3.0 — 2026-09-12 — calendar(): a DATE rather than a moment, pinned so no zone can slide it.
 *     A heat-map square, a month rail and a usage day are days on a calendar, not instants, and
 *     re-reading them in the reader's clock had them label themselves as the day before.
 *   v2.2.0 — 2026-09-12 — dayKey() and sameDay(): which calendar day an instant falls on IN THE
 *     READER'S ZONE. Four surfaces asked `toDateString()`, which answers for the BROWSER's zone, so
 *     a reader on another clock could see a row's time under a day heading it did not belong to.
 *   v2.1.0 — 2026-09-12 — A caller that names a `timeZone` keeps it. Without this a calendar-day
 *     bucket (a usage row keyed by the UTC day) was re-read in the reader's own zone and could show
 *     the previous day to anyone west of the node, which is a wrong number rather than a wrong
 *     format. A moment still passes no zone and still gets the reader's.
 *   v2.0.0 — 2026-09-12 — Every formatter follows the reader's own region and time zone, from the
 *     profile, falling back to the browser. Adds date/time/dateTime/relative/money/morsels/compare,
 *     which is what the twenty hand-rolled language-to-format helpers were each doing their own way.
 *     Supersedes v1.1.0 below, which was reaching for the same thing one step short: the page's
 *     language is a better guess than the browser's, and the reader's own answer beats both. `day`
 *     from that round is kept, because admin/shared.js re-exports it.
 *   v1.1.0 — 2026-09-12 — The page's language decides the format, not the browser's (another
 *     session, same day): a Finnish page printed "9/12/2026, 2:25:42 PM" inside an otherwise
 *     Finnish sentence. `day()` arrived here because two pages had written their own.
 *   v1.0.0 — 2026-06-02 — Component unification (#12): promote admin's num/dt/fmtUp/
 *     fmtBytes to a shared module; admin/shared.js now re-exports from here.
 */
import { getRegion, getTimeZone } from '/js/display-prefs.js';
import { swallowed } from '/js/swallowed.js';

/** The format of a node that names its own language (site.default_locale), for a reader who chose none. */
const NODE_REGION = { fi: 'fi-FI', es: 'es-ES', en: 'en-GB' };   // all three on a 24-hour clock (Jouni, 2026-10-30)

/**
 * The tag to format with: the reader's own; else the format of the page's language (a Finnish
 * page showed "2,202" and "11/2/2026" to a reader whose browser was en-US, Jouni 2026-11-02);
 * else the format of the node's own language, when the node names one (a node bought from the
 * store showed "11:41 PM" on a Finnish page to a buyer whose browser was English, UX review
 * 2026-10-29); else undefined, which IS the browser default.
 */
function tag() {
  const pageLang = (wordTag() || '').split('-')[0].toLowerCase();
  const nodeLang = typeof window !== 'undefined' ? /** @type {any} */ (window).__SITE?.defaultLocale : undefined;
  return getRegion() || NODE_REGION[pageLang] || NODE_REGION[nodeLang] || undefined;
}

/**
 * The tag to write WORDS with: the page's language.
 *
 * A relative phrase and a duration's unit names are words — "3 päivää sitten", "eilen", "1pv 23t" —
 * and words follow the language a person chose to read, exactly as they do on an operating system
 * whose display language and regional format are separate settings. Everything that is a FORMAT
 * rather than a word — a number's separators, a date's order, a clock — follows `tag()` above.
 * → decision "Kieli, esitysmuoto ja aikavyöhyke ovat kolme erillistä asetusta", 2026-09-12,
 *   and the reading of it settled on 2026-09-13: a word is not a unit.
 *
 * Read off `<html lang>`, which i18n.js keeps current, rather than imported from i18n.js: that
 * module reaches utils.js, utils.js reaches this one, and the import would be a cycle.
 */
function wordTag() {
  try {
    return document.documentElement.getAttribute('lang') || undefined;
  } catch (err) {
    swallowed('format: no page language, falling back to the browser', err);
    return undefined;
  }
}

/**
 * Merge the reader's clock into a format option bag. No zone stored: the browser's own applies.
 *
 * A CALLER THAT NAMES A ZONE WINS, and the case that needs it is a calendar day rather than a
 * moment: a usage row bucketed by the UTC day means the same day to everybody, and re-reading it
 * in the reader's own zone slides it backwards for anyone west of the node. Such a caller passes
 * `timeZone: 'UTC'` and means it. Everything that is a real instant passes no zone and gets theirs.
 */
function withZone(opts) {
  if (opts && opts.timeZone) return opts;
  const tz = getTimeZone();
  return tz ? { ...opts, timeZone: tz } : opts;
}

/**
 * Format a number the way this reader writes numbers. Non-numbers pass through (nullish → em dash).
 *
 * A thousands separator is a space in Finnish, a comma in English and a full stop in German, and
 * getting it wrong is the kind of thing a person notices without being able to say why.
 */
export function num(n, opts) {
  if (typeof n !== 'number' || !Number.isFinite(n)) return String(n ?? '—');
  // opts (Intl.NumberFormat options) fix the decimals where a figure needs them, such as an amount
  // whose currency the sentence names in words ("5,00 USD").
  try { return n.toLocaleString(tag(), opts); } catch { return String(n); }
}

/** A date alone: no clock, so no zone label is ever needed. */
export function date(s, opts) {
  if (!s) return '—';
  const d = new Date(s);
  if (!Number.isFinite(d.getTime())) return String(s);
  try { return d.toLocaleDateString(tag(), withZone(opts)); } catch { return String(s); }
}

/** A time alone, in the reader's clock. */
export function time(s, opts) {
  if (!s) return '—';
  const d = new Date(s);
  if (!Number.isFinite(d.getTime())) return String(s);
  try { return d.toLocaleTimeString(tag(), withZone(opts)); } catch { return String(s); }
}

/** A date and a time together, in the reader's own format and clock. */
export function dateTime(s, opts) {
  if (!s) return '—';
  const d = new Date(s);
  if (!Number.isFinite(d.getTime())) return String(s);
  try { return d.toLocaleString(tag(), withZone(opts)); } catch { return String(s); }
}

/**
 * A CALENDAR DATE — a square on a grid, a day a usage row was counted into, a birthday — rather
 * than a moment. Written in the reader's own format, and pinned so that no zone can move it.
 *
 * `date()` is for an instant and rightly re-reads it in the reader's clock. Do that to a calendar
 * square and it slides: a cell built as local midnight, redrawn in a zone two hours west, labels
 * itself the previous day, and a month rail can then start a month early. Pass a `YYYY-MM-DD`
 * string or a Date whose LOCAL year-month-day is the day you mean.
 */
export function calendar(value, opts) {
  if (!value) return '—';
  let y, m, d;
  if (value instanceof Date) {
    if (!Number.isFinite(value.getTime())) return String(value);
    [y, m, d] = [value.getFullYear(), value.getMonth(), value.getDate()];
  } else {
    const parts = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(value));
    if (!parts) return String(value);
    [y, m, d] = [Number(parts[1]), Number(parts[2]) - 1, Number(parts[3])];
  }
  // Noon UTC, formatted in UTC: the day is then the day, whatever the reader's clock says.
  const at = new Date(Date.UTC(y, m, d, 12));
  try { return at.toLocaleDateString(tag(), { ...opts, timeZone: 'UTC' }); } catch { return String(value); }
}

/**
 * The calendar day an instant falls on IN THE READER'S ZONE, as a sortable `YYYY-MM-DD` key.
 *
 * For "is this today", "is this yesterday" and for grouping a list under day headings. The obvious
 * way — `new Date(s).toDateString()` — asks the BROWSER's zone, so a reader who set a different one
 * saw a row stamped with a clock under a heading a day away from it, on the same screen. This is a
 * key rather than a display, so the tag is fixed: `en-CA` is the one that writes a plain ISO day.
 */
export function dayKey(s) {
  const d = new Date(s);
  if (!Number.isFinite(d.getTime())) return '';
  try {
    return d.toLocaleDateString('en-CA', withZone(undefined));
  } catch (err) {
    // A stored zone the runtime refuses. Say so once and answer with the browser's own day, which
    // is what every caller here did before there was a setting at all.
    swallowed('format: dayKey fell back to the browser day', err);
    return d.toLocaleDateString('en-CA');
  }
}

/**
 * The word for a calendar day near today: "tänään", "eilen", "huomenna".
 *
 * CLDR carries these for every language, so a day heading needs no key pair with an English
 * fallback — and a key that falls back to English is a key that shows English on a page nobody has
 * translated yet. A day far enough out has no word and comes back counted ("3 päivän päästä"),
 * which is why a caller that wants a date past a day or two asks `calendar()` instead.
 * @param {number} offsetDays 0 for today, -1 for yesterday, 1 for tomorrow
 */
export function dayWord(offsetDays) {
  try {
    return new Intl.RelativeTimeFormat(wordTag(), { numeric: 'auto' }).format(offsetDays, 'day');
  } catch (err) {
    swallowed('format: dayWord has no phrase for this language', err);
    return '';
  }
}

/** Whether two instants fall on the same calendar day in the reader's own zone. */
export function sameDay(a, b) {
  const ka = dayKey(a);
  return !!ka && ka === dayKey(b);
}

/**
 * Minutes since midnight, IN THE READER'S ZONE. For sorting and bucketing, never for display.
 *
 * `getHours()` answers for the browser, which is right until somebody keeps a different clock and
 * then puts a row at 23:00 on a page that draws its own time as 05:00. A number is returned rather
 * than a string because a 12-hour format does not sort: "11:00 PM" lands before "5:00 AM".
 * @returns {number} 0..1439, or -1 when the value is not a time
 */
export function minutesOfDay(s) {
  const d = new Date(s);
  if (!Number.isFinite(d.getTime())) return -1;
  try {
    const parts = new Intl.DateTimeFormat('en-GB', withZone({ hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })).formatToParts(d);
    const h = Number(parts.find(p => p.type === 'hour')?.value ?? NaN);
    const m = Number(parts.find(p => p.type === 'minute')?.value ?? NaN);
    return Number.isFinite(h) && Number.isFinite(m) ? h * 60 + m : -1;
  } catch (err) {
    swallowed('format: minutesOfDay fell back to the browser clock', err);
    return d.getHours() * 60 + d.getMinutes();
  }
}

/**
 * The units a span is broken into, biggest first, with how many milliseconds each one holds.
 * @type {Array<[keyof Intl.DurationInput, number]>}
 */
const SPAN_UNITS = [
  ['days', 86400000], ['hours', 3600000], ['minutes', 60000], ['seconds', 1000],
];

/**
 * A LENGTH OF TIME — "1pv 23t 26min" — in the reader's own language and their own shorthand.
 *
 * Not the same question as `relative()`, which says how long AGO something was. This is a span:
 * an uptime, a countdown, how long a job took.
 *
 * WHY NOT A TRANSLATION KEY. Four surfaces built this by hand out of `'d'`, `'h'` and `'min'`, so a
 * fully Finnish page read `1d 23h 26min`. The obvious repair is a key like `{n} pv`, and it is a
 * trap: it survives Finnish only because `pv` does not inflect, and one `{n}` cannot carry a
 * language whose noun changes with the number — Polish writes `1 dzień` but `2 dni` and `5 dni`,
 * Russian `1 день`, `2 дня`, `5 дней`. CLDR holds every one of those rules already. Asking the
 * platform is both shorter and correct in languages nobody here speaks.
 *
 * @param {number} ms how long, in milliseconds. A negative span is read as its length.
 * @param {Intl.DurationFormatOptions & { max?: number }} [opts]
 *   `max` is how many units may appear, biggest first (default 3, which is what the screens show).
 *   Everything else goes to Intl.DurationFormat, so `{ style: 'long' }` spells the units out and
 *   `{ style: 'narrow', days: 'long' }` spells only the days.
 */
export function duration(ms, opts) {
  const n = Math.abs(Number(ms));
  if (!Number.isFinite(n)) return '—';
  const { max = 3, ...rest } = opts || {};
  const parts = {};
  let left = Math.round(n / 1000) * 1000;
  let used = 0;
  for (const [unit, size] of SPAN_UNITS) {
    const v = Math.floor(left / size);
    // An empty unit is skipped, not printed as a zero — but only until the first non-empty one,
    // so a span of two days and six minutes still says minutes rather than stopping at the hours.
    if (v > 0 || used > 0) {
      if (v > 0) { parts[unit] = v; used++; }
      if (used >= max) break;
    }
    left -= v * size;
  }
  // Under a second, or all of it rounded away: say the smallest thing rather than nothing, because
  // an empty string in the middle of a sentence reads as broken rather than as "no time at all".
  // A zero is dropped by default, so this case has to ask for it out loud.
  const zero = used === 0;
  if (zero) parts.seconds = 0;
  try {
    // wordTag, not tag: "1 pv 23 t 26 min" is unit NAMES, and those are words.
    const lang = wordTag();
    /** @type {{ secondsDisplay?: 'always' }} */
    const show = zero ? { secondsDisplay: 'always' } : {};
    // Finnish writes a unit apart from its number ("23 min", "1 pv 2 t"), as hoursMinutes does: the
    // narrow style joins them ("23min") and the short style puts a comma between two parts, so in
    // the narrow look each part is formatted on its own in the short style, a space apart.
    if (/^fi\b/i.test(lang || '') && (!rest.style || rest.style === 'narrow')) {
      const one = new Intl.DurationFormat(lang, { ...rest, style: 'short', ...show });
      return Object.entries(parts).map(([unit, value]) => one.format({ [unit]: value })).join(' ');
    }
    return new Intl.DurationFormat(lang, {
      style: 'narrow', ...show, ...rest,
    }).format(parts);
  } catch (err) {
    // Intl.DurationFormat is Baseline since March 2025; a browser older than that lands here.
    swallowed('format: duration fell back to bare numbers', err);
    return Object.entries(parts).map(([u, v]) => `${v}${u[0]}`).join(' ');
  }
}

/**
 * WORKING TIME in hours and minutes, in the reader's own shorthand: "45 min", "6 t", "31 t 20 min".
 *
 * Not `duration()`, which counts days: 31 hours of saved work is not "1 pv 7 t", because nobody
 * works a 24-hour day. The value report's minutes go through this on every page that shows them.
 *
 * @param {number} minutes how many minutes; a part of a minute is rounded
 */
export function hoursMinutes(minutes) {
  const m = Math.max(0, Math.round(Number(minutes) || 0));
  const hours = Math.floor(m / 60);
  const rest = m % 60;
  const parts = hours === 0 ? { minutes: m } : rest ? { hours, minutes: rest } : { hours };
  try {
    const tag = wordTag();
    /** @type {{ minutesDisplay?: 'always' }} */
    const zero = m === 0 ? { minutesDisplay: 'always' } : {};
    // Finnish writes a unit apart from its number: "6 t", "2 t 15 min". The narrow style joins them
    // ("6t", "20min"), and the short style puts a comma between two parts ("2 t, 15 min"), so each
    // part is formatted on its own in the short style and the parts stand a space apart.
    if (/^fi\b/i.test(tag)) {
      const one = new Intl.DurationFormat(tag, { style: 'short', ...zero });
      return Object.entries(parts).map(([unit, value]) => one.format({ [unit]: value })).join(' ');
    }
    return new Intl.DurationFormat(tag, { style: 'narrow', ...zero }).format(parts);
  } catch (err) {
    swallowed('format: hoursMinutes fell back to bare units', err);
    return hours === 0 ? `${m} min` : `${hours} h${rest ? ` ${rest} min` : ''}`;
  }
}

/**
 * How long ago — until it is long enough ago that the date itself reads better.
 *
 * Four surfaces held their own copy of this, two of them byte-identical, each with a `{n} min ago`
 * key family behind it and its own idea of where the horizon sits. The HORIZON is a real product
 * decision and stays a parameter; the words are not, and they were the defect: `{n} pv sitten`
 * survives Finnish only because `pv` does not inflect, cannot produce "eilen", and would be quietly
 * wrong in any language whose noun changes with the number.
 *
 * @param {string|number|Date} s
 * @param {{ horizonDays?: number }} [opts] past this many days, the date replaces the phrase;
 *   `Infinity` never stops counting, which is what a feed wants.
 */
export function ago(s, opts) {
  if (!s) return '';
  const d = new Date(s);
  if (!Number.isFinite(d.getTime())) return '';
  const horizon = opts && typeof opts.horizonDays === 'number' ? opts.horizonDays : 30;
  const days = (Date.now() - d.getTime()) / 86400000;
  return days >= horizon ? date(d) : relative(d);
}

/** The name this module has always had for a date-and-time. Kept, because 161 places call it. */
export const dt = dateTime;

/** The date alone, for a line that has no use for the clock. The name admin/shared.js imports. */
export const day = date;

/**
 * "3 päivää sitten", "eilen", "in 2 hours" — a point in time said in the reader's own language.
 *
 * ONE OF THE TWO FORMATTERS HERE THAT FOLLOW THE LANGUAGE rather than the regional format, and the
 * distinction took a round to get right. Its output is WORDS, and a person who set their language
 * to Finnish and their format to en-GB asked for Finnish words with British dates: that is what the
 * pill means, and what an operating system does. Until 2026-09-13 this took the format tag, so a
 * Finnish page read "3 days ago" beside a Finnish "eilen" that came from a translation key.
 * The numbers inside a phrase are written by the same tag; they are single digits here, so the
 * question does not arise in practice.
 */
export function relative(s) {
  if (!s) return '—';
  const then = new Date(s).getTime();
  if (!Number.isFinite(then)) return String(s);
  /** @type {Intl.RelativeTimeFormatUnit[]} */
  const units = ['second', 'minute', 'hour', 'day', 'week', 'month', 'year'];
  const spans = [60, 60, 24, 7, 4.345, 12, Infinity];
  let value = Math.round((then - Date.now()) / 1000);
  let unit = units[0];
  for (let i = 0; i < units.length; i++) {
    unit = units[i];
    if (Math.abs(value) < spans[i]) break;
    value = Math.round(value / spans[i]);
  }
  try {
    // wordTag, not tag: "3 päivää sitten" and "eilen" are words, and words follow the language.
    return new Intl.RelativeTimeFormat(wordTag(), { numeric: 'auto' }).format(value, unit);
  } catch {
    return String(s);
  }
}

/**
 * Compare two strings the way this reader's alphabet orders them.
 *
 * Sorting is the same question as formatting, not the same question as words: ä comes after z in
 * Finnish and next to a in English, and which one a reader expects follows the format they chose
 * rather than the language the buttons are in. A named function rather than an exported tag,
 * because an exported tag is exactly the escape hatch that produced twenty copies of `localeTag()`.
 */
export function compare(a, b) {
  return String(a ?? '').localeCompare(String(b ?? ''), tag());
}

/**
 * An amount of MONEY, in the reader's own format.
 *
 * REFUSES MORSELS, deliberately and loudly. A morsel is a pacer rather than a currency: it paces
 * what agents may push into the store, it accrues while the owner is idle, and it buys nothing.
 * Money has its own rails (Stripe, x402, ACP, UCP) and sits beside morsels rather than counting
 * them. The two are numbers of similar size on the same pages, so a formatter that accepted both
 * would eventually print a euro sign over somebody's pacing meter — which would tell every reader
 * something false about what this platform is. Use `morsels()`.
 */
export function money(n, currency = 'USD', opts) {
  const code = String(currency || '').toUpperCase();
  if (code === 'MORSEL' || code === 'MORSELS' || code === 'MRSL') {
    throw new TypeError(
      'money() will not format morsels: a morsel is a pacer, not a currency, and it buys nothing. Use morsels().');
  }
  if (typeof n !== 'number' || !Number.isFinite(n)) return '—';
  // Below a cent the ordinary two decimals round every small figure to 0.00, and most AI costs on
  // this platform are small figures.
  const digits = Math.abs(n) > 0 && Math.abs(n) < 0.01 ? 4 : 2;
  try {
    return new Intl.NumberFormat(tag(), {
      style: 'currency', currency: code || 'USD',
      minimumFractionDigits: digits, maximumFractionDigits: digits, ...opts,
    }).format(n);
  } catch {
    return `${num(n)} ${code}`;
  }
}

/**
 * A percentage given in percent (`3.25` is 3.25 %), written the way this reader writes one: the
 * decimal sign and the space before the sign are the locale's own ("3,25 %" in Finnish, "3.25%" in
 * English). Picking the decimal comma by the page's language was the economy page's own copy of the
 * defect this module exists to end (docs/pitfalls.md §81). Not a number: an em dash.
 */
export function percent(n, opts) {
  const v = typeof n === 'string' ? Number.parseFloat(n) : n;
  if (typeof v !== 'number' || !Number.isFinite(v)) return '—';
  try {
    return new Intl.NumberFormat(tag(), { style: 'percent', maximumFractionDigits: 2, ...opts }).format(v / 100);
  } catch (err) {
    swallowed('format: percent() fell back to num() and a plain sign', err);
    return `${num(v)} %`;
  }
}

/**
 * A count in the reader's own short form: "1,2 t." in Finnish, "1.2K" in English, the number as it
 * is below a thousand. The home overview wrote the Finnish form by hand for every reader.
 */
export function compact(n) {
  if (typeof n !== 'number' || !Number.isFinite(n)) return String(n ?? '—');
  if (Math.abs(n) < 1000) return String(n);
  try {
    return new Intl.NumberFormat(tag(), { notation: 'compact', maximumFractionDigits: Math.abs(n) >= 10000 ? 0 : 1 }).format(n);
  } catch (err) {
    swallowed('format: compact() fell back to the full number', err);
    return num(n);
  }
}

/**
 * A morsel count, which is a count and never an amount.
 *
 * No currency symbol, ever. The word travels with the number so that nobody reading a row of
 * figures has to work out which of them is money.
 */
export function morsels(n, word = 'morsels') {
  if (typeof n !== 'number' || !Number.isFinite(n)) return '—';
  return `${num(n)} ${word}`;
}

/** A whole, non-negative number, or null. */
function wholeOrNull(v) {
  const n = typeof v === 'string' && v.trim() !== '' ? Number(v) : v;
  return typeof n === 'number' && Number.isFinite(n) && n >= 0 ? Math.trunc(n) : null;
}

/**
 * The pacing amount of an offer, app, tool, action or EXCHANGE offering: the morsels one use takes
 * from the user's balance. It is never a price (ruling 2026-10-11, "a morsel is pacing, not a
 * price"). Reads the current field first and falls back to the 3.x fields, which hold the same
 * number (a converted morsel price became the pacing amount); the two are never added.
 * @param {object} item
 * @returns {number} whole morsels, 0 when nothing is declared
 */
export function pacingOf(item) {
  if (!item || typeof item !== 'object') return 0;
  const candidates = [
    item.tollMorsels, item.toll_morsels, item.pricing?.toll_morsels, item.pricing?.tollMorsels,
    item.price?.morsels, item.priceMorsels, item.price_morsels,
    item.pricing?.base_morsels, item.pricing?.baseMorsels,
    item.unit === 'morsels' ? item.basePrice : undefined,
  ];
  for (const c of candidates) {
    const n = wholeOrNull(c);
    if (n !== null) return n;
  }
  return 0;
}

/**
 * The money price of an item in 6-decimal micro-units, or null when it is free. Reads `priceMoney`,
 * then the first of `pricesMoney`, then `price_money`, then an EXCHANGE offering's money unit.
 * @param {object} item
 * @returns {{ amount: number, currency: string } | null}
 */
export function moneyPriceOf(item) {
  if (!item || typeof item !== 'object') return null;
  const list = [item.priceMoney, ...(Array.isArray(item.pricesMoney) ? item.pricesMoney : []), item.price_money];
  if (item.unit === 'money' && item.basePrice > 0) list.push({ amount: item.basePrice, currency: item.currency });
  for (const m of list) {
    if (m && typeof m.amount === 'number' && m.amount > 0) return { amount: m.amount, currency: String(m.currency || 'EUR') };
  }
  return null;
}

/**
 * "Free · pacing 5 morsels" or "1.00 EUR · pacing 5 morsels": an item's money price (or Free) and
 * its pacing amount, in the page's language. `tr` is the page's t() (passed in: this module sits
 * below i18n.js in the import graph). The pacing half is left out when the amount is 0.
 * @param {object} item
 * @param {(key: string, vars?: object) => string} tr
 * @returns {string}
 */
export function priceAndPacing(item, tr) {
  const m = moneyPriceOf(item);
  const head = m ? money(m.amount / 1e6, m.currency) : tr('pacing.free');
  const toll = pacingOf(item);
  return toll > 0 ? `${head} · ${tr('pacing.amount', { n: num(toll) })}` : head;
}

/** Format uptime seconds as a human-readable "Nd Nh Nm" (sub-minute → "<1m"). */
export function fmtUp(s) {
  const d = Math.floor(s / 86400);
  const hr = Math.floor((s % 86400) / 3600);
  const m = Math.floor((s % 3600) / 60);
  return (d ? d + 'd ' : '') + (hr ? hr + 'h ' : '') + (m ? m + 'm' : '<1m');
}

/** Format a byte count as B / KB / MB, with the reader's own decimal mark. */
/** One-decimal number formats per locale tag: toLocaleString() with options built a new format on
 *  every call, about a millisecond each, and the admin Applications page calls fmtBytes twice for
 *  each of its 440 rows on every draw. */
const oneDecimal = new Map();
function oneDecimalOf(locale) {
  const key = locale || '';
  let f = oneDecimal.get(key);
  if (!f) { f = new Intl.NumberFormat(locale, { minimumFractionDigits: 1, maximumFractionDigits: 1 }); oneDecimal.set(key, f); }
  return f;
}

export function fmtBytes(b) {
  if (typeof b !== 'number' || !Number.isFinite(b)) return '—';
  if (b < 1024) return b + ' B';
  const f = oneDecimalOf(tag());
  if (b < 1048576) return f.format(b / 1024) + ' KB';
  if (b < 1073741824) return f.format(b / 1048576) + ' MB';
  return f.format(b / 1073741824) + ' GB';
}
