/**
 * @file picture/take.js
 * @description The common case of aimeat-picture in one call: pick a picture, shrink it, store it.
 *   One options object goes to every step (camera and accept to pick; maxSide, maxBytes, type and
 *   quality to shrink; key, visibility and name to store). With store: false nothing is sent and the
 *   answer carries an object URL for showing the picture.
 * @structure take(opts)
 * @usage button.onclick = async () => { const p = await AIMEAT.picture.take({ camera: true }); };
 * @version-history
 *   v1.0.0 — 2026-12-20 — Initial (wish-kirjasto-kuvan-ottoon-pienennykseen-ja-tallennukseen).
 */
import { pick } from './pick.js';
import { shrink } from './shrink.js';
import { store } from './store.js';
import { preview } from './preview.js';

/**
 * @typedef {import('./pick.js').PickOptions & import('./shrink.js').ShrinkOptions
 *   & import('./store.js').StoreOptions & { store?: boolean }} TakeOptions
 * @typedef {import('./store.js').StoreResult & { type: string,
 *   original: import('./shrink.js').ShrinkResult['original'] }} TakeStored
 * @typedef {import('./shrink.js').ShrinkResult & { preview: string }} TakePreview
 */

/**
 * Pick a picture, shrink it and store it, in one call from a click. Answers null when the person
 * cancels the picker. Stored, it answers the store() result with the encoded type and the original
 * size beside it. With store: false it answers the shrink() result plus preview, an object URL the
 * caller revokes with AIMEAT.picture.revoke(url). The stored bytes are the re-encoded picture, with
 * no metadata and no location data.
 * @param {TakeOptions} [opts]
 * @returns {Promise<TakeStored|TakePreview|null>}
 */
export async function take(opts) {
  const o = opts || {};
  const file = await pick(o);
  if (!file) return null;
  const shrunk = await shrink(file, o);
  if (o.store === false) return Object.assign({}, shrunk, { preview: preview(shrunk.blob) });
  const stored = await store(shrunk, o);
  return Object.assign({}, stored, { type: shrunk.type, original: shrunk.original });
}
