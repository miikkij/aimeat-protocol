/**
 * @file src/services/file-text/internal/pdf-filters.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The stream filters pdf.js decodes for a page's text, measured with a limit: how many
 *   bytes a stream decodes to through its whole filter chain, stopping as soon as the count passes
 *   the limit. The last filter of a chain only counts; an earlier one hands the next its output, held
 *   up to the limit. Flate and Brotli go through node:zlib a chunk at a time; LZW (EarlyChange as
 *   pdf.js reads it), RunLength, ASCIIHex and ASCII85 are decoded here, each handing its output on in
 *   chunks and stopping when the count passes the limit. A filter for pictures (DCT,
 *   JPX, CCITT, JBIG2) is not decoded to read text and ends the chain at nothing; Crypt passes the
 *   bytes on as they are. A filter pdf.js does not know decodes nothing there either.
 *   decodeMeasure also says whether the count is the whole stream: a zlib error, a picture filter or
 *   a filter name this module does not know leaves it incomplete, and the caller then knows the
 *   stream is not measured.
 *   Written for services/file-text/pdf-budget.ts (secaudit2026oct26,
 *   pdf-budget.ts:pdfDecodesWithin:filter-detection-bypass).
 * @structure PdfFilter · normaliseFilter(name) · decodeMeasure(data, filters, limit) · decodedLength(data, filters, limit)
 * @usage const { length, complete } = await decodeMeasure(data, ['hex', 'flate'], budgetLeft);
 * @version-history
 *   v1.4.0 — 2026-12-29 — LZW and RunLength hand their output on in 64 kB chunks too. They handed on one
 *     buffer a code or run, and a chain held them all: 8 MB of LZW was 7.4 million buffers and 1 GB of
 *     heap for 7 MB of output, inside the byte limit (security review portion 92, unit V).
 *   v1.3.0 — 2026-12-14 — Flate and Brotli inflate in steps of up to 1 MB (inflate-step.ts), not
 *     zlib's 16 KB: the 256 MB budget was about 16 000 thread-pool round trips, 65 s of wall time for
 *     0.8 s of CPU on a busy machine. The limit and the answer past it are unchanged; a count passes
 *     the limit by less than one step (doc-mxmqjs3ohnif).
 *   v1.2.0 — 2026-12-13 — ASCIIHex and ASCII85 hand their output on in 64 kB chunks and stop at the
 *     limit (security audit 2026-12: the PDF decode budget's ASCII85 and ASCIIHex decoders held their
 *     whole output in a JavaScript array without the limit).
 *   v1.1.0 — 2026-10-29 — decodeMeasure: the count and whether it covers the whole stream
 *     (secaudit2026oct26 round 8c, memory-b-09).
 *   v1.0.0 — 2026-10-27 — Initial (secaudit2026oct26).
 */
import { createInflate, createBrotliDecompress, constants } from 'node:zlib';
import { DEFLATE_MAX_RATIO, inflateStep } from '../../compression/inflate-step.js';

export type PdfFilter = 'flate' | 'lzw' | 'runlength' | 'hex' | 'a85' | 'brotli' | 'crypt' | 'picture' | 'unknown';

/** A filter name as a PDF writes it, long or abbreviated, to the kind this module measures. */
export function normaliseFilter(name: string): PdfFilter {
  switch (name) {
    case 'FlateDecode': case 'Fl': return 'flate';
    case 'LZWDecode': case 'LZW': return 'lzw';
    case 'RunLengthDecode': case 'RL': return 'runlength';
    case 'ASCIIHexDecode': case 'AHx': return 'hex';
    case 'ASCII85Decode': case 'A85': return 'a85';
    case 'BrotliDecode': return 'brotli';
    case 'Crypt': return 'crypt';
    case 'DCTDecode': case 'DCT': case 'JPXDecode': case 'CCITTFaxDecode': case 'CCF': case 'JBIG2Decode': return 'picture';
    default: return 'unknown';
  }
}

/** Receives decoded bytes; answers false to stop the decoder. */
type Sink = (chunk: Buffer) => boolean;

/**
 * A zlib stream (inflate or brotli) fed `data`, its output handed to `sink` until it says stop.
 * Answers false when zlib stopped at an error, so the count is not the whole stream.
 */
