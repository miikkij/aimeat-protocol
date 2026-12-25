/**
 * @file scripts/test-changed.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The unit files the change since a commit reaches: its own, at most 10 others that import it
 *   closest, those that read a changed file as data and those that ran a changed function
 *   (scripts/lib/unit-choice.ts), without the ones that are green on the same code already
 *   (scripts/lib/unit-green.ts). It is what a session runs beside `pnpm check:fast`,
 *   and what it saw green `pnpm ready` does not run again.
 *
 *   After a red run, the next one runs only the files that were red when what came since is the fix
 *   (scripts/lib/red-left.ts; Jouni, 2026-12-25). When the change holds new files by then, it runs the red
 *   ones and what the new files reach. `--fresh` starts over.
 *
 *   The change is every commit since the ref and what is not committed yet. `--all` runs every reached
 *   file; `--list` prints what would run and runs nothing.
 * @structure lists, selects (choose()), runs vitest with AIMEAT_UNIT_FILES, keeps what was red
 * @usage
 *   cd aimeat && pnpm test:changed                 # since origin/main; after a red, only the red files
 *   cd aimeat && pnpm test:changed HEAD~1 --list
 *   cd aimeat && pnpm test:changed --fresh         # the whole choice also after a red
 * @version-history
 *   v1.3.0 — 2026-12-25 — Tests that read a changed file or ran a changed function are chosen too, new work
 *     after a red is not taken for its fix, and the import graph is read here: `vitest list --changed`
 *     gave the same files in 66 s, the graph in 3 s.
 *   v1.2.0 — 2026-12-25 — After a red only the red files run, and a green run counts for pnpm ready.
 *   v1.1.0 — 2026-12-24 — The change's own files and the closest others, as pnpm ready (scripts/lib/unit-use.ts).
 *   v1.0.0 — 2026-12-23 — Initial; `pnpm test:changed` was `vitest run --changed`.
 */
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, posix } from 'node:path';
import { unitTestFiles } from './lib/gate-text-tests.js';
import { writeUnitFiles } from './lib/ready-pg-unit.js';
import { recordGreen, redLeft, workNow, writeRedLeft } from './lib/red-left.js';
import { chooseUnitFiles } from './lib/unit-choice.js';
import { changeBetween, selectUnproven, usesOnRecord, type Change } from './lib/unit-green.js';
import { withoutImports, readHits, unitReads } from './lib/unit-reads.js';
import { failedFiles } from './lib/vitest-report.js';
import { changedInRepository, importGraph, testsReaching } from './lib/unit-use.js';

const args = process.argv.slice(2);
const unknown = args.filter(a => a.startsWith('-') && !['--all', '--list', '--fresh'].includes(a));
if (unknown.length) {
    console.error(`✖ test:changed does not know ${unknown.join(' ')}. It takes a git ref, --all, --fresh and --list.`);
    process.exit(1);
}
const ref = args.find(a => !a.startsWith('-')) ?? 'origin/main';
const aimeat = process.cwd();
const repo = dirname(aimeat);
const all = args.includes('--all');
// Only a run of the usual choice is the one pnpm ready counts on, so only it leaves a record.
const usual = !all && ref === 'origin/main';
const start = workNow(aimeat);

const git = (...a: string[]): string => execFileSync('git', a, { cwd: repo, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, stdio: ['ignore', 'pipe', 'ignore'] });

/** What changed in each source file since `base`; a file that came or went counts whole. */
function sourceChanges(files: string[], base: string): { changes: Map<string, Change>; folders: string[] } {
    const changes = new Map<string, Change>();
    const folders = new Set<string>();
    for (const file of files) {
        let before: string | null = null;
        try { before = git('show', `${base}:${file}`); } catch { /* a new file */ }
        const at = join(repo, file);
        const after = existsSync(at) ? readFileSync(at, 'utf8') : null;
        if ((before === null) !== (after === null)) folders.add(`${posix.dirname(file)}/`);
        if (!/^aimeat\/.*\.(?:ts|mts|js|mjs)$/.test(file) || /\.(?:test|d)\.m?ts$/.test(file)) continue; // a declaration file holds no code
        changes.set(file, before === null || after === null ? { outside: true, names: new Set() } : changeBetween(before, after, file));
    }
    return { changes, folders: [...folders] };
}

