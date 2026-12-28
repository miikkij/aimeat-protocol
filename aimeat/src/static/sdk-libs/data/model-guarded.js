/**
 * @file data/model-guarded.js
 * @description A save made on the newest record: the store reads what stands now, the change is put on it, and
 *   the store writes it only while that is still what stands.
 *
 *   WHAT THE PERSON HAD SEEN. A save that says `seen`, the record as it was when they began to write, is refused
 *   when somebody else changed one of the same values after that: the answer says who, and what it now says, and
 *   carries the `seen` of a save that puts their own in its place. It says one value at a time, and only that one is
 *   seen by the next save, so nothing is replaced that the person was not told of. A record that somebody deleted
 *   meanwhile is not made again. Without `seen` the later save wins.
 * @structure saveGuarded(col, id, rec, by, isNew) · writtenMeanwhile(col, seen, newest, rec)
 * @version-history
 *   v1.3.0 — 2026-12-28 — `typed`: of a step's save, only the fields the person wrote in are compared with what they saw.
 *   v1.2.0 — 2026-12-28 — Each of several values that met is told before it is replaced, a text in several languages
 *     one language at a time; a record deleted meanwhile is not made again.
 *   v1.1.0 — 2026-12-28 — `seen`: a value somebody else changed meanwhile is not replaced unawares.
 *   v1.0.0 — 2026-12-28 — Moved out of model.js; a step somebody else took first is refused (model-me.js).
 */
import { toView, changedOnly, applyPatch, say } from './model-fields.js';
import { stepLost } from './model-me.js';

const same = (/** @type {any} */ a, /** @type {any} */ b) => JSON.stringify(a == null || a === '' ? null : a) === JSON.stringify(b == null || b === '' ? null : b);
const isObject = (/** @type {any} */ v) => !!v && typeof v === 'object' && !Array.isArray(v);

/** How much of the other one's text the refusal shows: enough to take what one needs from it. */
const TOLD = 4000;

/** The value as seen, brought up to what stands now where both changed it; undefined when they did not meet. @param {any} def @param {any} seen @param {any} now @param {any} mine @returns {any} */
function met(def, seen, now, mine) {
  if (def && (def.languages || def.type === 'object') && isObject(mine) && isObject(now)) {
    const was = isObject(seen) ? seen : {};
    /** @type {any} */
    const parts = {};
    Object.keys(mine).forEach(function (k) { const at = met(null, was[k], now[k], mine[k]); if (at !== undefined) parts[k] = at; });
    return Object.keys(parts).length ? Object.assign({}, was, parts) : undefined;
  }
  return same(now, seen) || same(now, mine) || same(mine, seen) ? undefined : now === undefined ? null : now;
}

/**
 * The refusal when somebody else changed a value of `rec` after the person had seen the record, or null.
 * @param {any} col @param {any} seen @param {any} newest  the record as it is now @param {any} rec  what the save changes
 * @param {string[]} [typed]  the fields the person wrote in, when the save changes others too @returns {any}
 */
export function writtenMeanwhile(col, seen, newest, rec, typed) {
  /** @type {Record<string, any>} */
  const parts = {};
  Object.keys(rec).forEach(function (n) { if (!col.fields[n] || n === 'id' || (typed && typed.indexOf(n) < 0)) return; const at = met(col.fields[n], seen[n], newest[n], rec[n]); if (at !== undefined) parts[n] = at; });
  const field = Object.keys(parts)[0];
  if (!field) return null;
  const origin = newest.origin || {};
  const who = String((origin.changed || origin).who || '').split('@')[0];
  let text = String(col.text(newest, field) || say('unset'));
  let told = parts[field];
  if (col.fields[field].languages && isObject(told) && isObject(newest[field])) {
    // The page shows one language, so the message names the one it tells of and leaves the others for the next save.
    const was = isObject(seen[field]) ? seen[field] : {};
    const lang = Object.keys(told).find(function (k) { return !same(told[k], was[k]); }) || Object.keys(told)[0];
    text = lang.toUpperCase() + ': ' + String(newest[field][lang] || say('unset'));
    told = Object.assign({}, was, { [lang]: told[lang] });
  }
  const words = say(who ? 'wroteBy' : 'wrote').replace('{who}', function () { return who; }).replace('{text}', function () { return text.length > TOLD ? text.slice(0, TOLD) + '…' : text; });
  return Object.assign(new Error(words), { code: 'FIELD_CHANGED', field: field, seen: Object.assign({}, seen, { [field]: told }) });
}

/** @param {any} col @param {string} id @param {any} rec @param {any} by @param {boolean} [isNew] */
export async function saveGuarded(col, id, rec, by, isNew) {
  const old = (!isNew && col.stored.get(id)) || null;
  // Only what the person changed goes on the newest record.
  const shown = old ? toView(old, col.fields) : null;
  /** @type {any} */
  let patch = null;
  /** @type {any} */
  let next = null;
  /** The record was there when the person began to write, also when this page has let it go since. */
  const wasThere = !!old || (!isNew && !!(by && by.seen));
  const here = col.sameTurn();
  const rows = await col.byServer(/** @type {any} */ (col.store).guarded(id, (/** @type {any[]} */ now) => {
    const newest = wasThere && now.find(function (r) { return String(r.id) === id; });
    if (wasThere && !newest) throw Object.assign(new Error(say('gone')), { code: 'RECORD_GONE' });
    const taken = shown && newest ? stepLost(col, shown, toView(newest, col.fields), rec, by && by.step) : null;
    if (taken && here()) {
      // The person sees what stands now, and the step they pressed is gone from it.
      col.stored = new Map(now.map(function (r) { return [String(r.id), r]; }));
      col.tell();
    }
    const met = by && by.seen && newest ? writtenMeanwhile(col, by.seen, toView(newest, col.fields), col.dated(rec), by.typed) : null;
    // A step that cannot be taken any more is told before a field of its form.
    if (met && !(taken && by.step)) throw met;
    if (taken) throw Object.assign(new Error(say('stepTaken').replace('{now}', col.text(toView(newest, col.fields), taken))), { code: 'STEP_TAKEN', field: taken });
    const change = col.change(id, shown ? changedOnly(col.fields, shown, col.dated(rec), toView(newest, col.fields)) : rec, now, by);
    patch = change.patch;
    next = change.next;
    return patch;
  }, !!col.asks)).catch(async (/** @type {any} */ e) => {
    // Such a save is not made again on the newest by itself: the person sees the newest and decides.
    if (col.raw.key && e.code === 'VERSION_CONFLICT') await col.load();
    throw e;
  });
  if (!here()) return Object.assign({}, next);
  // The newest records came along, so what another device changed is on the screen too.
  col.stored = new Map(rows.map(function (/** @type {any} */ r) { return [String(r.id), r]; }));
  const before = col.stored.get(id);
  if (patch) col.stored.set(id, applyPatch(before || {}, patch));
  col.state = 'ready';
  col.letGo(before, col.stored.get(id));
  col.tell();
  return col.get(id);
}
