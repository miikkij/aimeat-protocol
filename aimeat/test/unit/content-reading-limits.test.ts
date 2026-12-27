/**
 * @file test/unit/content-reading-limits.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What reading one item may take from the node and from the other accounts (security review
 *   portion 41): an SVG's numbers on the event loop (F-773fee768a), long metadata in the shared facts
 *   record (F-f520882a6c), a quoted XMP value (F-b2108ba7d0), whose arrived item is read next
 *   (F-5569fb8acc), how many files of one account are loaded at a time (F-d1257f001b), and the memory
 *   options of every FFmpeg run (F-e4f0e3ccd4).
 * @usage cd aimeat && pnpm exec vitest run test/unit/content-reading-limits.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-23 — Initial.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import * as zlib from 'node:zlib';
import type { Storage } from '../../src/storage/interface.js';
import { readImageFacts } from '../../src/services/content/internal/extract-image.js';
import { readTechnicalFacts } from '../../src/services/content/internal/technical.js';
import { xmpIsBounded } from '../../src/services/content/internal/xmp-shape.js';
import { inspectSource } from '../../src/services/content/internal/pipeline.js';
import { getFacts, sourceIdOf } from '../../src/services/content-record/facts-store.js';
import { contentAfterStore, flushContentIntake } from '../../src/services/content/intake.js';
import * as video from '../../src/services/content/internal/extract-video.js';
import { ghii, makeRiskWorld, type RiskWorld } from '../helpers/content-risk-world.js';

function chunk(type: string, data: Buffer): Buffer {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const td = Buffer.concat([Buffer.from(type, 'latin1'), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(zlib.crc32(td) >>> 0);
  return Buffer.concat([len, td, crc]);
}
/** A 1x1 PNG whose iTXt chunk carries `xmp`. */
function pngWithXmp(xmp: string): Buffer {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(1, 0); ihdr.writeUInt32BE(1, 4); ihdr[8] = 8; ihdr[9] = 2;
  const itxt = Buffer.concat([Buffer.from('XML:com.adobe.xmp\0\0\0\0\0', 'latin1'), Buffer.from(xmp, 'utf8')]);
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', ihdr), chunk('iTXt', itxt), chunk('IEND', Buffer.alloc(0))]);
}
const packet = (title: string) =>
  '<x:xmpmeta xmlns:x="adobe:ns:meta/"><rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#"><rdf:Description>'
  + `<dc:title><rdf:Alt><rdf:li xml:lang="x-default">${title}</rdf:li></rdf:Alt></dc:title></rdf:Description></rdf:RDF></x:xmpmeta>`;

