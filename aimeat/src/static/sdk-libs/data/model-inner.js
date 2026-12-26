/**
 * @file data/model-inner.js
 * @description The fields inside a field, as a collection of their own: what a line of a list or the values
 *   of an object are called, how each reads, and what is wrong with them. A form or a component of the app
 *   takes it as it takes a kind, and nothing is stored from here: the record the line is in is saved.
 * @structure innerOf(col, path) → { name, label, title, fields, text, fresh, dated, check, … }
 * @usage
 *   const events = model.plan.inner('events');
 *   events.text(plan.events[0], 'date');   // "24.12.2026"
 * @version-history
 *   v1.0.0 — 2026-12-26 — Initial.
 */
import { datedValues, fieldAt, fieldsOf, given, plainText, problemOf, valueAt, withDefaults } from './model-fields.js';

/** @param {any} col @param {string} path  a `lines` or an `object` field, such as "events" or "forecast.realistic" */
export function innerOf(col, path) {
  const at = function () {
    const f = fieldAt(col.fields, path);
    if (!f || !f.fields) throw new Error('inner("' + path + '"): ' + col.name + ' has no field of that name that holds fields of its own.');
    return f;
  };
  at();
  return {
    name: col.name + '.' + path,
    /** The kinds a field of the app's own may point at. */
    model: col.model,
    get label() { return at().label; },
    get title() { const f = at(); return f.title || Object.keys(/** @type {any} */ (f.fields))[0]; },
    get fields() { return /** @type {Record<string, import('./model-fields.js').ModelField>} */ (at().fields); },
    /** One field of a line as a person reads it. @param {any} line @param {string} name */
    text(line, name) {
      const f = fieldAt(this.fields, name);
      return f && line ? plainText(f, valueAt(line, name)) : '';
    },
    /** @param {any} values */
    dated(values) { return datedValues(this.fields, values); },
    /** A new line as it starts. @param {any} [values] */
    fresh(values) { return withDefaults(this.fields, values || {}); },
    /** The line after a change: one language of a text, one value of an object. @param {any} line @param {any} values */
    changed(line, values) {
      const out = Object.assign({}, line, given(this.fields, line, this.dated(values)));
      Object.keys(out).forEach(function (k) { if (out[k] == null) delete out[k]; });
      return out;
    },
    /** What is wrong with a line: `{ field, label, message }`, or null. @param {any} line */
    check(line) { return problemOf(this.fields, line); },
    /** @param {string} name @param {any} raw */
    ownField(name, raw) { return fieldsOf({ [name]: raw })[name]; },
    /** A line is found in its record, so nothing is read or listed here. */
    get() { return null; },
    items() { return []; },
    on() { return function () {}; },
  };
}
