/**
 * @file picture/shrink.js
 * @description The shrinking step of aimeat-picture: a picture decoded, drawn to a canvas no larger
 *   than maxSide on its long side, and encoded again until it is no larger than maxBytes.
 *
 *   THE LOCATION DATA IS REMOVED. Encoding through a canvas writes only the pixels: the EXIF block
 *   of a phone photo (GPS position, time, camera model) and every other metadata block are not in
 *   the result. The original bytes are never passed through, not even for a picture that is already
 *   small enough, so the answer of shrink() never carries the location of the original.
 *
 *   A PHONE PHOTO STANDS THE RIGHT WAY UP. A phone writes the pixels as the sensor saw them and an
 *   orientation tag beside them. The decode applies that tag (imageOrientation 'from-image'), so the
 *   pixels drawn are already turned, and the result needs no tag.
 *
 *   THE SIZE IS REACHED IN STEPS. The quality goes down first (0.85, 0.75, 0.65, 0.55), then the
 *   long side by 0.8 with the quality steps again, until the blob fits or the next side would be
 *   under 320 px; then the smallest attempt is the answer, and its bytes may be over maxBytes.
 * @structure shrink(file, opts) · madeByShrink(blob) · decodeImage · fit · draw · hasAlpha · encode
 * @usage const r = await AIMEAT.picture.shrink(file, { maxSide: 1200 }); // r.blob, r.width, r.height
 * @version-history
 *   v1.1.0 — 2026-12-25 — madeByShrink(): store() tells a blob made here from an original file
 *     (security review portion 57).
 *   v1.0.0 — 2026-12-20 — Initial (wish-kirjasto-kuvan-ottoon-pienennykseen-ja-tallennukseen).
 */
import { pictureError, isBlob } from './errors.js';

/** The long side a picture is held to unless the caller gives maxSide. */
const DEFAULT_MAX_SIDE = 1600;
/** The largest result unless the caller gives maxBytes. */
const DEFAULT_MAX_BYTES = 1000000;
/** The first quality tried unless the caller gives quality. */
const DEFAULT_QUALITY = 0.85;
/** The quality steps tried at each side, from the caller's quality down. */
const QUALITY_STEPS = [0.85, 0.75, 0.65, 0.55];
/** The factor the long side is multiplied by when the lowest quality is still too large. */
const SIDE_STEP = 0.8;
/** The shortest long side the steps go down to. */
const MIN_SIDE = 320;
/** The colour a transparent pixel gets in a format with no transparency (JPEG). */
const FLATTEN_COLOUR = '#ffffff';
/** The output types a caller may ask for. */
const TYPES = ['image/jpeg', 'image/webp', 'image/png'];

/** The blobs shrink() answered on this page: pixels only, no metadata. */
/** @type {WeakSet<Blob>} */
const made = new WeakSet();

/**
 * Whether shrink() made this blob. A copy of one is not known here, and is encoded again.
 * @param {Blob} blob
 * @returns {boolean}
 */
export function madeByShrink(blob) {
  return made.has(blob);
}

/**
 * @typedef {'image/jpeg'|'image/webp'|'image/png'} PictureType
 * @typedef {{ maxSide?: number, maxBytes?: number, type?: PictureType, quality?: number }} ShrinkOptions
 *   maxSide: the longest side in pixels, default 1600. maxBytes: the size the result is brought
 *   under, default 1 000 000. type: the output format; default JPEG, and PNG only for a PNG that
 *   has transparent pixels. quality: the first JPEG or WebP quality tried, 0 to 1, default 0.85.
 * @typedef {{ blob: Blob, width: number, height: number, type: string, bytes: number, scaled: boolean,
 *   original: { width: number, height: number, bytes: number, type: string } }} ShrinkResult
 *   blob: the encoded picture, with no metadata. width, height: its pixel size. type: its MIME type
 *   as the browser encoded it. bytes: blob.size. scaled: whether the pixel size changed.
 *   original: the size, bytes and type of the file that came in.
 * @typedef {{ image: CanvasImageSource, width: number, height: number, close: () => void }} Decoded
 */

/**
 * A positive number, or the default.
 * @param {unknown} value
 * @param {number} fallback
 * @returns {number}
 */
