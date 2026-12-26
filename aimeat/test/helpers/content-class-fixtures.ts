/**
 * @file test/helpers/content-class-fixtures.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The files the content class suite stores: a PNG marked as made by a model, a HEIF whose box
 *   walk never ends, and an invoice as a PDF with a text layer. Made in code, so each says what it holds.
 * @structure aiMarkedPng · heifZeroBox · invoicePdf
 * @usage import { invoicePdf } from './helpers/content-class-fixtures.js'; const pdf = await invoicePdf();
 * @version-history
 *   v1.0.0 — 2026-12-23 — Moved from e2e-content-class.ts, unchanged.
 */
import { createRequire } from 'node:module';
import { deflateSync, crc32 } from 'node:zlib';
import { buildXmp } from '../../src/services/provenance-embed/internal/xmp.js';
import { markPng } from '../../src/services/provenance-embed/internal/raster.js';

function chunk(type: string, data: Buffer): Buffer {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const td = Buffer.concat([Buffer.from(type, 'latin1'), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(td) >>> 0);
  return Buffer.concat([len, td, crc]);
}

/** A 24 × 16 RGB PNG carrying the node's own XMP that says a model made it. */
export function aiMarkedPng(): Buffer {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(24, 0); ihdr.writeUInt32BE(16, 4); ihdr[8] = 8; ihdr[9] = 2;
  const raw = Buffer.alloc((24 * 3 + 1) * 16, 0x80);
  for (let y = 0; y < 16; y++) raw[y * (24 * 3 + 1)] = 0;
  const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr), chunk('IDAT', deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
  const xmp = buildXmp({ digitalSourceType: 'http://cv.iptc.org/newscodes/digitalsourcetype/trainedAlgorithmicMedia',
    description: 'Made by an AI model.', records: [], markedAt: '2026-10-20T00:00:00Z', tool: 'AIMEAT e2e' });
  return markPng(png, xmp, 'Made by an AI model.');
}

/**
 * A HEIF that exifr opens, whose second top-level box declares length 0: exifr's box walk stays on
 * that offset until the media read time limit ends it (services/content/internal/media-read-bounded.ts).
 */
export function heifZeroBox(): Buffer {
  const ftyp = Buffer.alloc(24);
  ftyp.writeUInt32BE(24, 0);
  ftyp.write('ftypheic', 4, 'latin1');
  ftyp.write('mif1heic', 16, 'latin1');
  const box = Buffer.alloc(16);
  box.write('free', 4, 'latin1');
  return Buffer.concat([ftyp, box, Buffer.alloc(64)]);
}

/** A one-page invoice with Title and Author in its Info dictionary and a text layer. */
export async function invoicePdf(): Promise<Buffer> {
  const PDFDocument = createRequire(import.meta.url)('pdfkit');
  return new Promise((resolve) => {
    const doc = new PDFDocument({ info: { Title: 'Lasku 2026-041', Author: 'Acme Oy' } });
    const parts: Buffer[] = [];
    doc.on('data', (c: Buffer) => parts.push(c));
    doc.on('end', () => resolve(Buffer.concat(parts)));
    doc.text('LASKU / INVOICE 2026-041');
    doc.text('Myyjä: Acme Oy. Eräpäivä: 2026-10-31. Yhteensä: 248,00 EUR.');
    doc.end();
  });
}
