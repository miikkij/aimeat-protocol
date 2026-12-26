/**
 * @file test/unit/pdf-filters-chunked.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The ASCII85 and ASCIIHex decoders of the PDF decode budget stop at the limit while they
 *   decode (pdf-filters.ts). They held the whole output in a JavaScript array and handed it to the
 *   counter once at the end, so a Flate stream of `z` characters under ASCII85 grew four times in the
 *   array before the limit was looked at. Each decoder now hands its output on in chunks and stops
 *   when the counter says the limit is passed. An ordinary ASCII85 or ASCIIHex stream decodes to the
 *   same bytes as before.
 * @version-history
 *   v1.0.0 — 2026-12-13 — Initial: the PDF decode budget's ASCII85 and ASCIIHex decoders hold their
 *     whole output without the limit.
 */
import { describe, it, expect } from 'vitest';
import { deflateSync } from 'node:zlib';
import { decodeMeasure } from '../../src/services/file-text/internal/pdf-filters.js';

const MB = 1024 * 1024;
/** The chunk the decoders hand on; a count may pass the limit by at most this much. */
const CHUNK = 64 * 1024;

/** ASCII85 as a PDF writes it: `z` for a group of four zero bytes, `~>` at the end. */
function a85Encode(input: Buffer): Buffer {
  let out = '';
  for (let i = 0; i < input.length; i += 4) {
    const n = Math.min(4, input.length - i);
    let v = 0;
    for (let j = 0; j < 4; j++) v = v * 256 + (j < n ? input[i + j]! : 0);
    if (n === 4 && v === 0) { out += 'z'; continue; }
    const digits: string[] = [];
    for (let j = 0; j < 5; j++) { digits.unshift(String.fromCharCode((v % 85) + 33)); v = Math.floor(v / 85); }
    out += digits.slice(0, n + 1).join('');
    if ((i / 4) % 16 === 15) out += '\n';
  }
  return Buffer.from(out + '~>', 'latin1');
}

/** 300 kB of letters with runs of zero bytes, as a stored (level 0) zlib stream, so the bytes stay as they are. */
function storedPayload(): { raw: Buffer; zlib: Buffer } {
  const raw = Buffer.alloc(300 * 1024);
  for (let i = 0; i < raw.length; i++) raw[i] = (i >> 6) % 3 === 0 ? 0 : 0x61 + (i % 26);
  return { raw, zlib: deflateSync(raw, { level: 0 }) };
}

describe('a decoder stops at the limit', () => {
  it('ASCII85 after Flate: 1 MB of z characters is not decoded to 4 MB before the limit is looked at', async () => {
    const data = deflateSync(Buffer.alloc(MB, 0x7a));
    const got = await decodeMeasure(data, ['flate', 'a85'], MB);
    expect(got.length).toBeGreaterThan(MB);
    expect(got.length).toBeLessThanOrEqual(MB + CHUNK);
  });

  it('ASCIIHex: 4 MB of hex digits is not decoded to 2 MB under a 1 kB limit', async () => {
    const got = await decodeMeasure(Buffer.alloc(4 * MB, 0x41), ['hex'], 1024);
    expect(got.length).toBeGreaterThan(1024);
    expect(got.length).toBeLessThanOrEqual(1024 + CHUNK);
  });
});

describe('an ordinary ASCII85 or ASCIIHex stream', () => {
  it('ASCII85 over a zlib stream decodes to the same bytes, across chunks and z groups', async () => {
    const { raw, zlib } = storedPayload();
    const encoded = a85Encode(zlib);
    expect(encoded.includes('z')).toBe(true);
    expect(await decodeMeasure(encoded, ['a85', 'flate'], 16 * MB)).toEqual({ length: raw.length, complete: true });
  });

  it('ASCIIHex over a zlib stream decodes to the same bytes, with white space and an odd last digit', async () => {
    const { raw, zlib } = storedPayload();
    const hex = zlib.toString('hex').replace(/(.{64})/g, '$1\n').toUpperCase();
    expect(await decodeMeasure(Buffer.from(`${hex}>`, 'latin1'), ['hex', 'flate'], 16 * MB)).toEqual({ length: raw.length, complete: true });
    expect(await decodeMeasure(Buffer.from('414>', 'latin1'), ['hex'], MB)).toEqual({ length: 2, complete: true });
  });
});
