/**
 * @file id.js
 * @description Shared SDK-libs core: the one id an app gives a record it creates. A UUID of
 *   version 7: the first 48 bits are the time in milliseconds, the rest random from the browser's
 *   cryptographic source, so ids sort in the order the records were made and two devices never
 *   make the same one. On the page as AIMEAT.id() through _core/namespace.js.
 *
 *   WHY. Measured on 283 public apps on 2026-12-19: 52 made record ids with Math.random alone, which
 *   is not unique enough across devices (a few million ids of 8 base-36 characters already collide)
 *   and sorts in no order. No library gave an id.
 * @structure id() · uuidV7(now, bytes)
 * @usage import { id } from '../_core/id.js';  const key = 'todo.items.' + id();
 * @version-history
 *   v1.0.0 — 2026-12-20 — Initial (wish-aimeat-fmt-ja-aimeat-id-jokaisen-kirjaston-mukaan-ja-sanoill).
 */

/**
 * A UUID of version 7 from a time and 16 random bytes: the time in the first six bytes, the version
 * in the high nibble of byte 6, the variant in the two high bits of byte 8. Exported for its test.
 * @param {number} now  milliseconds since 1970
 * @param {Uint8Array} bytes  16 random bytes; the first six are replaced by the time
 * @returns {string}
 */
export function uuidV7(now, bytes) {
  const b = bytes;
  let t = Math.max(0, Math.floor(now));
  for (let i = 5; i >= 0; i--) { b[i] = t % 256; t = Math.floor(t / 256); }
  b[6] = (b[6] & 0x0f) | 0x70;
  b[8] = (b[8] & 0x3f) | 0x80;
  let hex = '';
  for (let i = 0; i < 16; i++) hex += (b[i] < 16 ? '0' : '') + b[i].toString(16);
  return hex.slice(0, 8) + '-' + hex.slice(8, 12) + '-' + hex.slice(12, 16) + '-' + hex.slice(16, 20) + '-' + hex.slice(20);
}

/**
 * A new id for a record: a UUID of version 7, sortable by when it was made. Uses the browser's
 * crypto.getRandomValues; a runtime without it throws, because an id from Math.random is the
 * defect this replaces.
 * @returns {string}
 */
export function id() {
  const c = typeof crypto !== 'undefined' ? crypto : null;
  if (!c || typeof c.getRandomValues !== 'function') throw new Error('AIMEAT.id needs crypto.getRandomValues, which this browser does not have');
  return uuidV7(Date.now(), c.getRandomValues(new Uint8Array(16)));
}
