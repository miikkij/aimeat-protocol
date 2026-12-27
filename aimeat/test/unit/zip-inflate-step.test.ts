/**
 * @file test/unit/zip-inflate-step.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The ZIP readers inflate a deflated entry in steps of up to 1 MB (inflate-step.ts
 *   openEntryStream), not in yauzl's fixed 16 KB, and stop the inflate when they refuse an entry at a
 *   cap. package-zip's bomb case waited about 2 000 thread-pool round trips on a busy machine
 *   (doc-mxmqjs3ohnif). Every cap is checked to give the same error as before, to stop within one
 *   step of the cap, and to destroy the inflate it started; yauzl's own size check keeps its
 *   messages.
 * @version-history
 *   v1.0.0 — 2026-12-14 — Initial (wish-flaky-tests-production-causes-1-mb-inflate-steps-and-a-cpu-t).
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { deflateRawSync, crc32 } from 'node:zlib';
import type { Readable } from 'node:stream';
import yauzl from 'yauzl';

const seen = vi.hoisted(() => ({ chunkSizes: [] as Array<number | undefined>, bytes: 0, chunks: 0, streams: [] as Array<{ destroyed: boolean; writableFinished: boolean }> }));

vi.mock('node:zlib', async (importOriginal) => {
  const zlib = await importOriginal<typeof import('node:zlib')>();
  return {
    ...zlib,
    createInflateRaw: (o?: { chunkSize?: number }) => {
      seen.chunkSizes.push(o?.chunkSize);
      const z = zlib.createInflateRaw(o);
      seen.streams.push(z);
      z.on('data', (c: Buffer) => { seen.chunks++; seen.bytes += c.length; });
      return z;
    },
  };
});

const { openEntryStream, INFLATE_STEP } = await import('../../src/services/compression/inflate-step.js');
const { safeUnzip, ZipSecurityError } = await import('../../src/services/compression/safe-zip.js');
const { parseZip, ZipValidationError, RATIO_FLOOR_BYTES } = await import('../../src/services/packages/compose/package-zip.js');
const { parseExtensionZip } = await import('../../src/services/upload/zip.js');
const { markArchive } = await import('../../src/services/provenance-embed/internal/archive.js');

const MB = 1024 * 1024;

interface Entry { name: string; data: Buffer; stored?: boolean; declared?: number }

/** A ZIP of `entries`, deflated unless `stored`; `declared` overrides the size the central directory states. */
function makeZip(entries: Entry[]): Buffer {
  const locals: Buffer[] = [], centrals: Buffer[] = [];
  let offset = 0;
  for (const e of entries) {
    const name = Buffer.from(e.name, 'utf8');
    const body = e.stored ? e.data : deflateRawSync(e.data);
    const method = e.stored ? 0 : 8;
    const crc = crc32(e.data) >>> 0;
    const size = e.declared ?? e.data.length;
    const lf = Buffer.alloc(30);
    lf.writeUInt32LE(0x04034b50, 0); lf.writeUInt16LE(20, 4); lf.writeUInt16LE(method, 8);
    lf.writeUInt32LE(crc, 14); lf.writeUInt32LE(body.length, 18); lf.writeUInt32LE(size, 22);
    lf.writeUInt16LE(name.length, 26);
    const local = Buffer.concat([lf, name, body]);
    locals.push(local);
    const cd = Buffer.alloc(46);
    cd.writeUInt32LE(0x02014b50, 0); cd.writeUInt16LE(20, 4); cd.writeUInt16LE(20, 6); cd.writeUInt16LE(method, 10);
    cd.writeUInt32LE(crc, 16); cd.writeUInt32LE(body.length, 20); cd.writeUInt32LE(size, 24);
    cd.writeUInt16LE(name.length, 28); cd.writeUInt32LE(offset, 42);
    centrals.push(Buffer.concat([cd, name]));
    offset += local.length;
  }
  const dir = Buffer.concat(centrals);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(entries.length, 8); end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(dir.length, 12); end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, dir, end]);
}

