/**
 * @file src/services/content/internal/extract-image.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What a picture says about itself, read with exifr from its EXIF, IPTC, XMP and ICC
 *   segments and, for PNG, from the IHDR chunk: size, bit depth, colour, camera, exposure, the times
 *   it was taken and changed, the software, a GPS position when one is present, the creator and
 *   rights fields, an existing alt text, and the IPTC DigitalSourceType that provenance-read.ts maps
 *   to an AI verdict (types.ts ImageFacts).
 *
 *   exifr runs with reviveValues and translateValues off, so dates stay as the camera wrote them
 *   ("2024:05:01 12:00:00") and enumerations stay numbers. The dates are then rewritten to ISO 8601
 *   here, with the zone when an OffsetTime tag carries one, and without a zone otherwise, because a
 *   camera's local time with no offset is not a UTC instant.
 *
 *   A failure in exifr is recorded in `errors.exif` and the picture still gets its format and its
 *   size from the IHDR chunk or from sniffImage (services/ai/openrouter.ts).
 *
 *   exifr RUNS IN A WORKER under the time and memory limits of media-read-bounded.ts
 *   (content_class.media_read_seconds, content_class.media_read_memory_mb). Past a limit the picture
 *   keeps its format and size, and `errors.exif` names the limit and the setting. A PNG colour profile
 *   that unpacks past half the memory limit is not read (`errors.icc`); the rest of the PNG is.
 * @structure EXIF_READ · iccRefusedText · readImageFacts · opensAsSvg · readSvgFacts · svgRootAttributes · svgTitle · svgMetadata · svgLength · webpMetadataAsJpeg · app1 · pngHeader · isoOf
 * @usage const { facts, digitalSourceType, software, errors } = await readImageFacts(bytes, 'image/png');
 * @version-history
 *   2026-12-23 — An SVG's root attributes, viewBox and metadata block are read only so far, because this
 *     read runs on the node's one event loop: 32 MB of numbers in a viewBox took 1.9 s (security review
 *     portion 41, F-773fee768a). The value-to-string reader is meta-text.ts, shared with the PDF.
 *   2026-11-01 — exifr runs in a worker under a time and a memory limit, and only the values in EXIF_READ
 *     come back; a PNG colour profile that unpacks past half the memory limit is passed by
 *     (secaudit2026oct31w2 round 12: readImageFacts:exifr-heif-zero-length-box-unbounded-loop,
 *     exifr-icc-mluc-unbounded-entry-loop, exifr-png-iccp-inflate-unbounded-output,
 *     exifr-tiff-value-count-aliasing-amplification). The facts of a picture within the limits are the same.
 *   2026-10-27 — readSvgFacts finds the <svg>, <title> and <metadata> tags in one pass with indexOf, and
 *     reads the AI mark and the creator tool with bounded runs that cannot overlap, from the first 1 MB
 *     of the metadata block; the old patterns rescanned the file per unclosed tag and tried every split
 *     of a whitespace run on the shared event loop. The facts read are the same (secaudit2026oct26).
 *     exifr parses a picture's XMP packet only when xmp-shape.ts finds it well-formed and of normal
 *     depth; another packet is recorded in errors.xmp and not read.
 *   v1.2.1 — 2026-10-22 — The SVG sniff skips leading comments with indexOf (opensAsSvg) instead of a
 *     regex that backtracked exponentially on repeated "--><!--" (CodeQL js/redos, alert 1760).
 *   v1.2.0 — 2026-10-21 — SVG: its size, title and the XMP in <metadata> are read (readSvgFacts), with no
 *     exifr and no error. The other 112 pictures with "Unknown file format" on aimeat.io were SVG.
 *   v1.1.0 — 2026-10-21 — WebP: its EXIF and XMP chunks are read (webpMetadataAsJpeg), and a WebP with
 *     neither gets no error. 349 of 1157 pictures on aimeat.io were WebP and all got "Unknown file format".
 *   v1.0.0 — 2026-10-20 — Initial.
 */
import { sniffImage } from '../../ai/openrouter.js';
import { xmpIsBounded } from './xmp-shape.js';
import { DEFAULT_MEDIA_READ_LIMITS, readExifrBounded, type MediaReadLimits } from './media-read-bounded.js';
import { metaText as textOf } from './meta-text.js';
import type { ImageFacts } from '../../content-record/types.js';

