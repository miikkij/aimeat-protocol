/**
 * @file print/qr.js
 * @description A QR code as a picture's address: what a label, a poster or a page shows so that a phone
 *   opens the same thing. The code itself is made by the `qrcode` package, which the node also uses for
 *   its two-step sign-in, so no app writes an encoder of its own.
 *
 *   IT IS A PNG at a whole number of pixels per square, black on white with the empty margin a scanner
 *   needs, whatever the page's colours are. A PNG data address works in an <img>, in a print block and
 *   in a file to download.
 * @structure qr(text, { size }) → data:image/png address
 * @usage img.src = AIMEAT.print.qr(location.href);
 * @version-history
 *   v1.1.0 - 2026-12-24 - Initial (wish-atelier-taso-2-tietomalli-ensin-komponentit-siihen-kytkettyn).
 */
// The encoder alone: the package's entry also carries its own drawing, and its types carry Node's into this program.
import qrcode from 'qrcode/lib/core/qrcode.js';

/** The empty squares around a code that ISO/IEC 18004 asks for. */
const QUIET = 4;
const SIZE = { fallback: 512, min: 64, max: 2048 };

/**
 * @param {string} text  what the phone reads, usually a whole https address
 * @param {{ size?: number }} [opts]  the least width of the picture in pixels (512)
 * @returns {string}
 */
export function qr(text, opts) {
  const words = String(text == null ? '' : text);
  if (!words) throw new RangeError('AIMEAT.print.qr(text): the text is empty, so there is nothing for a phone to read.');
  let code;
  try { code = qrcode.create(words, { errorCorrectionLevel: 'M' }); } catch (e) {
    throw new RangeError('AIMEAT.print.qr(text): ' + words.length + ' characters do not fit in a QR code. Use a shorter address.', { cause: e });
  }
  const count = code.modules.size;
  const asked = Math.min(SIZE.max, Math.max(SIZE.min, Number(opts && opts.size) || SIZE.fallback));
  const step = Math.max(1, Math.ceil(asked / (count + 2 * QUIET)));
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = step * (count + 2 * QUIET);
  const g = /** @type {CanvasRenderingContext2D} */ (canvas.getContext('2d'));
  g.fillStyle = '#ffffff';
  g.fillRect(0, 0, canvas.width, canvas.height);
  g.fillStyle = '#000000';
  for (let y = 0; y < count; y++) {
    for (let x = 0; x < count; x++) if (code.modules.get(y, x)) g.fillRect((x + QUIET) * step, (y + QUIET) * step, step, step);
  }
  return canvas.toDataURL('image/png');
}