function zlibInto(kind: 'flate' | 'brotli', data: Buffer, limit: number, sink: Sink): Promise<boolean> {
  return new Promise((resolve) => {
    let done = false;
    // Steps of up to 1 MB, never more than the stream can decode to nor than one byte past the limit
    // (inflate-step.ts). The sink still stops the stream at the first step past the limit.
    const most = Math.min(kind === 'flate' ? data.length * DEFLATE_MAX_RATIO : Infinity, limit + 1);
    const chunkSize = inflateStep(most);
    const z = kind === 'flate' ? createInflate({ finishFlush: constants.Z_SYNC_FLUSH, chunkSize }) : createBrotliDecompress({ chunkSize });
    const finish = (complete: boolean) => { if (!done) { done = true; resolve(complete); } };
    z.on('data', (c: Buffer) => { if (!done && !sink(c)) { z.destroy(); finish(true); } });
    z.on('end', () => finish(true));
    // A stream zlib cannot read is pdf.js's to report; what decoded before the error is counted.
    z.on('error', () => finish(false));
    z.on('close', () => finish(true));
    z.end(data);
  });
}

/** LZW as pdf.js's LZWStream reads it: 9 to 12 bit codes, 256 clears, 257 ends. */
function lzwInto(data: Buffer, earlyChange: number, out: ChunkedSink): void {
  const prevOf = new Int32Array(4096);
  const lenOf = new Int32Array(4096);
  const valOf = new Uint8Array(4096);
  for (let i = 0; i < 256; i++) { lenOf[i] = 1; valOf[i] = i; }
  let codeLength = 9, nextCode = 258, prevCode = -1;
  let seq = new Uint8Array(4096), seqLen = 0;
  let pos = 0, acc = 0, bits = 0;
  for (;;) {
    while (bits < codeLength) {
      if (pos >= data.length) return;
      acc = ((acc << 8) | data[pos++]!) >>> 0; bits += 8;
    }
    const code = (acc >>> (bits - codeLength)) & ((1 << codeLength) - 1);
    bits -= codeLength;
    acc &= (1 << bits) - 1;
    const hasPrev = seqLen > 0;
    if (code < 256) {
      seq[0] = code; seqLen = 1;
    } else if (code >= 258) {
      if (code < nextCode) {
        seqLen = lenOf[code]!;
        if (seq.length < seqLen) seq = new Uint8Array(seqLen);
        for (let j = seqLen - 1, q = code; j >= 0; j--) { seq[j] = valOf[q]!; q = prevOf[q]!; }
      } else {
        if (!hasPrev) return;
        seq[seqLen++] = seq[0]!;
      }
    } else if (code === 256) {
      codeLength = 9; nextCode = 258; seqLen = 0; continue;
    } else {
      return;
    }
    if (hasPrev && nextCode < 4096) {
      prevOf[nextCode] = prevCode;
      lenOf[nextCode] = lenOf[prevCode]! + 1;
      valOf[nextCode] = seq[0]!;
      nextCode++;
      const n = nextCode + earlyChange;
      if ((n & (n - 1)) === 0) codeLength = Math.min(Math.floor(Math.log2(n)) + 1, 12);
    }
    prevCode = code;
    if (!out.write(seq, 0, seqLen)) return;
  }
}

/** RunLength: a length byte n below 128 copies n + 1 bytes, above 128 repeats one byte 257 - n times, 128 ends. */
function runLengthInto(data: Buffer, out: ChunkedSink): void {
  for (let i = 0; i < data.length;) {
    const n = data[i++]!;
    if (n === 128) return;
    if (n < 128) {
      if (!out.write(data, i, Math.min(i + n + 1, data.length))) return;
      i += n + 1;
    } else {
      if (i >= data.length) return;
      if (!out.repeat(data[i++]!, 257 - n)) return;
    }
  }
}

/** How many decoded bytes a decoder of this module hands the sink at once. */
const CHUNK = 64 * 1024;

/**
 * Decoded bytes collected a few at a time and handed to `sink` CHUNK bytes at a time, so a decoder
 * holds no more than one chunk and stops as soon as the sink answers false. A new buffer is taken
 * for each chunk, because the sink may keep the one it was given.
 */
class ChunkedSink {
  private buf = Buffer.allocUnsafe(CHUNK);
  private n = 0;
  constructor(private readonly sink: Sink) {}
  /** Adds one byte; false when the sink said stop. */
  put(byte: number): boolean {
    this.buf[this.n++] = byte;
    if (this.n < CHUNK) return true;
    const full = this.buf;
    this.buf = Buffer.allocUnsafe(CHUNK);
    this.n = 0;
    return this.sink(full);
  }
  /** Adds the bytes of `from` between `start` and `end`; false when the sink said stop. */
  write(from: Uint8Array, start: number, end: number): boolean {
    for (let i = start; i < end; i++) if (!this.put(from[i]!)) return false;
    return true;
  }
  /** Adds one byte `times` times; false when the sink said stop. */
  repeat(byte: number, times: number): boolean {
    for (let i = 0; i < times; i++) if (!this.put(byte)) return false;
    return true;
  }
  /** Hands on what is left. */
  end(): void {
    if (this.n > 0) this.sink(this.buf.subarray(0, this.n));
  }
}

