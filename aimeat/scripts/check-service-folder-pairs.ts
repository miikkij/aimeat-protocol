/**
 * @file scripts/check-service-folder-pairs.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Refuses two folders of src/services/ that import each other, beyond the listed pairs.
 *
 *   WHY. When two folders import each other, neither can be understood, tested or changed without the
 *   other. On 2026-12-26 265 pairs of the 191 folders did, so that almost every folder depended on
 *   almost every other through a few steps, while check:import-cycles rightly reported no file in a
 *   run-time cycle: the files of two folders can go both ways without one file being in a circle.
 *
 *   WHY A SCRIPT AND NOT dependency-cruiser. Import boundaries are its job (.claude/rules/backend.md).
 *   Its rules judge one import at a time and cannot ask whether any import goes the other way between
 *   two folders. Its folder scope reports cycles of any length by one path each, and that path
 *   changes when an unrelated import does, so a baseline of them would not hold.
 *
 *   WHAT IT HOLDS. security/service-folder-pairs.json names, per pair, the direction that is to go and
 *   how many imports it had. The direction is the one with fewer imports on the day of the list.
 *   1. A pair that is not listed is refused.
 *   2. A listed direction with more imports than its number is refused. The other direction is free.
 *   A number that has fallen passes, and the check prints the command that lowers it. Raising a
 *   number or adding a pair is a question for the developer, never maintenance.
 *
 *   WHAT COUNTS. One import is one file that names one other file, whatever it takes; `import type`,
 *   a re-export and `import('./x.js')` count too, because a folder that needs another's shape depends
 *   on it. The files directly in src/services/ are not in a folder and are not read here
 *   (check:services-flat holds their number).
 *
 *   WHAT TO DO ON A REFUSAL. Move the function both folders need to a file in the folder that is
 *   lower, or to a folder of its own that imports neither (services/place/ is the example), or pass
 *   the function in as a parameter.
 * @structure importsBetween(sources) · judge(imports, allowed) · lowered(imports, allowed) · main()
 * @usage
 *   cd aimeat && pnpm check:service-folder-pairs             # the gate
 *   cd aimeat && pnpm check:service-folder-pairs --shrink    # after a fix: lower the numbers, drop the pairs that are gone
 *   cd aimeat && pnpm check:service-folder-pairs --list      # every pair, the most imports first
 * @version-history
 *   v1.0.0 — 2026-12-26 — Initial, with the 265 pairs of that day.
 */
