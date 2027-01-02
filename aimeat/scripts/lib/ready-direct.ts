/**
 * @file scripts/lib/ready-direct.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description How `pnpm ready` takes a session's finished commits to main: at once, from the session's own
 *   worktree, with no queue and no E2E run (Jouni, 2026-12-25). The session ran `pnpm check:fast`,
 *   `pnpm test:changed` and the suites of its area while it worked, and nothing of that runs a second
 *   time here. CI runs the slow checks, every unit file and the guard tier on main after the push, and
 *   the nightly runs the full sweep.
 *
 *   WHY. Every session's commits waited for one run at a time on the machine. Of 33 runs from 2026-12-24
 *   14:13 to 2026-12-25 03:05, about nine hours together, 19 brought nothing to main.
 *
 *   WHAT IT DOES, in order.
 *   1. Rebases the commits onto origin/main, through a stop on a computed file (ready-derived.ts). Any
 *      other conflict puts the worktree back as it was and refuses.
 *   2. Runs what the session has not run on its tree: check:fast, test:changed, or neither.
 *   3. When the rebase brought in commits of others, runs AFTER_REBASE, the checks that two changes
 *      green apart can turn red together, and the type check when the session changed code.
 *   4. Pushes to main. When main moved meanwhile, it starts again at 1, at most MAX_ROUNDS times.
 *
 *   A check that main fails without the session's commits is named with --main-red=<check>, and it does
 *   not stop the push.
 * @structure AFTER_REBASE · MAX_ROUNDS · DirectDeps · READY_USAGE · readyArgs() · bringDirect()
 * @usage
 *   const r = bringDirect(deps);
 *   if (!r.ok) console.error(r.reason);
 * @version-history
 *   v1.1.1 — 2027-01-02 — AFTER_REBASE has check:conformance: two sessions can edit the Core rows at once.
 *   v1.1.0 — 2026-12-25 — readyArgs: a removed or unknown flag is refused with what to do instead.
 *   v1.0.1 — 2026-12-25 — --main-red also holds in the first run of check:fast, not only after a rebase.
 *   v1.0.0 — 2026-12-25 — Initial.
 */

/** The checks two changes that were green apart can turn red together: read records, lists and built files. */
export const AFTER_REBASE = [
    'check:skill-reviews', 'check:feature-list', 'check:it-adoption', 'check:everything', 'check:conformance', 'check:changelog',
    'check:openapi-routes', 'check:mcp-schemas', 'check:locales', 'check:imports-tracked', 'check:suite-hygiene',
];

/** How often main may move under one run before it stops and says so. */
export const MAX_ROUNDS = 5;

export interface DirectDeps {
    /** Git in the session's worktree; throws when git exits non-zero. */
    git: (...args: string[]) => string;
    /** Rebase onto origin/main through computed files; throws when a written file stops it, the rebase left open. */
    rebase: () => string[];
    /** `pnpm check:fast` without the checks main itself fails, or only the named checks. Returns the exit status. */
    checks: (only?: string[], mainRed?: string[]) => number | null;
    /** `pnpm test:changed`. */
    units: () => number | null;
    /** The type check of the server source. */
    typecheck: () => number | null;
    /** Push this commit to main, hooks on. */
    push: (sha: string) => number | null;
    /** Whether the session's own run was green on this tree. */
    wasGreen: (kind: 'checks' | 'units', tree: string) => boolean;
    say: (line: string) => void;
    /** Checks that main fails without these commits (--main-red). */
    mainRed?: string[];
}

export type DirectResult = { ok: true; main: string } | { ok: false; reason: string };

export const READY_USAGE = [
    'pnpm ready                     rebase onto main, run what this session has not seen green, push main',
    '  --fresh                      run check:fast and test:changed also when they were green',
    '  --main-red=<check>[,<check>] main fails these checks without your commits: do not stop on them',
    '  --help                       these lines',
].join('\n');

/** The flags of the batch that is gone, and what to run instead. */
const REMOVED: Record<string, string> = {
    '--full': 'the full E2E sweep runs every night on GitHub, and pnpm nightly:preflight --dispatch starts it. A plain pnpm ready takes the commits to main.',
    '--no-merge': 'to test without a push, run pnpm check:fast, pnpm test:changed and pnpm test:e2e:reach --run.',
    '--no-checks': 'a plain pnpm ready runs check:fast only when this session has not seen it green; --main-red=<check> passes one that main itself fails.',
    '--workers': 'pnpm ready runs no E2E suite. The E2E runner takes --workers=N.',
};

