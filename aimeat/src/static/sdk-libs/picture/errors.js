/**
 * @file picture/errors.js
 * @description The Error shape aimeat-picture throws: a message for the developer and a stable
 *   code beside it (NOT_AN_IMAGE, DECODE_FAILED, ENCODE_FAILED, STORAGE_NOT_LOADED), so the caller
 *   branches on the code and never on the sentence.
 * @structure pictureError(message, code, cause) · isBlob(value)
 * @usage import { pictureError } from './errors.js'; throw pictureError('...', 'NOT_AN_IMAGE');
 * @version-history
 *   v1.0.0 — 2026-12-20 — Initial (wish-kirjasto-kuvan-ottoon-pienennykseen-ja-tallennukseen).
 */

/**
 * @typedef {'NOT_AN_IMAGE'|'DECODE_FAILED'|'ENCODE_FAILED'|'STORAGE_NOT_LOADED'} PictureErrorCode
 * @typedef {Error & { code: PictureErrorCode, cause?: unknown }} PictureError
 */

/**
 * An Error with a code the caller can branch on.
 * @param {string} message
 * @param {PictureErrorCode} code
 * @param {unknown} [cause]  the error of the browser call that failed, when there was one
 * @returns {PictureError}
 */
export function pictureError(message, code, cause) {
  const err = /** @type {PictureError} */ (new Error(message));
  err.code = code;
  if (cause !== undefined) err.cause = cause;
  return err;
}

/**
 * Whether a value is a Blob (a File is one). Checked by shape as well, so a Blob from another
 * realm (an iframe) passes.
 * @param {unknown} value
 * @returns {value is Blob}
 */
export function isBlob(value) {
  if (!value || typeof value !== 'object') return false;
  if (typeof Blob === 'function' && value instanceof Blob) return true;
  const v = /** @type {any} */ (value);
  return typeof v.size === 'number' && typeof v.type === 'string' && typeof v.arrayBuffer === 'function';
}
