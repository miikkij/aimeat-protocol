/**
 * @file test/unit/file-store-read-bounds.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What the node reads from a file store is bounded, and a file it wrote reads as before.
 *   The XML reader's work grows with the length of the text; an error answer is read to its first
 *   64 KB; a range read holds the bytes it asked for; a whole read holds what the row says, or the
 *   node's per-file limit when that is more. The store clients are the real ones, on a fetch that
 *   answers from a counted stream of at most 2 MB, so a test sees how much was read.
 * @structure counted · s3 · azure · cases
 * @usage cd aimeat && pnpm exec vitest run test/unit/file-store-read-bounds.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-25 — Initial (security review portion 59, F-974ab94f85 and F-c0af0b437c).
 */
import { describe, it, expect } from 'vitest';
import { createHash } from 'node:crypto';
import { cpuMs, cpuMsAsync } from '../helpers/thread-cpu.js';
import { xmlValue, xmlValues } from '../../src/storage/blob/blob-http.js';
import { createS3Store } from '../../src/storage/blob/s3-client.js';
import { createAzureStore } from '../../src/storage/blob/azure-client.js';
import type { BlobFetch, BlobStore } from '../../src/storage/blob/blob-types.js';
import { wrapStorageWithFileStores } from '../../src/storage/blob/file-store-wrap.js';
import { createFileStoreResolver } from '../../src/services/file-store/file-store-resolver.js';
import { probeStore } from '../../src/services/file-store/file-store-admin.js';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import type { Storage, StorageFileRecord } from '../../src/storage/interface.js';
import type { AimeatConfig } from '../../src/config.js';

const KB = 1024, MB = 1024 * KB, CHUNK = 16 * KB;

/** An answer whose body is handed out in 16 KB pieces, and how many bytes of it were asked for. */
function counted(body: Buffer, status = 200): { res: Response; read: () => number } {
  let at = 0;
  const stream = new ReadableStream<Uint8Array>({
    pull(c) {
      if (at >= body.length) { c.close(); return; }
      c.enqueue(new Uint8Array(body.subarray(at, at + CHUNK)));
      at = Math.min(body.length, at + CHUNK);
    },
  }, { highWaterMark: 0 });
  return { res: new Response(stream, { status }), read: () => at };
}

const s3 = (send: BlobFetch): BlobStore => createS3Store({ kind: 's3', endpoint: 'https://files.example', region: 'r', bucket: 'b', accessKeyId: 'id', secretAccessKey: 'key' }, send);
const azure = (send: BlobFetch): BlobStore => createAzureStore({ kind: 'azure', accountName: 'acct', container: 'c', accountKey: 'a2V5' }, send);
const clients: [string, (send: BlobFetch) => BlobStore][] = [['s3', s3], ['azure', azure]];
/** Bytes that differ from place to place, so a read from the wrong place is seen. */
const pattern = (n: number): Buffer => Buffer.from(Uint8Array.from({ length: n }, (_, i) => (i * 7 + (i >> 8) * 13) & 0xff));

describe('the XML reader of a store\'s answers', () => {
  it('works in time that grows with the text, also when an element is never closed', () => {
    const text = '<Code>'.repeat(40_000);
    expect(cpuMs(() => expect(xmlValues(text, 'Code')).toEqual([]))).toBeLessThan(500);
    expect(cpuMs(() => expect(xmlValue(text, 'Code')).toBeUndefined())).toBeLessThan(500);
  });

  it('reads an error message that is a long row of full stops in time that grows with it', async () => {
    const xml = `<Error><Code>AccessDenied</Code><Message>${'.'.repeat(60_000)}x</Message></Error>`;
    const store = s3(async () => counted(Buffer.from(xml), 403).res);
    expect(await cpuMsAsync(async () => { await expect(store.delete('k')).rejects.toMatchObject({ code: 'AccessDenied' }); })).toBeLessThan(400);
  });

  // The use that must stay: the values of an ordinary answer.
  it('gives the values of a listing in order, decoded once, and nothing for an element that is absent or open', () => {
    const xml = '<List><KeyCount>2</KeyCount><Contents><Key>a &amp;lt; b</Key><Size>3</Size></Contents>\n'
      + '<Contents><Key>é&#228;&#x4E2D;&quot;\n2</Key><Size>4</Size></Contents><Empty></Empty><Contents><Key>cut';
    expect(xmlValues(xml, 'Key')).toEqual(['a &lt; b', 'éä中"\n2']);
    expect(xmlValues(xml, 'Contents', true)).toEqual(['<Key>a &amp;lt; b</Key><Size>3</Size>', '<Key>é&#228;&#x4E2D;&quot;\n2</Key><Size>4</Size>']);
    expect(xmlValue(xml, 'Size')).toBe('3');
    expect(xmlValue(xml, 'Empty')).toBe('');
    expect(xmlValue(xml, 'NextMarker')).toBeUndefined();
  });
});

