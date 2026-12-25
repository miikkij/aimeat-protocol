/**
 * @file assets/photo-place.js
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Whether a JPEG photo holds the place where it was taken: a latitude and a longitude in its
 *   Exif GPS part, or the same two in its XMP part. upload() stores a file as it is given, so it asks this
 *   to say in the console that such a photo went where everybody can read it.
 *
 *   ONLY THE METADATA IS READ. The parts of a JPEG before its picture data each carry their length, so the
 *   reading goes from one to the next and stops at the picture data, inside the first HEAD_BYTES of the
 *   file. A file that is cut, broken or no JPEG answers false, and nothing here throws.
 * @structure holdsPlace(file) → Promise<boolean>
 * @usage if (await holdsPlace(file)) console.warn('…');
 * @version-history
 *   v1.0.0 — 2026-12-25 — Initial (security review portion 57, decisions).
 */

/** How much of a file is read: a phone writes Exif first, and one part is at most 64 kB. */
const HEAD_BYTES = 512 * 1024;

/**
 * The first bytes of a file, or of base64 text (a data: address too).
 * @param {any} file
 * @returns {Promise<Uint8Array>}
 */
async function head(file) {
  if (typeof file !== 'string') return new Uint8Array(await file.slice(0, HEAD_BYTES).arrayBuffer());
  const start = file.startsWith('data:') ? file.indexOf(',') + 1 : 0;
  const text = file.slice(start, start + Math.ceil(HEAD_BYTES / 3) * 4).replace(/\s/g, '');
  return Uint8Array.from(atob(text.slice(0, text.length - (text.length % 4))), function (c) { return c.charCodeAt(0); });
}

/** The characters of some bytes, one for each. */
function chars(/** @type {Uint8Array} */ bytes, /** @type {number} */ from, /** @type {number} */ to) {
  let out = '';
  for (let i = from; i < to && i < bytes.length; i++) out += String.fromCharCode(bytes[i]);
  return out;
}

/**
 * Whether an Exif part names a latitude and a longitude. A camera with no position leaves the GPS part
 * out, leaves the two out, or writes them as zeros, and none of these is a place.
 * @param {DataView} tiff  from the byte order mark on; reading past its end throws, and holdsPlace() catches it
 * @returns {boolean}
 */
function exifPlace(tiff) {
  const little = tiff.getUint16(0) === 0x4949;
  const two = (/** @type {number} */ at) => tiff.getUint16(at, little);
  const four = (/** @type {number} */ at) => tiff.getUint32(at, little);
  /** Where the 4-byte value of a tag stands in the directory at `at`; 0 when the tag is not there. */
  const find = (/** @type {number} */ at, /** @type {number} */ tag) => {
    for (let i = 0, n = two(at); i < n; i++) if (two(at + 2 + i * 12) === tag) return at + 2 + i * 12 + 8;
    return 0;
  };
  const gps = find(four(4), 0x8825);
  if (!gps) return false;
  const lat = find(four(gps), 2), lon = find(four(gps), 4);
  if (!lat || !lon) return false;
  // Degrees, minutes and seconds, each a number over a number.
  const isSet = (/** @type {number} */ value) => {
    const at = four(value);
    return [0, 8, 16].some(function (i) { return four(at + i) !== 0 && four(at + i + 4) !== 0; });
  };
  return isSet(lat) || isSet(lon);
}

/** Whether an XMP part gives a latitude and a longitude, as an attribute or as an element. */
function xmpPlace(/** @type {string} */ xml) {
  return ['Latitude', 'Longitude'].every(function (name) {
    return new RegExp(':GPS' + name + '(?:\\s*=\\s*["\']|\\s*>)\\s*[^\\s"\'<]').test(xml);
  });
}

/**
 * @param {File|Blob|string} file  a File, a Blob, or base64 text
 * @returns {Promise<boolean>}
 */
export async function holdsPlace(file) {
  try {
    const bytes = await head(file);
    if (bytes[0] !== 0xff || bytes[1] !== 0xd8) return false;
    // Every part up to the picture data (0xda) is 0xff, its mark, and its length with these two bytes in it.
    for (let at = 2; at + 4 <= bytes.length && bytes[at] === 0xff && bytes[at + 1] !== 0xda;) {
      const from = at + 4, to = at + 2 + (bytes[at + 2] << 8 | bytes[at + 3]);
      if (to < from) return false;
      if (bytes[at + 1] === 0xe1) {
        const kind = chars(bytes, from, from + 28);
        if (kind.startsWith('Exif\0\0') && partPlace(bytes.subarray(from + 6, to))) return true;
        if (kind === 'http://ns.adobe.com/xap/1.0/' && xmpPlace(chars(bytes, from + 29, to))) return true;
      }
      at = to;
    }
  } catch (err) {
    // The upload does not depend on this answer: a file that cannot be read has no place to tell of.
    console.debug('[aimeat-assets] could not read the photo metadata:', err);
  }
  return false;
}

/** exifPlace() of some bytes; a broken Exif part does not stop the reading of the XMP part after it. */
function partPlace(/** @type {Uint8Array} */ part) {
  try {
    return exifPlace(new DataView(part.buffer, part.byteOffset, part.byteLength));
  } catch (err) {
    console.debug('[aimeat-assets] a photo has a broken Exif part:', err);
    return false;
  }
}
