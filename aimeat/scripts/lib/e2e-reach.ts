/**
 * @file scripts/lib/e2e-reach.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The E2E suites a change reaches, and the ones that most probably find an error in it
 *   within two minutes, for `pnpm test:e2e:reach`. It is the one place that chooses E2E suites from a change.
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
 *   TWO MINUTES (Jouni, 2026-12-25). A suite is worth the changed things it reaches, each of them divided by
 *   the number of suites that reach it: a function that every suite runs says little about any of them. That
 *   worth is divided by the suite's measured time, and the best run until LIMIT_SECONDS is full. Measured on
 *   the 290 pushes of 2026-12-19 to 2026-12-25 and the 38 nightly reds they brought: one suite for each
 *   changed thing, at most 20, held 13 of them; this choice holds 16. The run on main every three hours
 *   (.github/workflows/e2e-main.yml) finds the rest.
 * @structure coverageSelection() · registeredSuites() · namesIn() · bestSuites() · planReach() ·
 *   backendsFor() · suiteArgs()
 * @usage const plan = planReach(process.cwd(), 'origin/main');
 * @version-history
 *   v3.0.1 — 2026-12-26 — laneWeight() comes from e2e-suite-times.ts, not from test/: the Docker image did not build.
 *   v3.0.0 — 2026-12-25 — The suites with the most changed things per second of their run, for two minutes,
 *     in place of one suite for each changed thing and at most 20.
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
import { laneWeight } from './e2e-suite-times.js';
import { changedFiles } from './unit-use.js';

const MAX_AGE_MS = 24 * 60 * 60_000;

/** How long the picked suites may take together, in seconds; the change's own suites run in any case (Jouni, 2026-12-25). */
export const LIMIT_SECONDS = 120;
/** The runner's lanes in `pnpm test:e2e:reach --run`. */
export const LANES = 4;
/** The node start in front of a suite, in seconds, on PostgreSQL (RESTART_SECONDS in test/run-e2e-ci.ts). */
const NODE_START_SECONDS = 8.6;
/** What a changed thing is still worth to the next suite when one that runs already reaches it. */
const SECOND_PROOF = 0.3;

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
    /** Per changed function the suites that executed it. */
    groups: string[][];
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
    if (src.length === 0) return { suites: [], note: 'no src/ change for the coverage map', unknown: [], groups: [] };
    const { map, note } = loadMap(aimeat, opts.refresh);
    if (!map) return { suites: null, note, unknown: src, groups: [] };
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
    return { suites: [...sel.suites].sort(), note: note + (mapCommitKnown ? '' : '; its commit is not in this clone, so whole files were matched'), unknown: sel.unknown, groups: sel.groups };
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
 * The suites that most probably find an error in the change within `limit` seconds. `needs` holds, for each
 * changed function, route, tool or file, the suites that reach it; two with the same suites count once. A
 * suite's worth is the sum of one divided by the number of suites over the things it reaches, and a thing that
 * a picked suite reaches already counts SECOND_PROOF of that. Each step takes the most worth per second of what
 * still fits; between equals the one whose name shares more words with the changed files' names, then a draw
 * by `seed`, so the alphabet decides nothing. A suite of `own` always runs, and its time counts. `left` is how
 * many reached suites do not run here, and `seconds` how long the picked ones take on LANES lanes.
 */
export function bestSuites(own: string[], changed: string[], o: { needs: string[][]; seconds: (suite: string) => number; seed?: string; limit?: number }): { run: string[]; left: number; seconds: number } {
    const { seed = '', limit = LIMIT_SECONDS } = o;
    const run = new Set<string>();
    let lanes = 0;
    const things = [...new Map(o.needs.map(n => [...new Set(n)].sort()).filter(n => n.length).map(n => [n.join(' '), { suites: n, worth: 1 / n.length }])).values()];
    const take = (suite: string): void => {
        run.add(suite);
        lanes += o.seconds(suite) / LANES;
        for (const t of things) if (t.suites.includes(suite)) t.worth *= SECOND_PROOF;
    };
    own.forEach(take);
    const words = new Set(changed.flatMap(f => f.split('/').flatMap(p => nameTokens(p.replace(/\.[^.]+$/, '')))));
    const shared = (s: string): number => nameTokens(s).filter(t => words.has(t)).length;
    const draw = (s: string): string => createHash('sha256').update(`${seed}\n${s}`).digest('hex');
    // One suite runs in one lane, so one longer than the limit never fits.
    const open = new Map([...new Set(things.flatMap(t => t.suites))].filter(s => !run.has(s) && o.seconds(s) <= limit).map(s => [s, { words: shared(s), draw: draw(s) }]));
    for (;;) {
        const worth = new Map<string, number>();
        for (const t of things) for (const s of t.suites) if (open.has(s)) worth.set(s, (worth.get(s) ?? 0) + t.worth);
        const best = [...worth].filter(([s]) => lanes + o.seconds(s) / LANES <= limit).map(([s, w]) => ({ s, w: w / o.seconds(s), ...open.get(s)! }))
            .sort((a, b) => (Math.abs(b.w - a.w) > 1e-9 ? b.w - a.w : b.words - a.words || (a.draw < b.draw ? -1 : 1)))[0];
        if (!best) break;
        take(best.s);
        open.delete(best.s);
    }
    const reached = new Set([...own, ...o.needs.flat()]);
    return { run: [...run].sort(), left: reached.size - run.size, seconds: Math.max(lanes, ...[...run].map(o.seconds)) };
}

export interface ReachPlan {
    /** Changed files in aimeat/. */
    changed: number;
    /** Where the coverage map is from, or why there is none. */
    note: string;
    /** Suites whose own file changed. */
    own: string[];
    /** The suites to run, `own` among them, how many more reach the change, and the time they take. */
    run: string[];
    left: number;
    seconds: number;
    /** For each changed function, route, tool or file, the suites that reach it. */
    needs: string[][];
    /** Suites longer than LIMIT_SECONDS that alone reach something the change touches: they run on main only. */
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

    // A storage change runs on both backends, so it pays for both.
    const storage = files.some(f => f.startsWith('aimeat/src/storage/'));
    const times = new Map<string, number>();
    const seconds = (s: string): number => {
        let t = times.get(s);
        if (t === undefined) times.set(s, t = laneWeight(s, 'postgres-kysely', NODE_START_SECONDS) + (storage ? laneWeight(s, 'sqlite', NODE_START_SECONDS) : 0));
        return t;
    };
    const long = (s: string): boolean => !own.includes(s) && seconds(s) > LIMIT_SECONDS;
    const slow = [...new Set(needs.filter(n => n.length && n.every(long)).flat())].sort();
    const seed = git(root, ['rev-parse', 'HEAD^{tree}']).trim();
    const picked = bestSuites(own, files, { needs, seconds, seed });
    return { changed: files.length, note: cover.note, own, ...picked, needs, slow, unproven, storage };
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