describe.each(clients)('a read from a store: %s', (_name, client) => {
  it('an error answer is read to its first 64 KB, and its code and message are still told', async () => {
    const body = counted(Buffer.concat([Buffer.from('<Error><Code>AccessDenied</Code><Message>No right to this.</Message>'), Buffer.alloc(MB, 32)]), 403);
    await expect(client(async () => body.res).put('k', Buffer.from('x'), 'text/plain'))
      .rejects.toMatchObject({ status: 403, code: 'AccessDenied', message: expect.stringContaining('403 AccessDenied (No right to this)') });
    expect(body.read()).toBeLessThanOrEqual(64 * KB + CHUNK);
  });

  it('a range read refuses an answer longer than the range, and stops reading there', async () => {
    const body = counted(pattern(2 * MB), 206);
    await expect(client(async () => body.res).getRange('k', 0, 100)).rejects.toMatchObject({ code: 'TOO_LARGE' });
    expect(body.read()).toBeLessThanOrEqual(2 * CHUNK);
  });

  it('a range read from a store that answers with the whole object gives the range, and stops reading at its end', async () => {
    const all = pattern(2 * MB);
    const body = counted(all, 200);
    const got = await client(async () => body.res).getRange('k', 100_000, 50_000);
    expect(got?.equals(all.subarray(100_000, 150_000))).toBe(true);
    expect(body.read()).toBeLessThanOrEqual(150_000 + 2 * CHUNK);
    // Shorter at the end of the object, empty past it.
    expect((await client(async () => counted(all, 200).res).getRange('k', 2 * MB - 10, 50))?.equals(all.subarray(2 * MB - 10))).toBe(true);
    expect((await client(async () => counted(all, 200).res).getRange('k', 3 * MB, 50))?.length).toBe(0);
  });

  it('a whole read refuses more than the caller named, and gives an object of exactly that size', async () => {
    const all = pattern(2 * MB);
    const body = counted(all);
    await expect(client(async () => body.res).get('k', 100 * KB)).rejects.toMatchObject({ code: 'TOO_LARGE' });
    expect(body.read()).toBeLessThanOrEqual(100 * KB + 2 * CHUNK);
    expect((await client(async () => counted(all).res).get('k', all.length))?.equals(all)).toBe(true);
  });

  it('the connection test reads back no more than the object it wrote', async () => {
    const bodies: ReturnType<typeof counted>[] = [];
    const store = client(async (_url, init) => {
      if (init.method !== 'GET') return new Response(null, { status: 200 });
      const b = counted(pattern(2 * MB), init.headers.range || init.headers['x-ms-range'] ? 206 : 200);
      bodies.push(b);
      return b.res;
    });
    const r = await probeStore(store, 'p/');
    expect(r.ok).toBe(false);
    // The listing is the one answer with the listing's own limit; the reads of the object stop at once.
    expect(bodies.length).toBeGreaterThanOrEqual(4);
    expect(bodies.map(b => b.read()).filter(n => n > 2 * CHUNK).length).toBeLessThanOrEqual(1);
  });
});

describe('a stored file whose bytes are in a store', () => {
  const ALICE = 'alice@node-1';
  const file = (key: string, data: Buffer): StorageFileRecord => ({ key, ownerGaii: ALICE, visibility: 'private', mimeType: 'application/octet-stream', size: data.length, data, createdAt: '2026-12-01T00:00:00Z' });

  /** Real SQLite and a real S3 client on objects in this process; `swap` changes what the store answers. */
  function world() {
    const objects = new Map<string, Buffer>();
    const reads: ReturnType<typeof counted>[] = [];
    const store = s3(async (url, init) => {
      if (init.method === 'PUT') { objects.set(url, Buffer.from(init.body!)); return new Response(null, { status: 200 }); }
      if (init.method === 'DELETE') { objects.delete(url); return new Response(null, { status: 204 }); }
      const all = objects.get(url);
      if (!all) return new Response(null, { status: 404 });
      const m = /^bytes=(\d+)-(\d+)$/.exec(init.headers.range ?? '');
      const b = m ? counted(all.subarray(Number(m[1]), Number(m[2]) + 1), 206) : counted(all);
      reads.push(b);
      return b.res;
    });
    const storage = new SqliteStorage(':memory:') as unknown as Storage;
    // The node's own limit of 1 MB per file, through the resolver the node installs.
    const { maxFileBytes } = createFileStoreResolver({ storage, config: { storageMaxFileSizeMb: 1 } as AimeatConfig });
    wrapStorageWithFileStores(storage, { forWrite: async () => ({ storeId: 'owner:alice@node-1/main', store, prefix: 'p/' }), forRead: async () => store, maxFileBytes });
    return { storage, reads, swap: (data: Buffer) => { for (const k of objects.keys()) objects.set(k, data); } };
  }

  it('an object that is larger than its row and the per-file limit is refused, and the read stops at the limit', async () => {
    const { storage, reads, swap } = world();
    await storage.createStorageFile(file('note.bin', pattern(500)));
    swap(pattern(2 * MB));
    await expect(storage.getStorageFile(ALICE, 'note.bin')).rejects.toMatchObject({ code: 'TOO_LARGE' });
    expect(reads.at(-1)!.read()).toBeLessThanOrEqual(MB + 2 * CHUNK);
  });

  // The uses that must stay.
  it('a file larger than the per-file limit, as a direct upload may be, reads back whole and by range', async () => {
    const { storage } = world();
    const big = pattern(3 * MB + 17);
    await storage.createStorageFile(file('film.bin', big));
    const got = await storage.getStorageFile(ALICE, 'film.bin');
    expect(createHash('sha256').update(got!.data).digest('hex')).toBe(createHash('sha256').update(big).digest('hex'));
    expect((await storage.readStorageFileRange(ALICE, 'film.bin', 2 * MB, 1000))?.equals(big.subarray(2 * MB, 2 * MB + 1000))).toBe(true);
    expect((await storage.readStorageFileRange(ALICE, 'film.bin', 3 * MB, 4 * MB))?.equals(big.subarray(3 * MB))).toBe(true);
  });

  it('an object the person replaced in their own bucket reads as it is while it is under the per-file limit', async () => {
    const { storage, swap } = world();
    await storage.createStorageFile(file('note.bin', pattern(500)));
    swap(pattern(700 * KB));
    expect((await storage.getStorageFile(ALICE, 'note.bin'))?.data.length).toBe(700 * KB);
  });
});
