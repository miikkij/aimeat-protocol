/**
 * @file _core/condition.js
 * @description When a field of a form or of the data model applies: only while other fields hold
 *   certain values. The form (atelier/form.js) and the data model (data/model-fields.js) read the same
 *   condition, so a field a form leaves out is not asked for when the record is saved.
 *
 *   { state: 'back' }            the value is this one
 *   { state: ['out', 'late'] }   one of these
 *   { insured: true }            on, or filled in; false is off, or empty
 *   { a: …, b: … }               all of them
 *   (values) => boolean          the app's own answer; a data model takes the object form only
 * @structure isFilled(v) · holds(when, values) · hiddenAmong(fields, valuesWithout)
 * @usage if (!holds(field.when, values)) skip(field);
 * @version-history
 *   v1.0.0 — 2026-12-25 — Initial (wish-atelier-taso-2-puuttuvat-lomakkeen-ja-valikon-asiat).
 */

/** Whether a value says something: 0 does; an off switch, an empty text and an empty list do not. @param {any} v */
export function isFilled(v) {
  return !(v === undefined || v === null || v === '' || v === false || (Array.isArray(v) && !v.length));
}

/** @param {any} when @param {Record<string, any>} values @returns {boolean} */
export function holds(when, values) {
  if (!when) return true;
  if (typeof when === 'function') return !!when(values);
  return Object.keys(when).every(function (name) {
    const wanted = when[name];
    const v = values[name];
    if (typeof wanted === 'boolean') return isFilled(v) === wanted;
    if (!isFilled(v)) return false;
    // A control holds a number or a choice as text, so the two are compared as text.
    const held = (Array.isArray(v) ? v : [v]).map(String);
    return [].concat(wanted).some(function (w) { return held.indexOf(String(w)) >= 0; });
  });
}

/**
 * The names of the fields whose condition does not hold. A field that is left out has no value, so one
 * that depends on it is left out too.
 * @param {Array<{ name: string, when?: any }>} fields
 * @param {(hidden: Set<string>) => Record<string, any>} valuesWithout  the values of the fields that are not left out
 * @returns {Set<string>}
 */
export function hiddenAmong(fields, valuesWithout) {
  /** @type {Set<string>} */
  const hidden = new Set();
  const asked = fields.filter(function (f) { return f && f.when; });
  for (let more = asked.length > 0; more;) {
    more = false;
    const values = valuesWithout(hidden);
    asked.forEach(function (f) {
      if (hidden.has(f.name) || holds(f.when, values)) return;
      hidden.add(f.name);
      more = true;
    });
  }
  return hidden;
}
