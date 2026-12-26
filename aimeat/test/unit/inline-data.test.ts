/**
 * @file test/unit/inline-data.test.ts
 * @description What a publish says when a page carries its pictures or game data inside itself
 *   (services/app/internal/inline-data.ts): base64 files past 200 kB and JSON data blocks past 100 kB are
 *   named with their sizes; an icon, a font, a small configuration block and a page with neither
 *   are told nothing, and a multi-megabyte page is measured in linear time.
 * @usage cd aimeat && pnpm exec vitest run test/unit/inline-data.test.ts
 * @version-history
 *   v1.0.1 — 2026-12-14 — The time bound reads the thread's CPU time (test/helpers/thread-cpu.ts), not
 *     the wall clock: under the parallel unit run the wall clock counted waiting for a core.
 *   v1.0.0 — 2026-12-08 — Initial (wish-pelien-sis-lt-kaikille-assets-luettelo-pelidata-tulostaulu-y).
 */
import { describe, expect, it } from 'vitest';
import { inlineDataFindings, measureInlineData } from '../../src/services/app/internal/inline-data.js';
import { getAppdevPitfalls } from '../../src/data/appdev-pitfalls.js';
import { threadCpuMs } from '../helpers/thread-cpu.js';

const b64 = (n: number) => 'A'.repeat(n);
const page = (body: string) => `<!DOCTYPE html><html><head></head><body>${body}<script>var x = 1;</script></body></html>`;
const jsonBlock = (n: number, id = 'data') => `<script type="application/json" id="${id}">{"t":"${'x'.repeat(n)}"}</script>`;

describe('inlineDataFindings', () => {
  it('names base64 files past 200 kB, with their count and size', () => {
    const html = page(`<img src="data:image/png;base64,${b64(150 * 1024)}"><style>@font-face{src:url(data:font/woff;base64,${b64(80 * 1024)})}</style>`);
    const out = inlineDataFindings(html);
    expect(out).toHaveLength(1);
    expect(out[0]).toMatchObject({ pitfall: 'inline-assets-and-data', severity: 'warn', url: '/v1/appdev/pitfalls/inline-assets-and-data' });
    expect(out[0]!.message).toContain('2 file(s)');
    expect(out[0]!.message).toContain('AIMEAT.assets.upload');
  });

  it('names JSON data blocks past 100 kB, the base64 inside them counted as files too', () => {
    const html = page(jsonBlock(90 * 1024, 'story') + jsonBlock(60 * 1024, 'levels')
      + `<script type="application/json" id="art">{"hero":"data:image/png;base64,${b64(220 * 1024)}"}</script>`);
    const m = measureInlineData(html);
    expect(m.json.count).toBe(3);
    expect(m.files.count).toBe(1);
    const msg = inlineDataFindings(html)[0]!.message;
    expect(msg).toContain('3 JSON data block(s)');
    expect(msg).toContain('1 file(s)');
  });

  it('says nothing to an icon, a font and a small configuration block', () => {
    const html = page(`<link rel="icon" href="data:image/png;base64,${b64(4000)}"><style>@font-face{src:url(data:font/woff2;base64,${b64(40 * 1024)})}</style>${jsonBlock(2000)}`);
    expect(inlineDataFindings(html)).toEqual([]);
  });

  it('does not count a data: address that is not base64, or a script that is code', () => {
    const html = page(`<img src="data:image/svg+xml,${'%3Csvg%3E'.repeat(40000)}"><script>var big = "${'y'.repeat(300 * 1024)}";</script>`);
    expect(inlineDataFindings(html)).toEqual([]);
  });

  it('measures a page of megabytes in linear time', () => {
    const html = page('data:'.repeat(200000) + `data:image/png;base64,${b64(3 * 1024 * 1024)}`);
    const t = threadCpuMs();
    expect(measureInlineData(html).files.bytes).toBe(3 * 1024 * 1024);
    expect(threadCpuMs() - t).toBeLessThan(2000);
  });

  it('links to a pitfall the registry serves', () => {
    expect(getAppdevPitfalls().some(p => p.id === 'inline-assets-and-data' && p.enforcedBy === 'inline-data:inlineDataFindings')).toBe(true);
  });
});
