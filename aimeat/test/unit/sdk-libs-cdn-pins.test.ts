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
 *   v1.4.0 — 2026-12-19 — The editor's CodeMirror is a bundle the node serves: no address of a public
 *     CDN is left in any served library, and the bundle's 25 packages are pinned by exact version
 *     and registry integrity in its build script.
 *   v1.3.0 — 2026-12-19 — The markdown library loads its scripts from the node's /lib/: no jsDelivr
 *     address is left, each such script is a file the node serves, and the two version floors read
 *     the node addresses as well as CDN addresses.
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

/** Every address of a package on a public CDN, with the version it names (or none). */
function cdnRefs(): Array<{ file: string; url: string; version: string | null }> {
  const refs: Array<{ file: string; url: string; version: string | null }> = [];
  const re = /https:\/\/(?:cdn\.jsdelivr\.net\/npm|esm\.sh|unpkg\.com|cdnjs\.cloudflare\.com\/ajax\/libs|cdn\.skypack\.dev)\/((?:@[a-z0-9._-]+\/)?[a-z0-9._-]+)(?:@([^/'"`\s?]+))?/gi;
  for (const file of sources(ROOT)) {
    for (const m of readFileSync(file, 'utf8').matchAll(re)) refs.push({ file: relative(ROOT, file), url: m[0], version: m[2] ?? null });
  }
  return refs;
}

describe('the served libraries load third-party scripts by exact version', () => {
  // Since 2026-12-19 no served library loads from a public CDN: the markdown library's five
  // scripts and the editor's CodeMirror come from the node's own /lib/. A script from the node
  // needs no integrity hash and cannot change under an app; a CDN address would bring both
  // questions back, so none is the rule this holds.
  it('no served library names a package on a public CDN', () => {
    expect(cdnRefs().map(r => `${r.file}: ${r.url}`)).toEqual([]);
  });

  it('the editor loads its CodeMirror bundle from the node, and the node serves that file', () => {
    const editor = readFileSync(join(ROOT, 'editor', 'index.js'), 'utf8');
    const named = editor.match(/'\/lib\/(codemirror-md@\d+\.min\.js)'/);
    expect(named).not.toBeNull();
    const lib = fileURLToPath(new URL('../../public/lib', import.meta.url));
    expect(statSync(join(lib, named![1]!)).isFile()).toBe(true);
    expect(editor).not.toMatch(/\bimport\(/);
  });

  // The bundle is built from packages the build script pins: an exact version and the registry's
  // integrity for each, so the bundle cannot pick up a release nobody chose.
  it('the CodeMirror bundle is built from packages pinned by exact version and integrity', () => {
    const script = readFileSync(fileURLToPath(new URL('../../scripts/vendor-codemirror.mjs', import.meta.url)), 'utf8');
    const rows = [...script.matchAll(/^\s*\['([^']+)', '([^']+)', '([^']+)'\],$/gm)];
    expect(rows.length).toBe(25);
    const loose = rows.filter(r => !/^\d+\.\d+\.\d+$/.test(r[2]!) || !/^sha512-[A-Za-z0-9+/]{86}==$/.test(r[3]!));
    expect(loose.map(r => `${r[1]}@${r[2]}`)).toEqual([]);
    for (const name of ['codemirror', '@codemirror/lang-markdown', '@codemirror/theme-one-dark']) {
      expect(rows.some(r => r[1] === name), name).toBe(true);
    }
  });

  /** Every script a library loads from the node's /lib/ by `<package>@<x.y.z>/<file>`. */
  function nodeLibRefs(): Array<{ file: string; pkg: string; version: string; path: string }> {
    const refs: Array<{ file: string; pkg: string; version: string; path: string }> = [];
    const re = /['"`/]((?:@[a-z0-9._-]+\/)?[a-z0-9._-]+)@(\d+\.\d+\.\d+)\/([a-z0-9._-]+\.min\.js)/gi;
    for (const file of sources(ROOT)) {
      for (const m of readFileSync(file, 'utf8').matchAll(re)) {
        refs.push({ file: relative(ROOT, file), pkg: m[1]!, version: m[2]!, path: `${m[1]}@${m[2]}/${m[3]}` });
      }
    }
    return refs;
  }

  it('every script loaded from the node by package and version is a file the node serves', () => {
    const refs = nodeLibRefs();
    expect(refs.length).toBeGreaterThan(0);
    const lib = fileURLToPath(new URL('../../public/lib', import.meta.url));
    const missing = refs.filter(r => { try { return !statSync(join(lib, r.path)).isFile(); } catch { return true; } });
    expect(missing.map(r => `${r.file}: /lib/${r.path}`)).toEqual([]);
  });

  /** The references to one package, from a CDN or from the node, that name a version below `floor`. */
  function below(pkg: string, floor: string): string[] {
    const n = (v: string) => { const [a, b, c] = v.split(/[.-]/).map(Number); return a! * 1e6 + b! * 1e3 + c!; };
    const refs = [
      ...cdnRefs().filter(r => r.url.endsWith(`/${pkg}@${r.version}`)).map(r => ({ where: `${r.file}: ${r.url}`, version: r.version ?? '0.0.0' })),
      ...nodeLibRefs().filter(r => r.pkg === pkg).map(r => ({ where: `${r.file}: /lib/${r.path}`, version: r.version })),
    ];
    expect(refs.length).toBeGreaterThan(0);
    return refs.filter(r => n(r.version) < n(floor)).map(r => r.where);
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