/** The first entry of `zip`, read whole through `open`; the error message when it fails. */
function readFirst(zip: Buffer, open: (z: yauzl.ZipFile, e: yauzl.Entry, cb: (err: Error | null, s?: Readable) => void) => void): Promise<{ data?: Buffer; error?: string }> {
  return new Promise((resolve) => {
    yauzl.fromBuffer(zip, { lazyEntries: true }, (err, zipfile) => {
      if (err || !zipfile) { resolve({ error: String(err) }); return; }
      zipfile.on('entry', (entry: yauzl.Entry) => {
        open(zipfile, entry, (e, stream) => {
          if (e || !stream) { resolve({ error: e?.message }); return; }
          const parts: Buffer[] = [];
          stream.on('data', (c: Buffer) => parts.push(c));
          stream.on('error', (x: Error) => resolve({ error: x.message }));
          stream.on('end', () => resolve({ data: Buffer.concat(parts) }));
        });
      });
      zipfile.readEntry();
    });
  });
}

const viaYauzl = (z: yauzl.ZipFile, e: yauzl.Entry, cb: (err: Error | null, s?: Readable) => void) => z.openReadStream(e, cb);

/** Every inflate the reader made was destroyed or had finished: none goes on after the refusal. */
const allStopped = () => seen.streams.every(s => s.destroyed || s.writableFinished);

beforeEach(() => { seen.chunkSizes.length = 0; seen.bytes = 0; seen.chunks = 0; seen.streams.length = 0; });

describe('openEntryStream', () => {
  it('reads a large deflated entry exactly, one step a megabyte', async () => {
    const data = Buffer.alloc(40 * MB, 'export const x = 1;\n');
    const r = await readFirst(makeZip([{ name: 'a.js', data }]), openEntryStream);
    expect(r.error).toBeUndefined();
    expect(r.data!.equals(data)).toBe(true);
    expect(seen.chunkSizes).toEqual([INFLATE_STEP]);
    expect(seen.chunks).toBeLessThanOrEqual(41);
  });

  it('a small entry gets a step no larger than its declared size needs', async () => {
    const r = await readFirst(makeZip([{ name: 'm.yaml', data: Buffer.from('x: 1\n') }]), openEntryStream);
    expect(r.data!.toString()).toBe('x: 1\n');
    expect(seen.chunkSizes).toEqual([16 * 1024]);
  });

  it('a stored entry and an empty deflated entry read as yauzl reads them', async () => {
    const stored = await readFirst(makeZip([{ name: 's.txt', data: Buffer.from('plain'), stored: true }]), openEntryStream);
    expect(stored.data!.toString()).toBe('plain');
    expect(seen.chunkSizes).toEqual([]);
    const empty = await readFirst(makeZip([{ name: 'e.txt', data: Buffer.alloc(0) }]), openEntryStream);
    expect(empty).toEqual({ data: Buffer.alloc(0) });
  });

  it('an entry that inflates past its declared size fails with yauzl\'s message', async () => {
    const zip = makeZip([{ name: 'lie.txt', data: Buffer.alloc(3 * MB, 'a'), declared: 100 }]);
    const ours = await readFirst(zip, openEntryStream);
    const theirs = await readFirst(zip, viaYauzl);
    const shape = /^too many bytes in the stream\. expected 100\. got at least \d+$/;
    expect(theirs.error).toMatch(shape);
    expect(ours.error).toMatch(shape);
    expect(allStopped()).toBe(true);
  });

  it('an entry shorter than its declared size fails with the same message as yauzl\'s', async () => {
    const zip = makeZip([{ name: 'short.txt', data: Buffer.alloc(5000, 'a'), declared: 9000 }]);
    const ours = await readFirst(zip, openEntryStream);
    const theirs = await readFirst(zip, viaYauzl);
    expect(ours.error).toBe('not enough bytes in the stream. expected 9000. got only 5000');
    expect(ours.error).toBe(theirs.error);
  });
});

