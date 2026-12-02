#!/usr/bin/env node
/**
 * @file scripts/bundle-spa.mjs
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Bundles the SPA's ES modules for a build: `node scripts/bundle-spa.mjs <public dir>`
 *   writes <public dir>/bundle/ (the bundles and manifest.json). `pnpm build` runs it on dist/public;
 *   `pnpm bundle:spa` runs it on public/ to try the bundles from a source checkout.
 *
 *   WHY. The SPA is served one file per module, so a first visit to one page loaded 152 modules and an
 *   admin page 441, on top of the stylesheets (measured on aimeat.io, 2026-12-02). Bundled, a page
 *   loads a dozen or two files, and a lazily opened tab its own chunk.
 *
 *   HOW. rolldown, with these rules:
 *   - Entry points are the modules the shell imports at run time: public/spa.html's module script
 *     (static and dynamic imports) and the boot script's /js/services/auth.js (routes/portal-spa.ts).
 *     The server points each of those importmap entries at its bundle (src/utils/module-bundle.ts),
 *     and every bundle imports the same shared chunks, so a module has one instance on the page.
 *   - preact, htm, /lib/ and /v1/ stay outside and are imported through the importmap as before;
 *     so is a path that is not a file under the public directory.
 *   - Everything under js/ and components/ is one shared chunk (core); the views are split where
 *     they are lazily imported. strictExecutionOrder keeps each module's top-level code running when
 *     it is first imported, as in the browser's own module loader, not when its chunk loads.
 *   - Minified; names carry content hashes, so the server lets the browser keep them for good.
 *
 *   manifest.json: { tree, importmap: { "/views/profile.js": "/bundle/views/profile-<hash>.js", ... } }.
 *   `tree` is the module tree's size and mtime key (treeKey below); a source checkout uses the
 *   bundles only while the tree still matches, so an edited module is served as itself.
 * @version-history
 *   v1.0.1 — 2026-12-02 — resolvePublicId reads a file path under the public root before a URL path: on
 *     Linux both start with `/`, and every entry was made external (UNRESOLVED_ENTRY on the production build).
 *   v1.0.0 — 2026-12-02 — Initial.
 */
import { rolldown } from 'rolldown';
import { readFileSync, existsSync, readdirSync, statSync, rmSync, mkdirSync, writeFileSync } from 'node:fs';
import { resolve, relative, sep, join, dirname } from 'node:path';

const EXTERNAL_BARE = new Set(['preact', 'preact/hooks', 'htm']);

/** The URL paths the shell imports at run time. */
export function shellEntries(shell) {
  const out = new Set(['/js/services/auth.js']);
  for (const script of shell.match(/<script type="module">[\s\S]*?<\/script>/g) ?? []) {
    for (const m of script.matchAll(/(?:from\s*|import\s*\(\s*)['"](\/[^'"?]+\.m?js)['"]/g)) out.add(m[1]);
  }
  return [...out].filter((p) => !p.startsWith('/lib/') && !p.startsWith('/v1/'));
}

/** Count, total size and latest mtime of the modules under the public directory (lib/ and bundle/ excluded). */
export function treeKey(publicDir) {
  let n = 0; let size = 0; let latest = 0;
  const walk = (dir) => {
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

/**
 * What an import in a public module names, for rolldown's resolveId: a file under the public root, an
 * external import, or null for rolldown's own resolution (a relative path).
 *
 * A file path under the root is checked FIRST. On Linux an entry and a resolved import are absolute
 * paths that start with `/`, as a URL path does; read as a URL path, `/data/…/public/js/api.js` became
 * `<root>/data/…`, which does not exist, so every entry was made external and the production build
 * failed with UNRESOLVED_ENTRY (2026-12-02). On Windows the path starts with a drive letter, so the
 * mistake never showed there.
 * @param {string} id
 * @param {string} root  the public directory, absolute
 * @param {{ exists?: (p: string) => boolean, path?: typeof import('node:path') }} [deps]
 * @returns {string | { id: string, external: true } | null}
 */
export function resolvePublicId(id, root, deps = {}) {
  const exists = deps.exists ?? existsSync;
  const p = deps.path ?? { resolve, sep };
  if (EXTERNAL_BARE.has(id)) return { id, external: true };
  if (id.startsWith(root + p.sep)) return exists(id) ? id : { id, external: true };
  if (!id.startsWith('/')) return null;
  const urlPath = id.split('?')[0];
  if (urlPath.startsWith('/lib/') || urlPath.startsWith('/v1/')) return { id, external: true };
  const file = p.resolve(root, '.' + urlPath);
  if (file.startsWith(root + p.sep) && exists(file)) return file;
  return { id, external: true };
}

export async function bundleSpa(publicDir) {
  const root = resolve(publicDir);
  const shell = readFileSync(join(root, 'spa.html'), 'utf-8');
  const input = {};
  for (const p of shellEntries(shell)) {
    if (existsSync(join(root, p))) input[p.slice(1).replace(/\.m?js$/, '')] = join(root, p);
  }
  const bundle = await rolldown({
    input,
    logLevel: 'silent',
    transform: { target: 'safari15' },
    plugins: [{
      name: 'aimeat-public',
      resolveId(id) { return resolvePublicId(id, root); },
    }],
  });
  const core = (id) => {
    const rel = relative(root, id).split(sep).join('/');
    return rel.startsWith('js/') || rel.startsWith('components/') ? 'core' : null;
  };
  const out = await bundle.generate({
    format: 'es',
    minify: true,
    strictExecutionOrder: true,
    entryFileNames: '[name]-[hash].js',
    chunkFileNames: 'chunks/[name]-[hash].js',
    codeSplitting: { groups: [{ name: core }] },
  });
  await bundle.close();

  const dir = join(root, 'bundle');
  rmSync(dir, { recursive: true, force: true });
  const importmap = {};
  for (const o of out.output) {
    const file = join(dir, o.fileName);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, o.type === 'chunk' ? o.code : o.source);
    if (o.type === 'chunk' && o.isEntry && o.facadeModuleId) {
      importmap['/' + relative(root, o.facadeModuleId).split(sep).join('/')] = '/bundle/' + o.fileName;
    }
  }
  const manifest = { tree: treeKey(root), importmap };
  writeFileSync(join(dir, 'manifest.json'), JSON.stringify(manifest, null, 1));
  return { files: out.output.length, entries: Object.keys(importmap).length };
}

if (process.argv[1]?.endsWith('bundle-spa.mjs')) {
  const target = process.argv[2];
  if (!target) { console.error('usage: node scripts/bundle-spa.mjs <public dir>'); process.exit(2); }
  const t = Date.now();
  const r = await bundleSpa(target);
  console.log(`✓ SPA bundled: ${r.entries} entries, ${r.files} files, ${Date.now() - t} ms → ${join(target, 'bundle')}`);
}