/** The unit files for `files` of the change, before the green ones are taken away, and how many wait for CI. */
async function choose(files: string[]): Promise<{ run: string[]; left: number; slow: string[] }> {
    const graph = importGraph(aimeat);
    const tests = unitTestFiles(aimeat).map(f => f.slice(aimeat.length + 1).replace(/\\/g, '/'));
    const isTest = new Set(tests);
    const inPackage = files.filter(f => f.startsWith('aimeat/')).map(f => f.slice('aimeat/'.length));
    // The runner's own configuration decides about every file, as vitest's forceRerunTriggers says.
    const reached = inPackage.includes('vitest.config.ts') ? tests : [...testsReaching(graph, inPackage)].filter(t => isTest.has(t));
    if (all) return { run: reached.sort(), left: 0, slow: [] };
    const { changes, folders } = sourceChanges(files, git('merge-base', ref, 'HEAD').trim());
    const onRecord = await usesOnRecord({ aimeat, tests, files: files.filter(f => !f.endsWith('.test.ts')), folders, changes });
    // The source is asked only of the tests no record speaks for.
    const reads = withoutImports(readHits(unitReads(aimeat, graph, tests.filter(t => !onRecord.has(t))), files), graph);
    const { run, left, slow } = chooseUnitFiles({ graph, tests, reached, changed: files, reads, onRecord });
    return { run, left, slow };
}

const before = usual && !args.includes('--fresh') ? redLeft(aimeat, 'units', start) : null;
const red = before?.red.filter(f => existsSync(join(aimeat, f))) ?? [];
let run: string[];
if (before?.newFiles?.length === 0) {
    run = red;
    console.log(`[test:changed] after a red: what came since is its fix, so only the ${run.length} file(s) that were red run again. --fresh runs the whole choice.`);
} else {
    const files = before?.newFiles ?? changedInRepository(aimeat, ref);
    const { run: chosen, left, slow } = await choose(files);
    const { run: due, proven } = all ? { run: chosen, proven: [] } : selectUnproven({ aimeat, files: chosen, kind: 'unit' });
    run = [...new Set([...red, ...due])].sort();
    if (before) console.log(`[test:changed] after a red the change has new work (${before.newFiles ? `${files.slice(0, 8).join(', ')}${files.length > 8 ? ` and ${files.length - 8} more` : ''}` : 'its files are not on record'}), so the ${red.length} red file(s) run and what the new work reaches`);
    console.log(`[test:changed] ${chosen.length} unit file(s) for the change since ${ref}${left ? `, and CI runs ${left} more it can reach` : ''}; ${proven.length} green on the same code already, ${run.length} to run`);
    if (slow.length) console.log(`[test:changed] CI runs these too, because each takes over two minutes: ${slow.join(', ')}`);
}
/** What the failed tests of a run said, for the files it names. */
function failureText(report: string): string {
    const r = JSON.parse(readFileSync(report, 'utf8')) as { testResults?: { message?: string; assertionResults?: { failureMessages?: string[] }[] }[] };
    return (r.testResults ?? []).flatMap(t => [t.message ?? '', ...(t.assertionResults ?? []).flatMap(a => a.failureMessages ?? [])]).join('\n');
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
    if (usual && failed && (status === 0 || failed.length > 0)) writeRedLeft(aimeat, 'units', { red: failed, output: `${failed.map(f => `aimeat/${f}`).join('\n')}\n${failureText(report)}`, start });
    if (status !== 0 && failed?.length) console.error(`[test:changed] red: ${failed.join(', ')}. Fix them and run it again: only these run, unless the change has new work by then.`);
}
if (status === 0 && usual) {
    writeRedLeft(aimeat, 'units', { red: [], start });
    if (!recordGreen(aimeat, 'units', start) && start.tree) console.log('[test:changed] the tree changed during the run, so pnpm ready runs it for the new one');
}
process.exit(status);
