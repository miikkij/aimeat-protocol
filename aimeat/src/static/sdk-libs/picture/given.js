/**
 * @file picture/given.js
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What store() does with a picture that shrink() did not make: a File straight from
 *   pick(), a drop or a camera carries the GPS position of a phone photo and every other metadata
 *   block, so it is encoded again through shrink() before it is stored, at its own pixel size and in
 *   its own type. What the file is, is read from its first bytes: a label can be missing or wrong.
 *
 *   WHAT IS STORED AS IT IS, because a canvas would lose it or cannot draw it: an SVG, a GIF, a moving
 *   WebP, PNG or AVIF, a file that is no picture, and a picture this browser cannot decode (a HEIC
 *   photo outside Safari). The last one may carry a location, so the console says so, it is stored only
 *   as private, and as public it is refused. The answer of store() says `encoded: false` for each of them.
 * @structure encodeGiven(blob, visibility) → { blob, encoded, width?, height? }
 * @usage const ready = await encodeGiven(file, 'private'); storage.upload(ready.blob, …);
 * @version-history
 *   v1.1.0 — 2026-12-25 — A photo this browser cannot read is refused when it would be public (security
 *     review portion 57, decisions).
 *   v1.0.0 — 2026-12-25 — Initial (security review portion 57).
 */
import { pictureError } from './errors.js';
import { shrink, madeByShrink } from './shrink.js';

/** The longest side of a picture encoded here: a 4096 px square is the largest canvas every browser draws. */
const MAX_SIDE = 4096;
/** The JPEG and WebP quality: the picture is not meant to become smaller, only to lose its metadata. */
const QUALITY = 0.92;
/** The type a picture is encoded in; shrink() makes a JPEG of one that is not named here. */
const TYPE_OF = {
  'image/jpeg': 'image/jpeg', 'image/png': 'image/png', 'image/webp': 'image/webp',
  // Not JPEG, which has no transparency.
  'image/avif': 'image/webp',
};
/** The AVIF and HEIC brands of a still picture, as the file's ftyp box names them. */
const STILL_BRANDS = { avif: 'image/avif', heic: 'image/heic', heix: 'image/heic', heim: 'image/heic', heis: 'image/heic', mif1: 'image/heic' };
/** How much of a file is read to see what it is and whether it moves. */
const HEAD_BYTES = 65536;

/**
 * Whether a PNG moves: the acTL chunk of an animation stands before the pixels (IDAT). A chunk is its
 * length, its name, its data and a checksum.
 * @param {Uint8Array} bytes
 * @param {(at: number) => string} word
 * @returns {boolean}
 */
function pngMoves(bytes, word) {
  const view = new DataView(bytes.buffer);
  for (let at = 8; at + 8 <= bytes.length; at += 12 + view.getUint32(at)) {
    const name = word(at + 4);
    if (name === 'acTL') return true;
    if (name === 'IDAT') return false;
  }
  return false;
}

/**
 * The type of a still photo or picture that a canvas can hold whole, read from the file's first
 * bytes; '' for everything else (a drawing, a moving picture, a file that is no picture).
 * @param {Blob} blob
 * @returns {Promise<string>}
 */
async function stillPicture(blob) {
  const bytes = new Uint8Array(await blob.slice(0, HEAD_BYTES).arrayBuffer());
  const word = (/** @type {number} */ at) => String.fromCharCode(...bytes.subarray(at, at + 4));
  if (bytes[0] === 0xff && bytes[1] === 0xd8) return 'image/jpeg';
  if (word(0) === '\x89PNG') return pngMoves(bytes, word) ? '' : 'image/png';
  if (word(0) === 'RIFF' && word(8) === 'WEBP') return word(12) === 'VP8X' && (bytes[20] & 0x02) !== 0 ? '' : 'image/webp';
  if (word(4) === 'ftyp') return STILL_BRANDS[word(8)] || '';
  if (word(0) === 'II*\0' || word(0) === 'MM\0*') return 'image/tiff';
  if (word(0).startsWith('BM')) return 'image/bmp';
  return '';
}

/**
 * The bytes to store for a picture the app gave: the blob itself when shrink() made it or when it is
 * stored as it is, and otherwise the picture encoded again, with no metadata. A photo this browser
 * cannot decode is stored as it is when it stays private, and throws DECODE_FAILED when it would be public.
 * @param {Blob} blob
 * @param {'private'|'public'} visibility  the level the picture is stored at
 * @returns {Promise<{ blob: Blob, encoded: boolean, width?: number, height?: number }>}
 */
export async function encodeGiven(blob, visibility) {
  if (madeByShrink(blob)) return { blob, encoded: true };
  const type = await stillPicture(blob);
  if (!type) return { blob, encoded: false };
  try {
    // shrink() refuses a label that is no picture type, so it gets the type the bytes say.
    const r = await shrink(new Blob([blob], { type }), {
      maxSide: MAX_SIDE, maxBytes: Number.MAX_SAFE_INTEGER, quality: QUALITY, type: TYPE_OF[type],
    });
    return { blob: r.blob, encoded: true, width: r.width, height: r.height };
  } catch (e) {
    if (/** @type {any} */ (e).code !== 'DECODE_FAILED') throw e;
    if (visibility === 'public') {
      throw pictureError('This browser cannot read the picture (' + type + '), so AIMEAT.picture.store cannot remove the location data in it, and nothing is stored. Store it with visibility: \'private\', or with keepOriginal: true to make the file public as it is, any location in it included', 'DECODE_FAILED', e);
    }
    console.warn('[aimeat-picture] This browser cannot read the picture (' + type + '), so it is stored as it is, with any location data in it.');
    return { blob, encoded: false };
  }
}