import { readFileSync, readdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const BASELINE = path.join(ROOT, 'security', 'service-folder-pairs.json');
const IMPORTS_SHOWN = 15;

/** `a > b` to the imports of files in folder b that files in folder a have, each `a/x.ts -> b/y.ts`. */
export type Imports = Map<string, string[]>;
/** `a > b`, the direction that is to go, to the number of imports it may have at most. */
export type Allowed = Record<string, number>;

const key = (from: string, to: string): string => `${from} > ${to}`;
const reversed = (k: string): string => k.split(' > ').reverse().join(' > ');

/** The imports between folders. `sources` is keyed by the path relative to src/services/, forward slashes. */
export function importsBetween(sources: ReadonlyMap<string, string>): Imports {
  const found = new Map<string, Set<string>>();
  for (const [file, text] of sources) {
    const from = file.split('/')[0]!;
    for (const { fileName: spec } of ts.preProcessFile(text, true, true).importedFiles) {
      if (!spec.startsWith('.')) continue;
      const base = path.posix.join(path.posix.dirname(file), spec);
      const to = [base.replace(/\.js$/, '.ts'), `${base}.ts`, `${base}/index.ts`].find(c => sources.has(c));
      if (!to) continue;
      const folder = to.split('/')[0]!;
      if (folder === from) continue;
      const k = key(from, folder);
      if (!found.has(k)) found.set(k, new Set());
      found.get(k)!.add(`${file} -> ${to}`);
    }
  }
  return new Map([...found].map(([k, v]) => [k, [...v].sort()]));
}

/** The pairs that import each other, each as [the direction with fewer imports, the other one]. */
function pairs(imports: Imports): [string, string][] {
  return [...imports.keys()]
    .filter(k => k < reversed(k) && imports.has(reversed(k)))
    .map(k => (imports.get(k)!.length <= imports.get(reversed(k))!.length ? [k, reversed(k)] : [reversed(k), k]));
}

const show = (list: readonly string[]): string[] => [
  ...list.slice(0, IMPORTS_SHOWN).map(i => `      ${i}`),
  ...(list.length > IMPORTS_SHOWN ? [`      and ${list.length - IMPORTS_SHOWN} more`] : []),
];

/** The verdict, with the text to print. */
export function judge(imports: Imports, allowed: Allowed): { ok: boolean; lines: string[] } {
  const lines: string[] = [];
  const now = pairs(imports);
  for (const [fewer, more] of now) {
    const listed = [fewer, more].find(k => k in allowed);
    if (!listed) {
      const [a, b] = fewer.split(' > ');
      lines.push(`✗ services/${a} and services/${b} import each other, and the pair is not listed. The direction with fewer imports is ${fewer}:`, ...show(imports.get(fewer)!));
    } else if (imports.get(listed)!.length > allowed[listed]!) {
      lines.push(`✗ ${listed} has ${imports.get(listed)!.length} imports, above the ${allowed[listed]} listed. This direction is to go, so it takes no new import. All of them, the new one included:`, ...show(imports.get(listed)!));
    }
  }
  if (lines.length > 0) {
    lines.push('',
      '  How to fix it: move the function both folders need to a file in the lower folder, or to a folder of',
      '  its own that imports neither (services/place/ is the example), or pass the function in as a',
      '  parameter. Raising a number in security/service-folder-pairs.json is a question for the developer.');
    return { ok: false, lines };
  }
  const total = Object.values(allowed).reduce((n, c) => n + c, 0);
  const left = Object.values(lowered(imports, allowed)).reduce((n, c) => n + c, 0);
  lines.push(`✓ ${now.length} pairs of service folders import each other, all listed; ${left} imports are to go.`);
  if (left < total || now.length < Object.keys(allowed).length) {
    lines.push(`  The list allows ${total} in ${Object.keys(allowed).length} pairs. Lower it: pnpm check:service-folder-pairs --shrink`);
  }
  return { ok: true, lines };
}

/** The list with every number lowered to today's count and without the pairs that no longer import each other. */
export function lowered(imports: Imports, allowed: Allowed): Allowed {
  return Object.fromEntries(Object.entries(allowed)
    .filter(([k]) => imports.has(k) && imports.has(reversed(k)))
    .map(([k, n]) => [k, Math.min(n, imports.get(k)!.length)]));
}

/** Every source in a folder of src/services/, keyed by its path relative to src/services/. */
function readSources(dir: string): Map<string, string> {
  return new Map(readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter(e => e.isFile() && e.name.endsWith('.ts') && !e.name.endsWith('.d.ts') && !e.name.endsWith('.test.ts'))
    .map(e => path.relative(dir, path.join(e.parentPath, e.name)).split(path.sep).join('/'))
    .filter(f => f.includes('/'))
    .sort()
    .map(f => [f, readFileSync(path.join(dir, f), 'utf8')]));
}

function main(): void {
  const file = JSON.parse(readFileSync(BASELINE, 'utf8')) as { note: string; pairs: Allowed };
  const imports = importsBetween(readSources(path.join(ROOT, 'src', 'services')));
  if (process.argv.includes('--list')) {
    for (const [fewer, more] of pairs(imports).sort((a, b) => imports.get(b[0])!.length - imports.get(a[0])!.length)) {
      console.log(`${String(imports.get(fewer)!.length).padStart(4)} ${fewer}   (${imports.get(more)!.length} the other way)`);
    }
    return;
  }
  if (process.argv.includes('--shrink')) {
    writeFileSync(BASELINE, `${JSON.stringify({ ...file, pairs: lowered(imports, file.pairs) }, null, 2)}\n`);
    console.log('✓ security/service-folder-pairs.json has today\'s numbers, none of them higher.');
    return;
  }
  const { ok, lines } = judge(imports, file.pairs);
  (ok ? console.log : console.error)(lines.join('\n'));
  if (!ok) process.exit(1);
}

const invokedDirectly = process.argv[1] !== undefined && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (invokedDirectly) main();
