/**
 * @file test/unit/sdk-libs-cdn-pins.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The served libraries (src/static/sdk-libs) run on every app origin that loads them,
 *   with that app's session. A third-party script they load from a CDN by a major-version range
 *   (`markdown-it@14`, `dompurify@3`, `@codemirror/lang-markdown@6`) is whatever the newest release in
 *   that range is on the day a visitor opens the app, so a new release, by its publisher or by whoever
 *   takes over the publisher's account, ran on every app that renders rich markdown, DOMPurify, the
 *   sanitizer of that path, among them (secaudit2026oct26,
 *   sdk-libs/markdown/index.js:ensureRich:floating-cdn-without-integrity). Every CDN script address in
 *   the library sources names one exact version.
 * @usage cd aimeat && pnpm exec vitest run test/unit/sdk-libs-cdn-pins.test.ts
 * @version-history
 *   v1.2.0 — 2026-12-11 — DOMPurify is loaded at 3.5.0 or newer, markdown-it at 14.3.3 or newer.
 *   v1.1.0 — 2026-11-01 — DOMPurify is loaded at 3.4.17 or newer (secaudit2026oct31w2 round 10b).
 *   v1.0.0 — 2026-10-27 — Initial (secaudit2026oct26).
 */
import { describe, it, expect } from 'vitest';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('../../src/static/sdk-libs', import.meta.url));

function sources(dir: string): string[] {
  const out: string[] = [];
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) { if (name !== 'dist' && name !== 'node_modules') out.push(...sources(p)); }
    else if (/\.(js|mjs|ts)$/.test(name)) out.push(p);
  }
  return out;
}

/** Every jsDelivr npm or esm.sh address, with the version it names (or none). */
function cdnRefs(): Array<{ file: string; url: string; version: string | null }> {
  const refs: Array<{ file: string; url: string; version: string | null }> = [];
  const re = /https:\/\/(?:cdn\.jsdelivr\.net\/npm|esm\.sh)\/((?:@[a-z0-9._-]+\/)?[a-z0-9._-]+)(?:@([^/'"`\s?]+))?/gi;
  for (const file of sources(ROOT)) {
    for (const m of readFileSync(file, 'utf8').matchAll(re)) refs.push({ file: relative(ROOT, file), url: m[0], version: m[2] ?? null });
  }
  return refs;
}

describe('the served libraries load third-party scripts by exact version', () => {
  it('finds the CDN addresses it checks', () => {
    expect(cdnRefs().length).toBeGreaterThan(0);
  });

  it('every jsDelivr script is loaded with an integrity hash and an anonymous CORS request', () => {
    const jsdelivr = cdnRefs().filter(r => r.url.startsWith('https://cdn.jsdelivr.net/'));
    expect(jsdelivr.length).toBeGreaterThan(0);
    const withHash = new Set<string>();
    let corsSet = false;
    for (const file of sources(ROOT)) {
      const text = readFileSync(file, 'utf8');
      for (const m of text.matchAll(/loadScript\(\s*'(https:\/\/cdn\.jsdelivr\.net\/[^']+)'\s*,\s*'(sha384-[A-Za-z0-9+/]{64})'/g)) withHash.add(m[1]!);
      if (/\.integrity\s*=\s*integrity/.test(text) && /\.crossOrigin\s*=\s*'anonymous'/.test(text)) corsSet = true;
    }
    const missing = jsdelivr.filter(r => ![...withHash].some(u => u.startsWith(r.url)));
    expect(missing.map(r => `${r.file}: ${r.url}`)).toEqual([]);
    expect(corsSet).toBe(true);
  });

  it('every CDN address names one exact version, never a range', () => {
    const floating = cdnRefs().filter(r => !r.version || !/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/.test(r.version));
    expect(floating.map(r => `${r.file}: ${r.url}`)).toEqual([]);
  });

  /** The references to one npm package that name a version below `floor` (x.y.z). */
  function below(pkg: string, floor: string): string[] {
    const n = (v: string) => { const [a, b, c] = v.split(/[.-]/).map(Number); return a! * 1e6 + b! * 1e3 + c!; };
    const refs = cdnRefs().filter(r => r.url.endsWith(`/${pkg}@${r.version}`));
    expect(refs.length).toBeGreaterThan(0);
    return refs.filter(r => n(r.version ?? '0.0.0') < n(floor)).map(r => `${r.file}: ${r.url}`);
  }

  // secaudit2026oct31w2 round 10b: DOMPurify 3.4.12 has five published advisories that 3.4.17 fixes
  // (GHSA-55q2-fjhq-7xh7, GHSA-6688-9rhm-gjv2, GHSA-c6gr-qvv4-5v3f, GHSA-cg2g-xh64-v4q7, GHSA-mrv2-3pqr-j5jr),
  // and every release before 3.5.0 has GHSA-hrxw-jjj6-2g2j and GHSA-qm7q-q8h9-jg8q (2026-12-03).
  it('DOMPurify is loaded at 3.5.0 or newer', () => {
    expect(below('dompurify', '3.5.0')).toEqual([]);
  });

  // markdown-it before 14.3.3 takes quadratic time on crafted input and holds the reader's tab
  // (GHSA-gfr2-rv44-r23c, GHSA-r7fv-28h4-cvq7, GHSA-253c-mchw-3w2r, GHSA-6v5v-wf23-fmfq,
  // GHSA-38c4-r59v-3vqw, GHSA-vfgh-jcmw-g37q).
  it('markdown-it is loaded at 14.3.3 or newer', () => {
    expect(below('markdown-it', '14.3.3')).toEqual([]);
  });
});
