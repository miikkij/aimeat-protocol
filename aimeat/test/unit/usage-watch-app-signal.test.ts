/**
 * @file test/unit/usage-watch-app-signal.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The usage watch's scan of a published page (services/usage-watch/app-signal.ts): it takes
 *   time in proportion to the page, whatever the page holds, it runs only while the watch tracks, and it
 *   still finds a password field and code decoded at run time.
 * @version-history
 *   v1.0.1 — 2026-12-25 — The watch receives setAgentStopped (services/usage-watch/watch.ts).
 *   v1.0.0 — 2026-12-23 — Initial (security review portion 49, F-56c243d683).
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import type { AimeatConfig } from '../../src/config.js';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import type { Storage } from '../../src/storage/interface.js';
import { setAgentStopped } from '../../src/services/agent/stop.js';
import { appRiskShapes, watchAppPublished } from '../../src/services/usage-watch/app-signal.js';
import { configureUsageWatch, resetUsageWatchForTest, watchStatus } from '../../src/services/usage-watch/watch.js';
import { threadCpuMs } from '../helpers/thread-cpu.js';

const MB = 1024 * 1024;
const fill = (unit: string, size: number) => unit.repeat(Math.ceil(size / unit.length)).slice(0, size);
const timed = (text: string) => { const t0 = threadCpuMs(); const shapes = appRiskShapes(text); return { shapes, ms: threadCpuMs() - t0 }; };

describe('the scan of a published page', () => {
  it('stays quick on half a megabyte of input tags that never close', () => {
    // Measured before the change: 256 kB took 4 seconds and the time grew with the square of the size.
    const r = timed(fill('<input ', MB / 2));
    expect(r.shapes).toEqual([]);
    expect(r.ms).toBeLessThan(1000);
  });

  it.each([
    ['input tags that never close', '<input '],
    ['input tags with a type each', '<input type='],
    ['type words and spaces', '<input type     '],
    ['eval and spaces', 'eval(     '],
    ['new and spaces', 'new        '],
    ['new Function and spaces', 'new Function(    '],
    ['document.write and spaces', 'document.write(    '],
    ['open strings to atob', 'atob("AAAAAAAAAA'],
  ])('five megabytes of %s take under two seconds', (_what, unit) => {
    expect(timed(fill(unit, 5 * MB)).ms).toBeLessThan(2000);
  });

  it.each([
    ['one long run of spaces', `eval(${' '.repeat(5 * MB)}`],
    ['one long run after new', `new${' '.repeat(5 * MB)}`],
    ['one long encoded string that never ends', `atob("${'A'.repeat(5 * MB)}`],
    ['one long tag', `<input ${'x'.repeat(5 * MB)}`],
  ])('five megabytes in %s take under two seconds', (_what, text) => {
    expect(timed(text).ms).toBeLessThan(2000);
  });

  it('still finds a password field and hidden code, and leaves an ordinary page alone', () => {
    expect(appRiskShapes('<form><input name="a"><input\n class="x" TYPE = "password"></form>')).toEqual(['credential_form']);
    expect(appRiskShapes('<input name="a"> type="password"')).toEqual([]);
    expect(appRiskShapes('<input type="text"><p>password</p>')).toEqual([]);
    expect(appRiskShapes('<script>eval( atob("eA=="))</script>')).toEqual(['obfuscated']);
    expect(appRiskShapes(`<script>x=atob("${'QUJD'.repeat(600)}")</script>`)).toEqual(['obfuscated']);
    expect(appRiskShapes('<script>x=atob("QUJD")</script>')).toEqual([]);
  });
});

describe('the scan runs only while the watch tracks', () => {
  const config = {
    nodeId: 'uwa-node', usageWatchMode: 'off', usageWatchParts: '', usageWatchRetentionDays: 14, usageWatchKnownSources: [],
    usageWatchRuleSettings: [], usageWatchCustomRules: [], ipPrecisionV4: 24, ipPrecisionV6: 48,
  } as unknown as AimeatConfig;
  // Reading the page's text is what the scan costs, so a page that counts its reads shows whether it ran.
  const page = () => {
    let reads = 0;
    const input = {
      ownerGhii: 'alice@uwa-node', callerGaii: 'alice@uwa-node', ownerName: 'alice', filename: 'a.html',
      get html() { reads++; return '<input type="password">'; },
    };
    return { input, reads: () => reads };
  };
  beforeEach(() => { config.usageWatchMode = 'off'; configureUsageWatch(config, new SqliteStorage(':memory:') as unknown as Storage, setAgentStopped); });
  afterEach(async () => { await resetUsageWatchForTest(); });

  it('off: the page is not read; on: it is, and the watch hears of it', () => {
    const off = page();
    watchAppPublished(off.input);
    expect(off.reads()).toBe(0);
    config.usageWatchMode = 'shadow';
    const before = watchStatus().events;
    const on = page();
    watchAppPublished(on.input);
    expect(on.reads()).toBe(1);
    expect(watchStatus().events).toBe(before + 1);
  });
});