/** ASCIIHex: two hex digits a byte, white space ignored, `>` ends. */
function hexInto(data: Buffer, sink: Sink): void {
  const out = new ChunkedSink(sink);
  let high = -1;
  for (const c of data) {
    if (c === 0x3e) break;
    const v = c >= 0x30 && c <= 0x39 ? c - 0x30 : c >= 0x41 && c <= 0x46 ? c - 0x37 : c >= 0x61 && c <= 0x66 ? c - 0x57 : -1;
    if (v < 0) continue;
    if (high < 0) high = v;
    else { if (!out.put(high * 16 + v)) return; high = -1; }
  }
  if (high >= 0 && !out.put(high * 16)) return;
  out.end();
}

/** ASCII85: five characters four bytes, `z` four zeros, `~>` ends. */
function a85Into(data: Buffer, sink: Sink): void {
  const out = new ChunkedSink(sink);
  const group: number[] = [];
  /** The bytes of the group so far; false when the sink said stop. */
  const flush = (count: number): boolean => {
    let v = 0;
    for (let i = 0; i < 5; i++) v = v * 85 + (group[i] ?? 84);
    for (let i = 0; i < count - 1; i++) if (!out.put((v >>> (24 - 8 * i)) & 0xff)) return false;
    return true;
  };
  for (const c of data) {
    if (c === 0x7e) break;
    if (c === 0x7a && group.length === 0) {
      if (!out.put(0) || !out.put(0) || !out.put(0) || !out.put(0)) return;
      continue;
    }
    if (c < 0x21 || c > 0x75) continue;
    group.push(c - 0x21);
    if (group.length === 5) { if (!flush(5)) return; group.length = 0; }
  }
  if (group.length > 1 && !flush(group.length)) return;
  out.end();
}

/**
 * The output of one filter, held up to `limit` bytes (the caller sees `over` past it). `complete` is
 * false when the count is not what the filter decodes in pdf.js: a picture filter, a name this module
 * does not know, or a zlib error.
 */
async function decodeOne(kind: PdfFilter, data: Buffer, limit: number, earlyChange: number, keep: boolean): Promise<{ length: number; data: Buffer | null; complete: boolean }> {
  if (kind === 'crypt') return { length: data.length, data, complete: true };
  if (kind === 'picture' || kind === 'unknown') return { length: 0, data: null, complete: false };
  let length = 0;
  let complete = true;
  const parts: Buffer[] = [];
  const sink: Sink = (chunk) => {
    length += chunk.length;
    if (keep && length <= limit) parts.push(chunk);
    return length <= limit;
  };
  if (kind === 'flate' || kind === 'brotli') complete = await zlibInto(kind, data, limit, sink);
  else if (kind === 'lzw' || kind === 'runlength') {
    // Both return at the end of the data and at a code that ends the stream; what is left goes on here.
    const out = new ChunkedSink(sink);
    if (kind === 'lzw') lzwInto(data, earlyChange, out);
    else runLengthInto(data, out);
    out.end();
  } else if (kind === 'hex') hexInto(data, sink);
  else a85Into(data, sink);
  return { length, data: keep && length <= limit ? Buffer.concat(parts) : null, complete };
}

/**
 * How many bytes `data` decodes to through `filters` in order, or the first count past `limit`, and
 * whether that count covers the whole chain. `earlyChange` is the LZW parameter of the stream (1
 * unless its DecodeParms say 0).
 */
export async function decodeMeasure(data: Buffer, filters: readonly PdfFilter[], limit: number, earlyChange = 1): Promise<{ length: number; complete: boolean }> {
  let current = data;
  let complete = true;
  for (let i = 0; i < filters.length; i++) {
    const last = i === filters.length - 1;
    const step = await decodeOne(filters[i]!, current, limit, earlyChange, !last);
    // Past the limit is an answer whatever the rest of the chain would do.
    if (step.length > limit) return { length: step.length, complete: true };
    complete &&= step.complete;
    if (last || !step.data) return { length: step.length, complete };
    current = step.data;
  }
  return { length: current.length, complete };
}

/** decodeMeasure's count alone. */
export async function decodedLength(data: Buffer, filters: readonly PdfFilter[], limit: number, earlyChange = 1): Promise<number> {
  return (await decodeMeasure(data, filters, limit, earlyChange)).length;
}