type Seg = Record<string, unknown>;

/**
 * Every exifr segment and key readImageFacts reads. Only these cross back from the worker, so a
 * file whose tags repeat the same bytes many times costs the node's thread no more than the values
 * read here. A new fact that reads another key adds it here.
 */
const EXIF_READ = {
  ifd0: ['ImageWidth', 'ImageHeight', 'BitsPerSample', 'Orientation', 'Make', 'Model', 'Software', 'ModifyDate', 'Artist', 'Copyright', 'ImageDescription'],
  exif: ['ExifImageWidth', 'ExifImageHeight', 'ColorSpace', 'LensModel', 'BodySerialNumber', 'ISO', 'FNumber', 'ExposureTime', 'FocalLength', 'Flash',
    'DateTimeOriginal', 'OffsetTimeOriginal', 'CreateDate', 'OffsetTimeDigitized', 'OffsetTime'],
  gps: ['latitude', 'longitude', 'GPSAltitude', 'GPSAltitudeRef'],
  iptc: ['Byline', 'CopyrightNotice', 'Credit', 'ObjectName', 'Headline', 'Caption', 'DigitalSourceType'],
  icc: ['ColorSpaceData', 'ProfileDescription'],
  ihdr: ['ImageWidth', 'ImageHeight', 'BitDepth', 'Description'],
  dc: ['creator', 'rights', 'title', 'description'],
  // The raw XMP packet of the first read is a string and comes back whole.
  xmp: ['CreatorTool', 'CreateDate', 'ModifyDate'],
  photoshop: ['DateCreated', 'Credit', 'Headline'],
  Iptc4xmpCore: ['AltTextAccessibility', 'DigitalSourceType'],
  Iptc4xmpExt: ['DigitalSourceType'],
  aux: ['Lens', 'SerialNumber'],
  tiff: ['BitsPerSample', 'Orientation', 'Make', 'Model'],
  exifEX: ['LensModel'],
  xmpRights: ['UsageTerms'],
} as const;

/** errors.icc when a PNG's colour profile inflates past half the memory limit. */
function iccRefusedText(limits: MediaReadLimits): string {
  return `The colour profile unpacks to more than ${limits.memoryMb / 2} MB, half the memory limit, so it was not read. The operator can raise content_class.media_read_memory_mb.`;
}

const PNG_SIG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

/** PNG colour type to a colour space name (PNG spec 11.2.2). */
const PNG_COLOR: Record<number, string> = { 0: 'Gray', 2: 'RGB', 3: 'Indexed', 4: 'GrayAlpha', 6: 'RGBA' };

/** EXIF ColorSpace values. */
const EXIF_COLOR: Record<number, string> = { 1: 'sRGB', 2: 'Adobe RGB', 65535: 'Uncalibrated' };

/** Width, height, bit depth and colour type from a PNG's IHDR chunk, read from the bytes. */
function pngHeader(b: Buffer): { width: number; height: number; bitDepth: number; colorType: number } | null {
  if (b.length < 29 || !b.subarray(0, 8).equals(PNG_SIG) || b.toString('latin1', 12, 16) !== 'IHDR') return null;
  return { width: b.readUInt32BE(16), height: b.readUInt32BE(20), bitDepth: b[24], colorType: b[25] };
}

const num = (v: unknown): number | undefined => (typeof v === 'number' && Number.isFinite(v) ? v : undefined);

/**
 * An EXIF or XMP date as ISO 8601. "2024:05:01 12:00:00" with offset "+03:00" gives
 * "2024-05-01T12:00:00+03:00"; without an offset the zone is left off. An XMP date that is already
 * ISO is returned as it is. A value that does not parse is returned trimmed.
 */
function isoOf(v: unknown, offset?: unknown): string | undefined {
  if (v instanceof Date) return Number.isNaN(v.getTime()) ? undefined : v.toISOString();
  const s = textOf(v);
  if (!s) return undefined;
  const m = /^(\d{4})[:-](\d{2})[:-](\d{2})[ T](\d{2}):(\d{2})(?::(\d{2}))?(\.\d+)?(Z|[+-]\d{2}:?\d{2})?$/.exec(s);
  if (!m) return s;
  const zone = m[8] ?? (typeof offset === 'string' && /^[+-]\d{2}:\d{2}$/.test(offset.trim()) ? offset.trim() : '');
  return `${m[1]}-${m[2]}-${m[3]}T${m[4]}:${m[5]}:${m[6] ?? '00'}${m[7] ?? ''}${zone}`;
}

