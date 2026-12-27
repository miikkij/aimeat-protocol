/**
 * @file test/unit/check-page-scan-patterns.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description scripts/check-page-scan-patterns.ts refuses a planted superlinear page-scan pattern
 *   (an unbounded run after `<meta` or `<script`, a lazy run before a closing literal), leaves the
 *   bounded and linear shapes alone, and passes the current tree with its baseline.
 * @usage cd aimeat && pnpm exec vitest run test/unit/check-page-scan-patterns.test.ts
 * @version-history
 *   v1.2.0 — 2026-12-26 — More tags, patterns built with RegExp() and the files listed for portion 77.
 *   v1.1.0 — 2026-12-17 — The quoted-run shape: the old hand-rolled pattern is refused (portion 24, F-943ecf5717).
 *   v1.0.0 — 2026-12-17 — Initial (security review portion 24, decision f of portion 23).
 */
import { describe, expect, it } from 'vitest';
import {
  compareWithBaseline, patternFindings, readBaseline, scannedFiles, shapesOf, treeFindings,
} from '../../scripts/check-page-scan-patterns.js';

describe('shapesOf', () => {
  it('refuses an unbounded class after <meta or <script', () => {
    expect(shapesOf(String.raw`<meta\b[^>]*name=["']x["'][^>]*>`)).toEqual(['after-tag']);
    expect(shapesOf(String.raw`<script\b[^>]*\bsrc=["']([^"']*)`)).toEqual(['after-tag']);
    expect(shapesOf(String.raw`<meta.*content`)).toEqual(['after-tag']);
    expect(shapesOf(String.raw`<script[\s\S]*src`)).toEqual(['after-tag']);
    expect(shapesOf(String.raw`<meta\s*[^}]+x`)).toEqual(['after-tag']);
  });
  it('refuses a lazy run that crosses anything before a closing literal', () => {
    expect(shapesOf(String.raw`<!--[\s\S]*?-->`)).toEqual(['lazy-close']);
    expect(shapesOf(String.raw`<style[^>]*>(.*?)<\/style>`)).toEqual(['lazy-close']);
    expect(shapesOf(String.raw`\/\*[^]*?\*\/`)).toEqual(['lazy-close']);
  });
  it('leaves the bounded and the linear shapes alone', () => {
    expect(shapesOf(String.raw`<meta\s+name="x"`)).toEqual([]);
    expect(shapesOf(String.raw`<script src="[^"<>]*" defer>`)).toEqual([]);
    expect(shapesOf(String.raw`<meta\b[^>]{0,200}>`)).toEqual([]);
    expect(shapesOf(String.raw`<script type=["']?([a-z/+-]+)`)).toEqual([]);
    expect(shapesOf(String.raw`createElementNS\s*\([^)]{0,120}\)`)).toEqual([]);
    expect(shapesOf(String.raw`[^>]*>x`)).toEqual([]);
    expect(shapesOf(String.raw`^[\s\S]*?$`)).toEqual([]);
  });
});

/** services/app/hand-rolled.ts withoutStrings's pattern before portion 24 (F-943ecf5717). */
const OLD_HAND_ROLLED = String.raw`"(?:[^"\\\n]|\\.)*"|'(?:[^'\\\n]|\\.)*'|` + '`(?:[^`\\\\]|\\\\.)*`';

