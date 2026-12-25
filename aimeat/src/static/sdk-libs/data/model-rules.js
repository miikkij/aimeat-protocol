/**
 * @file data/model-rules.js
 * @description What a rule of the app gets when one record is saved, and the time spans it compares.
 *   A rule answers what no single field can: whether this record fits beside the others, such as one
 *   thing promised to two people for the same days.
 *
 *   A SPAN WITH NO END IS OPEN, and so is one with no beginning. Two days that meet are both taken,
 *   because a day is a whole day; two moments that meet are not, so 10 to 11 and 11 to 12 fit.
 *
 *   A RULE THE SERVER HOLDS refuses with a code; inOwnWords() gives it the app's sentence and field, so it
 *   stands where a rule of the page would.
 * @structure firstOverlap(rec, others, opts) · ruleContext(rec, before, others) · inOwnWords(error, refusals) · nameOnly(value)
 * @usage
 *   model.loan.rule((l, by) => {
 *     const taken = by.overlap({ same: 'item', from: 'start', to: 'due', where: (x) => x.state !== 'back' });
 *     return taken && { field: 'start', message: 'Already promised for these days.' };
 *   });
 * @version-history
 *   v1.1.0 — 2026-12-25 — A refusal may name the fields it lacks (`ask`), and the kit asks them.
 *   v1.0.0 — 2026-12-24 — Initial (wish-atelier-taso-2-tietomalli-ensin-komponentit-siihen-kytkettyn).
 */
import { words } from './model-fields.js';

/**
 * Which other record would hold the same thing at the same time.
 * @typedef {object} OverlapOptions
 * @property {string|string[]} [same]  the field or fields that must be equal, such as the thing or the room
 * @property {string|((rec: any) => any)} from  the first day or moment
 * @property {string|((rec: any) => any)} to  the last one; no value means that it has no end
 * @property {(rec: any) => boolean} [where]  which records hold their time at all; a returned loan does not
 */

const none = (/** @type {any} */ v) => v === undefined || v === null || v === '';
/** @param {any} rec @param {string|((rec: any) => any)} at */
const read = (rec, at) => (typeof at === 'function' ? at(rec) : rec[at]);

/** Whether a span that ends at `end` is over before one that begins at `start`. @param {any} end @param {any} start */
function over(end, start) {
  if (none(end) || none(start)) return false;
  const a = String(end);
  const b = String(start);
  // A day against a moment is compared as days.
  if (a.length === 10 || b.length === 10) return a.slice(0, 10) < b.slice(0, 10);
  return a <= b;
}

/** The first of `others` whose time overlaps the record's, or null. @param {any} rec @param {any[]} others @param {OverlapOptions} opts */
export function firstOverlap(rec, others, opts) {
  const same = /** @type {string[]} */ ([]).concat(opts.same || []);
  if (opts.where && !opts.where(rec)) return null;
  const from = read(rec, opts.from);
  const to = read(rec, opts.to);
  return others.find(function (o) {
    if (opts.where && !opts.where(o)) return false;
    if (!same.every(function (f) { return !none(rec[f]) && rec[f] === o[f]; })) return false;
    return !over(to, read(o, opts.from)) && !over(read(o, opts.to), from);
  }) || null;
}

/** What a rule is called with beside the record. @param {any} rec @param {any} before @param {any[]} others */
export function ruleContext(rec, before, others) {
  return {
    /** The record as it is stored now, or null for a new one. */
    before: before,
    /** Every other record of the kind, as stored now. */
    others: others,
    /** The first other record that holds the same thing at the same time, or null. @param {OverlapOptions} opts */
    overlap: function (opts) { return firstOverlap(rec, others, opts); },
  };
}

/**
 * The app's own words for a refusal of its server code. The server says a code (`DAYS_TAKEN`), as the
 * error's `code` or inside its message; `refusals` names the field and the sentence for it. With `ask`, the
 * names of the fields the server still needs, the kit asks them and stores the change with the answers.
 * @param {any} e @param {Record<string, any>} [refusals]  code → a sentence, `{ field, message, ask }` or a function of the error that answers either; a sentence may be one per language
 * @returns {any} the refusal in the shape a form and a row show, or `e` itself when the app has no words for it
 */
export function inOwnWords(e, refusals) {
  if (!e || !refusals || e.code === 'INVALID_RECORD') return e;
  const codes = [String(e.code || '')].concat(String(e.message || '').match(/\b[A-Z][A-Z0-9_]{3,}\b/g) || []);
  const code = codes.find(function (c) { return Object.prototype.hasOwnProperty.call(refusals, c); });
  if (!code) return e;
  const said = typeof refusals[code] === 'function' ? refusals[code](e) : refusals[code];
  const own = said && typeof said === 'object' && 'message' in said ? said : { message: said };
  return Object.assign(new Error(words(own.message)), { code: 'INVALID_RECORD', field: own.field, refusal: code }, own.ask ? { ask: /** @type {string[]} */ ([]).concat(own.ask) } : {});
}

/** Two names a person would call the same. @param {any} v @returns {string} */
export function nameOnly(v) { return String(v == null ? '' : v).trim().toLocaleLowerCase(); }
