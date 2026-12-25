/**
 * @file scripts/e2e-suspects.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The commits that can have turned an E2E suite red on main. The `sweep` job of
 *   .github/workflows/e2e-main.yml runs it after the shards, every three hours.
 *
 *   A red suite's commits are those after the last run where it was green. That commit comes from the state
 *   file the run before left as an artifact: the commit it tested, and for each suite red there the last
 *   commit it was green at. Each commit is then read as a change of its own with the choice that
 *   `pnpm test:e2e:reach` makes (planReach), in a worktree of its own, so nobody's files move. A commit is a
 *   stronger suspect the fewer suites reach what it changed; one that changed the suite's own file comes
 *   first. The answer names candidates and proves none: a suite that no commit reaches is probably red by
 *   the clock or by chance.
 *
 *   A run with a shard that did not report keeps the old state: the suites it did not run are not known green.
 * @structure SweepState · nextState() · rankSuspects() · report() · commitsSince() · main()
 * @usage tsx scripts/e2e-suspects.ts --dir=<folder with results-*.json> --shards=6 --state=<file of the run before> --state-out=<file> --out=<markdown file>
 * @version-history
 *   v1.0.0 — 2026-12-25 — Initial: the E2E run on main every three hours.
 */
import { execFileSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { planReach } from './lib/e2e-reach.js';
import { readRunResults } from './lib/e2e-run-results.js';

/** The most commits read for one run, newest first: about two days of pushes. */
const MAX_COMMITS = 100;
const NAMED = 3;

export interface SweepState {
    /** The commit the run tested. */
    commit: string;
    /** Each suite red in it, with the last commit it was green at; null when no run saw it green. */
    red: Record<string, string | null>;
}

/** What a run leaves for the next one. With a shard missing the old state stays, null when there is none. */
export function nextState(before: SweepState | null, commit: string, red: string[], complete: boolean): SweepState | null {
    if (!complete) return before;
    return { commit, red: Object.fromEntries(red.map(s => [s, greenAt(before, s)])) };
}

/** The last commit a suite was green at, from the state of the run before. */
export function greenAt(before: SweepState | null, suite: string): string | null {
    if (!before) return null;
    return suite in before.red ? before.red[suite]! : before.commit;
}

export interface Commit {
    sha: string; subject: string; session: string;
    /** The suites whose own file it changed, and for each thing it changed the suites that reach it. */
    own: string[]; needs: string[][];
}

/** The commits that reach the suite, the strongest first. */
export function rankSuspects(suite: string, commits: Commit[]): Commit[] {
    const strength = (c: Commit): number => {
        if (c.own.includes(suite)) return Infinity;
        const things = new Map(c.needs.map(n => [[...new Set(n)].sort().join(' '), new Set(n)]));
        return [...things.values()].reduce((sum, n) => sum + (n.has(suite) ? 1 / n.size : 0), 0);
    };
    return commits.map(c => ({ c, s: strength(c) })).filter(x => x.s > 0).sort((a, b) => (a.s === b.s ? 0 : b.s - a.s)).map(x => x.c);
}

/** One line of markdown for each red suite. */
export function report(red: Array<{ suite: string; since: string | null; commits: Commit[] }>): string {
    return red.map(({ suite, since, commits }) => {
        if (!since) return `- **${suite}**: no earlier run on main saw it green, so no commit is named.`;
        const s = rankSuspects(suite, commits);
        const range = `since it was green at ${since.slice(0, 10)}`;
        if (!s.length) return `- **${suite}**: none of the ${commits.length} commit(s) ${range} is known to reach it. It can be red by the clock or by chance.`;
        // A subject is text from a commit: its backquotes would end the code span.
        const names = s.slice(0, NAMED).map(c => `\n  - ${c.sha.slice(0, 10)} \`${c.subject.replaceAll('`', "'")}\`${c.session ? ` (${c.session})` : ''}`).join('');
        return `- **${suite}**: ${s.length} of the ${commits.length} commit(s) ${range} reach it; the most probable first:${names}`;
    }).join('\n');
}

const git = (cwd: string, ...args: string[]): string => execFileSync('git', args, { cwd, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, stdio: ['ignore', 'pipe', 'pipe'] }).trim();

/** The commits after `from`, newest first, each with the suites it reaches. */
export function commitsSince(aimeat: string, from: string): Commit[] {
    const root = path.resolve(aimeat, '..');
    const list = git(root, 'log', '--no-merges', `--max-count=${MAX_COMMITS}`, '--format=%H%x1f%s%x1f%(trailers:key=Session,valueonly,separator=%x2C)', `${from}..HEAD`).split('\n').filter(Boolean);
    if (!list.length) return [];
    const tree = path.join(mkdtempSync(path.join(tmpdir(), 'aimeat-suspects-')), 'tree');
    git(root, 'worktree', 'add', '--detach', '-q', tree, 'HEAD');
    try {
        const at = path.join(tree, path.basename(path.resolve(aimeat)));
        const map = path.join(aimeat, 'coverage-e2e', 'coverage-map.json');
        if (existsSync(map)) {
            mkdirSync(path.join(at, 'coverage-e2e'), { recursive: true });
            copyFileSync(map, path.join(at, 'coverage-e2e', 'coverage-map.json'));
        }
        return list.map(line => {
            const [sha, subject, session] = line.split('\x1f') as [string, string, string];
            git(tree, 'checkout', '-q', '--detach', sha);
            const plan = planReach(at, 'HEAD^', { refresh: false });
            return { sha, subject, session, own: plan.own, needs: plan.needs };
        });
    } finally {
        git(root, 'worktree', 'remove', '--force', tree);
    }
}

function main(): void {
    const arg = (name: string): string | undefined => process.argv.find(a => a.startsWith(`--${name}=`))?.slice(name.length + 3);
    const [dir, state, stateOut, out] = [arg('dir'), arg('state'), arg('state-out'), arg('out')];
    const shards = Number(arg('shards') ?? '0');
    if (!dir || !stateOut || !out || !Number.isInteger(shards) || shards < 1) {
        console.error('usage: tsx scripts/e2e-suspects.ts --dir=<folder> --shards=<N> [--state=<file>] --state-out=<file> --out=<file>');
        process.exit(2);
    }
    const aimeat = process.cwd();
    const results = (existsSync(dir) ? readdirSync(dir, { recursive: true }).map(String) : []).filter(f => /results-.*\.json$/.test(f)).map(f => readRunResults(path.join(dir, f)));
    const red = results.flatMap(r => r.suites).filter(s => s.red).map(s => s.name).sort();
    let before = state && existsSync(state) ? JSON.parse(readFileSync(state, 'utf8')) as SweepState : null;
    // A commit this clone does not have (history was rewritten) says nothing about the ones after it.
    const known = (sha: string): boolean => { try { git(aimeat, 'merge-base', '--is-ancestor', sha, 'HEAD'); return true; } catch { return false; } };
    if (before && !known(before.commit)) before = null;

    const read = new Map<string, Commit[]>();
    const rows = red.map(suite => {
        const at = greenAt(before, suite);
        const since = at && known(at) ? at : null;
        if (since && !read.has(since)) read.set(since, commitsSince(aimeat, since));
        return { suite, since, commits: since ? read.get(since)! : [] };
    });
    const text = report(rows);
    const next = nextState(before, git(aimeat, 'rev-parse', 'HEAD'), red, new Set(results.map(r => r.shard)).size === shards);
    for (const f of [stateOut, out]) mkdirSync(path.dirname(path.resolve(f)), { recursive: true });
    if (next) writeFileSync(stateOut, `${JSON.stringify(next, null, 1)}\n`);
    writeFileSync(out, text ? `${text}\n` : '');
    console.log(text || 'No red suite.');
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main();
