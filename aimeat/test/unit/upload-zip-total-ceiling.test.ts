/**
 * @file test/unit/upload-zip-total-ceiling.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The bytes one extension or cortex ZIP may unpack to in all (services/upload/zip.ts). The
 *   ratio of ten to the ZIP's own size was the only limit, so a ZIP of 25 MB unpacked to 250 MB in
 *   memory. The ceiling is 64 MB, and never under the largest ZIP the upload address takes, so an
 *   operator's library for the node's shelf still installs with files of the node's file size.
 * @usage cd aimeat && pnpm exec vitest run test/unit/upload-zip-total-ceiling.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-30 — Initial.
 */
import { randomBytes } from 'node:crypto';
import { crc32, deflateRawSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import type { AimeatConfig } from '../../src/config.js';
import { parseCortexZip, parseExtensionZip } from '../../src/services/upload/zip.js';

const MB = 1024 * 1024;
const config = {
  extensionMaxCodeSizeKb: 256, extensionMaxMemoryMb: 64, extensionTimeoutMs: 30_000, extensionMaxApiCalls: 20,
  extensionZipMaxFiles: 1000, cortexMaxLibSizeKb: 512, storageMaxFileSizeMb: 50,
} as unknown as AimeatConfig;

/** A ZIP of deflated entries. */
function makeZip(files: Array<[string, Buffer]>): Buffer {
  const locals: Buffer[] = [], centrals: Buffer[] = [];
  let offset = 0;
  for (const [name, raw] of files) {
    const nameBuf = Buffer.from(name, 'utf8');
    const comp = deflateRawSync(raw, { level: 1 });
    const crc = crc32(raw) >>> 0;
    const lf = Buffer.alloc(30);
    lf.writeUInt32LE(0x04034b50, 0); lf.writeUInt16LE(20, 4); lf.writeUInt16LE(8, 8);
    lf.writeUInt32LE(crc, 14); lf.writeUInt32LE(comp.length, 18); lf.writeUInt32LE(raw.length, 22); lf.writeUInt16LE(nameBuf.length, 26);
    locals.push(lf, nameBuf, comp);
    const cd = Buffer.alloc(46);
    cd.writeUInt32LE(0x02014b50, 0); cd.writeUInt16LE(20, 4); cd.writeUInt16LE(20, 6); cd.writeUInt16LE(8, 10);
    cd.writeUInt32LE(crc, 16); cd.writeUInt32LE(comp.length, 20); cd.writeUInt32LE(raw.length, 24); cd.writeUInt16LE(nameBuf.length, 28);
    cd.writeUInt32LE(offset, 42);
    centrals.push(cd, nameBuf);
    offset += lf.length + nameBuf.length + comp.length;
  }
  const directory = Buffer.concat(centrals);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(files.length, 8); end.writeUInt16LE(files.length, 10);
  end.writeUInt32LE(directory.length, 12); end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, directory, end]);
}

/** Text that compresses about five times, as script code does, so the ratio is never the reason. */
const chunk = Buffer.concat([Buffer.from(randomBytes(150 * 1024).toString('hex')), Buffer.alloc(700 * 1024, 0x20)]);
const filler = (mb: number): Buffer => Buffer.concat(Array.from({ length: Math.ceil((mb * MB) / chunk.length) }, () => chunk)).subarray(0, mb * MB);

const extensionManifest = (scripts: string[]) => Buffer.from(`metadata:
  name: large
  version: "1.0.0"
  description: "Many scripts"
  author: alice
actions:
${scripts.map((s, i) => `  - id: a${i}
    method: post
    path: /a${i}
    script: ${s}
    input: { type: object }
    output: { type: object }`).join('\n')}
`);

const cortexManifest = (spec: string) => Buffer.from(`apiVersion: cortex.aimeat.org/v1
kind: Extension
metadata:
  name: demo-v1
  namespace: alice
  description: A demo library.
spec:
  version: "1.0.0"
${spec}  components:
    - type: lib
      name: main
      filename: main.js
      exports: [go]
      api_surface: go()
`);

