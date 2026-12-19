/**
 * @file test/unit/dependency-map-packs.test.ts
 * @description An app uses a library pack when it loads the pack's OWN file, and not when it loads
 *   something the pack also needs.
 *
 *   A pack's `include` lists its prerequisites beside its own file: aimeat-voice names
 *   aimeat-auth.js first, aimeat-living names the Atelier stylesheet and script. The extractor said
 *   "uses the pack" when ANY of those paths was in the page, so every app that signs people in was
 *   recorded as using the voice library and every Atelier app as using aimeat-living. Measured on
 *   aimeat.io on 2026-09-19: the research call listed aimeat-voice, aimeat-living and aimeat-data
 *   for an app that loads none of the three, and a builder that read it reported the lie.
 * @usage cd aimeat && pnpm vitest run test/unit/dependency-map-packs.test.ts
 * @version-history
 *   v1.2.0 - 2026-12-19 - What a page does by hand is recorded under the library that does it (byHand).
 *   v1.1.0 - 2026-12-19 - An inline-script include line, a directory pinned to a full version, and
 *     the aimeat-rows pack.
 *   v1.0.0 — 2026-09-19 — Initial; the first unit test this module has.
 */
import { describe, it, expect } from 'vitest';
import { extractDependencies } from '../../src/services/dependency-map.js';

const packs = (html: string) => extractDependencies(html).packs.map(p => p.name).sort();

/** The head and scripts of the live app the false report was about. */
const DECISION_APP = `<link href="/lib/aimeat-atelier.css" rel="stylesheet" />
<script src="/lib/aimeat-boot.js"></script>
<script src="/v1/libs/aimeat-auth.js"></script>
<script src="/v1/libs/aimeat-atelier.js"></script>
<script src="/v1/libs/aimeat-decide.js"></script>
<script src="/v1/libs/aimeat-prompt.js"></script>`;

describe('what an app is recorded as using', () => {
  it('is what it loads: the live app that was reported wrongly', () => {
    expect(packs(DECISION_APP)).toEqual(['aimeat-atelier', 'aimeat-auth', 'aimeat-decide', 'aimeat-prompt']);
  });

  it('a prerequisite alone is not the pack that needs it', () => {
    expect(packs('<script src="/v1/libs/aimeat-auth.js"></script>')).toEqual(['aimeat-auth']);
    expect(packs('<link href="/lib/aimeat-atelier.css" rel="stylesheet" /><script src="/v1/libs/aimeat-atelier.js"></script>')).toEqual(['aimeat-atelier']);
  });

  it('the pack IS recorded when its own file is there, with its prerequisites', () => {
    expect(packs('<script src="/v1/libs/aimeat-auth.js"></script><script src="/v1/libs/aimeat-voice.js"></script>')).toEqual(['aimeat-auth', 'aimeat-voice']);
    expect(packs(DECISION_APP + '<script src="/v1/libs/aimeat-living.js"></script>')).toContain('aimeat-living');
  });

  it('a pack made of several files with no file named after it is still found by any of them', () => {
    expect(packs('<link href="/lib/daisyui@5.css" rel="stylesheet" />')).toContain('styling');
  });

  it('two versions of one engine stay two packs', () => {
    expect(packs('<script src="/lib/phaser@4.min.js"></script>')).not.toContain('phaser');
  });

  // Until 2026-12-19 a pack was matched only by a src or href attribute of its include line. The
  // include lines of pdfjs, yaml and ffmpeg-core are inline module scripts with neither, so the
  // three packs had no path to match and every app that loads them counted as zero.
  it('a pack whose include line is an inline module script is found by the path it imports', () => {
    expect(packs('<script type="module">import * as pdfjsLib from "/lib/pdfjs@6/pdf.min.mjs";</script>')).toContain('pdfjs');
    expect(packs('<script type="module">import { parse } from "https://node.example/lib/yaml.mjs";</script>')).toContain('yaml');
  });

  it('a directory pinned to a full version is found however the app writes the version', () => {
    // As the pack's own include line writes it.
    expect(packs('<script type="module">const B="/lib/ffmpeg-core@0.12.6";fetch(`${B}/ffmpeg-core.wasm`)</script>')).toContain('ffmpeg-core');
    // As a bundler leaves it: the version in one variable, the directory built from it.
    expect(packs('<script>const su=`0.12.6`,cu=`/lib/ffmpeg-core@${su}`;fetch(`${cu}/ffmpeg-core.js`)</script>')).toContain('ffmpeg-core');
    expect(packs('<script src="/lib/duckdb-wasm@1.32.0/duckdb-browser.js"></script>')).toContain('duckdb-wasm');
  });

  it('a page that names none of those paths uses none of those packs', () => {
    const found = packs(DECISION_APP + '<p>ffmpeg, pdf.js and YAML are mentioned in the text only.</p>');
    expect(found).not.toContain('ffmpeg-core');
    expect(found).not.toContain('pdfjs');
    expect(found).not.toContain('yaml');
  });

  it('the row-space library is a pack, so an app that loads it is recorded', () => {
    expect(packs('<script src="/v1/libs/aimeat-auth.js"></script><script src="/v1/libs/aimeat-rows.js"></script>')).toEqual(['aimeat-auth', 'aimeat-rows']);
  });
});

describe('what a page does by hand is recorded under the library that does it', () => {
  const page = (libs: string, code: string) => `<!DOCTYPE html><html><head><script src="/v1/libs/aimeat-auth.js"></script>${libs}</head><body><script>${code}</script></body></html>`;
  const CODE = 'function out() { window.print(); } function share(t) { navigator.clipboard.writeText(t); } setInterval(function () { fetch("/v1/apps").then(function () {}); }, 5000);';

  it('printing, copying and a timer that asks again are three libraries the page did not find', () => {
    const found = extractDependencies(page('', CODE));
    expect(found.byHand.sort()).toEqual(['aimeat-agentface', 'aimeat-live', 'aimeat-print']);
    expect(found.packs.map(p => p.name), 'by hand is never a load').toEqual(['aimeat-auth']);
  });

  it('a library the page loads is a load, and no longer by hand', () => {
    const found = extractDependencies(page('<script src="/v1/libs/aimeat-print.js"></script>', CODE));
    expect(found.byHand.sort()).toEqual(['aimeat-agentface', 'aimeat-live']);
    expect(found.packs.map(p => p.name).sort()).toEqual(['aimeat-auth', 'aimeat-print']);
  });

  it('a page with no script, and the word in its text only, does nothing by hand', () => {
    expect(extractDependencies('<!DOCTYPE html><html><body><p>Press window.print() to print.</p></body></html>').byHand).toEqual([]);
    expect(extractDependencies(page('', 'const note = "call window.print() here";')).byHand).toEqual([]);
  });
});
