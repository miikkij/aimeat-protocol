/**
 * @file test/unit/check-load-dependent-timing.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Proof that `pnpm check:load-dependent-timing` finds production code whose result or
 *   budget depends on how busy the machine is, on the texts fixed on 2026-12-14 (the PDF filters'
 *   16 KB inflate, the ZIP readers' yauzl inflate, the classification budget charged with
 *   performance.now()), and stays quiet for the fixed texts, a reported total, a timeout, a poll
 *   loop that awaits, a synchronous decompression, a comment and a string.
 * @usage cd aimeat && pnpm exec vitest run test/unit/check-load-dependent-timing.test.ts
 * @version-history
 *   v1.0.0 -- 2026-12-14 -- Initial, with the gate (wish-tarkistus-luokalle-load-dependent-timing).
 */
import { describe, it, expect } from 'vitest';
import { loadTimingFindings, compareWithAllowed, allowedKey } from '../../scripts/check-load-dependent-timing.js';

const found = (source: string, file = 'src/services/x.ts'): string[] => loadTimingFindings(file, source).map(f => `${f.line} ${f.rule}`);

describe('check:load-dependent-timing, rule inflate-step', () => {
  it('finds the 16 KB inflate pdf-filters.ts had before 2026-12-14', () => {
    const old = [
      "import { createInflate, createBrotliDecompress, constants } from 'node:zlib';",
      "function zlibInto(kind: 'flate' | 'brotli', data: Buffer, sink: Sink): Promise<boolean> {",
      '  return new Promise((resolve, reject) => {',
      "    const z = kind === 'flate' ? createInflate({ finishFlush: constants.Z_SYNC_FLUSH }) : createBrotliDecompress();",
      '    z.on(\'data\', (chunk: Buffer) => { if (!sink(chunk)) z.destroy(); });',
      '    z.end(data);',
      '  });',
      '}',
    ].join('\n');
    expect(found(old, 'src/services/file-text/internal/pdf-filters.ts')).toEqual(['4 inflate-step', '4 inflate-step']);
  });

  it('stays quiet for the fixed text, which takes its step from inflateStep', () => {
    const fixed = [
      "import { createInflate, createBrotliDecompress, constants } from 'node:zlib';",
      "import { DEFLATE_MAX_RATIO, inflateStep } from '../compression/inflate-step.js';",
      "const most = Math.min(kind === 'flate' ? data.length * DEFLATE_MAX_RATIO : Infinity, limit + 1);",
      'const chunkSize = inflateStep(most);',
      "const z = kind === 'flate' ? createInflate({ finishFlush: constants.Z_SYNC_FLUSH, chunkSize }) : createBrotliDecompress({ chunkSize });",
    ].join('\n');
    expect(found(fixed)).toEqual([]);
  });

  it('finds a literal step below 1 MB, a one-shot inflate through the module and a DecompressionStream', () => {
    const src = [
      "import * as zlib from 'node:zlib';",
      'const a = zlib.createGunzip({ chunkSize: 64 * 1024 });',
      'const b = zlib.createGunzip({ chunkSize: 1 << 20 });',
      'zlib.gunzip(buf, (err, out) => done(err, out));',
      'zlib.gunzip(buf, { chunkSize: step }, (err, out) => done(err, out));',
      "const c = new DecompressionStream('gzip');",
    ].join('\n');
    expect(found(src)).toEqual(['2 inflate-step', '4 inflate-step', '6 inflate-step']);
  });

  it('follows require and a renamed import, and leaves the synchronous forms and other modules alone', () => {
    const src = [
      "const { createInflateRaw: raw } = require('zlib');",
      "import { gunzipSync, inflateSync } from 'node:zlib';",
      "import { inflate } from './my-inflate.js';",
      'const s = raw();',
      'const t = gunzipSync(buf, { maxOutputLength: max });',
      'const u = inflateSync(buf);',
      'const v = inflate(buf);',
      '// createInflate() in a comment',
      "const w = 'createGunzip()';",
    ].join('\n');
    expect(found(src)).toEqual(['4 inflate-step']);
  });
});

describe('check:load-dependent-timing, rule zip-entry-inflate', () => {
  const old = [
    "import yauzl from 'yauzl';",
    'zipfile.on(\'entry\', (entry: yauzl.Entry) => {',
    '  zipfile.openReadStream(entry, (e, stream) => {',
    "    if (e || !stream) { fail(new ZipSecurityError('READ_ERROR', 'Could not read entry')); return; }",
    '    stream.on(\'data\', (chunk: Buffer) => { total += chunk.length; });',
    '  });',
    '});',
  ].join('\n');

  it('finds the yauzl read safe-zip.ts had before 2026-12-14', () => {
    expect(found(old, 'src/services/compression/safe-zip.ts')).toEqual(['3 zip-entry-inflate']);
  });

  it('stays quiet in inflate-step.ts, the one module that reads an entry, and in a file without yauzl', () => {
    expect(found(old, 'src/services/compression/inflate-step.ts')).toEqual([]);
    expect(found('const s = storage.openReadStream(key, (err, stream) => use(stream));')).toEqual([]);
  });

  it('stays quiet for the fixed text, which reads through openEntryStream', () => {
    const fixed = old.replace("import yauzl from 'yauzl';", "import yauzl from 'yauzl';\nimport { openEntryStream } from './compression/inflate-step.js';")
      .replace('zipfile.openReadStream(entry,', 'openEntryStream(zipfile, entry,');
    expect(found(fixed, 'src/services/compression/safe-zip.ts')).toEqual([]);
  });
});