/** Exposure time as a photographer writes it: "1/250" under a second, "2" or "2.5" above. */
function exposureTimeOf(v: unknown): string | undefined {
  const n = num(v);
  if (n === undefined || n <= 0) return undefined;
  if (n >= 1) return String(Math.round(n * 10) / 10);
  return `1/${Math.round(1 / n)}`;
}

/** The EXIF Flash value as words: bit 0 says whether it fired. */
function flashOf(v: unknown): string | undefined {
  const n = num(v);
  if (n === undefined) return textOf(v);
  return (n & 1) ? 'fired' : 'did not fire';
}

const nonEmpty = <T extends object>(o: T): T | undefined =>
  (Object.values(o).some(v => v !== undefined) ? o : undefined);

/** Drops undefined keys so the facts record carries only what was read. */
function compact<T extends object>(o: T): T {
  for (const k of Object.keys(o) as Array<keyof T>) if (o[k] === undefined) delete o[k];
  return o;
}

/** A length attribute of the <svg> element as a number of pixels; a percent or an em has none. */
function svgLength(v: string | undefined): number | undefined {
  const m = v ? /^\s*([\d.]+)\s*(px)?\s*$/i.exec(v) : null;
  return m ? Math.round(Number(m[1])) : undefined;
}

/** How much of the <metadata> block the AI mark and the creator tool are looked for in. An XMP packet is a few kilobytes. */
const SVG_XMP_MAX = 256 * 1024;
/** How much of the <svg> element's own attributes is read. Its size and its namespaces take some hundred characters. */
const SVG_ROOT_MAX = 16 * 1024;
/** A viewBox is four numbers. */
const VIEW_BOX_MAX = 200;

/*
 * The three tags below are found with a literal search and indexOf, in one pass. They give what the
 * patterns `<svg\b([^>]*)>`, `<title[^>]*>([^<]{1,300})<\/title>` and `<metadata[^>]*>([\s\S]*?)<\/metadata>`
 * (case-insensitive) gave, but a backtracking engine ran each of those to the end of the file once
 * for every opening that never closed, and this runs on the shared event loop for every stored SVG
 * (secaudit2026oct26, readImageFacts:superlinear-svg-and-xmp-patterns-on-arrival).
 */

/** The attribute text of the first `<svg` element that closes, or '' when none does. */
function svgRootAttributes(svg: string): string {
  const open = /<svg\b/gi.exec(svg);
  if (!open) return '';
  const end = svg.indexOf('>', open.index + 4);
  return end < 0 ? '' : svg.slice(open.index + 4, Math.min(end, open.index + 4 + SVG_ROOT_MAX));
}

/** The text of the first `<title ...>text</title>` whose text is 1 to 300 characters with no '<'. */
function svgTitle(svg: string): string | undefined {
  const opens = /<title/gi;
  for (let m = opens.exec(svg); m; m = opens.exec(svg)) {
    const gt = svg.indexOf('>', m.index + 6);
    if (gt < 0) return undefined;
    const lt = svg.indexOf('<', gt + 1);
    if (lt < 0) return undefined;
    const length = lt - gt - 1;
    if (length >= 1 && length <= 300 && svg.slice(lt, lt + 8).toLowerCase() === '</title>') return svg.slice(gt + 1, lt);
    // Every opening before `gt` closes at the same '>' and fails the same way.
    opens.lastIndex = gt + 1;
  }
  return undefined;
}

/** The content of the first `<metadata ...>` block that closes, or '' when none does. */
function svgMetadata(svg: string): string {
  const open = /<metadata/gi.exec(svg);
  if (!open) return '';
  const gt = svg.indexOf('>', open.index + 9);
  if (gt < 0) return '';
  const close = /<\/metadata>/gi;
  close.lastIndex = gt + 1;
  const end = close.exec(svg);
  // A later opening has a later '>', so it finds no closing tag either.
  return end ? svg.slice(gt + 1, end.index) : '';
}

