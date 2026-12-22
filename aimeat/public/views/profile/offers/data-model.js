/**
 * @file public/views/profile/offers/data-model.js
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The words and facts the Offers page says about a data product, with no markup: its
 *   freshness as a word and a Status tone, who may use it, its schedule in words (and a schedule from
 *   the wizard's choices back to a cron), the number of a version, and the filter that finds the
 *   products that need a look. Pure functions over what GET /v1/dataproducts and the package reads
 *   answer, so the list, the product page and the wizard say the same thing the same way.
 * @structure d · FRESH_TONE · freshWord · freshTone · needsLook · audienceWord · scheduleWords ·
 *   cronFor · scheduleOf · paceOf · versionNumber · productTitle · shortHash · bytesWord · errText ·
 *   changesWords · shapeRefusalOf · shapeQuestion · shareSentence · keyNote
 * @usage import { d, freshWord, scheduleWords } from './data-model.js';
 * @version-history
 *   v1.4.0 — 2026-12-23 — paceOf: how often a collected history gets a state.
 *   v1.3.0 — 2026-12-22 — changesWords, shapeRefusalOf and shapeQuestion: a version that would change its
 *     readers' columns, in words.
 *   v1.2.0 — 2026-11-01 — versionNumber takes a row as well as a hash (a return to earlier bytes lists
 *     them twice); the clock is "6.00", not "06.00" (WP10e B1, B3).
 *   v1.1.0 — 2026-11-01 — "When the source changes" in words; errText, shareSentence and keyNote say a
 *     refusal and a share's sentences in the page's language from the answer's code and facts (WP9c).
 *   v1.0.0 — 2026-11-01 — Initial (WP9a: the data products of the Offers page).
 */
import { t, tn } from '/js/i18n.js';
import { time as fmtTime, date as fmtDate, num } from '/js/format.js';

/** The data products' words: dataout.<key>; with `n` in the values, in the language's plural form
 *  (`<key>_one` beside `<key>`). */
export const d = (key, vars) => (vars && 'n' in vars ? tn('dataout.' + key, String(vars.n).replace(/\s/g, ''), vars) : t('dataout.' + key, vars));

/** A freshness state as a Status tone (components/Mark.js kind="status"). */
export const FRESH_TONE = { fresh: 'fine', late: 'attention', stale: 'danger', unscheduled: 'off' };
/** The state of a product: its package's freshness, or "not published yet" before the first run. */
export const stateOf = (p) => (p?.freshness?.state) || (p?.package ? 'unscheduled' : 'unpublished');
export const freshWord = (state) => d('fresh.' + state);
export const freshTone = (state) => FRESH_TONE[state] || 'off';
/** Late or out of date: the products whose readers no longer get what was promised. */
export const needsLook = (p) => ['late', 'stale'].includes(stateOf(p));

/** Who may use it, in words: the audience the package carries (or the definition's before a run). */
export function audienceWord(visibility, orgNames = {}) {
  const v = String(visibility || 'private');
  if (v.startsWith('organism:')) {
    const id = v.slice('organism:'.length);
    return d('audience.organismOf', { name: orgNames[id] || id });
  }
  return d('audience.' + (['private', 'members', 'public'].includes(v) ? v : 'private'));
}

const pad = (n) => String(n).padStart(2, '0');
/** "6.00" (fi) or "06:00" (en-GB) in the reader's clock for the hour and minute a cron names. */
const clockOf = (h, m) => fmtTime(new Date(2026, 0, 5, Number(h), Number(m)), { hour: 'numeric', minute: '2-digit' });

/**
 * The schedule a cron names, as the wizard makes it: daily "M H * * *", weekly "M H * * D" (D 0-6,
 * Sunday 0), monthly "M H D * *". Anything else is said as the cron itself.
 */
export function scheduleOf(cron) {
  const m = /^(\d{1,2}) (\d{1,2}) (\*|\d{1,2}) \* (\*|\d)$/.exec(String(cron || '').trim());
  if (!m) return null;
  const [, min, hour, dom, dow] = m;
  if (dom === '*' && dow === '*') return { freq: 'daily', time: `${pad(hour)}:${pad(min)}` };
  if (dom === '*') return { freq: 'weekly', day: Number(dow) % 7, time: `${pad(hour)}:${pad(min)}` };
  if (dow === '*') return { freq: 'monthly', day: Number(dom), time: `${pad(hour)}:${pad(min)}` };
  return null;
}

/** A schedule in words: "on Mondays at 06:00", "every day at 06:00", "on day 1 of each month". */
export function scheduleWords(schedule) {
  if (schedule?.on === 'change') return d('schedule.onChange');
  if (!schedule?.cron) return d('schedule.none');
  const s = scheduleOf(schedule.cron);
  if (!s) return d('schedule.cron', { cron: schedule.cron });
  const [h, m] = s.time.split(':');
  const at = clockOf(h, m);
  if (s.freq === 'daily') return d('schedule.daily', { at });
  if (s.freq === 'weekly') return d('schedule.weekly.' + s.day, { at });
  return d('schedule.monthly', { day: s.day, at });
}

