/**
 * @file scripts/lib/unit-use.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Which of the unit files a change reaches run before the push: the change's own test files,
 *   and at most UNIT_CAP others, the ones closest to the changed code. CI runs every unit file on main
 *   after the push, and the nightly does too.
 *
 *   WHY. Half of the unit files import most of src/ through the storage factory or the server, so a change
 *   of seven source files reached 883 of them on 2026-12-23, and they took 43 of the run's 62 minutes. The
 *   E2E suites have had the same limit since that day (scripts/lib/ready-reach.ts).
 *
 *   CLOSEST. The distance from a test to a changed file is the number of imports between them. Each
 *   changed file in turn takes the closest test it has left, so a change of many files has a test for each
 *   before any has two. At one distance the test that also imports other changed files comes first, then
 *   the one that imports the least: a test of one module before one that starts a server. The order never
 *   depends on a draw, so a run after a red picks the same files, and unit-green.ts leaves out those that
 *   were green.
 * @structure UNIT_CAP · importsIn() · importGraph() · changedInRepository() · changedFiles() · testsReaching() · closestUnitFiles()
 * @usage
 *   const { run, left } = closestUnitFiles({ aimeat, files, changed: changedFiles(aimeat, 'origin/main') });
 * @version-history
 *   v1.3.0 — 2026-12-25 — The graph holds public/ and its imports from the site root; changedInRepository
 *     gives the change with the files outside the package.
 *   v1.2.0 — 2026-12-25 — Ten others at most, not fifty.
 *   v1.1.0 — 2026-12-25 — testsReaching: which test files one session's changes reach in a batch of several.
 *   v1.0.0 — 2026-12-24 — Initial.
 */
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import path from 'node:path';

/** Unit files beside the change's own that run before the push; fifty until 2026-12-25 (Jouni). */
export const UNIT_CAP = 10;

const SOURCE = /\.(?:ts|mts|js|mjs)$/;
const TEST = /\.test\.ts$/;

const git = (cwd: string, ...args: string[]): string[] =>
    execFileSync('git', args, { cwd, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, stdio: ['ignore', 'pipe', 'pipe'] }).split('\n').filter(Boolean);

/**
 * The modules of the repository a source file imports at run time: relative ones, and the browser's from the
 * site root (`/views/x.js`), which vitest.config.ts maps to public/. A type import loads nothing.
 */
