/**
 * @file test/unit/published-page-scan-linear.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Every reader of a published page answers a hostile page in linear time (secaudit
 *   2026-12, portion 23: F-e6c15b219f, F-a421ae1501, F-b0cdee167c, F-9677857453 and C1).
 *
 *   Each reader below ran a pattern with an unbounded run beside another (`<meta\b[^>]*name…[^>]*`,
 *   `<script\b[^>]*…`, `<style…>([\s\S]*?)<\/style>`, `\{[^}]*\bfiles\s*:`, `createElementNS\s*\([^)]*\)`,
 *   `<!--[\s\S]*?-->`) on the event loop, over a page the publisher chose (up to 5 MB): a page of
 *   openers that close nothing cost the square of its size, and a head of repeated names the cube.
 *   Measured on 1 MB before the fix: 16 to 48 s per reader; on a 64 kB head, 0.15 s per meta
 *   pattern, 1.8 s per publish; on a 32 kB head, 5.5 s for the WebMCP opt-out read on every serve.
 *
 *   Each case sizes its input so the old reading took a second or more on this machine and bounds
 *   the thread CPU time (test/helpers/thread-cpu.ts, not the wall clock) well under that. The
 *   readers that cut the page to a 64 kB or 8 kB head are called several times, so their old cost
 *   adds up past the noise of one clock tick. What each reader still answers on an ordinary page is
 *   test/unit/published-page-scan-kept.test.ts.
 * @usage cd aimeat && pnpm exec vitest run test/unit/published-page-scan-linear.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-16 — Initial (secaudit 2026-12, portion 23).
 */
import { describe, expect, it } from 'vitest';
import type { AimeatConfig } from '../../src/config.js';
import { lintAppAiCapabilityUse } from '../../src/services/app/internal/ai-capability-hints.js';
import { lintAppArtifact } from '../../src/services/app/artifact-lint.js';
import { declaredNeedsOf } from '../../src/services/app/internal/declared-needs.js';
import { parseFormatMdMeta } from '../../src/services/app/format-md.js';
import { parseDeclaredIntakeForms } from '../../src/services/internet-opening/intake-forms.js';
import { gameFrameFindings } from '../../src/services/app/internal/game-frame.js';
import { handRolledFindings } from '../../src/services/app/hand-rolled.js';
import { fingerprint } from '../../src/services/app/similarity.js';
import { parseAppScopes } from '../../src/services/subdomain/protected-resource.js';
import { parseAiPosture } from '../../src/services/app/ai-posture.js';
import { lintAppHtmlForMobile } from '../../src/utils/app-mobile-lint.js';
import { declaredLevel } from '../../src/services/app/internal/build-level-meta.js';
import { bookPartsDeclared } from '../../src/services/app/internal/book-parts.js';
import { genreForkFindings, ownClassNames } from '../../src/services/app/internal/genre-fork.js';
import { oneLanguageFindings } from '../../src/services/app/internal/language-default.js';
import { wantsWebmcpBridge } from '../../src/utils/app-agent-discovery.js';
import { relaxAppCspMeta } from '../../src/routes/subdomain-app-html.js';
import { assetsScriptAt } from '../../src/services/app-space/adopt.js';
import { cpuMs, cpuMsAsync } from '../helpers/thread-cpu.js';

const KB = 1024;
/** The bound for every case: far under the second or more the old readings took, far over a clock tick. */
const CEILING_MS = 300;

const rep = (unit: string, bytes: number): string => unit.repeat(Math.ceil(bytes / unit.length)).slice(0, bytes);
const times = (n: number, fn: () => unknown) => () => { for (let i = 0; i < n; i++) fn(); };
const config = { baseUrl: 'https://aimeat.example', port: 40050, appAssetProbe: false } as unknown as AimeatConfig;

