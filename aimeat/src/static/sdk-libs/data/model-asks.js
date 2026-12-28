/**
 * @file data/model-asks.js
 * @description Which records of a kind are meant, said once and by name. A kind declares its
 *   `conditions` ("late", "waiting"), and every component, tile, filter and notice asks by that name;
 *   a choice field declares its `moves`, the steps from one value to the next, and the buttons, the
 *   stages and the board follow them.
 *
 *   "conditions": { "late": { "label": "Late", "tone": "err", "when": { "state": "out", "due": { "before": "today" } } } }
 *   "moves": [{ "id": "return", "label": "Returned", "from": "out", "to": "back", "set": { "returned": "today" } }]
 *
 *   `where` takes a condition's name, "!name" for the records it does not hold for, an object of fields
 *   and values as `when` of a field does, a function, or a list of these, which must all hold.
 * @structure conditionsOf(col) · whereOf(col, where) · signOf(col, rec, names) · movesOf(col, rec) · takenMove(col, before, after)
 * @usage col.items({ where: 'late' }); col.sign(rec, ['late', 'state']); col.moves(rec);
 * @version-history
 *   v1.2.0 — 2026-12-28 — A step may be kept for people (`by`), and an asked field may be required. The steps of a
 *     choice with "numbers" may name its values as texts.
 *   v1.1.0 — 2026-12-25 — takenMove: which step a change takes, for the app's server code that saves the kind.
 *   v1.0.1 — 2026-12-26 — A ref to a record of a public kind is compared by the id the record is listed under.
 *   v1.0.0 — 2026-12-25 — Initial (wish-atelier-taso-2-loputkin-komponentit-lukevat-tietomallia-1-9-).
 */
import { holds } from '../_core/condition.js';
import { words } from './model-fields.js';
import { meAsked } from './model-me.js';

/**
 * @typedef {object} Condition
 * @property {string} id
 * @property {string} label
 * @property {'ok'|'warn'|'err'|'quiet'|'accent'} [tone]
 * @property {any} when  fields and their values, or a function of the record
 */

/**
 * @typedef {object} Move  one step of a choice field
 * @property {string} id
 * @property {string} label
 * @property {string} field
 * @property {string[]|null} from  the values it starts from; null for every value but its own
 * @property {string} to
 * @property {any[]} [ask]  the fields asked first: names, or `{ name, required }` for one the step cannot be taken without
 * @property {'person'} [by]  only a person takes it, in the app: the app's tools do not offer it
 * @property {Record<string, any>} [set]  what else it stores
 * @property {'main'|'quiet'|'danger'} [tone]
 * @property {string} [done]  what is said afterwards
 * @property {any} [when]  a further condition, as `where` takes one
 */

/** The conditions of a kind: those of the block, then those the app gave in code. @param {any} col @returns {Condition[]} */
export function conditionsOf(col) {
  const all = Object.assign({}, col.raw.conditions, col.given);
  return Object.keys(all).map(function (id) {
    const c = all[id];
    return { id: id, label: words(c.label) || id, tone: c.tone, when: c.when };
  });
}

/** One condition by name, or a refusal that names what there is. @param {any} col @param {string} name */
function conditionAt(col, name) {
  const all = conditionsOf(col);
  const found = all.find(function (c) { return c.id === name; });
  if (!found) throw new Error('"' + name + '" is not a condition of ' + col.name + '. It has: ' + (all.map(function (c) { return c.id; }).join(', ') || 'none; declare it in "conditions" of the kind'));
  return found;
}

/** The record with its refs as the ids that the records they point at are listed under here: a public one has another id for its maker. @param {any} col @param {any} rec @param {string[]} refs */
function byListedId(col, rec, refs) {
  const out = Object.assign({}, rec);
  refs.forEach(function (n) { if (rec[n]) out[n] = col.model[col.fields[n].to].idOf(rec[n]); });
  return out;
}

