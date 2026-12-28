/**
 * @file data/model-acts.js
 * @description The actions of the app's own server code that the model declares among the `tools` of a kind,
 *   as buttons of the page. One line of the model is then both: the tool an agent calls and the button a
 *   person presses, so the two cannot do different things.
 *
 *   A BUTTON NEEDS A `label`. Without one the entry is a tool for agents alone.
 *
 *   WHAT THE PAGE KNOWS IS NOT ASKED. `given` says which inputs the page fills in: `{ "task": "id" }` is the
 *   record the button stands on, "organism" and "workspace" are where its records are, and any other word is
 *   a field of the record. The rest of `input` is asked in a form; one named as a field of the kind is asked
 *   as that field, with its label and its choices.
 *
 *   An action that is given no record stands beside "Add" instead of on a record.
 * @structure actsOf(col, rec) · runAct(col, act, rec, values)
 * @usage
 *   model.task.acts(rec).forEach((a) => button(a.label, () => model.task.act(a.id, rec)));
 * @version-history
 *   v1.0.0 — 2026-12-28 — Initial (wish-uusi-sovellus-ei-julkaistu-ilman-tietomallia-ja-tietomalli-n).
 */
import { whereOf } from './model-asks.js';
import { words } from './model-fields.js';
import { saveError } from './model-trouble.js';

/** A text longer than this is written on several lines. */
const LINE = 200;

/** @typedef {{ id: string, label: string, tone?: string, done?: string, text?: string, alone: boolean, ask: any[], raw: any }} Act */

/** The type of a form field for one property of a JSON Schema. @param {any} p @returns {any} */
function typeOf(p) {
  const kind = Array.isArray(p.type) ? p.type.find(function (/** @type {string} */ x) { return x !== 'null'; }) : p.type;
  if (Array.isArray(p.enum)) return { type: 'choice', options: Object.fromEntries(p.enum.filter(function (/** @type {any} */ v) { return v != null; }).map(function (/** @type {any} */ v) { return [String(v), String(v)]; })) };
  if (kind === 'boolean') return { type: 'yesno' };
  if (kind === 'number' || kind === 'integer') return { type: 'number', min: p.minimum, max: p.maximum };
  if (kind === 'array') return { type: 'list' };
  if (p.format === 'date') return { type: 'date' };
  if (p.format === 'date-time') return { type: 'datetime' };
  return { type: p.maxLength > LINE ? 'longtext' : 'text' };
}

/** What the form of an action asks. @param {any} col @param {any} raw */
function askedOf(col, raw) {
  const schema = raw.input || {};
  const props = schema.properties || {};
  const must = schema.required || [];
  return Object.keys(props).filter(function (n) { return !(raw.given && n in raw.given); }).map(function (n) {
    const required = must.indexOf(n) >= 0;
    if (col.fields[n]) return required ? { name: n, required: true } : { name: n };
    const p = props[n] || {};
    return Object.assign({ name: n, label: words(p.title) || n, hint: words(p.description) || undefined, required: required }, typeOf(p));
  });
}

/**
 * The declared actions that have a button; with a record, those that stand on it now.
 * @param {any} col @param {any} [rec] @returns {Act[]}
 */
export function actsOf(col, rec) {
  return (col.raw.tools || []).filter(function (/** @type {any} */ t) { return t && typeof t === 'object' && t.label; }).map(function (/** @type {any} */ t) {
    return {
      id: String(t.name).replace(new RegExp('^' + col.name + '_'), ''), label: words(t.label), tone: t.tone, done: words(t.done) || undefined, text: words(t.text) || undefined,
      alone: !Object.values(t.given || {}).some(function (v) { return v !== 'organism' && v !== 'workspace'; }), ask: askedOf(col, t), raw: t,
    };
  }).filter(function (/** @type {Act} */ a) {
    if (!rec) return true;
    const may = whereOf(col, a.raw.when);
    return !a.alone && (!may || may(rec));
  });
}

/** The workspace a record is in, or a new one goes to. @param {any} col @param {any} rec */
async function homeOf(col, rec) {
  const at = col.place;
  if (at && at.many) return at.list.find(function (/** @type {any} */ w) { return rec && w.wsId === rec.workspace; }) || at.list[0] || {};
  return at ? at.one.where() : col.model.home.where();
}

/**
 * Run a declared action. The records are read again after it, and a refusal of the app's server code comes
 * back in the app's words (`refusals`).
 * @param {any} col @param {string} id @param {any} [rec] @param {Record<string, any>} [values] @returns {Promise<any>}  what the action answered
 */
export async function runAct(col, id, rec, values) {
  const act = actsOf(col).find(function (a) { return a.id === id; });
  if (!act) throw new Error('act("' + id + '"): ' + col.name + ' declares no such action with a label. It has: ' + (actsOf(col).map(function (a) { return a.id; }).join(', ') || 'none'));
  const given = act.raw.given || {};
  const home = Object.values(given).some(function (v) { return v === 'organism' || v === 'workspace'; }) ? await homeOf(col, rec) : {};
  /** @type {Record<string, any>} */
  const input = {};
  Object.keys(values || {}).forEach(function (n) { const v = /** @type {any} */ (values)[n]; if (n !== 'id' && v != null && v !== '') input[n] = v; });
  Object.keys(given).forEach(function (n) {
    const from = given[n];
    const v = from === 'id' ? rec && rec.id : from === 'organism' ? home.orgId : from === 'workspace' ? home.wsId : rec && rec[from];
    if (v != null) input[n] = v;
  });
  const at = String(act.raw.action).replace(/^ext:/, '');
  const cut = at.lastIndexOf(':');
  /** @type {any} */
  let answer;
  try { answer = await col.model.action(at.slice(0, cut), at.slice(cut + 1), input); } catch (e) { throw saveError(col.model.inOwnWords(e)); }
  await col.model.reload();
  return answer;
}
