/**
 * @file data/model-kept.js
 * @description What a record said before a step wrote over it. A decision that is made again would otherwise
 *   replace the first one, and nobody could see that it was ever different.
 *
 *   A `lines` field with `keeps` names the fields it follows, and its inner fields are the ones it copies:
 *     "earlier": { "type": "lines", "readonly": true, "keeps": ["answer", "decider"],
 *       "fields": { "answer": …, "decider": …, "decided": … } }
 *   When a step changes or empties a field that `keeps` names, the values that stood there become one more line, in
 *   the same write. A plain save adds no line. The Undo of a step is a plain save that puts the values back: the line
 *   the step added then says the same as the record, and it is taken away.
 *
 *   A kind without `keeps` is saved as before.
 * @structure keptOf(col, was, rec, by)
 * @usage const more = keptOf(col, was, rec, { step: 'decide' });   // { earlier: [ … ] } or {}
 * @version-history
 *   v1.0.0 — 2026-12-28 — Initial (wish-atelier-2-ryhm-ty-sovelluksen-kokeessa-l-ytyneet-puutteet-ki).
 */

const none = (/** @type {any} */ v) => v === undefined || v === null || v === '';
const same = (/** @type {any} */ a, /** @type {any} */ b) => a === b || (none(a) && none(b))
  || (typeof a === 'object' && typeof b === 'object' && JSON.stringify(a) === JSON.stringify(b));

/** The values of the named fields that hold something. @param {any} from @param {string[]} names */
const picked = (from, names) => Object.fromEntries(names.filter(function (n) { return !none(from[n]); }).map(function (n) { return [n, from[n]]; }));

/**
 * The lists of earlier values that go with a change of a record.
 * @param {any} col @param {any} was  the record before, as the model reads it, or null
 * @param {any} rec  the fields the save names, each with its whole new value (a text in several languages with all of them)
 * @param {any} [by]  what the save says of itself; `step` when it takes one @returns {Record<string, any>}
 */
export function keptOf(col, was, rec, by) {
  /** @type {Record<string, any>} */
  const out = {};
  if (!was) return out;
  // Each field is compared once for all the lists: the model is the app's own text, and the node runs this too.
  const changed = new Set(Object.keys(rec).filter(function (n) { return n in col.raw.fields && !same(rec[n], was[n]); }));
  Object.keys(col.raw.fields).forEach(function (name) {
    const f = col.raw.fields[name];
    if (f.type !== 'lines' || !f.keeps || name in rec) return;
    const watched = Array.from(new Set(/** @type {string[]} */ ([]).concat(f.keeps)));
    if (!watched.some(function (n) { return changed.has(n); })) return;
    const copied = Object.keys(f.fields || {});
    const lines = Array.isArray(was[name]) ? was[name] : [];
    if (by && by.step) {
      if (watched.some(function (n) { return !none(was[n]); })) out[name] = lines.concat([picked(was, copied)]);
      return;
    }
    const last = lines[lines.length - 1];
    const next = Object.assign({}, was, rec);
    if (last && copied.every(function (n) { return same(last[n], next[n]); })) out[name] = lines.slice(0, -1);
  });
  return out;
}
