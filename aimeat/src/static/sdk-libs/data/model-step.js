/**
 * @file data/model-step.js
 * @description A step of the model taken from the app's own code, and the steps extend() adds. A button of the
 *   kit and an app tool take a step by its name; a page of the app's own does the same here, so what the step
 *   sets, what it asks and who may take it is stored the same way whoever takes it. Saving the state by hand
 *   leaves out what the step sets, such as who took the task.
 *
 *   `"by": "person"` on a step keeps it for people: the page offers it, and the app's tools do not.
 * @structure takeStep(col, id, rec, values, by) · joinedMoves(own, more, appOptions) · mustOf(move)
 * @usage await model.task.step('take', task);  await model.task.step('hand_over', task, { left: 'The colours' });
 * @version-history
 *   v1.0.0 — 2026-12-28 — Initial (wish-uusi-sovellus-ei-julkaistu-ilman-tietomallia-ja-tietomalli-n).
 */
import { say } from './model-fields.js';

/** What a step is called when it has no `id`. @param {string} field @param {any} m */
const nameOf = (field, m) => m.id || field + '-' + m.to;

/** The fields a step cannot be taken without: `"ask": [{ "name": "left", "required": true }]`. @param {any} move @returns {string[]} */
export function mustOf(move) {
  return (move.ask || []).filter(function (/** @type {any} */ a) { return a && a.required === true; }).map(function (/** @type {any} */ a) { return a.name; });
}

/**
 * The steps of a choice after extend(): those of the block, with each added one in the place of the one of its
 * name or after them. A choice whose values the app gives (`"options": "app"`) takes its steps from the app too.
 * @param {string} field @param {any} own  the choice as the block has it @param {any[]} more
 */
export function joinedMoves(field, own, more) {
  if (!own || !Array.isArray(own.moves) || own.options === 'app') return more;
  const added = more.slice();
  const kept = own.moves.map(function (/** @type {any} */ m) {
    const at = added.findIndex(function (x) { return nameOf(field, x) === nameOf(field, m); });
    return at < 0 ? m : added.splice(at, 1)[0];
  });
  return kept.concat(added);
}

/**
 * Take a step on a record: its `set`, the values asked and the new state in one save. Refused with STEP_NOT_OPEN
 * when the record cannot take it now, and with INVALID_RECORD when a value it must have is not given.
 * @param {any} col @param {string} id @param {any} rec  the record or its id @param {Record<string, any>} [values] @param {any} [by]
 */
export async function takeStep(col, id, rec, values, by) {
  const all = col.moves();
  if (!all.some(function (/** @type {any} */ m) { return m.id === id; })) {
    throw new Error('step("' + id + '"): ' + col.name + ' has no such step. It has: ' + (all.map(function (/** @type {any} */ m) { return m.id; }).join(', ') || 'none; declare "moves" on the choice that holds the state'));
  }
  const now = col.get(rec && typeof rec === 'object' ? rec.id : rec);
  if (!now) throw Object.assign(new Error(say('gone')), { code: 'RECORD_GONE' });
  const move = col.moves(now).find(function (/** @type {any} */ m) { return m.id === id; });
  if (!move) {
    const field = all.find(function (/** @type {any} */ m) { return m.id === id; }).field;
    throw Object.assign(new Error(say('notNow').replace('{now}', col.text(now, field))), { code: 'STEP_NOT_OPEN' });
  }
  const given = Object.assign({}, values);
  delete given.id;
  const lacks = mustOf(move).find(function (n) { const v = given[n]; return v === undefined || v === null || String(v).trim() === ''; });
  if (lacks) throw Object.assign(new Error(say('required')), { code: 'INVALID_RECORD', field: lacks, label: col.fields[lacks] ? col.fields[lacks].label : lacks });
  return col.save(Object.assign({}, move.set, given, { [move.field]: move.to, id: now.id }), Object.assign({ change: true }, by, { step: move.id }));
}