function positive(value, fallback) {
  return typeof value === 'number' && isFinite(value) && value > 0 ? value : fallback;
}

/**
 * Decode a picture with its orientation applied: createImageBitmap with imageOrientation
 * 'from-image', else an img element loaded from an object URL (a browser applies the orientation
 * tag to an img by default).
 * @param {Blob} file
 * @returns {Promise<Decoded>}
 */
async function decodeImage(file) {
  /** @type {unknown} */
  let first;
  if (typeof createImageBitmap === 'function') {
    try {
      const bitmap = await createImageBitmap(file, { imageOrientation: 'from-image' });
      return { image: bitmap, width: bitmap.width, height: bitmap.height, close: () => bitmap.close && bitmap.close() };
    } catch (e) {
      first = e;
    }
  }
  if (typeof Image !== 'function' || typeof URL === 'undefined' || typeof URL.createObjectURL !== 'function') {
    throw pictureError('AIMEAT.picture.shrink could not decode the picture', 'DECODE_FAILED', first);
  }
  const url = URL.createObjectURL(file);
  const img = new Image();
  try {
    await new Promise((resolve, reject) => {
      img.onload = resolve;
      img.onerror = () => reject(new Error('the img element did not load the picture'));
      img.src = url;
    });
  } catch (e) {
    URL.revokeObjectURL(url);
    throw pictureError('AIMEAT.picture.shrink could not decode the picture', 'DECODE_FAILED', first || e);
  }
  return { image: img, width: img.naturalWidth || img.width, height: img.naturalHeight || img.height, close: () => URL.revokeObjectURL(url) };
}

/**
 * The pixel size with the long side no longer than side and the aspect kept. A picture already
 * inside it keeps its size; it is never made larger.
 * @param {number} w
 * @param {number} h
 * @param {number} side
 * @returns {{ width: number, height: number }}
 */
export function fit(w, h, side) {
  const long = Math.max(w, h);
  if (long <= side) return { width: w, height: h };
  const scale = side / long;
  return { width: Math.max(1, Math.round(w * scale)), height: Math.max(1, Math.round(h * scale)) };
}

/**
 * Size the canvas and draw the picture on it. With flatten true the canvas is first filled with
 * white, so a transparent pixel encodes as white in a JPEG and not as black.
 * @param {HTMLCanvasElement} canvas
 * @param {CanvasRenderingContext2D} ctx
 * @param {Decoded} source
 * @param {{ width: number, height: number }} dims
 * @param {boolean} flatten
 */
function draw(canvas, ctx, source, dims, flatten) {
  canvas.width = dims.width;
  canvas.height = dims.height;
  ctx.clearRect(0, 0, dims.width, dims.height);
  if (flatten) {
    ctx.fillStyle = FLATTEN_COLOUR;
    ctx.fillRect(0, 0, dims.width, dims.height);
  }
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(source.image, 0, 0, dims.width, dims.height);
}

/**
 * Whether any pixel drawn on the canvas is not fully opaque.
 * @param {CanvasRenderingContext2D} ctx
 * @param {{ width: number, height: number }} dims
 * @returns {boolean}
 */
function hasAlpha(ctx, dims) {
  if (typeof ctx.getImageData !== 'function') return false;
  const data = ctx.getImageData(0, 0, dims.width, dims.height).data;
  for (let i = 3; i < data.length; i += 4) if (data[i] < 255) return true;
  return false;
}

/**
 * Encode the canvas.
 * @param {HTMLCanvasElement} canvas
 * @param {string} type
 * @param {number} quality
 * @returns {Promise<Blob>}
 */
function encode(canvas, type, quality) {
  return new Promise((resolve, reject) => {
    canvas.toBlob((blob) => {
      if (blob) resolve(blob);
      else reject(pictureError('AIMEAT.picture.shrink: the browser did not encode the picture as ' + type, 'ENCODE_FAILED'));
    }, type, quality);
  });
}

/**
 * The quality steps from the caller's quality down: the caller's own first, then each fixed step
 * below it.
 * @param {number} quality
 * @returns {number[]}
 */
function qualitySteps(quality) {
  return [quality, ...QUALITY_STEPS.filter((q) => q < quality)];
}

