/**
 * @file scripts/lib/e2e-reach.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The E2E suites a change reaches, and the fewest of them that prove it, for
 *   `pnpm test:e2e:reach`. It is the one place that chooses E2E suites from a change.
 *
 *   THE COVERAGE MAP. The nightly records which src/ function every suite executed
 *   (scripts/lib/e2e-coverage-map.ts). A changed line picks the suites that ran its function. The map is
 *   fetched by `pnpm e2e:nightly coverage` into coverage-e2e/coverage-map.json and refreshed here when it
 *   is missing or older than a day. Changed lines are read twice from git: against the change's base, to
 *   know WHICH lines changed, and against the map's commit, to translate them into its numbering.
 *
 *   WHAT THE MAP DOES NOT KNOW (a new file, a tool definition, a page, a test helper, a machine without
 *   the map) is looked up by name: the routes and tools on or just above the changed lines, the served
 *   path of a page or a library, the helper's file name. A suite that holds the name reaches it. A changed
 *   file that no suite is found for is named, never left out in silence.
 *
 *   THE FEWEST. One suite for each changed function, route, tool or file, no second one for the same
 *   thing, at most MAX_SUITES beside the change's own (Jouni, 2026-12-25). The nightly runs the rest.
 * @structure coverageSelection() · registeredSuites() · namesIn() · fewestSuites() · planReach() ·
 *   backendsFor() · suiteArgs()
 * @usage const plan = planReach(process.cwd(), 'origin/main');
 * @version-history
 *   v2.0.0 — 2026-12-25 — Was gate-coverage.ts. The choice of suites from pnpm gate, ready-reach.ts and
 *     ready-train.ts is one choice here; the walk through the importers is gone, and a name takes its place.
 *   v1.2.0 — 2026-12-23 — The answer also holds the suites per changed function and each suite's use of
 *     the changed files; the map is parsed once per process.
 *   v1.1.0 — 2026-12-20 — AIMEAT_COVERAGE_MAP=off reads no map, for a test of the other way.
 *   v1.0.0 — 2026-11-15 — Initial (report of 2026-11-15, 4.2.6).
 */
import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { selectSuites, translateLines, type CoverageMap } from './e2e-coverage-map.js';
import { changedFiles } from './unit-use.js';

const MAX_AGE_MS = 24 * 60 * 60_000;

/** The most suites that run beside the change's own; most changes need far fewer (Jouni, 2026-12-25). */
export const MAX_SUITES = 20;

/** Suites that take 5 to 29 minutes each: only when their own file changed; the nightly runs them (Jouni, 2026-11-29). */
export const NIGHTLY_ONLY_SUITES = new Set(['e2e-connect-cli', 'e2e-setup-code', 'e2e-federation-peer-consent', 'e2e-two-process-leases']);

/**
 * The connector runs in a process of its own, which the coverage map does not see. On 2026-12-15 a CLI
 * value check reached neither of the suites that start it, and CI's guard tier went red on main.
 */
const CONNECTOR_PROCESS = /^aimeat\/src\/(?:tool-dispatch|cli\/connect)\//;
const CONNECTOR_PROCESS_SUITES = ['e2e-connect-serve-loopback', 'e2e-ai-provenance-connector'];

/** Source the map answers badly for: every route imports the tool catalog and the library registry. */
const BY_NAME_ONLY = /^aimeat\/src\/(?:static\/|data\/library-packs\/|tool-catalog\/definitions\/)/;
/** The files whose change an E2E suite can see. The rest (documents, locales, unit tests, scripts) reaches none. */
const SEEN = /^aimeat\/(?:src\/|public\/|test\/(?:helpers\/|fixtures\/|run-e2e[^/]*\.ts$)|package\.json$|pnpm-lock\.yaml$)/;

export interface Coverage {
    /** The selected suites, or null when there is no map. */
    suites: string[] | null;
    /** One line for the plan: where the map is from, or why there is none. */
    note: string;
    /** Changed src/ files the map does not know (new, or executed by no suite). */
    unknown: string[];
    /** Per changed function the suites that executed it, and each suite's use of the changed files (Selection). */
    groups: string[][];
    focus: Map<string, number>;
}

function git(root: string, args: string[]): string {
    return execFileSync('git', args, { cwd: root, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, stdio: ['ignore', 'pipe', 'ignore'] });
}

