/**
 * @file src/utils/module-bundle.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Serving the SPA from its bundles. `pnpm build` bundles the SPA's ES modules into
 *   dist/public/bundle/ (scripts/bundle-spa.mjs): a page then loads a dozen or two files instead of
 *   152-441 modules (measured on aimeat.io, 2026-12-02). This module reads that build's manifest and
 *   points each importmap entry the shell imports at run time to its bundle; the bundles import the
 *   same shared chunks, so a module has one instance on the page. Everything else in the importmap
 *   (preact, htm, /lib/, the modules only bundles reach) is left as it is.
 *
 *   Without a manifest the page is served as its files, as before: a source checkout, a test run, a
 *   build made without bundling. In a source checkout a manifest from `pnpm bundle:spa` is used only
 *   while the module tree still matches the one it was made from (treeKey), so an edited module is
 *   served as itself instead of from a stale bundle.
 * @structure loadModuleBundles(publicDir, frozen) · bundledImportmap(html, publicDir)
 * @version-history
 *   v1.0.0 — 2026-12-02 — Initial.
 */
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { logger } from './logger.js';

interface Manifest { tree: string; importmap: Record<string, string> }

// process-local: each process reads the same build's manifest from disk; nothing breaks with a second process.
const state: { dir: string; manifest: Manifest | null; frozen: boolean } = { dir: '', manifest: null, frozen: false };

/** The module tree's count, size and latest mtime (lib/ and bundle/ excluded): scripts/bundle-spa.mjs treeKey. */
function treeKey(publicDir: string): string {
  let n = 0; let size = 0; let latest = 0;
  const walk = (dir: string) => {
    for (const ent of readdirSync(dir, { withFileTypes: true })) {
      if (ent.name === 'lib' || ent.name === 'bundle' || ent.name === 'node_modules' || ent.name.startsWith('.')) continue;
      const full = join(dir, ent.name);
      if (ent.isDirectory()) walk(full);
      else if (/\.m?js$/.test(ent.name)) {
        const s = statSync(full);
        n++; size += s.size; if (s.mtimeMs > latest) latest = s.mtimeMs;
      }
    }
  };
  walk(publicDir);
  return `${n}:${size}:${Math.floor(latest)}`;
}

/** Read the bundle manifest of publicDir, if there is one. `frozen`: a stamped build whose files do not change. */
export function loadModuleBundles(publicDir: string, frozen: boolean): void {
  state.dir = publicDir;
  state.frozen = frozen;
  state.manifest = null;
  let text: string;
  try {
    text = readFileSync(join(publicDir, 'bundle', 'manifest.json'), 'utf-8');
  } catch {
    // No manifest is the normal case outside a bundled build; the page is served as its files.
    return;
  }
  try {
    state.manifest = JSON.parse(text) as Manifest;
  } catch (err) {
    logger.warn('module bundles: manifest unreadable, the SPA is served as its files', { error: String(err) });
  }
}

/** Point each importmap entry that has a bundle at it. Unchanged without a (current) manifest. */
export function bundledImportmap(html: string, publicDir: string): string {
  if (state.dir !== publicDir) loadModuleBundles(publicDir, state.frozen);
  const manifest = state.manifest;
  if (!manifest) return html;
  if (!state.frozen && manifest.tree !== treeKey(publicDir)) return html;
  return html.replace(/("imports"\s*:\s*\{)([\s\S]*?)(\})/, (_m, prefix: string, entries: string, suffix: string) =>
    prefix + entries.replace(/"(\/[^"?]+\.m?js)"(\s*:\s*)"[^"]*"/g, (whole: string, spec: string, colon: string) => {
      const url = manifest.importmap[spec];
      return url ? `"${spec}"${colon}"${url}"` : whole;
    }) + suffix);
}
