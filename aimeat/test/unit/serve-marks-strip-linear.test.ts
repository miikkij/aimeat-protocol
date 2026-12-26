/**
 * @file test/unit/serve-marks-strip-linear.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Taking the node's serve marks out of an uploaded page costs time linear in the page,
 *   and gives exactly what it gave before (secaudit 2026-12, portion 25, F-29f90cd135).
 *
 *   stripServedMarks runs on every publish before any other check, on pages up to the publish
 *   ceiling (5 MB by default). Four of its scans started again from each opener: the end of a `<div>`
 *   mark walked every later `</div>` inside a script until one sat in markup, the end of a script
 *   mark searched for `</script>` to the end of the page, the app body searched for `>` to the end
 *   of the page, and the AI-disclosure companions were looked for with lastIndexOf back to the start
 *   of the page. Each is the page's size times the number of openers. The bound is the thread CPU
 *   time (test/helpers/thread-cpu.ts).
 *
 *   The golden half: test/fixtures/serve-marks-strip-golden.json holds, for the fixture documents
 *   served with every mark and 4 000 built documents of test/unit/serve-marks-strip-corpus.ts, a hash
 *   of the document, a hash of what the strip made of it and the marks it named, captured from the
 *   strip before its scans changed; they strip exactly as they did, but for 124 malformed documents
 *   (see v1.1.0 below). The shipped pages change with the
 *   code, so they are held to what the old strip gave on each of them: a raw page comes back unchanged
 *   and a served one as its raw page.
 * @usage cd aimeat && pnpm exec vitest run test/unit/serve-marks-strip-linear.test.ts
 * @version-history
 *   v1.1.0 — 2026-12-26 — 124 of the 4 000 built rows re-captured: the strip splits a page as the serve
 *     pass does (utils/html-tag-scan.ts scanPage). Each of the 124 documents holds a label opener whose
 *     quoted value never got its own end, so the tags after it are its value; every other row is as it was.
 *   v1.0.2 — 2026-12-24 — 38 golden rows re-captured for the marks' :focus-visible rules: only the served
 *     document's hash and the marks' sizes changed, and every row's stripped result and mark names were
 *     checked equal to the old golden before it was written.
 *   v1.0.1 — 2026-12-20 — 38 golden rows re-captured for the marks' new label markup (a mark's <label>
 *     carries no aria-label): only the served document's hash and the marks' sizes changed, and every
 *     row's stripped result and mark names were checked equal to the old golden before it was written.
 *   v1.0.0 — 2026-12-17 — Initial (secaudit 2026-12, portion 25, F-29f90cd135).
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { stripServedMarks } from '../../src/services/app/serve-marks-strip.js';
import { cpuMs } from '../helpers/thread-cpu.js';
import { stripCorpus, hashOf } from './serve-marks-strip-corpus.js';

const KB = 1024;
const CEILING_MS = 400;
/** `unit` repeated to fill `bytes`. */
const fill = (unit: string, bytes: number): string => unit.repeat(Math.max(1, Math.floor(bytes / unit.length)));
const strip = (s: string) => stripServedMarks(Buffer.from(s, 'latin1'));

describe('the strip reads a hostile page in linear time (F-29f90cd135)', () => {
  it('div marks in markup, then a script that never closes, full of </div>', () => {
    const page = '<html><body>' + fill('<div id="aimeat-app-badge">', 192 * KB) + '<script>' + fill('</div>', 192 * KB) + '</body></html>';
    let removed = -1;
    const ms = cpuMs(() => { removed = strip(page).removed.length; });
    expect(removed).toBe(0);
    expect(ms).toBeLessThan(CEILING_MS);
  }, 300_000);

  it('the same with each of the other div marks and the app body', () => {
    for (const open of ['<div id="aimeat-ai-use">', '<div id="aimeat-app-info">', '<div id="aimeat-app-body">',
      '<div id="aimeat-ai-label" role="group" aria-label="x">']) {
      const page = fill(open, 128 * KB) + '<script>' + fill('</div>', 128 * KB);
      const ms = cpuMs(() => strip(page));
      expect([open, ms < CEILING_MS]).toEqual([open, true]);
    }
  }, 300_000);

  it('script marks whose element closes with `</script >`, so no `</script>` follows any of them', () => {
    const page = fill('<script type="application/json" id="aimeat-app-ref">x</script >', 1024 * KB);
    let removed = -1;
    const ms = cpuMs(() => { removed = strip(page).removed.length; });
    expect(removed).toBe(0);
    expect(ms).toBeLessThan(CEILING_MS);
  }, 300_000);

  it('AI-disclosure blocks with no record link before them', () => {
    const page = fill('<script type="application/ld+json" id="aimeat-ai-provenance">{}</script>', 1024 * KB);
    let removed = -1;
    const ms = cpuMs(() => { removed = strip(page).removed.length; });
    expect(removed).toBe(1);
    expect(ms).toBeLessThan(CEILING_MS);
  }, 300_000);

  it('app-body openers with no `>` anywhere after them', () => {
    const page = fill('<div id="aimeat-app-body"', 512 * KB);
    const ms = cpuMs(() => strip(page));
    expect(ms).toBeLessThan(CEILING_MS);
  }, 300_000);
});

describe('what the strip gives is unchanged', () => {
  const golden = JSON.parse(readFileSync(join(import.meta.dirname, '..', 'fixtures', 'serve-marks-strip-golden.json'), 'utf-8')) as Record<string, string>;

  it('on the fixture documents served with every mark and 4 000 built documents, as the golden holds', () => {
    const corpus = stripCorpus().filter(c => !c.name.startsWith('shipped:') && !c.name.startsWith('served'));
    expect(corpus.length).toBe(Object.keys(golden).length);
    const differ: string[] = [];
    for (const c of corpus) {
      const r = stripServedMarks(c.bytes);
      const now = `${hashOf(c.bytes)} ${hashOf(r.data)} ${r.removed.map(x => `${x.mark}:${x.bytes}`).join(',')}`;
      if (now !== golden[c.name]) differ.push(`${c.name}: ${golden[c.name]} -> ${now}`);
    }
    expect(differ).toEqual([]);
  }, 120_000);

  // The shipped pages change with the code (public/data/everything.html is generated), so they are held
  // to what the strip gave on every one of them when the golden was captured: a raw page comes back as
  // the same bytes with nothing removed, and a served one as its raw page.
  it('on every page the node ships, raw and served with every mark', () => {
    const corpus = stripCorpus();
    const raw = new Map(corpus.filter(c => c.name.startsWith('shipped:')).map(c => [c.name.slice('shipped:'.length), c.bytes]));
    const differ: string[] = [];
    for (const c of corpus) {
      const r = stripServedMarks(c.bytes);
      if (c.name.startsWith('shipped:')) {
        if (r.removed.length || r.data !== c.bytes) differ.push(`${c.name}: removed ${r.removed.map(x => x.mark).join(',')}`);
      } else if (c.name.startsWith('served')) {
        const source = raw.get(c.name.slice(c.name.indexOf(':') + 1));
        if (!source || hashOf(r.data) !== hashOf(source)) differ.push(`${c.name}: not its raw page`);
      }
    }
    expect(raw.size).toBeGreaterThan(30);
    expect(differ).toEqual([]);
  }, 120_000);
});
