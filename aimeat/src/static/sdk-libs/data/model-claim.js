/**
 * @file data/model-claim.js
 * @description Whose record a save is about, in a kind where each person keeps their own records and reads
 *   everybody's (the store `public`). An id can mean two things there: "my record under this id", as in a poll
 *   where the app gives every person the same id, and "that record", which somebody else may have made.
 *
 *   What tells them apart is the id. A record that another person made with an id from the app is listed as
 *   `<maker>@@<id>`, so a form that opened it gives that id back and is refused with NOT_YOURS, and the id of
 *   the app is always the person's own. A record from before that rule is listed by its plain id while nobody
 *   else uses the id; there a save is a change of it when it gives the record itself back (it holds `_givenId`)
 *   or says so with `{ change: true }`.
 * @structure claimed(col, rec, by) · besideMine(col)
 * @usage const own = await claimed(col, rec, by); if (own.isNew) besideMine(col);
 * @version-history
 *   v1.0.0 — 2026-12-26 — Initial (security review portion 56).
 */
import { id as newId } from '../_core/id.js';
import { say } from './model-fields.js';
import { GIVEN } from './model-stores.js';

/**
 * @param {any} col  the collection, whose store has claim() @param {any} rec  what save() was given @param {any} [by]
 * @returns {Promise<{ id: string, rec: any, isNew: boolean }>}
 */
export async function claimed(col, rec, by) {
  const out = Object.assign({}, rec);
  // The library says it, never the app: a copy of a record is not under the id of the one it came from.
  delete out[GIVEN];
  if (!rec.id) return { id: newId(), rec: out, isNew: true };
  if (col.state !== 'ready' || !col.readAt) {
    // Whether the person has a record under the id is known from the records alone.
    const here = col.sameTurn();
    await col.load();
    if (!here()) throw Object.assign(new Error(say('moved')), { code: 'RECORD_CHANGED' });
  }
  const own = col.store.claim(String(rec.id), !!(by && (by.change || by.as)) || rec[GIVEN] !== undefined);
  if (own.given) out[GIVEN] = own.id;
  return { id: own.id, rec: out, isNew: own.isNew };
}

/** After a new record of the person: the others are listed with the ids they have beside it. @param {any} col */
export function besideMine(col) {
  const own = Array.from(col.stored.values()).filter(function (/** @type {any} */ r) { return col.store.owns(r); });
  col.stored = new Map(own.concat(col.store.others()).map(function (/** @type {any} */ r) { return [String(r.id), r]; }));
}