/** [what, the call on the hostile page] for the readers that are not async. */
const CASES: Array<[string, () => unknown]> = [
  // F-e6c15b219f: 1 MB took 19 s.
  ['ai-capability-hints on 256 kB of `ai.complete({`', () => lintAppAiCapabilityUse(rep('ai.complete({', 256 * KB), { models: [] })],
  // F-b0cdee167c: 1 MB took 3.5 s.
  ['declared-needs on 512 kB of `requires({needs:[`', () => declaredNeedsOf(rep('requires({needs:[', 512 * KB))],
  // F-9677857453: 0.19 s per call on its 64 kB head.
  ['format-md meta, ten calls on 64 kB of `<meta `', times(10, () => parseFormatMdMeta(rep('<meta ', 64 * KB)))],
  // C1 intake-forms.ts:60.
  ['intake-forms meta, ten calls on 64 kB of `<meta `', times(10, () => parseDeclaredIntakeForms(rep('<meta ', 64 * KB)))],
  // C1 game-frame.ts:45 and :47: 1 MB took 43 s.
  ['game-frame on 256 kB of `<script `', () => gameFrameFindings(rep('<script ', 256 * KB))],
  ['game-frame on 256 kB of `<script src="`', () => gameFrameFindings(rep('<script src="', 256 * KB))],
  // C1 game-frame.ts:57: the register read on the 8 kB head of a Phaser page.
  ['game-frame register, twenty calls on an 8 kB head of repeated names',
    times(20, () => gameFrameFindings(`<script src="/v1/libs/aimeat-phaser.js"></script>${rep('<meta name="aimeat-register" ', 8 * KB)}`))],
  // C1 hand-rolled.ts:119: 1 MB took 16 s.
  ['hand-rolled chart rule on 256 kB of `createElementNS(`',
    () => handRolledFindings(`<script src="/v1/libs/aimeat-atelier.js"></script><script>${rep('createElementNS(', 256 * KB)}</script>`)],
  // C1 hand-rolled.ts:122: the register read on the 8 kB head of a page that draws a chart.
  ['hand-rolled register, twenty calls on an 8 kB head of repeated names',
    times(20, () => handRolledFindings(`${rep('<meta name="aimeat-register" ', 8 * KB)}><script src="/v1/libs/aimeat-atelier.js"></script><script>document.createElementNS('http://www.w3.org/2000/svg', 'rect');</script>`))],
  // C1 similarity.ts:56-57: 1 MB took 32 s each.
  ['copy scan on 256 kB of `<!--`', () => fingerprint(rep('<!--', 256 * KB))],
  ['copy scan on 256 kB of `/* `', () => fingerprint(rep('/* ', 256 * KB))],
  // The app's scopes, read at every publish, grant and data-map check: 0.15 s per call on 64 kB.
  ['parseAppScopes, ten calls on 64 kB of `<meta `', times(10, () => parseAppScopes(rep('<meta ', 64 * KB)))],
  ['parseAiPosture, ten calls on 64 kB of `<meta `', times(10, () => parseAiPosture(rep('<meta ', 64 * KB)))],
  // The mobile hints read the whole page: 1 MB took about 40 s.
  ['mobile lint on 256 kB of `<meta `', () => lintAppHtmlForMobile(rep('<meta ', 256 * KB))],
  // The 8 kB heads: a head of repeated names made each pattern cubic, 55 ms per call.
  ['declaredLevel, twenty calls on an 8 kB head of repeated names', times(20, () => declaredLevel(rep('<meta name="aimeat-level" ', 8 * KB)))],
  ['bookPartsDeclared, twenty calls on an 8 kB head of repeated names', times(20, () => bookPartsDeclared(rep('<meta name="aimeat-book-parts" ', 8 * KB)))],
  ['genre fork, twenty calls on an 8 kB head of repeated names', times(20, () => genreForkFindings(rep('<meta name="aimeat-register" ', 8 * KB)))],
  ['ownClassNames, twenty calls on an 8 kB head of repeated names', times(20, () => ownClassNames(rep('<meta name="aimeat-register" ', 8 * KB)))],
  ['one-language, twenty calls on an 8 kB head of repeated names',
    times(20, () => oneLanguageFindings({ isUpdate: false, html: rep('<meta name="aimeat-locales" ', 8 * KB) }))],
  // Every serve of an app: the WebMCP opt-out took 5.5 s on a 32 kB head, the CSP rewrite 2.5 s on 256 kB.
  ['WebMCP opt-out on a 24 kB head of repeated names', () => wantsWebmcpBridge(rep('<meta name="aimeat-webmcp" ', 24 * KB))],
  ['CSP meta rewrite on 256 kB of `<meta `', () => relaxAppCspMeta(rep('<meta ', 256 * KB), 'https://aimeat.example')],
  // The app space's adopt: 256 kB took 6 s.
  ['adopt assets script on 256 kB of `<script src="`', () => assetsScriptAt(rep('<script src="', 256 * KB))],
];

describe('the readers of a published page answer a hostile page in linear time (secaudit 2026-12, portion 23)', () => {
  for (const [what, call] of CASES) {
    it(what, () => {
      const ms = cpuMs(call);
      expect(ms, what).toBeLessThan(CEILING_MS);
    }, 120_000);
  }

  // F-a421ae1501: an Atelier page with a daisyUI class reads every `<style>` body; 1 MB took 18 s.
  it('the artifact lint reads 256 kB of unclosed `<style>` on an Atelier page', async () => {
    const html = `<!DOCTYPE html><html><head><meta name="aimeat-track" content="atelier"></head><body><div class="btn"></div>${rep('<style>', 256 * KB)}`;
    const ms = await cpuMsAsync(() => lintAppArtifact(html, config));
    expect(ms).toBeLessThan(CEILING_MS);
  }, 120_000);

  // C1 artifact-lint.ts:361, :386, :434, :748, :773, :791: 1.8 s per publish on a 64 kB head.
  it('the artifact lint reads a 64 kB head of `<meta ` openers', async () => {
    const html = `${rep('<meta ', 64 * KB)}<script src="/v1/libs/aimeat-atelier.js"></script>`;
    const ms = await cpuMsAsync(() => lintAppArtifact(html, config));
    expect(ms).toBeLessThan(CEILING_MS);
  }, 120_000);

  it('the artifact lint reads a 64 kB head of `<meta name="x" ` and of `daisyui`', async () => {
    const ms = await cpuMsAsync(async () => {
      await lintAppArtifact(`${rep('<meta name="x" ', 64 * KB)}`, config);
      await lintAppArtifact(`${rep('daisyui', 64 * KB)}`, config);
    });
    expect(ms).toBeLessThan(CEILING_MS);
  }, 120_000);
});
