/**
 * @file test/unit/module-bundle.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description scripts/bundle-spa.mjs and src/utils/module-bundle.ts on a small public directory: the
 *   shell's run-time imports become entries with a manifest; preact and /lib/ stay outside the
 *   bundles; a module both entries import is one shared chunk; the shell's importmap points the
 *   entries at their bundles; a source checkout whose modules changed after bundling is served as
 *   its files.
 * @version-history
 *   v1.1.0 — 2026-12-02 — resolvePublicId with Linux paths: an entry under the public root is a file,
 *     not a URL path (the production build failed with UNRESOLVED_ENTRY).
 *   v1.0.0 — 2026-12-02 — Initial.
 */
import { describe, expect, it, beforeAll, afterAll } from 'vitest';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, readdirSync, rmSync, utimesSync } from 'node:fs';
import { join, posix } from 'node:path';
import { tmpdir } from 'node:os';
// @ts-expect-error -- a plain .mjs script without type declarations
import { bundleSpa, shellEntries, resolvePublicId } from '../../scripts/bundle-spa.mjs';
import { loadModuleBundles, bundledImportmap } from '../../src/utils/module-bundle.js';

let dir: string;
const SHELL = `<!doctype html><html><head>
<script type="importmap">
{
  "imports": {
    "preact": "/lib/preact.mjs",
    "/js/a.js": "/js/a.js?v=1",
    "/views/v.js": "/views/v.js?v=2",
    "/js/shared.js": "/js/shared.js?v=3"
  }
}
</script>
</head><body>
<script type="module">
import { a } from '/js/a.js';
const ROUTES = { '/v1/v': () => import('/views/v.js') };
</script>
</body></html>`;

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), 'spa-bundle-'));
  mkdirSync(join(dir, 'js')); mkdirSync(join(dir, 'views')); mkdirSync(join(dir, 'lib'));
  writeFileSync(join(dir, 'spa.html'), SHELL);
  writeFileSync(join(dir, 'js', 'shared.js'), "export const tag = 'shared-module-marker'; export let count = 0; export function bump() { count++; }\n");
  writeFileSync(join(dir, 'js', 'a.js'), "import { h } from 'preact';\nimport { live } from '/lib/live.js';\nimport { bump } from './shared.js';\nexport const a = () => { bump(); return [h, live]; };\n");
  writeFileSync(join(dir, 'views', 'v.js'), "import { count, tag } from '/js/shared.js';\nexport default function V() { return [count, tag]; }\n");
  writeFileSync(join(dir, 'lib', 'live.js'), 'export const live = 1;\n');
  await bundleSpa(dir);
});
afterAll(() => rmSync(dir, { recursive: true, force: true }));

describe('scripts/bundle-spa.mjs', () => {
  it('takes the shell module script\'s static and dynamic imports, and the boot script\'s auth module, as entries', () => {
    expect(shellEntries(SHELL).sort()).toEqual(['/js/a.js', '/js/services/auth.js', '/views/v.js']);
  });

  it('writes a manifest that maps each entry to its bundle', () => {
    const manifest = JSON.parse(readFileSync(join(dir, 'bundle', 'manifest.json'), 'utf-8'));
    expect(Object.keys(manifest.importmap).sort()).toEqual(['/js/a.js', '/views/v.js']);
    for (const url of Object.values(manifest.importmap) as string[]) expect(url).toMatch(/^\/bundle\/.+-[A-Za-z0-9_-]+\.js$/);
  });

  it('keeps preact and /lib/ outside, and puts the module both entries use in one shared chunk', () => {
    const all = readdirSync(join(dir, 'bundle'), { recursive: true }).map(String).filter((f) => f.endsWith('.js'))
      .map((f) => readFileSync(join(dir, 'bundle', f), 'utf-8')).join('\n');
    expect(all).toMatch(/from\s*["']preact["']/);
    expect(all).toMatch(/from\s*["']\/lib\/live\.js["']/);
    expect(all).not.toContain('live=1');
    const files = readdirSync(join(dir, 'bundle'), { recursive: true }).map(String).filter((f) => f.endsWith('.js'));
    const withShared = files.filter((f) => readFileSync(join(dir, 'bundle', f), 'utf-8').includes('shared-module-marker'));
    expect(withShared).toHaveLength(1);
  });
});

describe('bundledImportmap', () => {
  it('points the entries at their bundles in a frozen build, and leaves the rest', () => {
    loadModuleBundles(dir, true);
    const html = bundledImportmap(SHELL, dir);
    expect(html).toMatch(/"\/js\/a\.js": "\/bundle\/[^"]+"/);
    expect(html).toMatch(/"\/views\/v\.js": "\/bundle\/[^"]+"/);
    expect(html).toContain('"/js/shared.js": "/js/shared.js?v=3"');
    expect(html).toContain('"preact": "/lib/preact.mjs"');
  });

  it('serves a source checkout as its files once a module changed after bundling', () => {
    loadModuleBundles(dir, false);
    expect(bundledImportmap(SHELL, dir)).toMatch(/"\/js\/a\.js": "\/bundle\//);
    const later = new Date(Date.now() + 60_000);
    utimesSync(join(dir, 'js', 'a.js'), later, later);
    expect(bundledImportmap(SHELL, dir)).toBe(SHELL);
  });

  it('leaves the page as its files when there is no manifest', () => {
    const empty = mkdtempSync(join(tmpdir(), 'spa-nobundle-'));
    loadModuleBundles(empty, true);
    expect(bundledImportmap(SHELL, empty)).toBe(SHELL);
    rmSync(empty, { recursive: true, force: true });
  });
});

describe('resolvePublicId on a Linux build machine', () => {
  // The production build runs on Linux, where a file path starts with `/` as a URL path does.
  const root = '/data/services/aimeat-build/aimeat/dist/public';
  const files = new Set([`${root}/js/services/auth.js`, `${root}/js/api.js`]);
  const deps = { exists: (p: string) => files.has(p), path: posix };

  it('keeps an entry that is a file under the public root as that file', () => {
    expect(resolvePublicId(`${root}/js/services/auth.js`, root, deps)).toBe(`${root}/js/services/auth.js`);
  });

  it('resolves a URL path import to its file under the public root', () => {
    expect(resolvePublicId('/js/api.js', root, deps)).toBe(`${root}/js/api.js`);
    expect(resolvePublicId('/js/api.js?v=abc', root, deps)).toBe(`${root}/js/api.js`);
  });

  it('keeps preact, /lib/, /v1/ and a path that is no file outside', () => {
    expect(resolvePublicId('preact', root, deps)).toEqual({ id: 'preact', external: true });
    expect(resolvePublicId('/lib/htm@3.js', root, deps)).toEqual({ id: '/lib/htm@3.js', external: true });
    expect(resolvePublicId('/v1/libs/aimeat-auth.js', root, deps)).toEqual({ id: '/v1/libs/aimeat-auth.js', external: true });
    expect(resolvePublicId('/js/missing.js', root, deps)).toEqual({ id: '/js/missing.js', external: true });
  });

  it('leaves a relative import to rolldown', () => {
    expect(resolvePublicId('./rows.js', root, deps)).toBeNull();
  });
});
