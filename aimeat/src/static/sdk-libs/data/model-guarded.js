/**
 * @file data/model-guarded.js
 * @description A save made on the newest record: the store reads what stands now, the change is put on it, and
 *   the store writes it only while that is still what stands.
 * @structure saveGuarded(col, id, rec, by, isNew)
 * @version-history
 *   v1.0.0 — 2026-12-28 — Moved out of model.js; a step somebody else took first is refused (model-me.js).
 */
import { toView, changedOnly, applyPatch, say } from './model-fields.js';
import { stepLost } from './model-me.js';

/** @param {any} col @param {string} id @param {any} rec @param {any} by @param {boolean} [isNew] */
export async function saveGuarded(col, id, rec, by, isNew) {
  const old = (!isNew && col.stored.get(id)) || null;
  // Only what the person changed goes on the newest record.
  const shown = old ? toView(old, col.fields) : null;
  /** @type {any} */
  let patch = null;
  /** @type {any} */
  let next = null;
  const here = col.sameTurn();
  const rows = await col.byServer(/** @type {any} */ (col.store).guarded(id, (/** @type {any[]} */ now) => {
    const newest = old && now.find(function (r) { return String(r.id) === id; });
    if (old && !newest) throw Object.assign(new Error(say('gone')), { code: 'RECORD_GONE' });
    const taken = shown && newest ? stepLost(col, shown, toView(newest, col.fields), rec, by && by.step) : null;
    if (taken && here()) {
      // The person sees what stands now, and the step they pressed is gone from it.
      col.stored = new Map(now.map(function (r) { return [String(r.id), r]; }));
      col.tell();
    }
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
