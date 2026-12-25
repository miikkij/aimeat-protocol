/**
 * @file atelier/merge-text.js
 * @description Fills the merge fields of a text, such as `{{first_name}}`, with the values of one record.
 *   Pure: no DOM and no model, so a test, a preview and a send step get the same answer.
 *
 *   ONE PASS ONLY. The text is read once from start to end, so a value that itself holds `{{…}}` is put in
 *   as plain text and never becomes a merge field.
 *
 *   A FIELD WITHOUT A VALUE STAYS AS IT IS WRITTEN and is named in `missing`. An empty value counts as no
 *   value: "Hello ," in a sent message is the mistake the check is there to find.
 * @structure mergeText(text, values) → { text, missing } · mergeNames(text) → string[] · missingOf(names, values) → string[]
 * @usage mergeText('Hello {{ first_name }}', { first_name: 'Alice' }).text === 'Hello Alice';
 * @version-history
 *   v0.83.0 — 2026-12-25 — Initial.
 */

/** A name stands on one line and holds no brace, so an unclosed `{{` never reaches over the rest of the text. */
const FIELD = /\{\{([^{}\n]*)\}\}/g;

/** The value of a name as text, or null when there is none. Own names only: `constructor` is not a value. @param {any} values @param {string} name @returns {string|null} */
function valueOf(values, name) {
  if (!values || !Object.prototype.hasOwnProperty.call(values, name)) return null;
  const v = values[name];
  if (v == null || (typeof v === 'number' && Number.isNaN(v))) return null;
  const text = String(v);
  return text.trim() ? text : null;
}

/** The names of the merge fields in a text, each once, in the order they are used. @param {any} text @returns {string[]} */
export function mergeNames(text) {
  /** @type {Set<string>} */
  const names = new Set();
  for (const found of String(text == null ? '' : text).matchAll(FIELD)) {
    const name = found[1].trim();
    if (name) names.add(name);
  }
  return Array.from(names);
}

/** Which of the names have no value. @param {string[]} names @param {any} values @returns {string[]} */
export function missingOf(names, values) {
  return names.filter(function (n) { return valueOf(values, n) === null; });
}

/**
 * The text with its merge fields filled.
 * @param {any} text @param {Record<string, any>} values
 * @param {boolean} [blank]  a field without a value leaves its place empty, for an app whose message goes out that way
 * @returns {{ text: string, missing: string[] }}
 */
export function mergeText(text, values, blank) {
  /** @type {Set<string>} */
  const missing = new Set();
  const out = String(text == null ? '' : text).replace(FIELD, function (whole, inside) {
    const name = inside.trim();
    if (!name) return whole;
    const v = valueOf(values, name);
    if (v === null) { missing.add(name); return blank ? '' : whole; }
    return v;
  });
  return { text: out, missing: Array.from(missing) };
}
