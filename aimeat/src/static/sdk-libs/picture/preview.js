/**
 * @file picture/preview.js
 * @description An object URL for showing a picture before or without storing it, and the call
 *   that releases it. The caller revokes every URL it asked for; an object URL holds the bytes in
 *   memory until it is revoked or the page closes.
 * @structure preview(blob) · revoke(url)
 * @usage const url = AIMEAT.picture.preview(r.blob); img.src = url; ... AIMEAT.picture.revoke(url);
 * @version-history
 *   v1.0.0 — 2026-12-20 — Initial (wish-kirjasto-kuvan-ottoon-pienennykseen-ja-tallennukseen).
 */
import { isBlob } from './errors.js';

/**
 * An object URL an img element can load, for a Blob or for the result of shrink(). The caller
 * revokes it with revoke(url) when the picture is no longer shown.
 * @param {Blob|{ blob: Blob }} blob
 * @returns {string}
 */
export function preview(blob) {
  const b = isBlob(blob) ? blob : (blob && /** @type {any} */ (blob).blob);
  if (!isBlob(b)) throw new TypeError('AIMEAT.picture.preview needs a Blob or the result of shrink()');
  return URL.createObjectURL(b);
}

/**
 * Release an object URL that preview() answered. A value that is not an object URL is ignored.
 * @param {string|null|undefined} url
 * @returns {void}
 */
export function revoke(url) {
  if (typeof url === 'string' && url.startsWith('blob:')) URL.revokeObjectURL(url);
}