describe('shapesOf: quoted-run', () => {
  it('refuses a /g quoted run with an escape branch', () => {
    expect(shapesOf(OLD_HAND_ROLLED, 'g')).toEqual(['quoted-run']);
    expect(shapesOf(String.raw`"(?:[^"\\]|\\.)*"`, 'g')).toEqual(['quoted-run']);
    expect(shapesOf(String.raw`\/Subject\s*(\d+\s+R|\((?:\\.|[^\\)])*\))`, 'g')).toEqual(['quoted-run']);
    expect(shapesOf(String.raw`'(?:\\[\s\S]|[^'\\])+'`, 'gi')).toEqual(['quoted-run']);
  });
  it('leaves a run without an escape branch, an anchored or sticky one, and one without g alone', () => {
    expect(shapesOf(String.raw`"[^"]*"`, 'g')).toEqual([]);
    expect(shapesOf(String.raw`^"(?:[^"\\]|\\.)*"`, 'g')).toEqual([]);
    expect(shapesOf(String.raw`"(?:[^"\\]|\\.)*"`, 'gy')).toEqual([]);
    expect(shapesOf(String.raw`"(?:[^"\\]|\\.)*"`, '')).toEqual([]);
    expect(shapesOf(String.raw`"(?:[^"\\]|\\.){0,40}"`, 'g')).toEqual([]);
    // The opener a back-reference closes, after a keyword: each start's quote closes the run before it.
    expect(shapesOf(String.raw`yesNo\s*\(\s*(["'])((?:\\.|(?!\1)[^\\])*)\1`, 'g')).toEqual([]);
  });
});

describe('patternFindings', () => {
  it('refuses the planted old hand-rolled pattern', () => {
    const src = `const bare = code.replace(/${OLD_HAND_ROLLED}/g, '""');`;
    const found = patternFindings('src/services/app/hand-rolled.ts', src);
    expect(found.map(f => [f.line, f.shape])).toEqual([[1, 'quoted-run']]);
    expect(compareWithBaseline(found, readBaseline()).fresh).toHaveLength(1);
  });

  it('finds a planted pattern in a file, and not one in a string or a comment', () => {
    const src = [
      "// const old = /<meta\\b[^>]*>/;",
      "const s = '<meta\\b[^>]*>';",
      'const re = /<meta\\b[^>]*name="x"[^>]*>/i;',
      'const c = html.replace(/<!--[\\s\\S]*?-->/g, "");',
    ].join('\n');
    const found = patternFindings('src/services/app/planted.ts', src);
    expect(found.map(f => [f.line, f.shape])).toEqual([[3, 'after-tag'], [4, 'lazy-close']]);
  });
  it('reads the other tags of a page head, and a pattern that RegExp() builds', () => {
    const src = [
      'const a = /<link[^>]+rel="x"/i;',
      'const b = new RegExp(`<link[^>]+rel="${rel}"`, "i");',
      'const c = new RegExp("<" + name + "[^>]*>", "gi");',
      'const d = /<head[^>]*>/i;',
      'const ok = new RegExp(`name="${name}"`);',
      'const fine = /<link rel="canonical"/i;',
    ].join('\n');
    expect(patternFindings('src/utils/planted.ts', src).map(f => [f.line, f.shape]))
      .toEqual([[1, 'after-tag'], [2, 'after-tag'], [3, 'after-tag'], [4, 'after-tag']]);
  });
  it('compareWithBaseline names a new finding and a stale entry', () => {
    const found = patternFindings('a.ts', 'const re = /<script\\b[^>]*>/;');
    const out = compareWithBaseline(found, { 'b.ts after-tag /<meta[^>]*>/': 'gone' });
    expect(out.fresh).toHaveLength(1);
    expect(out.stale).toEqual(['b.ts after-tag /<meta[^>]*>/']);
  });
});

describe('the current tree', () => {
  it('reads the app publish and serve code paths', () => {
    const files = scannedFiles();
    for (const f of ['src/services/app/publish.ts', 'src/routes/apps/read.ts', 'src/routes/subdomain-app-html.ts', 'src/services/node-docs/markdown-negotiation.ts', 'src/utils/html-blocks.ts']) {
      expect(files).toContain(f);
    }
  });
  it('reads the head pass, the frame support, the legal text and the page body', () => {
    const files = scannedFiles();
    for (const f of ['src/utils/app-head-meta.ts', 'src/utils/app-frame-assets.ts', 'src/utils/markdown-lite.ts', 'src/utils/page-body.ts', 'src/utils/html-document-element.ts']) {
      expect(files).toContain(f);
    }
  });
  it('passes with its baseline: no new finding and no stale entry', () => {
    const out = compareWithBaseline(treeFindings(), readBaseline());
    expect(out.fresh).toEqual([]);
    expect(out.stale).toEqual([]);
  });
});
