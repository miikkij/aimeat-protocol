/**
 * @file _core/rule-set.js
 * @description Conditions a person builds and an app keeps: which operators a type of field has, whether a
 *   record meets the conditions, and what is wrong with a set of them. No page and no request, so server
 *   code reads the same stored value with the same answer.
 *
 *   { join: 'and'|'or', rules: [{ field: 'due', op: 'before', value: 'today+7' }] }
 *
 *   IT IS NOT `when` OF THE DATA MODEL (_core/condition.js). That one is written by the app's author, one
 *   condition per field, all of which must hold. This one is a list in the order the person built it, may
 *   name a field twice and may be joined with "or".
 *
 *   AN EMPTY VALUE MEETS ONLY `empty` AND `not`. So "less than 5" never finds a record without a number.
 *
 *   A RULE THAT CANNOT BE READ MATCHES NOTHING, so a mistake never shows more than was asked for. A caller
 *   that wants such a rule left out, as a kept filter does, gives cleaned(set, fields).
 *
 *   A DAY is `YYYY-MM-DD`, or a word counted from today: 'today', 'today+7', 'today-1'. A moment (an ISO text)
 *   is read as its day on the device that runs this.
 * @structure operatorsFor(type) · needsValue(op) · UNKNOWN_FIELD · matches(set, valueOf, now) · problemOf(set, fields) · cleaned(set, fields)
 * @usage
 *   const keep = cleaned(filter.rules, loan.fields);
 *   const rows = loan.items({ where: (rec) => matches(keep, (field) => rec[field]) });
 * @version-history
 *   v0.83.0 — 2026-12-25 — Initial.
 */
import { dayWord, isFilled } from './condition.js';

/** @typedef {{ field: string, op: string, value?: any }} Rule */
/** @typedef {{ join: 'and'|'or', rules: Rule[] }} RuleSet */
/** @typedef {'unknownField'|'unknownOp'|'value'|'number'|'date'|'days'} RuleProblem */

const TEXT = ['contains', 'is', 'not', 'empty', 'filled'];
const NUMBER = ['is', 'more', 'less', 'min', 'max', 'empty', 'filled'];
const DAY = ['before', 'after', 'on', 'next', 'last', 'empty', 'filled'];
const CHOICE = ['is', 'not', 'empty', 'filled'];

/** @type {Map<string, string[]>} */
const OPERATORS = new Map([
  ['text', TEXT], ['longtext', TEXT], ['markdown', TEXT], ['email', TEXT], ['url', TEXT], ['phone', TEXT],
  ['number', NUMBER], ['money', NUMBER], ['date', DAY], ['datetime', DAY],
  ['choice', CHOICE], ['ref', CHOICE], ['person', CHOICE],
  ['list', ['contains', 'empty', 'filled']], ['yesno', ['is']],
]);
const KNOWN = new Set(Array.from(OPERATORS.values()).flat());

/** The most days a rule may count, which is what a day word has room for. */
const MOST_DAYS = 99999;
const DAY_MS = 86400000;

/** The operators of a type of field, in the order offered; none for a type that cannot be asked about, such as a picture. @param {string} type @returns {string[]} */
export function operatorsFor(type) { return (OPERATORS.get(type) || []).slice(); }

/** Whether an operator compares with a value of the rule's own. @param {string} op */
export function needsValue(op) { return op !== 'empty' && op !== 'filled'; }

/**
 * What `valueOf` answers for a field the records do not have. `undefined` is an ordinary empty value: a
 * stored record leaves out what is not filled in.
 */
export const UNKNOWN_FIELD = Symbol('unknown field');

/** "No" is an answer, so unlike in a form's condition an off switch is not an empty value. @param {any} v */
const blank = (v) => v !== false && !isFilled(v);
const fold = (/** @type {any} */ v) => String(v).trim().toLowerCase();
const plain = (/** @type {any} */ v) => typeof v === 'string' || typeof v === 'number';
const isNumber = (/** @type {any} */ v) => plain(v) && !blank(v) && Number.isFinite(Number(v));
const isDays = (/** @type {any} */ v) => isNumber(v) && Number.isInteger(Number(v)) && Number(v) >= 0 && Number(v) <= MOST_DAYS;

