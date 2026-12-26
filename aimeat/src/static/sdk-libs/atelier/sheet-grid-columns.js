/**
 * @file atelier/sheet-grid-columns.js
 * @description The columns of the editable grid (sheet-grid.js) from the app's data model: a kind, or the
 *   list of things inside one record. The model says the label, the type, the limits, the choices and the
 *   languages; the app names only which fields it wants and what the model does not know, such as a width or a sum.
 *
 *   A field that a cell cannot hold is shown as text and not changed: a moment, a person, several choices, an
 *   object. A picture and a list of lines are left out.
 * @structure columnsFrom(source, raw, asked) · kindsPointedAt(source, asked)
 * @usage import { columnsFrom } from './sheet-grid-columns.js'; columnsFrom(model.item, model.item.raw.fields, ['name', { name: 'amount', sum: true }]);
 * @version-history
 *   v0.84.0 — 2026-12-26 — Initial.
 */
import { holds } from '../_core/condition.js';
import { words } from './sheet-grid-values.js';

/** How a cell holds each type of the data model. @type {Record<string, string>} */
const TYPE = {
  text: 'text', email: 'text', url: 'text', phone: 'text', longtext: 'longtext', markdown: 'longtext', number: 'number', monthday: 'number',
  money: 'money', choice: 'choice', ref: 'choice', date: 'date', month: 'month', time: 'time', yesno: 'yesno',
};
/** Types that have no place in a cell. */
const LEFT_OUT = ['picture', 'lines'];
const LIMITS = ['required', 'min', 'max', 'unit', 'hint', 'languages'];

/** The choices of a field with their labels in every language, so a label pasted in another one is found. @param {any} field @param {any} raw */
function choicesOf(field, raw) {
  const said = raw && raw.options;
  return (field.options || []).map(function (/** @type {any} */ o) {
    const own = Array.isArray(said) ? said.find(function (x) { return x && x.value === o.value; }) : said && typeof said === 'object' ? said[o.value] : null;
    const label = own && own.label !== undefined ? own.label : own;
    return { value: o.value, label: o.label, also: label && typeof label === 'object' ? Object.values(label) : [] };
  });
}

/** @param {any} source  a collection, or what `collection.inner(field)` answers @param {string} name @param {any} raw  the field as the model's block has it */
function columnOf(source, name, raw) {
  const f = source.fields[name];
  const type = f.many || f.of ? '' : TYPE[f.type];
  /** @type {any} */
  const out = { name: name, label: f.label || name, type: type || 'text' };
  if (!type) {
    out.readonly = true;
    out.format = function (/** @type {any} */ v, /** @type {any} */ row) { return source.text(row, name); };
    return out;
  }
  LIMITS.forEach(function (k) { if (f[k] != null) out[k] = f[k]; });
  if (f.readonly) out.readonly = true;
  if (f.when) out.applies = function (/** @type {any} */ row) { return holds(f.when, row); };
  if (f.type === 'monthday') Object.assign(out, { whole: true, min: 1, max: 31 });
  if (type === 'money') out.currency = f.currency || 'EUR';
  if (f.type === 'choice') out.options = choicesOf(f, raw);
  if (f.type === 'ref') {
    out.options = function () {
      const to = source.model[f.to];
      return to.items({ sort: to.title }).map(function (/** @type {any} */ r) { return { value: String(r.id), label: to.text(r, to.title) || String(r.id) }; });
    };
  }
  return out;
}

/**
 * The columns, in the page's language as it is now.
 * @param {any} source  a collection (`model.item`), or `model.plan.inner('items')`
 * @param {Record<string, any>} raw  the same fields as the model's block has them, for the labels in every language
 * @param {(string|Record<string, any>)[]} [asked]  the fields by name, or `{ name, … }` with what the grid adds, such as
 *   `{ name: 'amount', sum: true, width: 110 }`; one with `value` is a calculated column of the app's own. Left out: every field that fits
 * @returns {any[]}
 */
export function columnsFrom(source, raw, asked) {
  const fields = source.fields;
  const list = asked || Object.keys(fields).filter(function (n) { return LEFT_OUT.indexOf(fields[n].type) < 0; });
  return list.map(function (a) {
    const own = typeof a === 'string' ? { name: a } : a;
    if (fields[own.name]) return Object.assign(columnOf(source, own.name, raw && raw[own.name]), own, own.label ? { label: words(own.label) } : null);
    if (own.value) return own;
    console.warn('aimeat-atelier: sheetGrid asks for "' + own.name + '", which ' + source.name + ' does not have. It has: ' + Object.keys(fields).join(', '));
    return null;
  }).filter(Boolean);
}

/** The other kinds whose records the columns offer as choices. @param {any} source @param {any[]} [asked] @returns {any[]} */
export function kindsPointedAt(source, asked) {
  const names = asked ? asked.map(function (a) { return typeof a === 'string' ? a : a.name; }) : Object.keys(source.fields);
  return Array.from(new Set(names.map(function (n) { return source.fields[n]; })
    .filter(function (f) { return f && f.type === 'ref' && source.model[f.to]; }).map(function (f) { return source.model[f.to]; })));
}