/**
 * What an SVG says about itself: its size (width and height, else the viewBox), its <title>, and
 * the IPTC DigitalSourceType and dc:title an XMP packet in its <metadata> carries.
 */
export function readSvgFacts(svg: string): { facts: ImageFacts; digitalSourceType?: string; software?: string; errors: Record<string, string> } {
  const facts: ImageFacts = { format: 'svg+xml' };
  const root = svgRootAttributes(svg);
  const attr = (name: string) => new RegExp(`\\s${name}\\s*=\\s*["']([^"']*)["']`, 'i').exec(root)?.[1];
  let width = svgLength(attr('width'));
  let height = svgLength(attr('height'));
  const box = attr('viewBox')?.trim().slice(0, VIEW_BOX_MAX).split(/[\s,]+/).map(Number);
  if ((!width || !height) && box?.length === 4 && box.every(Number.isFinite)) { width = width ?? Math.round(box[2]); height = height ?? Math.round(box[3]); }
  if (width) facts.width = width;
  if (height) facts.height = height;
  const title = svgTitle(svg)?.trim();
  if (title) facts.title = title;
  const meta = svgMetadata(svg).slice(0, SVG_XMP_MAX);
  // Bounded runs that cannot overlap: a value is one run up to its delimiter, trimmed afterwards.
  // The run is short because it is tried once per name: a block that repeats the name costs the product.
  const dst = /DigitalSourceType(?:\s*=\s*["']([^"']{1,300})["']|>\s*([^<\s]{1,300})\s*<)/i.exec(meta);
  const tool = /CreatorTool(?:\s*=\s*["']([^"']{1,300})["']|>([^<]{1,300})<)/i.exec(meta);
  return {
    facts, errors: {},
    ...(dst ? { digitalSourceType: (dst[1] ?? dst[2]).trim() } : {}),
    ...(tool ? { software: (tool[1] ?? tool[2]).trim() } : {}),
  };
}

/** One JPEG APP1 segment: its marker, its length (the two length bytes included) and its payload. */
function app1(payload: Buffer): Buffer | null {
  if (payload.length + 2 > 0xffff) return null;
  const head = Buffer.from([0xff, 0xe1, 0, 0]);
  head.writeUInt16BE(payload.length + 2, 2);
  return Buffer.concat([head, payload]);
}

/**
 * A WebP's EXIF and XMP chunks as a JPEG holding only those segments, which exifr reads; null when
 * the WebP carries neither. RIFF chunks: a four-character id, a little-endian size, the data, padded
 * to an even length.
 */
export function webpMetadataAsJpeg(webp: Buffer): Buffer | null {
  const segments: Buffer[] = [];
  for (let at = 12; at + 8 <= webp.length;) {
    const id = webp.toString('latin1', at, at + 4);
    const size = webp.readUInt32LE(at + 4);
    const data = webp.subarray(at + 8, Math.min(webp.length, at + 8 + size));
    if (id === 'EXIF') {
      // Some writers keep the JPEG "Exif\0\0" prefix in the chunk, others start at the TIFF header.
      const tiff = data.toString('latin1', 0, 6) === 'Exif\0\0' ? data.subarray(6) : data;
      const seg = app1(Buffer.concat([Buffer.from('Exif\0\0', 'latin1'), tiff]));
      if (seg) segments.push(seg);
    } else if (id === 'XMP ') {
      const seg = app1(Buffer.concat([Buffer.from('http://ns.adobe.com/xap/1.0/\0', 'latin1'), data]));
      if (seg) segments.push(seg);
    }
    at += 8 + size + (size % 2);
  }
  if (!segments.length) return null;
  return Buffer.concat([Buffer.from([0xff, 0xd8]), ...segments, Buffer.from([0xff, 0xd9])]);
}

/**
 * True when the text opens as an SVG document: an optional XML declaration, any number of comments,
 * then `<svg`. The comments are skipped with indexOf, because a regex with a repeated lazy comment
 * group backtracks exponentially on "<!--" followed by many "--><!--" (CodeQL js/redos).
 * @param {string} head - The first bytes of the file as text.
 * @returns {boolean}
 */