/** The wizard's choice as a cron: null for "once" and for "when the source changes". */
export function cronFor({ freq, day, time }) {
  if (!freq || freq === 'once' || freq === 'change') return null;
  const [h, m] = String(time || '06:00').split(/[:.]/).map((x) => Math.min(59, Math.max(0, parseInt(x, 10) || 0)));
  const hour = Math.min(23, h);
  if (freq === 'daily') return `${m} ${hour} * * *`;
  if (freq === 'weekly') return `${m} ${hour} * * ${Number(day ?? 1) % 7}`;
  return `${m} ${hour} ${Math.min(28, Math.max(1, Number(day) || 1))} * *`;
}

/** How often a collected history gets a state: once a week or a month on such a schedule, else once a day. */
export const paceOf = (schedule) => ({ weekly: 'week', monthly: 'month' }[scheduleOf(schedule?.cron)?.freq] || 'day');

/** The next run in the reader's format: "ma 3.11. 6.00". */
export const nextRunWords = (iso) => (iso ? fmtDate(iso, { weekday: 'short', day: 'numeric', month: 'numeric' }) + ' ' + fmtTime(iso, { hour: 'numeric', minute: '2-digit' }) : '');

/**
 * The number of a row of the history (newest first): the oldest kept is 1. `which` is the row itself,
 * or a content hash, which names its newest row: a package that came back to earlier bytes lists them
 * twice, and the newest row is the one it stands on.
 */
export function versionNumber(versions, which) {
  const list = versions || [];
  const i = typeof which === 'object' && which ? list.indexOf(which) : list.findIndex((v) => v.contentHash === which);
  return i < 0 ? list.length : list.length - i;
}

/**
 * A refusal in the page's language: the words of `dataout.err.<CODE>` when this page has them (with
 * the refusal's details, e.g. the source), else the node's own sentence, else `fallbackKey`. The node
 * answers in English for an AI; a person reads the same refusal in their language.
 */
export function errText(err, fallbackKey) {
  const code = err?.code || err?.response?.error?.code;
  const key = code ? `dataout.err.${code}` : '';
  const given = err?.response?.error?.details || {};
  const details = Array.isArray(given.changes) ? { ...given, changes: changesWords(given.changes) } : given;
  const words = key ? t(key, { source: details.source || '', ...details, ...(details.allowed ? { allowed: audienceWord(details.allowed) } : {}) }) : '';
  if (words && words !== key) return words;
  return err?.message || d(fallbackKey);
}

const CHANGE_KINDS = ['source_column_missing', 'column_removed', 'table_removed', 'type_changed'];
/** What a new version changes for its readers (`shape_changes`, or a SHAPE_CHANGED refusal's `changes`), in words. */
export const changesWords = (changes) => (changes || []).map((c) => (CHANGE_KINDS.includes(c.kind)
  ? d('product.change.' + c.kind, { source: c.source || '', column: c.column || '', table: c.table || '', from: c.from || '', to: c.to || '' })
  : c.kind)).join(', ');

/** The details of a refusal because the shape would change, or null for any other error. */
export function shapeRefusalOf(err) {
  const e = err?.response?.error;
  return (err?.code || e?.code) === 'SHAPE_CHANGED' ? { changes: e?.details?.changes || [], consumers: e?.details?.consumers || [] } : null;
}

/** An own app or data product that reads a product, as its owner knows it: an app's ref is `<owner>/<app>`. */
export const readerName = (c) => c.title || c.ref.slice(c.ref.indexOf('/') + 1);

/** The question before a changed shape is published: what changes, and which own apps and products read it. */
export function shapeQuestion({ changes, consumers }) {
  const who = (consumers || []).map(readerName).join(', ');
  return d('product.shapeConfirm', { changes: changesWords(changes), readers: who ? d('product.shapeReaders', { who }) : d('product.shapeNoReaders') });
}

/**
 * The sentence a share's answer is told with, in the page's language: who reads what until when, made
 * from the answer's facts (POST /v1/parties/share keeps an English `say` for an AI).
 */
export function shareSentence(out, fallbackWho) {
  const until = out?.share?.expires ? d('share.untilDate', { date: fmtDate(out.share.expires) }) : d('share.untilYouEnd');
  const title = out?.package_title || out?.share?.package || '';
  if (out?.recipient_kind === 'visitor') {
    return d('share.sayVisitor', { who: out.display_name || out.recipient, title, until, account: out.recipient });
  }
  return d('share.say', { who: out?.party?.display_name || fallbackWho || '', title, until });
}

/** What to do with the key, in the page's language. */
export function keyNote(out, fallbackWho) {
  const who = out?.party?.display_name || fallbackWho || '';
  return out?.key_shown ? d('share.keyShown', { who }) : d('share.keyKept', { who });
}

export const productTitle = (p) => p?.title || p?.definition?.title || p?.name || '';
export const shortHash = (h) => String(h || '').replace(/^sha256:/, '').slice(0, 12);
export const bytesWord = (b) => (b >= 1024 * 1024 ? `${num(Math.round(b / 104857.6) / 10)} MB` : b >= 1024 ? `${num(Math.round(b / 102.4) / 10)} kB` : `${num(b || 0)} B`);