export type ReadyArgs = { help: boolean; fresh: boolean; mainRed: string[] } | { refusal: string };

/** What the command line asks for. A flag that is gone or not known is refused, never passed over. */
export function readyArgs(argv: string[]): ReadyArgs {
    const args = argv.filter(a => a !== '--');
    const nameOf = (a: string): string => a.split('=')[0]!;
    const gone = args.find(a => Object.hasOwn(REMOVED, nameOf(a)));
    if (gone) return { refusal: `${nameOf(gone)} is removed: ${REMOVED[nameOf(gone)]}` };
    const mainRed = args.filter(a => nameOf(a) === '--main-red').flatMap(a => a.slice('--main-red='.length).split(',')).filter(Boolean);
    if (args.some(a => nameOf(a) === '--main-red') && !mainRed.length) return { refusal: '--main-red names the check: --main-red=check:locales.' };
    const other = args.find(a => !['--fresh', '--help', '-h'].includes(a) && nameOf(a) !== '--main-red');
    if (other) return { refusal: `it does not know ${other}. pnpm ready --help lists what it takes.` };
    return { help: args.includes('--help') || args.includes('-h'), fresh: args.includes('--fresh'), mainRed };
}

const CODE = /^aimeat\/(?:src|scripts)\/.*\.ts$/;

/** Bring the session's commits to main. The caller has seen that the tree is clean and that there are commits. */
export function bringDirect(d: DirectDeps): DirectResult {
    const tree = (): string => d.git('rev-parse', 'HEAD^{tree}');
    const start = d.git('rev-parse', 'HEAD');
    // What the session ran on its own tree holds after a rebase too: its change is the same.
    let checked = d.wasGreen('checks', tree());
    let tested = d.wasGreen('units', tree());
    const no = (reason: string): DirectResult => ({ ok: false, reason });

    for (let round = 1; round <= MAX_ROUNDS; round++) {
        d.git('fetch', '-q', 'origin', 'main');
        const before = tree();
        try {
            for (const line of d.rebase()) d.say(line);
        } catch {
            const files = d.git('diff', '--name-only', '--diff-filter=U').split('\n').filter(Boolean);
            d.git('rebase', '--abort');
            return no(`the commits do not apply on main${files.length ? ` (${files.join(', ')})` : ''}. This worktree is as it was. git rebase origin/main, resolve it, and run pnpm ready again.`);
        }
        const base = d.git('rev-parse', 'origin/main');
        const head = d.git('rev-parse', 'HEAD');
        if (head === base) return no('nothing to bring: main has these changes already.');
        const moved = tree() !== before;

        if (!checked) {
            if (d.checks(undefined, d.mainRed) !== 0) return no('pnpm check:fast is red. Fix the red lines, commit, and run pnpm ready again: only the red checks run. When main fails one without these commits: --main-red=<check>.');
            checked = true;
        } else if (moved) {
            const only = AFTER_REBASE.filter(c => !d.mainRed?.includes(c));
            if (d.checks(only) !== 0) return no('a check is red after the rebase onto main. Fix it, commit, and run pnpm ready again. When main fails it without these commits: --main-red=<check>.');
        }
        if (moved && !d.mainRed?.includes('typecheck') && d.git('diff', '--name-only', base, head).split('\n').some(f => CODE.test(f)) && d.typecheck() !== 0) {
            return no('the type check is red after the rebase onto main. Fix it, commit, and run pnpm ready again. When main fails it without these commits: --main-red=typecheck.');
        }
        if (!tested) {
            if (d.units() !== 0) return no('pnpm test:changed is red. Fix the red files, commit, and run pnpm ready again: only the red files run.');
            tested = true;
        }

        if (d.git('status', '--porcelain', '--untracked-files=no') || d.git('rev-parse', 'HEAD') !== head) {
            return no('this worktree changed during the run, so nothing was pushed. Commit, and run pnpm ready again.');
        }
        if (d.push(head) === 0) return { ok: true, main: head };
        d.git('fetch', '-q', 'origin', 'main');
        if (d.git('rev-parse', 'origin/main') === base) return no('the push to main was refused; the lines above say by what (the pre-push hook or the remote).');
        d.say(`main moved during the run (round ${round}): the commits go onto it again.`);
    }
    return no(`main moved ${MAX_ROUNDS} times during this run. The commits are rebased here (they were at ${start.slice(0, 9)}); run pnpm ready again.`);
}