/**
 * Make a picture smaller: decoded with its orientation applied, drawn no larger than maxSide on the
 * long side, and encoded again until it is no larger than maxBytes (quality down first, then the
 * side by 0.8, down to a 320 px side).
 *
 * The result holds only pixels. Encoding through a canvas drops all metadata of the original file,
 * the GPS location of a phone photo included; the original bytes are never passed through.
 *
 * Throws an Error with code NOT_AN_IMAGE for a value that is not a Blob or a file whose type is
 * not an image type, DECODE_FAILED when the browser cannot decode it, and ENCODE_FAILED when the
 * browser answers no blob.
 * @param {Blob} file  a File from pick() or a drop, or any Blob of a picture
 * @param {ShrinkOptions} [opts]
 * @returns {Promise<ShrinkResult>}
 */
export async function shrink(file, opts) {
  if (!isBlob(file)) throw pictureError('AIMEAT.picture.shrink needs a File or a Blob', 'NOT_AN_IMAGE');
  const inType = String(file.type || '').toLowerCase();
  if (inType && !inType.startsWith('image/')) {
    throw pictureError('AIMEAT.picture.shrink: the file is not a picture (' + inType + ')', 'NOT_AN_IMAGE');
  }
  const o = opts || {};
  const maxSide = positive(o.maxSide, DEFAULT_MAX_SIDE);
  const maxBytes = positive(o.maxBytes, DEFAULT_MAX_BYTES);
  const quality = Math.min(1, positive(o.quality, DEFAULT_QUALITY));

  const source = await decodeImage(file);
  const canvas = /** @type {HTMLCanvasElement} */ (document.createElement('canvas'));
  try {
    const sw = source.width;
    const sh = source.height;
    if (!sw || !sh) throw pictureError('AIMEAT.picture.shrink: the picture has no pixels', 'DECODE_FAILED');
    const ctx = /** @type {CanvasRenderingContext2D|null} */ (canvas.getContext('2d'));
    if (!ctx) throw pictureError('AIMEAT.picture.shrink: the browser gave no 2D canvas', 'ENCODE_FAILED');

    let side = Math.min(maxSide, Math.max(sw, sh));
    let dims = fit(sw, sh, side);
    /** @type {string} */
    let type;
    if (o.type && TYPES.includes(o.type)) {
      type = o.type;
    } else {
      draw(canvas, ctx, source, dims, false);
      type = inType === 'image/png' && hasAlpha(ctx, dims) ? 'image/png' : 'image/jpeg';
    }
    // PNG has no quality setting, so one attempt per side.
    const steps = type === 'image/png' ? [1] : qualitySteps(quality);

    /** @type {{ blob: Blob, dims: { width: number, height: number } }|null} */
    let best = null;
    for (;;) {
      draw(canvas, ctx, source, dims, type === 'image/jpeg');
      for (const q of steps) {
        const blob = await encode(canvas, type, q);
        if (!best || blob.size < best.blob.size) best = { blob, dims };
        if (blob.size <= maxBytes) return answer({ blob, dims }, type, file, sw, sh);
      }
      const next = Math.floor(side * SIDE_STEP);
      if (next < MIN_SIDE) break;
      side = next;
      dims = fit(sw, sh, side);
    }
    return answer(/** @type {{ blob: Blob, dims: { width: number, height: number } }} */ (best), type, file, sw, sh);
  } finally {
    source.close();
    // A zero-size canvas gives its pixel memory back at once (Safari keeps it otherwise).
    canvas.width = 0;
    canvas.height = 0;
  }
}

/**
 * The answer of shrink() for the attempt chosen.
 * @param {{ blob: Blob, dims: { width: number, height: number } }} chosen
 * @param {string} type
 * @param {Blob} file
 * @param {number} sw
 * @param {number} sh
 * @returns {ShrinkResult}
 */
function answer(chosen, type, file, sw, sh) {
  const { blob, dims } = chosen;
  made.add(blob);
  return {
    blob,
    width: dims.width,
    height: dims.height,
    type: blob.type || type,
    bytes: blob.size,
    scaled: dims.width !== sw || dims.height !== sh,
    original: { width: sw, height: sh, bytes: file.size, type: file.type || '' },
  };
}
