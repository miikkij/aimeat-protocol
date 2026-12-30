/**
 * @file test/unit/vendor-libs-retry.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description scripts/vendor-libs.mjs against a local server that serves an asset's bytes damaged. The
 *   script is copied into a small tree of its own, because it finds the manifest beside itself.
 *   - A damaged answer is asked again, and the right bytes that follow are put in place. On 2026-12-30 one
 *     damaged answer from the CDN failed the build job of CI.
 *   - Bytes that stay wrong are never put in place, and the run fails.
 * @usage cd aimeat && pnpm exec vitest run test/unit/vendor-libs-retry.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-30 — Initial, with the fix.
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { createHash } from 'node:crypto';
import { execFile } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const RIGHT = Buffer.from('the pinned bytes of the asset');
const DAMAGED = Buffer.from('the pinned bytes of the asseX');

let root: string;
let server: http.Server;
let asked = 0;
/** How many answers are damaged before the right one. */
let damagedFirst = 0;

beforeEach(async () => {
  asked = 0;
  server = http.createServer((_req, res) => { asked++; res.end(asked <= damagedFirst ? DAMAGED : RIGHT); });
  await new Promise<void>(done => server.listen(0, '127.0.0.1', done));
  root = mkdtempSync(join(tmpdir(), 'aimeat-vendor-'));
  mkdirSync(join(root, 'scripts'));
  mkdirSync(join(root, 'public', 'lib'), { recursive: true });
  // The waits between the tries are 1, 2 and 7 ms here; everything else is the script as it is.
  const source = readFileSync(resolve('scripts/vendor-libs.mjs'), 'utf8');
  const quick = source.replace('[2_000, 5_000, 15_000]', '[1, 2, 7]');
  expect(quick, 'the waits of the script were not found').not.toBe(source);
  writeFileSync(join(root, 'scripts', 'vendor-libs.mjs'), quick);
  writeFileSync(join(root, 'public', 'lib', 'vendored-assets.json'), JSON.stringify({ assets: [{
    path: 'lib/x/x.wasm', url: `http://127.0.0.1:${(server.address() as AddressInfo).port}/x.wasm`,
    bytes: RIGHT.length, sha256: createHash('sha256').update(RIGHT).digest('hex'),
  }] }));
});
afterEach(async () => {
  await new Promise<void>(done => { server.close(() => done()); server.closeAllConnections(); });
  rmSync(root, { recursive: true, force: true });
});

const run = () => new Promise<{ code: number; text: string }>(done => {
  const env = { ...process.env, AIMEAT_SKIP_VENDOR: '' };
  execFile(process.execPath, [join(root, 'scripts', 'vendor-libs.mjs')], { env }, (err, out, errText) => {
    done({ code: err ? Number(err.code ?? 1) : 0, text: out + errText });
  });
});

describe('a vendored asset whose bytes arrive damaged', () => {
  it('is asked again, and the right bytes are put in place', async () => {
    damagedFirst = 1;
    const r = await run();
    expect(r.text).toContain('trying again');
    expect(r.code).toBe(0);
    expect(asked).toBe(2);
    expect(readFileSync(join(root, 'public', 'lib', 'x', 'x.wasm'))).toEqual(RIGHT);
  });

  it('DENIAL: is never put in place when every answer is damaged, and the run fails and says why', async () => {
    damagedFirst = 99;
    const r = await run();
    expect(r.code).not.toBe(0);
    expect(asked).toBe(4);
    expect(r.text).toContain('sha256 mismatch');
    expect(r.text).toContain('Do NOT ship this file');
    const dir = join(root, 'public', 'lib', 'x');
    expect(existsSync(dir) ? readdirSync(dir) : []).toEqual([]);
  });
});
