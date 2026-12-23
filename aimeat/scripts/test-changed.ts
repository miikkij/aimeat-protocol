/**
 * @file scripts/test-changed.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The unit files the change since a commit reaches: its own and at most 50 others, the
 *   closest ones (scripts/lib/unit-use.ts), without those that are green on the same code already
 *   (scripts/lib/unit-green.ts). It is what a session runs beside `pnpm check:fast`,
 *   and what it saw green `pnpm ready` does not run again.
 *
 *   The change is every commit since the ref and what is not committed yet. `--all` runs every reached
 *   file; `--list` prints what would run and runs nothing.
 * @structure lists, selects, runs vitest with AIMEAT_UNIT_FILES
 * @usage
 *   cd aimeat && pnpm test:changed                 # since origin/main
 *   cd aimeat && pnpm test:changed HEAD~1 --list
 * @version-history
 *   v1.1.0 — 2026-12-24 — The change's own files and the closest others, as pnpm ready (scripts/lib/unit-use.ts).
 *   v1.0.0 — 2026-12-23 — Initial; `pnpm test:changed` was `vitest run --changed`.
 */
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { unitFilesReached, writeUnitFiles } from './lib/ready-pg-unit.js';
import { selectUnproven } from './lib/unit-green.js';
import { changedFiles, closestUnitFiles, importGraph } from './lib/unit-use.js';

const args = process.argv.slice(2);
const unknown = args.filter(a => a.startsWith('-') && a !== '--all' && a !== '--list');
if (unknown.length) {
    console.error(`✖ test:changed does not know ${unknown.join(' ')}. It takes a git ref, --all and --list.`);
    process.exit(1);
}
const ref = args.find(a => !a.startsWith('-')) ?? 'origin/main';
const aimeat = process.cwd();
const files = unitFilesReached(aimeat, ref);
const all = args.includes('--all');
const { run: near, left } = all ? { run: files, left: [] } : closestUnitFiles({ files, changed: changedFiles(aimeat, ref), graph: importGraph(aimeat) });
const { run, proven } = all ? { run: files, proven: [] } : selectUnproven({ aimeat, files: near, kind: 'unit' });
console.log(`[test:changed] the change since ${ref} reaches ${files.length} unit file(s)${left.length ? `, and CI runs the ${left.length} farthest from it` : ''}; ${proven.length} green on the same code already, ${run.length} to run`);
if (args.includes('--list')) {
    for (const f of run) console.log(f);
    process.exit(0);
}
if (run.length === 0) process.exit(0);
const r = spawnSync(process.execPath, [join('node_modules', 'vitest', 'vitest.mjs'), 'run'], { stdio: 'inherit', env: { ...process.env, AIMEAT_UNIT_FILES: writeUnitFiles(run) } });
process.exit(r.status ?? 1);