/** @param {any} col @param {any} where @returns {((rec: any) => boolean)|null} */
export function whereOf(col, where) {
  if (where == null || where === true) return null;
  if (typeof where === 'function') return where;
  if (Array.isArray(where)) {
    const all = /** @type {((rec: any) => boolean)[]} */ (where.map(function (w) { return whereOf(col, w); }).filter(Boolean));
    return function (rec) { return all.every(function (fn) { return fn(rec); }); };
  }
  if (typeof where === 'object') {
    const refs = Object.keys(where).filter(function (n) { return col.fields[n] && col.fields[n].type === 'ref' && col.model[col.fields[n].to]; });
    const mine = meAsked(col, where);
    return function (rec) { return (!mine.test || mine.test(rec)) && holds(mine.rest, refs.length ? byListedId(col, rec, refs) : rec); };
  }
  const not = String(where).charAt(0) === '!';
  const c = conditionAt(col, not ? String(where).slice(1) : String(where));
  const fn = whereOf(col, c.when) || function () { return true; };
  return not ? function (rec) { return !fn(rec); } : function (rec) { return !!fn(rec); };
}

/**
 * What a record's badge says: the first of `names` that applies, a condition by its name or a field by
 * its value, with the tone the model gives it. Without `names`, the conditions and then the first choice.
 * @param {any} col @param {any} rec @param {string|string[]} [names]
 * @returns {{ id: string, text: string, tone: string|null }|null}
 */
export function signOf(col, rec, names) {
  if (!rec) return null;
  const fields = col.fields;
  const conditions = conditionsOf(col);
  const choice = Object.keys(fields).find(function (f) { return fields[f].type === 'choice'; });
  const asked = names ? /** @type {string[]} */ ([]).concat(names) : conditions.map(function (c) { return c.id; }).concat(choice || []);
  for (const name of asked) {
    const c = conditions.find(function (x) { return x.id === name; });
    if (c) {
      const fn = whereOf(col, c.id);
      if (fn && fn(rec)) return { id: c.id, text: c.label, tone: c.tone || null };
      continue;
    }
    if (!fields[name]) { console.warn('[aimeat-data] ' + col.name + ' has no condition or field "' + name + '"'); continue; }
    let text = col.text(rec, name);
    if (!text) continue;
    // "No" alone says nothing on a badge: a yes or no is read with the name of its field.
    if (fields[name].type === 'yesno') text = rec[name] ? fields[name].label : fields[name].label + ': ' + text;
    const options = fields[name].options || [];
    const o = options.find(function (/** @type {any} */ x) { return x.value === rec[name]; });
    // A value left without a tone beside toned ones is the ordinary one, and a yes or no has none: said quietly, so it is not read as a status.
    const plain = fields[name].type === 'yesno' || options.some(function (/** @type {any} */ x) { return x.tone; }) ? 'quiet' : null;
    return { id: name, text: text, tone: (o && o.tone) || plain };
  }
  return null;
}

/**
 * The step a change takes: the first field with `moves` that holds another value after it. `id` is null
 * when no declared step leads there, and the whole is null for a new record and for a change that moves nothing.
 * @param {any} col @param {any} before @param {any} after @returns {{ id: string|null, field: string, from: any, to: any }|null}
 */
export function takenMove(col, before, after) {
  if (!before) return null;
  const field = Object.keys(col.raw.fields).find(function (f) { return col.raw.fields[f].moves && (before[f] ?? null) !== (after[f] ?? null); });
  if (!field) return null;
  const step = movesOf(col, before).find(function (m) { return m.field === field && same(m.to, after[field]); });
  return { id: step ? step.id : null, field: field, from: before[field] ?? null, to: after[field] ?? null };
}

/** Whether two values of a choice are one: a choice with "numbers" stores a number, and its steps may name it as a text. @param {any} a @param {any} b */
const same = function (a, b) { return a === b || (a != null && b != null && String(a) === String(b)); };

/** The steps of a kind, or with a record those it can take now. @param {any} col @param {any} [rec] @returns {Move[]} */
export function movesOf(col, rec) {
  /** @type {Move[]} */
  const out = [];
  Object.keys(col.raw.fields).forEach(function (field) {
    (col.raw.fields[field].moves || []).forEach(function (/** @type {any} */ m) {
      const from = m.from == null ? null : [].concat(m.from);
      const move = Object.assign({}, m, { field: field, from: from, label: words(m.label), id: m.id || field + '-' + m.to });
      if (m.done) move.done = words(m.done);
      if (rec) {
        const now = rec[field];
        if (from ? !from.some(function (v) { return same(v, now); }) : same(now, m.to)) return;
        const may = whereOf(col, m.when);
        if (may && !may(rec)) return;
      }
      out.push(move);
    });
  });
  return out;
}
