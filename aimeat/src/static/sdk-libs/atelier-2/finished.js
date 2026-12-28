/**
 * @file atelier-2/finished.js
 * @description The records of a kind in two lists: those still open and those that are finished. Without this a list
 *   that is in use fills with what is done, and what is done is hard to find again.
 *
 *   The model already says which states are finished: an option of the state with the tone "quiet", or with
 *   `off`, that is not the one a new record starts in. A kind without such a state has one list.
 *
 *   The search and the filters of the page work inside the list that is shown, and offer only its values. The record
 *   that is open stays on the page when a step finishes it, so its Undo and its result are still seen.
 * @structure restingOf(col) · twoLists(col) → { view, which, show(which), whole(), holding(rec), counts() }
 * @usage const two = twoLists(model.task); if (two) { two.show('done'); records({ from: two.view }); }
 * @version-history
 *   v2.0.0 — 2026-12-28 — Initial (wish-atelier-2-ryhm-ty-sovelluksen-kokeessa-l-ytyneet-puutteet-ki).
 */
import { stageField } from '../atelier/model-steps.js';

/** Whether a record is finished, as a test; null when the kind has no finished state, or nothing else. @param {any} col @returns {((rec: any) => boolean)|null} */
export function restingOf(col) {
  const stage = stageField(col);
  const def = stage && col.fields[stage];
  if (!def || def.many) return null;
  const all = def.options || [];
  const start = def.default ?? null;
  const over = all.filter(function (/** @type {any} */ o) { return o.value !== start && (o.tone === 'quiet' || o.off); }).map(function (/** @type {any} */ o) { return o.value; });
  if (!over.length || over.length === all.length) return null;
  return function (rec) { return over.includes(rec[stage] ?? start); };
}

/**
 * The two lists of a kind, or null when it has one. `view` is what the page's components take as `from`.
 * @param {any} col
 */
export function twoLists(col) {
  const rests = restingOf(col);
  if (!rests) return null;
  // The choice is a view under the page's own, so "Show all" of the filters does not undo it.
  const under = col.view();
  let which = 'open';
  const narrow = function () {
    under.narrow('finished', function (/** @type {any} */ rec) {
      const open = under.selected;
      return rests(rec) === (which === 'done') || (!!open && String(open.id) === String(rec.id));
    });
  };
  narrow();
  return {
    view: under.view(),
    get which() { return which; },
    /** Show the open ones ('open') or the finished ones ('done'). @param {string} next */
    show(next) { which = next === 'done' ? 'done' : 'open'; narrow(); },
    /** Show both, for a board, which has a column for each state. */
    whole() { under.narrow('finished', null); },
    /** Which of the two holds a record. @param {any} rec */
    holding(rec) { return rests(rec) ? 'done' : 'open'; },
    counts() { const all = col.items(); const done = all.filter(rests).length; return { open: all.length - done, done: done }; },
  };
}
