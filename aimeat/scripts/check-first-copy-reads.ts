/**
 * @file scripts/check-first-copy-reads.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The gate for a first-copy read: code that lists one key across every holder
 *   (`listAllMemory`) and takes the first row whose key matches, so the store's order decides which
 *   holder's copy is read.
 *
 *   WHY IT EXISTS. A memory row is held by the identity that wrote it, so a key in an organism's key
 *   space can be stored under several identities, and only one of those copies counts: the readers
 *   for that are readOrganismMetaCopy (services/organism/record-helpers.ts), workspaceRegistrations
 *   and the workspace meta reader (services/workspace/meta-read.ts). The audit of 2026-11-23 and the
 *   unit review of 2026-12-10 found eleven readers that took the first copy instead, one of which let
 *   an admin's copy of the team record make another person an owner (round "Tiimin tietuekopiot ja
 *   poistetun pääsy", 2026-12-11). Every one of them was written after the shared readers existed.
 *
 *   WHAT IT READS, AND WHAT IT CANNOT. A text scan of src/ (inGateScope, less the storage providers):
 *   in a file that calls `listAllMemory`, a `.find(r => r.key === …)` or a `.filter(r => r.key === …)`
 *   whose result is indexed with `[0]` on the same line. It does not know which key is read or whether
 *   one holder writes it; a hit is a place to look, and the baseline says for each why it is not
 *   this defect. A first copy taken in another shape is not seen.
 *
 *   RATCHET, NOT A WALL. security/first-copy-reads-baseline.json holds, per file, the count of hits on
 *   the day it was seeded and one line of why each is safe. A file over its count fails, and so does
 *   a file under it, until its count is lowered. The list only shrinks.
 * @structure PATTERNS · hitsIn · main(): report, --list, --strict
 * @usage
 *   cd aimeat && pnpm check:first-copy-reads          # the gate (strict)
 *   cd aimeat && pnpm exec tsx scripts/check-first-copy-reads.ts --list   # every hit with its line
 * @version-history
 *   v1.0.0 — 2026-12-11 — Initial (wish-tietoturvakierros-tietuekopiot-poistetun-p-sy-ja-ty-tilan-me).
 */
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative, resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { inGateScope } from './inventory/program.js';

const HERE = dirname(fileURLToPath(import.meta.url));
const AIMEAT = resolve(HERE, '..');
const SRC = join(AIMEAT, 'src');
const BASELINE = join(AIMEAT, 'security', 'first-copy-reads-baseline.json');

/** The storage providers implement the listing itself. */
const EXCLUDED = /[/\\]src[/\\]storage[/\\](providers|adapter)[/\\]/;

/** The two shapes of "the first row whose key matches". */
const PATTERNS: RegExp[] = [
  /\.find\(\s*\(?\s*(\w+)\s*\)?\s*=>\s*\1\.key\s*===/g,
  /\.filter\(\s*\(?\s*(\w+)\s*\)?\s*=>\s*\1\.key\s*===[^\n]*\)\s*(?:\.sort\([^\n]*\))?\[0\]/g,
];

interface Baseline { note: string; files: Record<string, { count: number; why: string }> }

function walk(dir: string, out: string[]): string[] {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) walk(p, out);
    else if (p.endsWith('.ts')) out.push(p);
  }
  return out;
}

/** The line numbers of every hit in one file, or none when the file lists no key across holders. */
function hitsIn(text: string): number[] {
  if (!text.includes('listAllMemory')) return [];
  const lines: number[] = [];
  for (const re of PATTERNS) {
    for (const m of text.matchAll(re)) lines.push(text.slice(0, m.index).split('\n').length);
  }
  return lines.sort((a, b) => a - b);
}

function main(): void {
  const args = new Set(process.argv.slice(2));
  const found = new Map<string, number[]>();
  for (const file of walk(SRC, [])) {
    if (!inGateScope(file) || EXCLUDED.test(file)) continue;
    const lines = hitsIn(readFileSync(file, 'utf8'));
    if (lines.length) found.set(relative(AIMEAT, file).replace(/\\/g, '/'), lines);
  }
  if (args.has('--list')) {
    for (const [file, lines] of [...found].sort()) console.log(`${file}: ${lines.join(', ')}`);
    return;
  }
  const baseline = JSON.parse(readFileSync(BASELINE, 'utf8')) as Baseline;
  const problems: string[] = [];
  for (const [file, lines] of found) {
    const allowed = baseline.files[file]?.count ?? 0;
    if (lines.length > allowed) {
      problems.push(`${file}: ${lines.length} first-copy read(s) at line ${lines.join(', ')}, ${allowed} listed. Read the copy that counts: readOrganismMetaCopy (services/organism/record-helpers.ts), workspaceRegistrations or workspaceMetaReader (services/workspace/meta-read.ts); or, when one holder writes the key, add the file with the reason to security/first-copy-reads-baseline.json.`);
    }
  }
  for (const [file, entry] of Object.entries(baseline.files)) {
    const now = found.get(file)?.length ?? 0;
    if (now < entry.count) problems.push(`${file}: ${now} first-copy read(s), ${entry.count} listed. Lower its count in security/first-copy-reads-baseline.json (the list only shrinks).`);
  }
  const total = [...found.values()].reduce((n, l) => n + l.length, 0);
  if (problems.length) {
    for (const p of problems) console.error(`✗ ${p}`);
    if (args.has('--strict')) process.exit(1);
    return;
  }
  console.log(`✓ check:first-copy-reads: ${total} listed first-copy read(s) in ${found.size} file(s), none new`);
}

main();
