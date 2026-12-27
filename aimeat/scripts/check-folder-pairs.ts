/**
 * @file scripts/check-folder-pairs.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Refuses two folders of one layer that import each other: src/services/, src/routes/,
 *   src/mcp/ and public/views/.
 *
 *   WHY. When two folders import each other, neither can be understood, tested or changed without the
 *   other. On 2026-12-26 265 pairs of the 191 service folders did, so that almost every folder depended
 *   on almost every other through a few steps, while check:import-cycles rightly reported no file in a
 *   run-time cycle: the files of two folders can go both ways without one file being in a circle. The
 *   last pair was undone on 2026-12-27, so there is no list of allowed pairs.
 *
 *   WHY A SCRIPT AND NOT dependency-cruiser. Import boundaries are its job (.claude/rules/backend.md).
 *   Its rules judge one import at a time and cannot ask whether any import goes the other way between
 *   two folders.
 *
 *   WHAT COUNTS. The folder is the first one under the layer; its sub-folders belong to it. One import
 *   is one file that names one other file, whatever it takes; `import type`, a re-export and
 *   `import('./x.js')` count too, because a folder that needs another's shape depends on it. A file
 *   directly in the layer is in no folder and is not read here (check:services-flat holds the number of
 *   those in src/services/ and src/routes/). For public/views/ the shared browser code, public/js/ and
 *   public/components/, counts as one folder more: every view imports it, so it imports no view folder.
 *
 *   WHAT TO DO ON A REFUSAL. Move the function both folders need to a file in the folder that is
 *   lower, or to a folder of its own that imports neither (services/place/ and views/shared/ are the
 *   examples), or pass the function in as a parameter.
 * @structure LAYERS · importsBetween(sources, folderOf) · judge(layer, imports) · main()
 * @usage
 *   cd aimeat && pnpm check:folder-pairs
 * @version-history
 *   v2.0.0 — 2026-12-27 — src/routes/, src/mcp/ and public/views/ are read too, no pair is allowed any
 *     more, and the list and --shrink are gone. Was check-service-folder-pairs.ts.
 *   v1.0.0 — 2026-12-26 — Initial, with the 265 pairs of that day.
 */
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const IMPORTS_SHOWN = 15;

/** The folder a file belongs to, or null for a file directly in the layer. */
export type FolderOf = (file: string) => string | null;
/** `a > b` to the imports of files in folder b that files in folder a have, each `a/x.ts -> b/y.ts`. */
export type Imports = Map<string, string[]>;

/** The first folder under the layer; null for a file directly in it. */
export const firstFolder: FolderOf = (file) => (file.includes('/') ? file.split('/')[0]! : null);

/** Paths from public/: a folder of views/, or the shared code of js/ and components/ as one. */
export const viewFolder: FolderOf = (file) => {
  if (!file.startsWith('views/')) return 'js and components';
  return file.split('/').length > 2 ? file.split('/').slice(0, 2).join('/') : null;
};

interface Layer { name: string; base: string; dirs: string[]; ext: '.ts' | '.js'; folderOf: FolderOf }

export const LAYERS: readonly Layer[] = [
  { name: 'src/services', base: 'src/services', dirs: ['.'], ext: '.ts', folderOf: firstFolder },
  { name: 'src/routes', base: 'src/routes', dirs: ['.'], ext: '.ts', folderOf: firstFolder },
  { name: 'src/mcp', base: 'src/mcp', dirs: ['.'], ext: '.ts', folderOf: firstFolder },
  { name: 'public/views', base: 'public', dirs: ['views', 'js', 'components'], ext: '.js', folderOf: viewFolder },
];

const reversed = (k: string): string => k.split(' > ').reverse().join(' > ');

/**
 * The imports between folders. `sources` is keyed by the path from the layer's base, forward slashes.
 * A specifier that starts with `/` is an address of the served tree, so it is read from the base.
 */
export function importsBetween(sources: ReadonlyMap<string, string>, folderOf: FolderOf = firstFolder): Imports {
  const found = new Map<string, Set<string>>();
  for (const [file, text] of sources) {
    const from = folderOf(file);
    if (from === null) continue;
    for (const { fileName: spec } of ts.preProcessFile(text, true, true).importedFiles) {
      if (!spec.startsWith('.') && !spec.startsWith('/')) continue;
      const base = spec.startsWith('/') ? spec.slice(1) : path.posix.join(path.posix.dirname(file), spec);
      const to = [base, base.replace(/\.js$/, '.ts'), `${base}.ts`, `${base}/index.ts`].find(c => sources.has(c));
      if (!to) continue;
      const folder = folderOf(to);
      if (folder === null || folder === from) continue;
      const k = `${from} > ${folder}`;
      if (!found.has(k)) found.set(k, new Set());
      found.get(k)!.add(`${file} -> ${to}`);
    }
  }
  return new Map([...found].map(([k, v]) => [k, [...v].sort()]));
}

/** The verdict of one layer, with the text to print. */
export function judge(layer: string, imports: Imports): { ok: boolean; lines: string[] } {
  const lines: string[] = [];
  for (const k of imports.keys()) {
    const back = reversed(k);
    if (k > back || !imports.has(back)) continue;
    const fewer = imports.get(k)!.length <= imports.get(back)!.length ? k : back;
    const list = imports.get(fewer)!;
    const [a, b] = fewer.split(' > ');
    lines.push(`✗ ${layer}: ${a} and ${b} import each other. The direction with fewer imports is ${fewer}:`,
      ...list.slice(0, IMPORTS_SHOWN).map(i => `      ${i}`),
      ...(list.length > IMPORTS_SHOWN ? [`      and ${list.length - IMPORTS_SHOWN} more`] : []));
  }
  return lines.length > 0 ? { ok: false, lines } : { ok: true, lines: [`✓ ${layer}: no two folders import each other.`] };
}

/** Every source of a layer, keyed by its path from the layer's base. */
function readSources({ base, dirs, ext }: Layer): Map<string, string> {
  const top = path.join(ROOT, base);
  return new Map(dirs.flatMap(dir => readdirSync(path.join(top, dir), { recursive: true, withFileTypes: true }))
    .filter(e => e.isFile() && e.name.endsWith(ext) && !e.name.endsWith('.d.ts') && !e.name.endsWith('.test.ts'))
    .map(e => path.relative(top, path.join(e.parentPath, e.name)).split(path.sep).join('/'))
    .sort()
    .map(f => [f, readFileSync(path.join(top, f), 'utf8')]));
}

function main(): void {
  const verdicts = LAYERS.map(layer => {
    const sources = readSources(layer);
    // A layer that moved would pass with nothing read.
    if (sources.size === 0) return { ok: false, lines: [`✗ ${layer.name}: no source found, so nothing was checked.`] };
    return judge(layer.name, importsBetween(sources, layer.folderOf));
  });
  const red = verdicts.filter(v => !v.ok);
  if (red.length === 0) {
    console.log(verdicts.flatMap(v => v.lines).join('\n'));
    return;
  }
  console.error(red.flatMap(v => v.lines).join('\n'));
  console.error(`
  How to fix it: move the function both folders need to a file in the lower folder, or to a folder of
  its own that imports neither (services/place/ and views/shared/ are the examples), or pass the
  function in as a parameter.`);
  process.exit(1);
}

const invokedDirectly = process.argv[1] !== undefined && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (invokedDirectly) main();
