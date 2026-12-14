/**
 * @file src/services/compression/inflate-step.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description How many bytes one asynchronous zlib step hands back, and a ZIP entry's read stream
 *   that inflates in such steps.
 *
 *   WHY A 1 MB STEP. node:zlib's async streams inflate on the libuv thread pool, one output buffer
 *   (`chunkSize`, 16 KB by default) per round trip, and each round trip waits for a turn on the event
 *   loop. The PDF decode budget (256 MB) was about 16 000 round trips at 16 KB; on a busy machine
 *   pdfDecodeMeasure took 65 s of wall time for 0.8 s of thread CPU, and a refused ZIP bomb cost the
 *   same kind of wait (doc-mxmqjs3ohnif, 2026-12-14). A 1 MB step is 64 times fewer round trips.
 *   The step changes no limit: every caller counts the output as it arrives and stops at its cap, so
 *   a count can pass a cap by at most one step before the caller refuses, as before with 16 KB.
 *
 *   A STEP NO LARGER THAN THE STREAM CAN NEED. zlib allocates the whole output buffer when a stream
 *   is made, so a PDF of many small streams would allocate a megabyte for each. inflateStep(bound)
 *   takes the most the stream can decode to (deflate makes at most DEFLATE_MAX_RATIO bytes of one
 *   input byte; a ZIP entry declares its size, and yauzl's size check refuses more) and never goes
 *   below zlib's default. A wrong bound changes only the number of steps, never what is decoded.
 *
 *   THE ZIP ENTRY STREAM. yauzl makes its inflate stream itself with the default step and no way to
 *   pass one. openEntryStream reads a deflated entry raw from yauzl and inflates it here in steps,
 *   with yauzl's own size check (validateEntrySizes, on by default) and the same error messages. A
 *   stored or encrypted entry goes through yauzl's openReadStream unchanged. Destroying the stream
 *   destroys the inflate too (yauzl's leaves it running: its Issue #27), so a caller that refuses an
 *   entry at a cap stops the work there.
 * @structure INFLATE_STEP · INFLATE_STEP_MIN · DEFLATE_MAX_RATIO · inflateStep(bound) · openEntryStream(zipfile, entry, callback)
 * @usage
 *   createInflate({ chunkSize: inflateStep(data.length * DEFLATE_MAX_RATIO) });
 *   openEntryStream(zipfile, entry, (err, stream) => { ... stream.destroy() at a cap ... });
 * @version-history
 *   v1.0.0 — 2026-12-14 — Initial (wish-flaky-tests-production-causes-1-mb-inflate-steps-and-a-cpu-t).
 */
import { Transform, type Readable, type TransformCallback } from 'node:stream';
import { createInflateRaw } from 'node:zlib';
import type yauzl from 'yauzl';

/** The largest output step: 1 MB. */
export const INFLATE_STEP = 1 << 20;
/** The smallest output step: zlib's own default (Z_DEFAULT_CHUNK). */
export const INFLATE_STEP_MIN = 16 * 1024;
/** The most bytes deflate can decode one input byte to (a 258-byte match in two bits, RFC 1951). */
export const DEFLATE_MAX_RATIO = 1032;

/** The step for a stream that can decode to at most `bound` bytes; unknown is Infinity. */
export function inflateStep(bound: number): number {
  if (!(bound > INFLATE_STEP_MIN)) return INFLATE_STEP_MIN;
  return Math.min(INFLATE_STEP, Math.ceil(bound));
}

/** yauzl's AssertByteCountStream, with the same messages: more or fewer bytes than the entry declares is an error. */
class EntryByteCount extends Transform {
  private count = 0;
  constructor(private readonly expected: number | null, private readonly parts: { destroy(): void }[]) { super(); }
  override _transform(chunk: Buffer, _enc: BufferEncoding, cb: TransformCallback): void {
    this.count += chunk.length;
    if (this.expected !== null && this.count > this.expected) {
      cb(new Error(`too many bytes in the stream. expected ${this.expected}. got at least ${this.count}`));
      return;
    }
    cb(null, chunk);
  }
  override _flush(cb: TransformCallback): void {
    if (this.expected !== null && this.count < this.expected) {
      cb(new Error(`not enough bytes in the stream. expected ${this.expected}. got only ${this.count}`));
      return;
    }
    cb();
  }
  override _destroy(err: Error | null, cb: (error?: Error | null) => void): void {
    for (const p of this.parts) p.destroy();
    cb(err);
  }
}

/**
 * yauzl's openReadStream for one entry, with a deflated entry inflated in steps of up to
 * INFLATE_STEP. Errors and size checks are yauzl's; destroying the stream stops the inflate.
 */
export function openEntryStream(zipfile: yauzl.ZipFile, entry: yauzl.Entry, callback: (err: Error | null, stream?: Readable) => void): void {
  if (entry.compressionMethod !== 8 || entry.isEncrypted()) {
    zipfile.openReadStream(entry, (err, stream) => callback(err, stream));
    return;
  }
  zipfile.openReadStream(entry, { decodeFileData: false }, (err, raw) => {
    if (err || !raw) { callback(err ?? new Error('could not read the entry')); return; }
    const bound = Math.min(entry.uncompressedSize + 1, entry.compressedSize * DEFLATE_MAX_RATIO);
    const inflate = createInflateRaw({ chunkSize: inflateStep(bound) });
    const out = new EntryByteCount(zipfile.validateEntrySizes ? entry.uncompressedSize : null, [inflate, raw]);
    raw.on('error', (e: Error) => out.destroy(e));
    inflate.on('error', (e: Error) => out.destroy(e));
    raw.pipe(inflate).pipe(out);
    callback(null, out);
  });
}
