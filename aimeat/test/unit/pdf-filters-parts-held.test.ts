/**
 * @file test/unit/pdf-filters-parts-held.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The LZW and RunLength decoders of the PDF decode budget hold their output in 64 kB
 *   chunks when another filter follows (pdf-filters.ts). They handed on one buffer for each code and
 *   each run, so 8 MB of LZW input was 7.4 million buffers and 1 GB of heap for 7 MB of output, inside
 *   the byte limit. An ordinary stream decodes to the same bytes as before, and the limit still stops it.
 * @usage cd aimeat && pnpm exec vitest run test/unit/pdf-filters-parts-held.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-29 — Initial (security review portion 92, unit V).
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { deflateSync } from 'node:zlib';
import { decodeMeasure } from '../../src/services/file-text/internal/pdf-filters.js';

const MB = 1024 * 1024;
const CHUNK = 64 * 1024;

afterEach(() => { vi.restoreAllMocks(); });

/** LZW as a PDF writes it (EarlyChange 1): greedy, the table cleared when it is full. */
function lzwEncode(input: Buffer): Buffer {
  const out: number[] = [];
  let acc = 0, bits = 0, width = 9, next = 258;
  let table = new Map<string, number>();
  const put = (code: number) => {
    acc = (acc << width) | code; bits += width;
    while (bits >= 8) { out.push((acc >>> (bits - 8)) & 0xff); bits -= 8; }
    acc &= (1 << bits) - 1;
  };
  const codeOf = (s: string) => (s.length === 1 ? s.charCodeAt(0) : table.get(s)!);
  put(256);
  let cur = '';
  for (const b of input) {
    const more = cur + String.fromCharCode(b);
    if (more.length === 1 || table.has(more)) { cur = more; continue; }
    put(codeOf(cur));
    table.set(more, next++);
    if (next + 1 > (1 << width) && width < 12) width++;
    if (next >= 4094) { put(256); table = new Map(); next = 258; width = 9; }
    cur = String.fromCharCode(b);
  }
  if (cur) put(codeOf(cur));
  next++;
  if (next + 1 > (1 << width) && width < 12) width++;
  put(257);
  if (bits) out.push((acc << (8 - bits)) & 0xff);
  return Buffer.from(out);
}

/** RunLength: runs of three or more equal bytes as a run, the rest copied. */
function runLengthEncode(input: Buffer): Buffer {
  const out: number[] = [];
  for (let i = 0; i < input.length;) {
    let run = 1;
    while (run < 128 && input[i + run] === input[i]) run++;
    if (run >= 3) { out.push(257 - run, input[i]!); i += run; continue; }
    let n = 1;
    while (n < 128 && i + n < input.length && !(input[i + n] === input[i + n + 1] && input[i + n] === input[i + n + 2])) n++;
    out.push(n - 1, ...input.subarray(i, i + n)); i += n;
  }
  out.push(128);
  return Buffer.from(out);
}

/** 2 MB of input whose every code or run decodes to one byte, and the output it gives. */
const oneByteRuns = (): Buffer => { const d = Buffer.alloc(2 * MB); for (let i = 1; i < d.length; i += 2) d[i] = 0x41; return d; };
function oneByteCodes(): Buffer {
  const d = Buffer.alloc(2 * MB);
  let acc = 0, bits = 0, p = 0;
  for (let k = 0; p < d.length; k++) {
    acc = (acc << 9) | (k % 250 === 0 ? 256 : k & 0xff); bits += 9;
    while (bits >= 8 && p < d.length) { d[p++] = (acc >>> (bits - 8)) & 0xff; bits -= 8; }
    acc &= (1 << bits) - 1;
  }
  return d;
}

/** How many buffers the first filter held for the second. */
async function partsHeld(data: Buffer, filter: 'lzw' | 'runlength'): Promise<number> {
  const concat = vi.spyOn(Buffer, 'concat');
  await decodeMeasure(data, [filter, 'hex'], 16 * MB);
  return Math.max(...concat.mock.calls.map(([list]) => list.length));
}

describe('a decoder holds its output in chunks', () => {
  it('RunLength: 2 MB of one-byte runs is 16 chunks, not a million buffers', async () => {
    expect(await partsHeld(oneByteRuns(), 'runlength')).toBeLessThanOrEqual(MB / CHUNK + 1);
  });

  it('LZW: 2 MB of one-byte codes is 29 chunks, not 1.8 million buffers', async () => {
    expect(await partsHeld(oneByteCodes(), 'lzw')).toBeLessThanOrEqual(2 * MB / CHUNK + 1);
  });
});

describe('what a stream decodes to stays', () => {
  const raw = Buffer.alloc(300 * 1024);
  for (let i = 0; i < raw.length; i++) raw[i] = (i >> 6) % 3 === 0 ? 0 : 0x61 + ((i * i) % 26);
  // Stored, so a changed byte or a changed order fails the zlib checksum and the count is incomplete.
  const zlib = deflateSync(raw, { level: 0 });

  it.each([['lzw', lzwEncode], ['runlength', runLengthEncode]] as const)('%s before Flate, across chunks', async (filter, encode) => {
    const data = encode(zlib);
    expect(await decodeMeasure(data, [filter, 'flate'], 16 * MB)).toEqual({ length: raw.length, complete: true });
    expect(await decodeMeasure(data, [filter], 16 * MB)).toEqual({ length: zlib.length, complete: true });
  });

  it.each([['lzw', lzwEncode], ['runlength', runLengthEncode]] as const)('%s stops within one chunk of the limit', async (filter, encode) => {
    const data = encode(Buffer.alloc(MB / 2, 0x41));
    const limit = MB / 8;
    for (const filters of [[filter], [filter, 'flate']] as const) {
      const got = await decodeMeasure(data, filters, limit);
      expect(got.length).toBeGreaterThan(limit);
      expect(got.length).toBeLessThanOrEqual(limit + CHUNK);
    }
  });

  it('a stream under one chunk is counted to its last byte, and exactly at the limit is not past it', async () => {
    expect(await decodeMeasure(Buffer.from([2, 1, 2, 3, 254, 9]), ['runlength'], 6)).toEqual({ length: 6, complete: true });
    expect((await decodeMeasure(Buffer.from([2, 1, 2, 3, 254, 9]), ['runlength'], 5)).length).toBeGreaterThan(5);
    expect(await decodeMeasure(lzwEncode(Buffer.from('-----A---B')), ['lzw'], MB)).toEqual({ length: 10, complete: true });
  });
});