const two = (/** @type {number} */ n) => String(n).padStart(2, '0');

/** The day of a day or a moment, '' when it is neither. @param {any} v */
function dayOf(v) {
  const text = v instanceof Date ? v.toISOString() : String(v);
  if (/^\d{4}-\d{2}-\d{2}$/.test(text)) return Number.isNaN(new Date(text).getTime()) ? '' : text;
  // A bare number is a date to the browser ("5" is a day in 2001), and never a day a person gave.
  if (!/^\d{4}-\d{2}-\d{2}T/.test(text)) return '';
  const d = new Date(text);
  return Number.isNaN(d.getTime()) ? '' : d.getFullYear() + '-' + two(d.getMonth() + 1) + '-' + two(d.getDate());
}

/** The day `n` days from today. With `now`, today is the day of that moment. @param {number} n @param {Date|number} [now] */
function dayFrom(n, now) {
  let by = n;
  if (now !== undefined) {
    const at = new Date(now);
    const real = new Date();
    // Counted in calendar days: the days a clock is turned are not 24 hours long.
    by += Math.round((Date.UTC(at.getFullYear(), at.getMonth(), at.getDate()) - Date.UTC(real.getFullYear(), real.getMonth(), real.getDate())) / DAY_MS);
  }
  return String(dayWord('today' + (by < 0 ? '-' : '+') + Math.abs(by)));
}

/** A rule's day, whether a date or a word; '' when it is neither. @param {any} value @param {Date|number} [now] */
function ruleDay(value, now) {
  const word = /^today([+-]\d{1,5})?$/.exec(String(value));
  return word ? dayFrom(Number(word[1] || 0), now) : dayOf(value);
}

/** Whether one held value is the one asked for. Two numbers are compared as numbers and anything else as text. @param {any} held @param {any} wanted */
function same(held, wanted) {
  if (typeof held === 'number' || typeof wanted === 'number') return isNumber(held) && isNumber(wanted) && Number(held) === Number(wanted);
  return typeof held !== 'object' && fold(held) === fold(wanted);
}

/** Whether a value is one of those asked for. The members of a list are ids, so there capitals count. @param {any} v @param {any} value */
function isOne(v, value) {
  const held = Array.isArray(v) ? v : [v];
  if (Array.isArray(value)) return held.some(function (h) { return value.some(function (w) { return String(w) === String(h); }); });
  return held.some(function (h) { return same(h, value); });
}

const reported = new Set();
/** Said once each: the same rule is asked of every record. @param {string} what @param {any} name */
function report(what, name) {
  const key = what + ' ' + String(name);
  if (reported.has(key)) return;
  reported.add(key);
  console.warn('[aimeat] a condition names the ' + what + ' "' + String(name) + '", which is not known, so it matches nothing.');
}

/** @param {any} rule @param {(field: string) => any} valueOf @param {Date|number} [now] @returns {boolean} */
function meets(rule, valueOf, now) {
  if (!rule || typeof rule !== 'object') return false;
  const op = rule.op;
  if (!KNOWN.has(op)) { report('operator', op); return false; }
  const v = valueOf(rule.field);
  if (v === UNKNOWN_FIELD) { report('field', rule.field); return false; }
  if (op === 'empty') return blank(v);
  if (op === 'filled') return !blank(v);
  const value = rule.value;
  if (blank(value)) return false;
  if (op === 'not') return blank(v) || !isOne(v, value);
  if (blank(v)) return false;
  switch (op) {
    case 'is': return isOne(v, value);
    case 'contains': return (Array.isArray(v) ? v : [v]).some(function (h) { return typeof h !== 'object' && fold(h).indexOf(fold(value)) >= 0; });
    case 'more': return isNumber(v) && isNumber(value) && Number(v) > Number(value);
    case 'less': return isNumber(v) && isNumber(value) && Number(v) < Number(value);
    case 'min': return isNumber(v) && isNumber(value) && Number(v) >= Number(value);
    case 'max': return isNumber(v) && isNumber(value) && Number(v) <= Number(value);
    default: break;
  }
  const day = dayOf(v);
  if (!day) return false;
  if (op === 'next') return isDays(value) && day >= dayFrom(0, now) && day <= dayFrom(Number(value), now);
  if (op === 'last') return isDays(value) && day <= dayFrom(0, now) && day >= dayFrom(-Number(value), now);
  const to = ruleDay(value, now);
  if (!to) return false;
  return op === 'before' ? day < to : op === 'after' ? day > to : day === to;
}