describe('what a picture says about itself', () => {
  it('F-773fee768a: the numbers of an SVG\'s viewBox are read only so far', async () => {
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 20 ${'0 '.repeat(15_000_000)}"><title>Big</title></svg>`;
    const bytes = Buffer.from(svg);
    const cpu = process.cpuUsage();
    await readImageFacts(bytes, 'image/svg+xml');
    const used = process.cpuUsage(cpu);
    expect((used.user + used.system) / 1000).toBeLessThan(300);
  });

  it('use kept: an ordinary SVG gives its size and its title', async () => {
    const { facts, errors } = await readImageFacts(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 640 480"><title>A map</title></svg>'), 'image/svg+xml');
    expect(errors).toEqual({});
    expect(facts).toMatchObject({ width: 640, height: 480, title: 'A map' });
  });

  it('F-f520882a6c: long metadata is cut, the facts say so, and an ordinary title is kept whole', async () => {
    const config = {} as never;
    const read = (title: string) => readTechnicalFacts({ config, storage: { getAiProvenance: async () => undefined } },
      { bytes: pngWithXmp(packet(title)), mimeType: 'image/png', filename: 'a.png', ffprobePath: 'ffprobe' });
    const long = (await read('A'.repeat(300_000))).technical;
    expect(Buffer.byteLength(JSON.stringify(long))).toBeLessThan(64 * 1024);
    expect(long.image?.title?.startsWith('AAAA')).toBe(true);
    expect((long as { cut?: boolean }).cut).toBe(true);
    const plain = (await read('The harbour at dusk')).technical;
    expect(plain.image?.title).toBe('The harbour at dusk');
    expect((plain as { cut?: boolean }).cut).toBeUndefined();
  });

  it('F-b2108ba7d0: an XMP packet with elements inside a quoted value is refused, one with a quoted > is read', () => {
    expect(xmpIsBounded(`<a:b c.d="${'<x:y>'.repeat(1000)}"></a:b>`)).toBe(false);
    expect(xmpIsBounded('<a:b c="x > y"></a:b>')).toBe(true);
  });
});

/** A storage whose file reads wait at a gate, per account, and are counted. */
function gated(inner: Storage) {
  const gates = new Map<string, { open: Promise<void>; release: () => void }>();
  const state = { now: 0, most: 0, order: [] as string[] };
  const storage = new Proxy(inner as object, {
    get(t, p) {
      const v = Reflect.get(t, p, t) as unknown;
      if (typeof v !== 'function') return v;
      if (p !== 'getStorageFile') return (v as (...a: unknown[]) => unknown).bind(t);
      return async (owner: string, key: string) => {
        if (!key.startsWith('in/')) return inner.getStorageFile(owner, key);
        state.now += 1; state.most = Math.max(state.most, state.now); state.order.push(`${owner.split('@')[0]}:${key}`);
        await gates.get(owner)?.open;
        try { return await inner.getStorageFile(owner, key); } finally { state.now -= 1; }
      };
    },
  }) as Storage;
  return {
    storage, state,
    close(owner: string): () => void {
      let release!: () => void;
      const open = new Promise<void>((r) => { release = r; });
      gates.set(owner, { open, release });
      return release;
    },
  };
}
const until = async (what: () => boolean | Promise<boolean>, ms = 4000): Promise<boolean> => {
  for (const end = Date.now() + ms; Date.now() < end;) { if (await what()) return true; await new Promise((r) => { setTimeout(r, 10); }); }
  return false;
};

describe('one account\'s files and the others\'', () => {
  let w: RiskWorld;
  beforeEach(async () => { w = await makeRiskWorld(); });
  afterEach(async () => { await flushContentIntake(); w.close(); });
  const file = (name: string, key: string) => w.storage.createStorageFile({
    key, ownerGaii: ghii(name), visibility: 'private', mimeType: 'text/plain', size: 20, tags: [], data: Buffer.from(`The words of ${key}.`), createdAt: new Date().toISOString(),
  } as never);
  const known = (name: string, key: string) => getFacts(w.storage, ghii(name), sourceIdOf({ kind: 'file', owner: ghii(name), key }));

  it('F-5569fb8acc: an arrived file of another account is read while one account\'s slow file is', async () => {
    const g = gated(w.storage);
    const deps = { storage: g.storage, config: w.config };
    const release = g.close(ghii('alice'));
    for (const n of [1, 2, 3]) { await file('alice', `in/a${n}.txt`); contentAfterStore(deps, ghii('alice'), `in/a${n}.txt`); }
    await file('bob', 'in/b.txt');
    contentAfterStore(deps, ghii('bob'), 'in/b.txt');
    const bobRead = await until(async () => !!(await known('bob', 'in/b.txt')));
    const aliceMeanwhile = g.state.order.filter((o) => o.startsWith('alice'));
    release();
    await flushContentIntake();
    expect({ bobRead, aliceMeanwhile }).toEqual({ bobRead: true, aliceMeanwhile: ['alice:in/a1.txt'] });
    for (const n of [1, 2, 3]) expect(await known('alice', `in/a${n}.txt`)).not.toBeNull();
  });

  it('F-d1257f001b: at most two files of one account are loaded at a time, the others wait, and one past the waiting ones is told when to ask again', async () => {
    const g = gated(w.storage);
    const deps = { storage: g.storage, config: w.config };
    const release = g.close(ghii('alice'));
    const keys = Array.from({ length: 25 }, (_, i) => `in/f${i}.txt`);
    for (const k of keys) await file('alice', k);
    await file('bob', 'in/b.txt');
    const inspect = (name: string, key: string) => inspectSource(deps, w.decider(name), { kind: 'file', owner: ghii(name), key }, { stages: ['technical'] });
    const runs = keys.map((k) => inspect('alice', k).then(() => 'read', (e: { code?: string; status?: number; details?: { retry_after_sec?: number } }) => `${e.status} ${e.code} ${e.details?.retry_after_sec}`));
    await until(() => g.state.now >= 2, 1000);
    await new Promise((r) => { setTimeout(r, 100); });
    const loaded = g.state.now;
    const bob = await Promise.race([inspect('bob', 'in/b.txt').then(() => 'read'), new Promise((r) => { setTimeout(() => r('waits'), 3000); })]);
    release();
    const answers = await Promise.all(runs);
    expect({ loaded, bob }).toEqual({ loaded: 2, bob: 'read' });
    expect(answers.filter((a) => a === 'read')).toHaveLength(22);
    expect([...new Set(answers.filter((a) => a !== 'read'))]).toEqual(['429 RATE_LIMITED 10']);
    expect(g.state.most).toBeLessThanOrEqual(3);
    // Every place was given back: the ones refused are read when they are asked again.
    for (const k of keys.filter((_, i) => answers[i] !== 'read')) expect((await inspect('alice', k)).ran).toContain('technical');
  });
});

describe('every FFmpeg run bounds the memory a file can ask for (F-e4f0e3ccd4)', () => {
  const guard = (args: string[], input: string) => {
    const before = args.slice(0, args.indexOf(input));
    const of = (name: string) => (before.includes(name) ? Number(before[before.indexOf(name) + 1]) : NaN);
    return { block: of('-max_alloc'), pixels: of('-max_pixels'), threads: of('-threads') };
  };
  it('ffprobe and ffmpeg get the largest block, the largest picture (above 8K) and one thread before the input', () => {
    for (const args of [video.probeArgs('/tmp/in.mp4'), video.ffmpegInput?.('/tmp/in.mp4', ['-ss', '1']) ?? []]) {
      const g = guard(args, '/tmp/in.mp4');
      expect(g.block).toBeLessThanOrEqual(512 * 1024 * 1024);
      expect(g.threads).toBe(1);
      expect(g.pixels).toBeGreaterThanOrEqual(7680 * 4320);
      expect(g.pixels).toBeLessThanOrEqual(10_000 * 10_000);
      // Use kept: one plane of an 8K picture at 16 bits a sample fits in one block.
      expect(g.block).toBeGreaterThan(7680 * 4320 * 2);
    }
  });
});