describe('check:load-dependent-timing, rule wall-clock-charge', () => {
  const old = [
    'let spent = 0;',
    'for (const rule of policy.rules) {',
    '  if (spent >= ITEM_MS) { deferred = true; continue; }',
    '  const t0 = performance.now();',
    '  const left = scopeLeft(key, t0);',
    '  if (left <= 0) { deferred = true; continue; }',
    '  const hit = testWithin(re, regexBody, Math.min(RULE_MS, ITEM_MS - spent, left));',
    '  const took = performance.now() - t0;',
    '  spent += took;',
    '  chargeScope(key, took, t0);',
    '}',
  ].join('\n');

  it('finds the wall-clock budget classification/detect.ts had before 2026-12-14', () => {
    expect(found(old, 'src/services/classification/detect.ts')).toEqual(['9 wall-clock-charge', '10 wall-clock-charge']);
  });

  it('stays quiet for the fixed text, which charges the thread\'s CPU time', () => {
    const fixed = old
      .replace('  const t0 = performance.now();', '  const now = performance.now();\n  const c0 = threadCpuMs();')
      .replace('scopeLeft(key, t0)', 'scopeLeft(key, now)')
      .replace('const took = performance.now() - t0;', 'const took = threadCpuMs() - c0;')
      .replace('chargeScope(key, took, t0)', 'chargeScope(key, took, now)');
    expect(found(fixed, 'src/services/classification/detect.ts')).toEqual([]);
  });

  it('finds a span of two kept readings, and one passed to a budget function', () => {
    const src = [
      'let used = 0;',
      'const start = Date.now();',
      'work();',
      'const end = Date.now();',
      'used += end - start;',
      'if (used > LIMIT) stop();',
      'spendBudget(account, Date.now() - start);',
    ].join('\n');
    expect(found(src)).toEqual(['5 wall-clock-charge', '7 wall-clock-charge']);
  });

  it('stays quiet for a reported total, a timeout and an age', () => {
    const src = [
      'const started = Date.now();',
      'const ms = Date.now() - started;',
      'this.msTotal += ms;',
      'if (ms > this.msMax) this.msMax = ms;',
      'if (Date.now() - started > TIMEOUT_MS) throw new Error("timed out");',
      'record({ lastSeen: Date.now() - 1000 });',
    ].join('\n');
    expect(found(src, 'src/cli/connect/tunnel-traffic.ts')).toEqual([]);
  });
});

describe('check:load-dependent-timing, rule wall-clock-work-loop', () => {
  it('finds a synchronous loop that stops on the clock, in its condition or in an if that leaves it', () => {
    const src = [
      'const deadline = Date.now() + 50;',
      'while (Date.now() < deadline) step();',
      'for (const r of rules) {',
      '  if (performance.now() > end) break;',
      '  run(r);',
      '}',
    ].join('\n');
    expect(found(src)).toEqual(['2 wall-clock-work-loop', '3 wall-clock-work-loop']);
  });

  it('stays quiet for a poll that awaits, a loop with no clock and a clock test that does not leave', () => {
    const src = [
      'async function poll() {',
      '  while (Date.now() < deadline) {',
      '    const out = await getTask(id);',
      '    if (out.done) return out;',
      '  }',
      '}',
      'for (let i = 0; i < n; i++) step(i);',
      'for (const r of rows) { if (Date.now() > r.expiresAt) expired.push(r); }',
    ].join('\n');
    expect(found(src)).toEqual([]);
  });
});

describe('check:load-dependent-timing ALLOWED', () => {
  it('passes a listed finding, fails a new one and names an entry no finding uses', () => {
    const [f] = loadTimingFindings('src/a.ts', "import { createGunzip } from 'zlib';\nconst g = createGunzip();");
    const { fresh, stale } = compareWithAllowed([f], { [allowedKey(f)]: 'reason', 'src/gone.ts:createGunzip()': 'reason' });
    expect(fresh).toEqual([]);
    expect(stale).toEqual(['src/gone.ts:createGunzip()']);
    expect(compareWithAllowed([f], {}).fresh).toHaveLength(1);
  });
});
