/**
 * @file data/model-refs.js
 * @description The records of an app's data model that point at each other: which kinds point at one, which
 *   records use one, and the change of a field that was a text into one that points at another kind.
 * @structure usersOf(col) · readUsers(col) · usedBy(col, rec) · linkOf(col, field, values) ·
 *   putAllOf(col, patches)
 * @usage usedBy(model.item, item);   // every loan of the thing
 * @version-history
 *   v1.0.2 — 2026-12-26 — readUsers() refuses when another person or another workspace is there after the read, so
 *     a deletion does not go to a record with the same id there (security review portion 84).
 *   v1.0.1 — 2026-12-26 — usedBy() finds a ref to a record of a public kind under either of its two ids
 *     (security review portion 56).
 *   v1.0.0 — 2026-12-26 — Moved out of model.js.
 */
import { applyPatch, say, toStored } from './model-fields.js';
import { nameOnly } from './model-rules.js';
import { accountNow } from '../_core/account-change.js';

/** An id made by AIMEAT.id(): never a name somebody wrote. */
export const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-/i;

/** The collections with a ref field that points at this one, each with those fields. @param {any} col @returns {{ from: any, by: string[] }[]} */
export function usersOf(col) {
  return col.model.kinds.map((/** @type {string} */ k) => {
    const from = col.model[k];
    return { from: from, by: Object.keys(from.raw.fields).filter((f) => from.raw.fields[f].type === 'ref' && from.raw.fields[f].to === col.name) };
  }).filter(function (/** @type {any} */ u) { return u.by.length > 0; });
}

/** Where a collection is read from, in words that can be compared. @param {any} col */
const placeOf = (col) => JSON.stringify([col.store.domains(), col.store.files ? col.store.files() : null]);

/**
 * Read the kinds that point at this one, before a deletion; what cannot be read is thrown, since nothing is known of its
 * records. Refused with RECORD_CHANGED when another person or workspace is there afterwards. A guest who signs in goes on.
 * @param {any} col
 */
export async function readUsers(col) {
  const users = usersOf(col).map(function (/** @type {any} */ u) { return u.from; });
  const who = accountNow(), at = placeOf(col), here = col.sameTurn();
  await Promise.all(users.map(function (/** @type {any} */ c) { return c.state === 'ready' ? c : c.load(); }));
  if (!here()) {
    // A renewed session finds the same workspace again, and its records with it.
    await col.load();
    if ((who && accountNow() !== who) || placeOf(col) !== at) throw Object.assign(new Error(say('moved')), { code: 'RECORD_CHANGED' });
  }
  const unread = users.find(function (/** @type {any} */ c) { return c.state === 'failed'; });
  if (unread) throw unread.error;
}

/** Many changes, in one write where the store has one. @param {any} col @param {Record<string, any>} patches */
export async function putAllOf(col, patches) {
  const ids = Object.keys(patches);
  if (!ids.length) return;
  const here = col.sameTurn();
  if (col.store.saveAll) await col.byServer(col.store.saveAll(patches));
  else for (const id of ids) {
    if (!here()) return;
    await col.byServer(col.store.save(id, patches[id], applyPatch(col.stored.get(id) || {}, patches[id]), !col.stored.has(id)));
  }
  if (!here()) return;
  ids.forEach(function (id) { col.stored.set(id, applyPatch(col.stored.get(id) || {}, patches[id])); });
  col.tell();
}

/** The records of any kind that point at this one, of the kinds read so far. @param {any} col @param {any} rec @returns {any[]} */
export function usedBy(col, rec) {
  // A ref may hold the id its maker sees, so both sides are read as the id the record is listed under.
  const id = col.idOf(rec && typeof rec === 'object' ? rec.id : rec);
  return usersOf(col).flatMap(function (u) {
    return u.from.items({ where: function (/** @type {any} */ r) { return u.by.some(function (f) { return col.idOf(r[f]) === id; }); } });
  });
}

/** @param {any} col @param {string} field @param {Record<string, any>} [values] @returns {Promise<number>} */
export async function linkOf(col, field, values) {
  const raw = col.raw.fields[field];
  if (!raw || raw.type !== 'ref') throw new Error('link("' + field + '"): ' + col.name + ' has no ref field of that name.');
  const to = col.model[raw.to];
  await Promise.all([col, to].map(function (c) { return c.state === 'ready' ? c : c.load(); }));
  if (col.state !== 'ready' || to.state !== 'ready') return 0;
  const names = new Map(to.items().map(function (/** @type {any} */ r) { return [nameOnly(r[to.title]), String(r.id)]; }));
  /** @type {Record<string, any>} */
  const made = {};
  /** @type {Record<string, any>} */
  const mine = {};
  col.items().forEach((/** @type {any} */ r) => {
    const v = r[field];
    if (!v || to.get(String(v)) || UUID.test(String(v))) return;
    const name = nameOnly(v);
    if (!names.has(name)) {
      // The id comes from this record, so two devices that do this together make one and the same.
      const id = raw.to + '-' + r.id;
      made[id] = toStored(to.dated(Object.assign({}, values, { [to.title]: String(v).trim(), id: id })), to.fields);
      names.set(name, id);
    }
    mine[r.id] = Object.assign({}, raw.was ? { [raw.was]: null } : {}, { [field]: names.get(name) });
  });
  const here = col.sameTurn();
  await to.putAll(made);
  // The records were read for somebody else, or in another workspace: they are not written in this one.
  if (!here()) return 0;
  await col.putAll(mine);
  return Object.keys(mine).length;
}