/** The new-side line numbers a `git diff -U0` text touches; a deletion counts the lines on both sides of it. */
function changedNewLines(diffText: string): number[] {
    const out = new Set<number>();
    for (const m of diffText.matchAll(/^@@ -\d+(?:,\d+)? \+(\d+)(?:,(\d+))? @@/gm)) {
        const start = Number(m[1]);
        const len = m[2] === undefined ? 1 : Number(m[2]);
        if (len === 0) { out.add(Math.max(1, start)); out.add(start + 1); continue; }
        for (let l = start; l < start + len; l++) out.add(l);
    }
    return [...out].sort((a, b) => a - b);
}

function loadMap(aimeat: string, refresh: boolean): { map: CoverageMap | null; note: string } {
    // The map on a machine depends on its last nightly fetch, so a test of the way without it says so.
    if (process.env.AIMEAT_COVERAGE_MAP === 'off') return { map: null, note: 'the coverage map is switched off (AIMEAT_COVERAGE_MAP=off)' };
    const file = path.join(aimeat, 'coverage-e2e', 'coverage-map.json');
    const stale = !existsSync(file) || Date.now() - statSync(file).mtimeMs > MAX_AGE_MS;
    if (stale && refresh) spawnSync(process.execPath, ['--import', 'tsx', 'scripts/e2e-nightly.ts', 'coverage', '--quiet'], { cwd: aimeat, stdio: 'ignore' });
    if (!existsSync(file)) return { map: null, note: 'no coverage map (pnpm e2e:nightly coverage fetches it; it needs gh auth login), so suites are found by name alone' };
    try {
        const map = JSON.parse(readFileSync(file, 'utf8')) as CoverageMap;
        const age = Math.round((Date.now() - statSync(file).mtimeMs) / 3_600_000);
        return { map, note: `coverage map of ${map.commit.slice(0, 9)}, built ${map.built.slice(0, 10)}${age > 24 ? `, ${age} h old` : ''}` };
    } catch (e) {
        return { map: null, note: `the coverage map could not be read: ${(e as Error).message}` };
    }
}

/** The suites that executed a line the change touched under aimeat/src/. */
export function coverageSelection(root: string, aimeat: string, files: string[], mergeBase: string, opts: { refresh: boolean }): Coverage {
    const src = files.filter(f => /^aimeat\/src\/.+\.ts$/.test(f));
    if (src.length === 0) return { suites: [], note: 'no src/ change for the coverage map', unknown: [], groups: [], focus: new Map() };
    const { map, note } = loadMap(aimeat, opts.refresh);
    if (!map) return { suites: null, note, unknown: src, groups: [], focus: new Map() };
    let mapCommitKnown = true;
    try { git(root, ['cat-file', '-e', `${map.commit}^{commit}`]); } catch { mapCommitKnown = false; }
    const changes = new Map<string, number[]>();
    for (const f of src) {
        const abs = path.join(root, f);
        if (!existsSync(abs)) { changes.set(f, []); continue; }
        let lines: number[];
        try { lines = changedNewLines(git(root, ['diff', '-U0', mergeBase, '--', f])); } catch { lines = []; }
        // A new, untracked file has no diff against the base: the whole file is new.
        if (lines.length === 0 || !mapCommitKnown) { changes.set(f, []); continue; }
        let toMap: string;
        try { toMap = git(root, ['diff', '-U0', map.commit, '--', f]); } catch { changes.set(f, []); continue; }
        changes.set(f, translateLines(lines, toMap));
    }
    const sel = selectSuites(map, changes);
    return { suites: [...sel.suites].sort(), note: note + (mapCommitKnown ? '' : '; its commit is not in this clone, so whole files were matched'), unknown: sel.unknown, groups: sel.groups, focus: sel.focus };
}

/** The names of the suites the runner knows: ALL_SUITES in test/run-e2e-ci.ts, read as text because the runner starts work on load. */
export function registeredSuites(aimeat: string): string[] {
    const runner = readFileSync(path.join(aimeat, 'test', 'run-e2e-ci.ts'), 'utf8');
    const start = runner.indexOf('const ALL_SUITES = [');
    if (start < 0) throw new Error('test/run-e2e-ci.ts has no ALL_SUITES list');
    return [...runner.slice(start, runner.indexOf('\n];', start)).matchAll(/^\s*'test\/([^']+)\.ts'/gm)].map(m => m[1]!);
}