describe('the bytes a ZIP unpacks to in all', () => {
  it('FAILURE: an extension ZIP that unpacks to more than 64 MB is refused for its size', async () => {
    const zip = makeZip([['manifest.yaml', extensionManifest(['main.js'])], ['scripts/main.js', filler(66)]]);
    const parsed = await parseExtensionZip(zip, config, 'alice');
    expect(parsed).toMatchObject({ ok: false, error: expect.stringContaining('unpacks to more than 64 MB') });
  });

  it('FAILURE: a cortex ZIP that unpacks to more than 64 MB is refused for its size, an operator\'s past 150 MB', async () => {
    const zip = makeZip([['manifest.yaml', cortexManifest('')], ['libs/main.js', filler(66)]]);
    expect(await parseCortexZip(zip, config, 'alice')).toMatchObject({ ok: false, error: expect.stringContaining('unpacks to more than 64 MB') });
    const larger = makeZip([['manifest.yaml', cortexManifest('  shelf: node\n')], ...Array.from({ length: 4 }, (_, i): [string, Buffer] => [`libs/part${i}.js`, filler(40)])]);
    expect(await parseCortexZip(larger, config, 'alice', { operator: true })).toMatchObject({ ok: false, error: expect.stringContaining('unpacks to more than 150 MB') });
  }, 30_000);

  it('EDGE: a ZIP that passes the ratio of ten is still refused as a zip bomb', async () => {
    const zip = makeZip([['manifest.yaml', extensionManifest(['main.js'])], ['scripts/main.js', Buffer.alloc(8 * MB)]]);
    expect(await parseExtensionZip(zip, config, 'alice')).toMatchObject({ ok: false, error: expect.stringContaining('possible zip bomb') });
  });

  it('USE KEPT: an extension with nearly all the code one may store, 30 MB, installs', async () => {
    const names = Array.from({ length: 125 }, (_, i) => `s${i}.js`);
    const script = Buffer.concat([Buffer.from('export default async function () { return { ok: true }; }\n/*'), filler(1).subarray(0, 245 * 1024), Buffer.from('*/')]);
    const parsed = await parseExtensionZip(makeZip([['manifest.yaml', extensionManifest(names)], ...names.map((n): [string, Buffer] => [`scripts/${n}`, script])]), config, 'alice');
    expect(parsed.error).toBeUndefined();
    expect(parsed.record?.actions).toHaveLength(125);
  }, 30_000);

  it('USE KEPT: an operator\'s library for the node\'s shelf installs with three files of 40 MB', async () => {
    const files: Array<[string, Buffer]> = [['manifest.yaml', cortexManifest('  shelf: node\n')], ['libs/main.js', filler(40)], ['libs/core.wasm', filler(40)], ['libs/more.js', filler(40)]];
    const parsed = await parseCortexZip(makeZip(files), config, 'alice', { operator: true });
    expect(parsed.error).toBeUndefined();
    expect(Object.keys(parsed.libs ?? {}).sort()).toEqual(['core.wasm', 'main.js', 'more.js']);
  }, 30_000);

  it('USE KEPT: a node that allows larger scripts takes an extension as large as its upload address does', async () => {
    const roomy = { ...config, extensionMaxCodeSizeKb: 2048 } as AimeatConfig;
    const names = Array.from({ length: 40 }, (_, i) => `s${i}.js`);
    const files = names.map((n): [string, Buffer] => [`scripts/${n}`, filler(2)]);
    const parsed = await parseExtensionZip(makeZip([['manifest.yaml', extensionManifest(names)], ...files]), roomy, 'alice');
    expect(parsed.error).toBeUndefined();
    expect(parsed.record?.actions).toHaveLength(40);
  }, 30_000);
});