/** @param {any} set @returns {any[]} */
const rulesOf = (set) => (set && Array.isArray(set.rules) ? set.rules : []);

/**
 * Whether a record meets the conditions; with none it does.
 * @param {RuleSet|null|undefined} set
 * @param {(field: string) => any} valueOf  the record's value in a field: an id for a choice, a ref or a
 *   person. Answer UNKNOWN_FIELD for a field the records do not have
 * @param {Date|number} [now]  the moment "today" is read from; left out, this one
 * @returns {boolean}
 */
export function matches(set, valueOf, now) {
  const rules = rulesOf(set);
  if (!rules.length) return true;
  const one = function (/** @type {any} */ rule) { return meets(rule, valueOf, now); };
  return /** @type {RuleSet} */ (set).join === 'or' ? rules.some(one) : rules.every(one);
}

/** @param {any} rule @param {Map<string, any>} fields @returns {RuleProblem|null} */
function wrongWith(rule, fields) {
  const field = rule && typeof rule === 'object' ? fields.get(rule.field) : null;
  if (!field) return 'unknownField';
  if (operatorsFor(field.type).indexOf(rule.op) < 0) return 'unknownOp';
  if (!needsValue(rule.op)) return null;
  const v = rule.value;
  if (blank(v)) return 'value';
  if (field.type === 'yesno') return typeof v === 'boolean' ? null : 'value';
  if (rule.op === 'next' || rule.op === 'last') return isDays(v) ? null : 'days';
  if (field.type === 'date' || field.type === 'datetime') return ruleDay(v) ? null : 'date';
  if (field.type === 'number' || field.type === 'money') return isNumber(v) ? null : 'number';
  if (Array.isArray(v)) return CHOICE === OPERATORS.get(field.type) && v.every(plain) ? null : 'value';
  return plain(v) ? null : 'value';
}

/** @param {any} fields  by name, or a list of `{ name, type }` @returns {Map<string, any>} */
function byName(fields) {
  if (fields instanceof Map) return fields;
  if (Array.isArray(fields)) return new Map(fields.map(function (f) { return [f.name, f]; }));
  return new Map(Object.entries(fields || {}));
}

/**
 * The first rule that is not finished or names something that is not there.
 * @param {RuleSet|null|undefined} set
 * @param {Record<string, { type: string }>|{ name: string, type: string }[]|Map<string, { type: string }>} fields
 * @returns {{ index: number, message: RuleProblem }|null}  `message` is a key; the words are the caller's
 */
export function problemOf(set, fields) {
  const known = byName(fields);
  const rules = rulesOf(set);
  for (let i = 0; i < rules.length; i++) {
    const message = wrongWith(rules[i], known);
    if (message) return { index: i, message: message };
  }
  return null;
}

/**
 * The same conditions without those that problemOf() would name, and without anything that is not theirs.
 * @param {RuleSet|null|undefined} set @param {Parameters<typeof problemOf>[1]} fields @returns {RuleSet}
 */
export function cleaned(set, fields) {
  const known = byName(fields);
  return {
    join: set && set.join === 'or' ? 'or' : 'and',
    rules: rulesOf(set).filter(function (rule) { return !wrongWith(rule, known); }).map(function (rule) {
      return needsValue(rule.op) ? { field: rule.field, op: rule.op, value: rule.value } : { field: rule.field, op: rule.op };
    }),
  };
}
