/**
 * @file scripts/test-changed.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The unit files the change since a commit reaches: its own and at most 10 others, the
 *   closest ones (scripts/lib/unit-use.ts), without those that are green on the same code already
 *   (scripts/lib/unit-green.ts). It is what a session runs beside `pnpm check:fast`,
 *   and what it saw green `pnpm ready` does not run again.
 *
 *   After a red run, the next one runs only the files that were red (scripts/lib/red-left.ts; Jouni,
 *   2026-12-25). `--fresh` starts over.
 *
 *   The change is every commit since the ref and what is not committed yet. `--all` runs every reached
 *   file; `--list` prints what would run and runs nothing.
 * @structure lists, selects, runs vitest with AIMEAT_UNIT_FILES, keeps what was red
 * @usage
 *   cd aimeat && pnpm test:changed                 # since origin/main; after a red, only the red files
 *   cd aimeat && pnpm test:changed HEAD~1 --list
 *   cd aimeat && pnpm test:changed --fresh         # the whole choice also after a red
 * @version-history
 *   v1.2.0 — 2026-12-25 — After a red only the red files run, and a green run counts for pnpm ready.
 *   v1.1.0 — 2026-12-24 — The change's own files and the closest others, as pnpm ready (scripts/lib/unit-use.ts).
 *   v1.0.0 — 2026-12-23 — Initial; `pnpm test:changed` was `vitest run --changed`.
 */
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { unitFilesReached, writeUnitFiles } from './lib/ready-pg-unit.js';
import { recordGreen, redLeft, writeRedLeft } from './lib/red-left.js';
import { selectUnproven } from './lib/unit-green.js';
import { failedFiles } from './lib/unit-rerun.js';
import { changedFiles, closestUnitFiles, importGraph } from './lib/unit-use.js';

const args = process.argv.slice(2);
const unknown = args.filter(a => a.startsWith('-') && !['--all', '--list', '--fresh'].includes(a));
if (unknown.length) {
    console.error(`✖ test:changed does not know ${unknown.join(' ')}. It takes a git ref, --all, --fresh and --list.`);
    process.exit(1);
}
const ref = args.find(a => !a.startsWith('-')) ?? 'origin/main';
const aimeat = process.cwd();
const all = args.includes('--all');
// Only a run of the usual choice is the one pnpm ready counts on, so only it leaves a record.
const usual = !all && ref === 'origin/main';
const red = usual && !args.includes('--fresh') ? redLeft(aimeat, 'units')?.filter(f => existsSync(join(aimeat, f))) : null;
let run: string[];
if (red) {
    run = red;
    console.log(`[test:changed] after a red: only the ${run.length} file(s) that were red run again. --fresh runs the whole choice.`);
} else {
    const files = unitFilesReached(aimeat, ref);
    const { run: near, left } = all ? { run: files, left: [] } : closestUnitFiles({ files, changed: changedFiles(aimeat, ref), graph: importGraph(aimeat) });
    const chosen = all ? { run: files, proven: [] } : selectUnproven({ aimeat, files: near, kind: 'unit' });
    run = chosen.run;
    console.log(`[test:changed] the change since ${ref} reaches ${files.length} unit file(s)${left.length ? `, and CI runs the ${left.length} farthest from it` : ''}; ${chosen.proven.length} green on the same code already, ${run.length} to run`);
}
if (args.includes('--list')) {
    for (const f of run) console.log(f);
    process.exit(0);
}
let status = 0;
if (run.length > 0) {
    const report = join(mkdtempSync(join(tmpdir(), 'aimeat-test-changed-')), 'report.json');
    const r = spawnSync(process.execPath, [join('node_modules', 'vitest', 'vitest.mjs'), 'run', '--reporter=default', '--reporter=json', `--outputFile.json=${report}`], { stdio: 'inherit', env: { ...process.env, AIMEAT_UNIT_FILES: writeUnitFiles(run) } });
    status = r.status ?? 1;
    // A run that ended before its report says nothing about its files: what was on record stays.
    const failed = failedFiles(report)?.map(f => f.replace(/\\/g, '/').replace(/^.*?\/aimeat\//, ''));
    if (usual && failed && (status === 0 || failed.length > 0)) writeRedLeft(aimeat, 'units', failed);
    if (status !== 0 && failed?.length) console.error(`[test:changed] red: ${failed.join(', ')}. Fix them and run it again: only these run.`);
}
if (status === 0 && usual) {
    writeRedLeft(aimeat, 'units', []);
    recordGreen(aimeat, 'units');
}
process.exit(status);