export function importsIn(source: string): string[] {
    const out: string[] = [];
    for (const m of source.matchAll(/(?:^|[\s;])(?:import|export)\s+(?!type\s)(?:[\w*{][^'"`;]*?\sfrom\s+|[{*][^'"`;]*?from\s*)?['"]((?:\.{1,2}|\/(?:views|js|components|lib))\/[^'"]+)['"]/g)) out.push(m[1]!);
    for (const m of source.matchAll(/\bimport\(\s*['"]((?:\.{1,2}|\/(?:views|js|components|lib))\/[^'"]+)['"]\s*\)/g)) out.push(m[1]!);
    return out;
}

/** Every source file of the package → the files it imports, as paths from the package folder. */
export function importGraph(aimeat: string): Map<string, string[]> {
    const files = new Set(git(aimeat, 'ls-files', '--cached', '--others', '--exclude-standard', 'src', 'test', 'scripts', 'public').filter(f => SOURCE.test(f)));
    const graph = new Map<string, string[]>();
    for (const file of files) {
        let source: string;
        try { source = readFileSync(path.join(aimeat, file), 'utf8'); } catch { continue; } // deleted and not committed yet
        const to = new Set<string>();
        for (const spec of importsIn(source)) {
            const at = spec.startsWith('/') ? `public${spec}` : path.posix.join(path.posix.dirname(file), spec);
            const found = [at, at.replace(/\.js$/, '.ts'), at.replace(/\.mjs$/, '.mts'), `${at}.ts`, `${at}/index.ts`].find(f => files.has(f));
            if (found) to.add(found);
        }
        graph.set(file, [...to]);
    }
    return graph;
}

/**
 * The files that differ from where this branch left `ref`, uncommitted ones included, from the repository
 * root. A renamed file counts under both names. `cwd` is any folder of the repository.
 */
export function changedInRepository(cwd: string, ref: string): string[] {
    const root = git(cwd, 'rev-parse', '--show-toplevel')[0]!;
    const base = git(root, 'merge-base', ref, 'HEAD')[0]!;
    // -z: a name with a letter outside ASCII comes as it is, not quoted.
    const names = (...args: string[]): string[] => git(root, ...args).flatMap(l => l.split('\0')).filter(Boolean);
    return [...new Set([...names('diff', '--name-only', '--no-renames', '-z', base), ...names('ls-files', '--others', '--exclude-standard', '-z')])].sort();
}

/** The same files from the package folder, without those outside it. */
export function changedFiles(aimeat: string, ref: string): string[] {
    const prefix = `${path.basename(path.resolve(aimeat))}/`;
    return changedInRepository(aimeat, ref).filter(f => f.startsWith(prefix)).map(f => f.slice(prefix.length));
}

/** The distance of every file from `from`, along `edges`. */
function distances(from: string, edges: Map<string, string[]>): Map<string, number> {
    const seen = new Map([[from, 0]]);
    const queue = [from];
    for (let i = 0; i < queue.length; i++) {
        const at = queue[i]!;
        for (const next of edges.get(at) ?? []) if (!seen.has(next)) { seen.set(next, seen.get(at)! + 1); queue.push(next); }
    }
    return seen;
}

/** The test files among `changed` and those whose imports lead to a file of `changed`. */
export function testsReaching(graph: Map<string, string[]>, changed: string[]): Set<string> {
    const importedBy = new Map<string, string[]>();
    for (const [file, to] of graph) for (const t of to) importedBy.set(t, [...(importedBy.get(t) ?? []), file]);
    const reached = new Set<string>();
    for (const f of changed) for (const at of distances(f, importedBy).keys()) if (TEST.test(at)) reached.add(at);
    return reached;
}

/**
 * Of `files` (unit files the change reaches, from the package folder): the ones that run here and the ones
 * left to CI, each sorted. `always` names files that run whatever their distance, as the ones the last run
 * was red for.
 */
export function closestUnitFiles(o: { files: string[]; changed: string[]; graph: Map<string, string[]>; always?: string[]; cap?: number }): { run: string[]; left: string[] } {
    const cap = o.cap ?? UNIT_CAP;
    const must = new Set([...o.changed.filter(f => TEST.test(f)), ...(o.always ?? [])]);
    const picked = new Set(o.files.filter(f => must.has(f)));
    const others = o.files.filter(f => !picked.has(f));
    if (others.length > cap) {
        const importedBy = new Map<string, string[]>();
        for (const [file, to] of o.graph) for (const t of to) importedBy.set(t, [...(importedBy.get(t) ?? []), file]);
        const sources = o.changed.filter(f => SOURCE.test(f) && !TEST.test(f)).sort();
        const from = sources.map(s => distances(s, importedBy));
        const direct = new Map(others.map(t => [t, from.filter(d => d.get(t) === 1).length]));
        const loads = new Map(others.map(t => [t, distances(t, o.graph).size]));
        const queues = from.map(d => others.filter(t => d.has(t)).sort((a, b) =>
            d.get(a)! - d.get(b)! || direct.get(b)! - direct.get(a)! || loads.get(a)! - loads.get(b)! || (a < b ? -1 : 1)));
        const end = picked.size + cap;
        // One each in turn, until the limit or until no changed file has a test left.
        for (let more = true; more && picked.size < end;) {
            more = false;
            for (const q of queues) {
                while (q.length && picked.has(q[0]!)) q.shift();
                if (!q.length || picked.size >= end) continue;
                picked.add(q.shift()!);
                more = true;
            }
        }
    } else for (const f of others) picked.add(f);
    return { run: o.files.filter(f => picked.has(f)).sort(), left: o.files.filter(f => !picked.has(f)).sort() };
}