const escaped = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** What a suite's text must hold to call a tool, or a route: its fixed parts, the last one ending where the path ends. */
function matcher(name: string): RegExp[] {
    if (!name.startsWith('/')) return [new RegExp(`\\b${escaped(name)}\\b`)];
    const open = /:[A-Za-z_]\w*\??$|\*$/.test(name);
    const parts = name.split(/:[A-Za-z_]\w*\??|\*/).filter(p => p.length > 1);
    return parts.map((p, i) => new RegExp(escaped(p) + (i === parts.length - 1 && !open ? '(?![A-Za-z0-9_/-])' : '')));
}

/**
 * The tools and routes a source text names on `lines` (1-based), and for a line that names none the last
 * ones named above it: the changed description of a tool or the changed body of a route handler. No lines
 * means the whole text.
 */
export function namesIn(text: string, lines: number[]): string[] {
    const touched = new Set(lines);
    const out = new Set<string>();
    let above: string[] = [];
    text.split('\n').forEach((line, i) => {
        const here = [...line.matchAll(/['"`](aimeat_[a-z0-9_]+|\/(?:v\d+|\.well-known)\/[^'"`\s?$]+)['"`]/g)].map(m => m[1]!);
        if (here.length) above = here;
        if (touched.size === 0 || touched.has(i + 1)) for (const n of above) out.add(n);
    });
    return [...out];
}

/** The names a suite can hold for a changed file the coverage map does not answer for. */
function namesOf(root: string, file: string, mergeBase: string): string[] {
    const parts = file.split('/');
    if (file.startsWith('aimeat/src/static/sdk-libs/')) return [parts[4] === 'dist' ? parts.at(-1)! : `aimeat-${parts[4]}`];
    if (file.startsWith('aimeat/src/data/library-packs/')) return ['/v1/libs'];
    if (file.startsWith('aimeat/public/')) return [parts.slice(-2).join('/')];
    if (/^aimeat\/test\/(?:helpers|fixtures)\//.test(file)) return [parts.slice(2).join('/').replace(/\.ts$/, '.js')];
    if (!/^aimeat\/src\/.+\.ts$/.test(file)) return [];
    const abs = path.join(root, file);
    if (!existsSync(abs)) return [];
    return namesIn(readFileSync(abs, 'utf8'), changedNewLines(git(root, ['diff', '-U0', mergeBase, '--', file])));
}

const NAME_NOISE = new Set(['index', 'test', 'tests', 'aimeat', 'routes', 'route', 'service', 'services', 'storage', 'methods', 'providers', 'public', 'views', 'profile', 'shared', 'utils', 'helpers', 'postgres', 'kysely', 'sqlite']);
const nameTokens = (s: string): string[] => s.toLowerCase().split(/[^a-z0-9]+/).filter(t => t.length >= 4 && !NAME_NOISE.has(t));

/**
 * The fewest suites that prove the change: one for each thing it needs proven (`needs`, the suites that
 * reach it), and no second one for the same thing. Each step takes the suite that proves the most things
 * still open; between equals the one that uses the change more (`weight`), then the one whose name shares
 * more words with the changed files' names, then a draw by `seed`, so the alphabet decides nothing. A
 * suite of `own` always runs, beside the limit. `left` is how many reached suites wait for the nightly.
 */
export function fewestSuites(own: string[], changed: string[], o: { needs: string[][]; weight?: Map<string, number>; seed?: string; cap?: number }): { run: string[]; left: number } {
    const { weight = new Map<string, number>(), seed = '', cap = MAX_SUITES } = o;
    const run = new Set(own);
    const most = run.size + cap;
    const words = new Set(changed.flatMap(f => f.split('/').flatMap(p => nameTokens(p.replace(/\.[^.]+$/, '')))));
    const shared = (s: string): number => nameTokens(s).filter(t => words.has(t)).length;
    const draw = (s: string): string => createHash('sha256').update(`${seed}\n${s}`).digest('hex');
    let open = o.needs.filter(n => n.length && !n.some(s => run.has(s)));
    while (open.length && run.size < most) {
        const proves = new Map<string, number>();
        for (const n of open) for (const s of new Set(n)) proves.set(s, (proves.get(s) ?? 0) + 1);
        const best = [...proves].map(([s, n]) => ({ s, n, w: weight.get(s) ?? 0, words: shared(s), draw: draw(s) }))
            .sort((a, b) => b.n - a.n || b.w - a.w || b.words - a.words || (a.draw < b.draw ? -1 : 1))[0]!.s;
        run.add(best);
        open = open.filter(n => !n.includes(best));
    }
    const reached = new Set([...own, ...o.needs.flat()]);
    return { run: [...run].sort(), left: reached.size - run.size };
}

export interface ReachPlan {
    /** Changed files in aimeat/. */
    changed: number;
    /** Where the coverage map is from, or why there is none. */
    note: string;
    /** Suites whose own file changed. */
    own: string[];
    /** The suites to run, `own` among them, and how many more reach the change. */
    run: string[];
    left: number;
    /** Suites that reach something no quick suite does and that only the nightly runs. */
    slow: string[];
    /** Changed files a suite could see and none is known to reach. */
    unproven: string[];
    /** The change is under src/storage/, where each backend has code of its own. */
    storage: boolean;
}

/** The suites to run for the change since `ref`, uncommitted and new files included. */
export function planReach(aimeat: string, ref: string, opts: { refresh: boolean } = { refresh: true }): ReachPlan {
    const root = path.resolve(aimeat, '..');
    const mergeBase = git(root, ['merge-base', ref, 'HEAD']).trim();
    const files = changedFiles(aimeat, ref).map(f => `aimeat/${f}`);
    const registered = new Set(registeredSuites(aimeat));
    // A deleted suite is in the diff too, and the runner refuses a name it does not know.
    const own = files.map(f => /^aimeat\/test\/([^/]+)\.ts$/.exec(f)?.[1]).filter((s): s is string => !!s && registered.has(s) && existsSync(path.join(aimeat, 'test', `${s}.ts`))).sort();

    const seen = files.filter(f => SEEN.test(f));
    const cover = coverageSelection(root, aimeat, seen.filter(f => !BY_NAME_ONLY.test(f)), mergeBase, opts);
    // The map is the last nightly's, so it may name a suite this change removed.
    const needs = cover.groups.map(g => g.filter(s => registered.has(s)));
    const mapped = new Set(seen.filter(f => /^aimeat\/src\/.+\.ts$/.test(f) && !BY_NAME_ONLY.test(f) && !cover.unknown.includes(f)));

    const unproven: string[] = [];
    let texts: Array<{ suite: string; text: string }> | null = null;
    for (const file of seen.filter(f => !mapped.has(f))) {
        const names = namesOf(root, file, mergeBase);
        if (names.length) texts ??= [...registered].filter(s => existsSync(path.join(aimeat, 'test', `${s}.ts`))).map(suite => ({ suite, text: readFileSync(path.join(aimeat, 'test', `${suite}.ts`), 'utf8') }));
        const groups = names.map(matcher).filter(m => m.length).map(m => texts!.filter(t => m.every(re => re.test(t.text))).map(t => t.suite)).filter(g => g.length);
        needs.push(...groups);
        if (!groups.length && !CONNECTOR_PROCESS.test(file)) unproven.push(file);
    }
    if (files.some(f => CONNECTOR_PROCESS.test(f))) for (const s of CONNECTOR_PROCESS_SUITES) if (registered.has(s)) needs.push([s]);

    const quick = needs.map(n => n.filter(s => !NIGHTLY_ONLY_SUITES.has(s) || own.includes(s)));
    const slow = [...new Set(needs.filter((n, i) => n.length && !quick[i]!.length).flat())].sort();
    const seed = git(root, ['rev-parse', 'HEAD^{tree}']).trim();
    const picked = fewestSuites(own, files, { needs: quick, weight: cover.focus, seed });
    return { changed: files.length, note: cover.note, own, ...picked, slow, unproven, storage: files.some(f => f.startsWith('aimeat/src/storage/')) };
}

export type Backend = 'postgres' | 'sqlite';

/** PostgreSQL, the production backend; SQLite too for a storage change, and alone without a PostgreSQL test environment (Jouni, 2026-12-23). */
export function backendsFor(storage: boolean, postgres: boolean): Backend[] {
    if (!postgres) return ['sqlite'];
    return storage ? ['postgres', 'sqlite'] : ['postgres'];
}

/** The suites for the runner: `--test=` each, or past 40 a file of names, because Windows refused a command line of 404. */
export function suiteArgs(names: string[], listFile: string, write: (text: string) => void): string[] {
    if (names.length <= 40) return names.map(s => `--test=${s}`);
    write(`${names.join('\n')}\n`);
    return [`--tests-file=${listFile}`];
}
