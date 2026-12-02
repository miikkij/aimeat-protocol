/**
 * @file test/unit/stylesheet-bundle.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description bundleStylesheets(): a run of consecutive first-party stylesheet links becomes one link
 *   to the files joined in order; a sheet with @import or a relative url(), a missing file and a
 *   lone link stay links of their own; the bundle is found again by its hash, also from the shell.
 * @version-history
 *   v1.0.0 — 2026-12-02 — Initial.
 */
import { describe, expect, it, beforeAll, afterAll } from 'vitest';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { bundleStylesheets, stylesheetBundle } from '../../src/utils/stylesheet-bundle.js';

let dir: string;
const link = (p: string) => `<link rel="stylesheet" href="${p}">`;

beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), 'css-bundle-'));
  mkdirSync(join(dir, 'css'));
  writeFileSync(join(dir, 'css', 'a.css'), '.a{color:red}');
  writeFileSync(join(dir, 'css', 'b.css'), '.b{color:blue;background:url("/img/x.svg")}');
  writeFileSync(join(dir, 'css', 'c.css'), '.c{color:green}');
  writeFileSync(join(dir, 'css', 'imp.css'), "@import url('/css/a.css');\n.i{}");
  writeFileSync(join(dir, 'css', 'rel.css'), '.r{background:url(img/r.png)}');
});
afterAll(() => rmSync(dir, { recursive: true, force: true }));

describe('bundleStylesheets', () => {
  it('joins a run, comments and version tags included, into one link in the same order', () => {
    const html = `<head>\n  ${link('/css/a.css?v=1')}\n  <!-- note -->\n  ${link('/css/b.css')}\n  ${link('/css/c.css?v=3')}\n</head>`;
    const out = bundleStylesheets(html, dir);
    const hrefs = [...out.matchAll(/href="([^"]+)"/g)].map((m) => m[1]);
    expect(hrefs).toHaveLength(1);
    const hash = /\/css\/bundle\/([0-9a-f]{16})\.css/.exec(hrefs[0])![1];
    const text = stylesheetBundle(hash)!;
    expect(text.indexOf('.a{')).toBeLessThan(text.indexOf('.b{'));
    expect(text.indexOf('.b{')).toBeLessThan(text.indexOf('.c{'));
    expect(out).toMatch(/<\/head>$/);
  });

  it('keeps a sheet with @import, one with a relative url() and a missing file as links of their own, in place', () => {
    const html = [link('/css/a.css'), link('/css/b.css'), link('/css/imp.css'), link('/css/c.css'), link('/css/rel.css'), link('/css/gone.css'), link('/css/a.css'), link('/css/c.css')].join('\n');
    const hrefs = [...bundleStylesheets(html, dir).matchAll(/href="([^"]+)"/g)].map((m) => m[1]);
    expect(hrefs).toEqual([
      expect.stringMatching(/^\/css\/bundle\/[0-9a-f]{16}\.css$/),
      '/css/imp.css',
      '/css/c.css',
      '/css/rel.css',
      '/css/gone.css',
      expect.stringMatching(/^\/css\/bundle\/[0-9a-f]{16}\.css$/),
    ]);
  });

  it('leaves a lone link, a second origin and a link outside public/ alone', () => {
    const html = `${link('/css/a.css')}\n<p>x</p>\n${link('//cdn.example.org/x.css')}\n${link('/../secret.css')}`;
    expect(bundleStylesheets(html, dir)).toBe(html);
  });

  it('gives the same hash for the same files, and finds a bundle it has not built from the shell', () => {
    const shell = join(dir, 'shell.html');
    writeFileSync(shell, `${link('/css/c.css')}\n${link('/css/a.css')}`);
    const first = /bundle\/([0-9a-f]{16})/.exec(bundleStylesheets(`${link('/css/c.css')}\n${link('/css/a.css')}`, dir))![1];
    expect(stylesheetBundle('0000000000000000', shell, dir)).toBeUndefined();
    expect(stylesheetBundle(first, shell, dir)).toContain('.c{');
  });
});