function opensAsSvg(head: string): boolean {
  let rest = head.replace(/^\s*<\?xml[^>]*>/i, '');
  for (;;) {
    rest = rest.trimStart();
    if (!rest.startsWith('<!--')) break;
    const end = rest.indexOf('-->', 4);
    if (end < 0) return false;
    rest = rest.slice(end + 3);
  }
  return /^<svg[\s>]/i.test(rest);
}

/**
 * The facts a picture carries about itself.
 * @param {Buffer} bytes - The file.
 * @param {string} mimeType - Its MIME type; the format is the subtype ("png", "jpeg").
 * @param {MediaReadLimits} [limits] - The time and memory limits of the exifr read; the defaults when left out.
 * @returns {Promise<{facts: ImageFacts, digitalSourceType?: string, software?: string, errors: Record<string, string>}>}
 */
export async function readImageFacts(bytes: Buffer, mimeType: string, limits: MediaReadLimits = DEFAULT_MEDIA_READ_LIMITS): Promise<{
  facts: ImageFacts; digitalSourceType?: string; software?: string; errors: Record<string, string>;
}> {
  const errors: Record<string, string> = {};
  const mime = (mimeType || '').toLowerCase().split(';')[0].trim();
  // An SVG is XML, which exifr does not read: its size, title and any XMP in <metadata> are read here.
  if (mime === 'image/svg+xml' || opensAsSvg(bytes.toString('utf8', 0, 2048))) {
    return readSvgFacts(bytes.toString('utf8'));
  }
  const sniff = sniffImage(bytes);
  const format = (mime.startsWith('image/') ? mime.slice(6) : sniff.mime?.slice(6)) || undefined;

  let out: Record<string, Seg> = {};
  // exifr does not read WebP. Its EXIF and XMP chunks are handed over as a JPEG that holds only
  // those two segments; a WebP that has neither is read for its size only, with no error.
  const isWebp = bytes.length >= 12 && bytes.toString('latin1', 0, 4) === 'RIFF' && bytes.toString('latin1', 8, 12) === 'WEBP';
  const source = isWebp ? webpMetadataAsJpeg(bytes) : bytes;
  if (source) try {
    const options = {
      tiff: true, ifd0: true, exif: true, gps: true, iptc: true, xmp: true, icc: true, ihdr: true,
      mergeOutput: false, reviveValues: false, translateValues: false, translateKeys: true,
    };
    // exifr runs in a worker under the time and memory limits (media-read-bounded.ts), and only the
    // values read below (EXIF_READ) come back.
    // The XMP packet comes out raw first, and exifr parses it only when its shape keeps exifr's
    // element search linear (xmp-shape.ts; secaudit2026oct26). A well-formed packet is then read
    // with the same options as before, so its facts are the same.
    let got = await readExifrBounded(source, { ...options, xmp: { parse: false } }, EXIF_READ, limits);
    if (got.iccRefused) errors.icc = iccRefusedText(limits);
    let parsed: unknown = got.parsed;
    const raw = parsed && typeof parsed === 'object' ? (parsed as { xmp?: unknown }).xmp : undefined;
    if (typeof raw === 'string' && raw) {
      if (xmpIsBounded(raw)) {
        got = await readExifrBounded(source, options, EXIF_READ, limits);
        parsed = got.parsed;
      } else {
        delete (parsed as { xmp?: unknown }).xmp;
        errors.xmp = 'The XMP metadata is not well-formed XML, so it was not read.';
      }
    }
    if (parsed && typeof parsed === 'object') out = parsed as Record<string, Seg>;
  } catch (err) {
    errors.exif = (err as Error).message || String(err);
  }

  const seg = (name: keyof typeof EXIF_READ): Seg => (out[name] && typeof out[name] === 'object' ? out[name] : {});
  const ifd0 = seg('ifd0');
  const exif = seg('exif');
  const gps = seg('gps');
  const iptc = seg('iptc');
  const icc = seg('icc');
  const ihdr = seg('ihdr');
  const dc = seg('dc');
  const xmp = seg('xmp');
  const photoshop = seg('photoshop');
  const core = seg('Iptc4xmpCore');
  const ext = seg('Iptc4xmpExt');
  const aux = seg('aux');
  const tiffXmp = seg('tiff');
  const exifXmp = seg('exifEX');
  const rights = seg('xmpRights');

  const png = pngHeader(bytes);
  const width = png?.width ?? num(exif.ExifImageWidth) ?? num(ifd0.ImageWidth) ?? num(ihdr.ImageWidth) ?? sniff.width;
  const height = png?.height ?? num(exif.ExifImageHeight) ?? num(ifd0.ImageHeight) ?? num(ihdr.ImageHeight) ?? sniff.height;

  const bits = ifd0.BitsPerSample ?? tiffXmp.BitsPerSample;
  const bitDepth = png?.bitDepth ?? num(ihdr.BitDepth)
    ?? (Array.isArray(bits) ? num(bits[0]) : num(bits) ?? (typeof bits === 'string' ? Number.parseInt(bits, 10) || undefined : undefined));

  const colorSpace = png ? PNG_COLOR[png.colorType]
    : (num(exif.ColorSpace) !== undefined ? EXIF_COLOR[num(exif.ColorSpace)!] : undefined) ?? textOf(icc.ColorSpaceData);

  const software = textOf(ifd0.Software) ?? textOf(xmp.CreatorTool);

  const facts: ImageFacts = compact({
    format,
    width,
    height,
    bitDepth,
    colorSpace,
    iccProfile: textOf(icc.ProfileDescription),
    orientation: num(ifd0.Orientation) ?? num(tiffXmp.Orientation),
    camera: nonEmpty(compact({
      make: textOf(ifd0.Make) ?? textOf(tiffXmp.Make),
      model: textOf(ifd0.Model) ?? textOf(tiffXmp.Model),
      lens: textOf(exif.LensModel) ?? textOf(aux.Lens) ?? textOf(exifXmp.LensModel),
      serial: textOf(exif.BodySerialNumber) ?? textOf(aux.SerialNumber),
    })),
    exposure: nonEmpty(compact({
      iso: num(exif.ISO) ?? (Array.isArray(exif.ISO) ? num(exif.ISO[0]) : undefined),
      fNumber: num(exif.FNumber),
      exposureTime: exposureTimeOf(exif.ExposureTime),
      focalLength: num(exif.FocalLength),
      flash: flashOf(exif.Flash),
    })),
    takenAt: isoOf(exif.DateTimeOriginal, exif.OffsetTimeOriginal) ?? isoOf(photoshop.DateCreated),
    createdAt: isoOf(exif.CreateDate, exif.OffsetTimeDigitized) ?? isoOf(xmp.CreateDate),
    modifiedAt: isoOf(ifd0.ModifyDate, exif.OffsetTime) ?? isoOf(xmp.ModifyDate),
    software,
    gps: num(gps.latitude) !== undefined && num(gps.longitude) !== undefined
      ? compact({
        lat: num(gps.latitude)!,
        lon: num(gps.longitude)!,
        altitude: num(gps.GPSAltitude) !== undefined ? (gps.GPSAltitudeRef === 1 ? -num(gps.GPSAltitude)! : num(gps.GPSAltitude)) : undefined,
      })
      : undefined,
    creator: textOf(dc.creator) ?? textOf(ifd0.Artist) ?? textOf(iptc.Byline),
    copyright: textOf(dc.rights) ?? textOf(ifd0.Copyright) ?? textOf(iptc.CopyrightNotice) ?? textOf(rights.UsageTerms),
    credit: textOf(photoshop.Credit) ?? textOf(iptc.Credit),
    title: textOf(dc.title) ?? textOf(iptc.ObjectName) ?? textOf(photoshop.Headline) ?? textOf(iptc.Headline),
    description: textOf(dc.description) ?? textOf(ifd0.ImageDescription) ?? textOf(iptc.Caption) ?? textOf(ihdr.Description),
    altText: textOf(core.AltTextAccessibility),
  });

  const digitalSourceType = textOf(ext.DigitalSourceType) ?? textOf(core.DigitalSourceType) ?? textOf(iptc.DigitalSourceType);
  const result: { facts: ImageFacts; digitalSourceType?: string; software?: string; errors: Record<string, string> } = { facts, errors };
  if (digitalSourceType) result.digitalSourceType = digitalSourceType;
  if (software) result.software = software;
  return result;
}