describe('the readers refuse a bomb with the same error, within one step of the cap, and stop inflating', () => {
  it('safeUnzip: the total cap', async () => {
    const zip = makeZip([{ name: 'a.bin', data: Buffer.alloc(60 * MB, 0) }]);
    const limits = { maxFiles: 10, maxFileBytes: 100 * MB, maxTotalBytes: 8 * MB, maxRatio: 1_000_000 };
    await expect(safeUnzip(zip, limits)).rejects.toSatisfy((e: unknown) => e instanceof ZipSecurityError && e.code === 'TOTAL_TOO_LARGE');
    expect(seen.chunkSizes).toEqual([INFLATE_STEP]);
    expect(seen.bytes).toBeLessThanOrEqual(8 * MB + INFLATE_STEP);
    expect(allStopped()).toBe(true);
  });

  it('safeUnzip: the ratio cap and the per-file cap', async () => {
    const zip = makeZip([{ name: 'a.bin', data: Buffer.alloc(30 * MB, 0) }]);
    await expect(safeUnzip(zip, { maxFiles: 10, maxFileBytes: 100 * MB, maxTotalBytes: 100 * MB, maxRatio: 200 }))
      .rejects.toSatisfy((e: unknown) => e instanceof ZipSecurityError && e.code === 'RATIO_EXCEEDED');
    expect(seen.chunkSizes).toEqual([INFLATE_STEP]);
    expect(seen.bytes).toBeLessThanOrEqual(zip.length * 200 + INFLATE_STEP);
    // The per-file cap against a size the entry lies about: it declares 1 kB and inflates to 30 MB.
    seen.bytes = 0;
    const liar = makeZip([{ name: 'b.bin', data: Buffer.alloc(30 * MB, 0), declared: 1024 }]);
    await expect(safeUnzip(liar, { maxFiles: 10, maxFileBytes: 2 * MB, maxTotalBytes: 100 * MB, maxRatio: 1_000_000 }))
      .rejects.toSatisfy((e: unknown) => e instanceof ZipSecurityError && e.code === 'READ_ERROR');
    // The declared size sets the step, and yauzl's size check refuses the first step past it.
    expect(seen.chunkSizes.at(-1)).toBe(16 * 1024);
    expect(seen.bytes).toBeLessThanOrEqual(INFLATE_STEP);
    expect(allStopped()).toBe(true);
  });

  it('parseZip (packages): DECOMPRESSION_BOMB past the floor, and the inflate stops', async () => {
    const big = Buffer.alloc(17 * MB, ' ');
    const zip = makeZip([{ name: 'manifest.yaml', data: Buffer.from('x: 1\n') }, { name: 'a.txt', data: big }, { name: 'b.txt', data: big }]);
    await expect(parseZip(zip, { maxSizeMb: 50 })).rejects.toSatisfy((e: unknown) => e instanceof ZipValidationError && e.code === 'DECOMPRESSION_BOMB' && e.message === 'Decompression ratio exceeded');
    expect(seen.chunkSizes.at(-1)).toBe(INFLATE_STEP);
    expect(seen.bytes).toBeLessThanOrEqual(RATIO_FLOOR_BYTES + INFLATE_STEP + 5);
    expect(allStopped()).toBe(true);
  });

  it('parseExtensionZip: the ratio, and the inflate stops', async () => {
    const zip = makeZip([{ name: 'manifest.yaml', data: Buffer.from('id: x\n') }, { name: 'scripts/a.js', data: Buffer.alloc(20 * MB, ' ') }]);
    const config = { extensionMaxCodeSizeKb: 256, extensionZipMaxFiles: 1000 } as never;
    const r = await parseExtensionZip(zip, config, 'alice');
    expect(r).toEqual({ ok: false, error: 'ZIP extraction failed: Decompression ratio exceeded (possible zip bomb)' });
    expect(seen.chunkSizes.at(-1)).toBe(INFLATE_STEP);
    expect(seen.bytes).toBeLessThanOrEqual(zip.length * 10 + INFLATE_STEP);
    expect(allStopped()).toBe(true);
  });

  it('markArchive: the ratio, and the inflate stops', async () => {
    const zip = makeZip([{ name: 'word/document.xml', data: Buffer.alloc(40 * MB, ' ') }]);
    await expect(markArchive(zip, '<x/>', 'd')).rejects.toThrow('the archive unpacks to more than 50 times its stored size');
    expect(seen.chunkSizes).toEqual([INFLATE_STEP]);
    expect(seen.bytes).toBeLessThanOrEqual(zip.length * 50 + INFLATE_STEP);
    expect(allStopped()).toBe(true);
  });

  it('an ordinary package still reads whole', async () => {
    const zip = makeZip([{ name: 'manifest.yaml', data: Buffer.from('x: 1\n') }, { name: 'a.txt', data: Buffer.from('hello') }]);
    const files = await safeUnzip(zip, { maxFiles: 10, maxFileBytes: MB, maxTotalBytes: MB, maxRatio: 200 });
    expect(files.get('a.txt')!.toString()).toBe('hello');
    expect(files.get('manifest.yaml')!.toString()).toBe('x: 1\n');
  });
});
