/**
 * @file test/unit/pdf-filters-inflate-step.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The PDF decode budget inflates Flate and Brotli streams in steps of up to 1 MB
 *   (pdf-filters.ts, inflate-step.ts). At zlib's default 16 KB step, the 256 MB budget was about
 *   16 000 round trips to the thread pool, and each one waited for a turn on a busy machine:
 *   pdfDecodeMeasure took 65 s for 0.8 s of real work (doc-mxmqjs3ohnif). The tests count the steps
 *   through a wrapper around node:zlib, and check that every limit holds as before: the count past
 *   the limit is the same answer, and it passes the limit by less than one step.
 * @version-history
 *   v1.0.0 — 2026-12-14 — Initial (wish-flaky-tests-production-causes-1-mb-inflate-steps-and-a-cpu-t).
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { deflateSync, brotliCompressSync } from 'node:zlib';

const seen = vi.hoisted(() => ({ chunkSizes: [] as Array<number | undefined>, chunks: 0, bytes: 0 }));

vi.mock('node:zlib', async (importOriginal) => {
  const zlib = await importOriginal<typeof import('node:zlib')>();
  /** Records the step a stream was made with and every chunk it hands on. */
  const watch = <T extends NodeJS.EventEmitter>(make: (o?: object) => T) => (o?: { chunkSize?: number }) => {
    seen.chunkSizes.push(o?.chunkSize);
    const z = make(o);
    z.on('data', (c: Buffer) => { seen.chunks++; seen.bytes += c.length; });
    return z;
  };
  return {
    ...zlib,
    createInflate: watch(zlib.createInflate),
    createBrotliDecompress: watch(zlib.createBrotliDecompress),
  };
});

const { decodeMeasure } = await import('../../src/services/file-text/internal/pdf-filters.js');
const { INFLATE_STEP, INFLATE_STEP_MIN } = await import('../../src/services/compression/inflate-step.js');

const MB = 1024 * 1024;

beforeEach(() => { seen.chunkSizes.length = 0; seen.chunks = 0; seen.bytes = 0; });

describe('the PDF decode budget inflates in 1 MB steps', () => {
  it('decodes a large valid Flate stream exactly, one step a megabyte', async () => {
    const raw = Buffer.alloc(40 * MB, 'BT (Hello) Tj ET\n');
    const m = await decodeMeasure(deflateSync(raw), ['flate'], 256 * MB);
    expect(m).toEqual({ length: raw.length, complete: true });
    expect(INFLATE_STEP).toBe(MB);
    expect(seen.chunkSizes).toEqual([INFLATE_STEP]);
    // 40 steps of 1 MB, against 2560 at the 16 KB default.
    expect(seen.chunks).toBeLessThanOrEqual(41);
  });

  it('decodes a large Brotli stream exactly in the same steps', async () => {
    const raw = Buffer.alloc(20 * MB, 'x');
    const m = await decodeMeasure(brotliCompressSync(raw), ['brotli'], 256 * MB);
    expect(m).toEqual({ length: raw.length, complete: true });
    expect(seen.chunkSizes).toEqual([INFLATE_STEP]);
    expect(seen.chunks).toBeLessThanOrEqual(21);
  });

  it('a bomb past the limit is the same answer, passes the limit by less than one step, and stops there', async () => {
    const limit = 8 * MB;
    const bomb = deflateSync(Buffer.alloc(200 * MB, ' '));
    const m = await decodeMeasure(bomb, ['flate'], limit);
    expect(m.complete).toBe(true);
    expect(m.length).toBeGreaterThan(limit);
    expect(m.length - limit).toBeLessThanOrEqual(INFLATE_STEP);
    // The decoder stopped at the limit: it did not go on through the other 192 MB.
    expect(seen.bytes).toBeLessThanOrEqual(limit + INFLATE_STEP);
    expect(seen.chunks).toBeLessThanOrEqual(9);
  });

  it('a bomb inside a chain (Flate under ASCIIHex) is stopped at the limit as before', async () => {
    const limit = 2 * MB;
    const inner = deflateSync(Buffer.alloc(50 * MB, 0));
    const m = await decodeMeasure(Buffer.from(inner.toString('hex') + '>', 'latin1'), ['hex', 'flate'], limit);
    expect(m.length).toBeGreaterThan(limit);
    expect(m.length - limit).toBeLessThanOrEqual(INFLATE_STEP);
  });

  it('a small stream gets a small step: never more than deflate can make of its bytes, nor past the limit', async () => {
    // 30 bytes of deflate decode to at most 30 x 1032 bytes, so a 1 MB buffer would be waste.
    const small = deflateSync(Buffer.from('BT /F1 12 Tf (x) Tj ET'));
    expect(await decodeMeasure(small, ['flate'], 256 * MB)).toEqual({ length: 22, complete: true });
    expect(seen.chunkSizes[0]).toBeGreaterThanOrEqual(INFLATE_STEP_MIN);
    expect(seen.chunkSizes[0]).toBeLessThanOrEqual(Math.max(INFLATE_STEP_MIN, small.length * 1032));
    // A limit of a few bytes keeps the step at its floor whatever the stream.
    seen.chunkSizes.length = 0;
    const m = await decodeMeasure(deflateSync(Buffer.alloc(4 * MB, 1)), ['flate'], 1000);
    expect(seen.chunkSizes).toEqual([INFLATE_STEP_MIN]);
    expect(m.length).toBeGreaterThan(1000);
    expect(m.length - 1000).toBeLessThanOrEqual(INFLATE_STEP_MIN);
  });

  it('a broken Flate stream still says it is not complete', async () => {
    // A zlib header, then a block of the reserved type 3: zlib stops with an error.
    const broken = Buffer.from([0x78, 0x9c, 0xff, 0xff, 0xff, 0xff]);
    const m = await decodeMeasure(broken, ['flate'], 256 * MB);
    expect(m.complete).toBe(false);
  });
});
