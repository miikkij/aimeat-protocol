/**
 * @file scripts/ready.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Finished work goes to main at once (Jouni, 2026-12-25): a plain `pnpm ready` rebases the
 *   session's commits onto main in the session's own worktree, runs only what the session has not run
 *   on them, and pushes (scripts/lib/ready-direct.ts). There is no queue and no E2E run. CI tests main
 *   after the push and the nightly runs the full sweep. Red, or a conflict: it says what, and main is
 *   not touched. Main is the only ref this pushes.
 *
 *   THE REST OF THIS HEADER IS THE BATCH, which was every run until 2026-12-25 and is now only
 *   `--full` and `--no-merge`: the runs that test on this machine, one at a time, in a worktree of
 *   their own.
 *
 *   WHY ON THIS MACHINE. From 2026-11-15 to 2026-11-22 the sweep ran on GitHub, which runs only what
 *   is pushed there, so every run put a ready/<session> branch on the public repository for half an
 *   hour. The public repository takes no branch but main without the developer's permission (Jouni,
 *   2026-11-22), and the pre-push hook refuses one. On 4 lanes through the TypeScript loader the local
 *   sweep took about two hours instead of 35 minutes; measured on 2026-11-23 on 32 logical cores, the
 *   SQLite sweep takes 20 minutes on 12 lanes from the compiled build. CI still runs on main after the
 *   push, as it did before 2026-11-15.
 *
 *   WHY AT ALL. Ruled by the developer on 2026-11-15: develop against the suites of the area only, run
 *   `pnpm check:fast` once when the work looks done and fix every red line in one go, then the full run
 *   before main, so that nothing reaches main red.
 *
 *   WHAT IT REFUSES AT ONCE. A dirty tree (what is tested must be what is committed), no AIMEAT_SESSION,
 *   and nothing to bring.
 *
 *   ONE RUN AT A TIME, FOR EVERY SESSION THAT IS WAITING. A pnpm ready writes what it asks for into the
 *   machine's queue (scripts/lib/ready-queue.ts) and then waits for its verdict. The machine-wide
 *   `whole-run` lock (scripts/lib/machine-lock.ts; pnpm gate takes the same one) lets one run have the
 *   machine. The waiting pnpm ready that gets the lock drives a BATCH (scripts/lib/ready-batch.ts): the
 *   commits of every session waiting at that moment, rebased in the order they asked onto main as it
 *   is then, tested together in a worktree of the batch's own (scripts/lib/ready-train.ts), and pushed
 *   as one. Every pnpm ready in the batch reads its own verdict and ends: on main, or refused with
 *   the reason, which it hears the moment the batch knows it and not when the batch ends. A session
 *   that asks while a batch runs is in the next one.
 *     Before 2026-11-23 nothing held runs apart: several sessions ran their sweeps side by side, every
 *   node start passed its 60 s limit, each run went red for timing and started again, and a change of
 *   words took a working day to reach main. One run at a time ended that and left N waiting sessions
 *   costing N runs; a batch costs one.
 *
 *   WHEN A BATCH IS RED. The stage's narrowest red (the red unit files, the red suites) is run on the
 *   candidate's commits in order, and the first where it shows belongs to the session that brought it.
 *   That session is refused, the candidate is built again without it, and what was red runs again, then
 *   what had not run. A stage that was green does not run again. A session whose commits do not apply is
 *   refused before any stage runs. The others are not held up by either.
 *
 *   AFTER A RED, ONLY WHAT WAS RED (Jouni, 2026-12-25; scripts/lib/ready-left.ts). The refused session's
 *   next run does the checks, unit files and suites that were red, the test files the fix itself changed,
 *   and once the parts the refused run never came to. A rebase onto a newer main changes nothing in
 *   that. Something a fix breaks elsewhere is found by CI on main and by the nightly sweep.
 *
 *   A TEST THAT IS RED ON MAIN REFUSES NOBODY. A red that main shows without the session's commits is
 *   named in the verdict with the [main-red] mark, and the commits land (scripts/lib/ready-main-red.ts;
 *   Jouni, 2026-12-25).
 *
 *   WHAT THE SCREEN SHOWS. One line when a step starts and one when it ends. Everything a step printed
 *   is in the batch's log, whose path a refusal names beside the red step's last lines.
 *
 *   A SECOND RUN ON THE SAME TREE STARTS WHERE THE FIRST WAS RED. The unit suite and each sweep that
 *   were green on a tree are recorded (scripts/lib/ready-passed.ts) and not run again while the
 *   candidate's tree is the same. `--fresh` runs every step. The unit files a session's own
 *   `pnpm test:changed` saw green on its tree do not run again either.
 *
 *   THE SWEEP. Its lanes follow the machine and, on PostgreSQL, the server's connection limit
 *   (scripts/lib/ready-lanes.ts). Its nodes start from the compiled build (`pnpm build`, under a minute;
 *   AIMEAT_E2E_NODE_ENTRY, test/helpers/node-entry.ts), as the nightly's on GitHub do and as production
 *   runs: a sweep restarts a node before every suite, and through the TypeScript loader those restarts
 *   were most of its time. A lane whose node cannot start twice ends the sweep (`--stop-on-lost-lane`),
 *   and a node gets 180 s to start, not the runner's 60.
 *
 *   A SUITE RED FOR TIMING. The sweep runs with `--retry-red`: a red suite runs once more, alone
 *   (test/run-e2e-retry.ts). Red again, the run is red. Green alone, it does not stop the merge, and the
 *   verdict carries it with the [e2e-flaky] mark: record each as an incident on Lifecycle Central.
 *
 *   A UNIT FILE RED FOR TIMING. The unit files run in parallel. A file red there runs once more
 *   alone (scripts/lib/unit-rerun.ts, the rule pnpm gate has had since 2026-11-14). Red again, the run
 *   is red. Green alone, it does not stop the merge, and the verdict carries it with the [unit-flaky]
 *   mark: record these as one incident on Lifecycle Central.
 *
 *   MAIN MOVED DURING THE RUN. Another machine or a person pushes while the batch is going. When
 *   origin/main is no longer under the tested commit at the end, the commits are rebased onto it and
 *   pushed; CI runs on main as always. They are not tested a second time, or a busy day would never end.
 *
 *   AFTER IT LANDS. The commits on main are the session's commits rebased, so they have new ids. The
 *   session's own worktree is rebased onto main by its pnpm ready, which leaves it at main.
 * @usage
 *   cd aimeat && AIMEAT_SESSION=cc-alice-x pnpm ready         # rebase, run what the session has not run, push main
 *   cd aimeat && pnpm ready --main-red=check:locales           # main fails this check without these commits: do not stop on it
 *   cd aimeat && pnpm ready --fresh                            # run check:fast and test:changed also when they were green
 *   cd aimeat && pnpm ready --no-merge                         # the batch: test this session's commits alone, push nothing
 *   cd aimeat && pnpm ready --full                             # the batch: the full sweep, then the push
 *   cd aimeat && pnpm ready --full --no-checks                 # the batch without the static checks
 *   cd aimeat && pnpm ready --full --workers=6                 # the sweep's lanes by hand (1 to 16)
 *
 *   HOW MUCH OF THE SWEEP. A candidate that reaches code runs its own unit files, at most UNIT_CAP
 *   others of those it reaches, the closest ones (scripts/lib/unit-use.ts; Jouni, 2026-12-24), and the
 *   fewest E2E suites that prove it: its own, and one for each changed function or route, at most
 *   MAX_SUITES beside its own (scripts/lib/ready-reach.ts, scripts/lib/ready-train.ts fewestSuites; Jouni,
 *   2026-12-25). A suite the session saw green on the same code does not run (suite-green.ts); the full sweep
 *   only with --full; the nightly runs everything (Jouni, 2026-11-24). A change of words only
 *   (locales, docs, comments, the prose inside strings) runs the suites that changed or quote the
 *   changed words, and none when no suite does (scripts/lib/ready-scope.ts; Jouni, 2026-11-22).
 *
 *   WHAT IS GREEN STAYS GREEN. A unit file runs again only when a function it ran, or a file it read,
 *   changed since it was green on this machine, in this run or in a session's own
 *   (scripts/lib/unit-green.ts; Jouni, 2026-12-23). --fresh and --full skip none, and CI runs them all.
 * @version-history
 *   v5.0.0 — 2026-12-25 — A plain run takes the commits to main at once: no queue, no batch, no E2E run
 *     (scripts/lib/ready-direct.ts). The batch stays for --full and --no-merge.
 *   v4.1.0 — 2026-12-25 — The first run is short too: one suite for each thing the change touches, none the
 *     session saw green already, and ten unit files beside the change's own.
 *   v4.0.0 — 2026-12-25 — After a red only what was red runs again, also after a rebase, an early stop and
 *     another session's refusal. The run after a red ran every suite the fix reached, up to fifty.
 *   v3.9.0 — 2026-12-25 — A rebase keeps the green results of a refused run, and a test main fails too
 *     refuses nobody.
 *   v3.8.1 — 2026-12-24 — A batch keeps the machine while its process lives, also past eight hours.
 *   v3.8.0 — 2026-12-24 — At most 50 unit files beside the change's own, the closest ones; CI runs the rest.
 *   v3.7.0 — 2026-12-23 — Unit files green on the same code are skipped, and a refused run is continued
 *     after an amended commit too, not only after an added one.
 *   v3.6.1 — 2026-12-23 — The header states the backend and the number of suites as they are now.
 *   v3.6.0 — 2026-12-22 — Only a refused run whose every stage ran is continued from its reds. One that
 *     stopped at the checks counted its unit tests and suites as green, and the next run skipped them.
 *   v3.5.0 — 2026-12-20 — A stop on a computed file (the review stamps, the feature data) refuses no
 *     batch and does not keep the session's worktree off main after it landed: the rebase resolves it
 *     (scripts/lib/ready-derived.ts).
 *   v3.4.0 — 2026-11-29 — Again after a red: a refused session that only added commits runs what those
 *     commits reach and what was red, never what was green; a refused run's red is kept in
 *     `<state>/last/<session>.json`. PostgreSQL runs only for a storage change (ready-train.ts).
 *   v3.3.0 — 2026-11-29 — Only what the change reaches (Jouni, 2026-11-29): a tree the session's own
 *     check:fast passed runs only the slow checks, and words no suite quotes run nothing; a change on
 *     every request's path runs a few suites instead of the whole sweep, CI's guard tier follows on
 *     main; a wide text change runs only the suites that quote it. The whole sweep runs nightly and
 *     with --full.
 *   v3.2.0 — 2026-11-29 — A run whose queue entry a newer run of the same session replaced stops, and
 *     a batch's own fault keeps git's error text. One such run waited about 18 hours from a closed
 *     shell, drove every other session's batch, and each one ended on its git fetch in 0.2 s.
 *   v3.1.0 — 2026-11-24 — A code change runs what it can reach, not the full sweep (ready-reach.ts).
 *   v3.0.0 — 2026-11-23 — One run for every waiting session: a queue, a batch tested in a worktree of
 *     its own, and a verdict for each session (wish-pnpm-ready-valmis-ty-mainiin-nopeasti-yht-turvallisesti).
 *   v2.4.0 — 2026-11-23 — One run at a time on a machine (the `whole-run` lock), a waiting run rebases onto
 *     main before it tests, the sweep's lanes follow the machine and the PostgreSQL server's
 *     connection limit and its nodes start from the compiled build, a step green on the same tree is
 *     not run again, and a sweep that lost a lane stops
 *     (wish-pnpm-ready-valmis-ty-mainiin-nopeasti-yht-turvallisesti).
 *   v2.3.0 — 2026-11-23 — A unit file red in the parallel run runs once more alone; one green alone is
 *     listed as [unit-flaky], not red (wish-pnpm-ready-a-red-unit-file-runs-once-more-alone-before-the-r).
 *   v2.2.0 — 2026-11-23 — A wide text change runs the full sweep on SQLite and the picked suites on
 *     PostgreSQL.
 *   v2.1.1 — 2026-11-22 — The checks step runs node without a shell on Windows: the shell split
 *     node's path at the space in "Program Files", and the step was red before it began.
 *   v2.1.0 — 2026-11-22 — The sweep's size follows the change: full for code, the suites that quote
 *     the changed words for text.
 *   v2.0.0 — 2026-11-22 — The whole run on this machine, and main the only ref pushed: the remote run
 *     needed a ready/<session> branch on the public repository.
 *   v1.1.0 — 2026-11-19 — The checks run here before the push (check:fast --before-push), and the sweep
 *     reruns a red suite alone (retry_red); a suite green alone is listed as FLAKY, not red
 *     (wish-pnpm-ready-slow-checks-locally-first-a-failed-suite-rerun-al).
 *   v1.0.0 — 2026-11-15 — Initial.
 */
import { execFileSync, spawnSync } from 'node:child_process';
import { appendFileSync, existsSync } from 'node:fs';
import path from 'node:path';
import { releaseMachineLock, tryWholeRunLock } from './lib/machine-lock.js';
import { MAX_BATCH, runBatch } from './lib/ready-batch.js';
import { postgresLaneNote, postgresLanes, postgresMaxConnections, sweepLanes } from './lib/ready-lanes.js';
import { rebaseKeepingDerived, scriptRunners } from './lib/ready-derived.js';
import { bringDirect } from './lib/ready-direct.js';
import { againAfterRed, writeLastRun } from './lib/ready-last-run.js';
import { readyQueue, type QueueEntry, type ReadyQueue, type Verdict } from './lib/ready-queue.js';
import type { RedRecord } from './lib/ready-left.js';
import { ensureTrain, trainDeps, type TrainConfig } from './lib/ready-train.js';

const sh = (cmd: string, args: string[]): string =>
    execFileSync(cmd, args, { encoding: 'utf8', maxBuffer: 512 * 1024 * 1024, stdio: ['ignore', 'pipe', 'pipe'] }) ?? '';
const git = (...args: string[]): string => sh('git', args).trim();
const short = (sha: string): string => sha.slice(0, 9);
const sleep = (ms: number): Promise<void> => new Promise(r => setTimeout(r, ms));

function refuse(msg: string): never {
    console.error(`[ready] ${msg}`);
    process.exit(1);
}

/**
 * Drive one batch while this process holds the machine: the sessions waiting now (this one alone
 * for `--no-merge`), tested together, each answered in the queue.
 */
async function driveBatch(queue: ReadyQueue, mine: QueueEntry, commonDir: string, stateDir: string): Promise<void> {
    const waiting = queue.waiting();
    // A `--no-merge` entry is tested by its own session, alone, and joins nobody's batch.
    const entries = mine.flags.noMerge ? waiting.filter(e => e.id === mine.id) : waiting.filter(e => !e.flags.noMerge).slice(0, MAX_BATCH);
    if (entries.length === 0) return;

    const batch = `batch-${new Date().toISOString().replace(/[-:T]/g, '').slice(0, 14)}-${mine.session}`;
    const logFile = queue.logFile(batch);
    const say = (line: string): void => {
        console.log(`[ready] ${line}`);
        appendFileSync(logFile, `[ready] ${new Date().toISOString()} ${line}\n`);
    };
    say(`${batch}: ${entries.length} session(s) waiting, tested in one run: ${entries.map(e => e.session).join(', ')}. Log: ${logFile}`);

    // The sweep's lanes follow the machine, and on PostgreSQL the server's connection limit
    // (scripts/lib/ready-lanes.ts).
    const lanes = sweepLanes(undefined, process.argv.find(a => a.startsWith('--workers='))?.slice('--workers='.length));
    const pgLimit = await postgresMaxConnections();
    const pgLanes = postgresLanes(lanes, pgLimit);
    const pgNote = postgresLaneNote(lanes, pgLanes, pgLimit);
    if (pgNote) say(pgNote);

    const red: RedRecord = { checks: [], unit: [], suites: [] };
    const cfg: TrainConfig = { commonDir, stateDir, sessionAimeat: process.cwd(), lanes, pgLanes, noMerge: mine.flags.noMerge, logFile, say, red };
    // Each session is answered the moment its verdict is known (BatchDeps.settle), so a refused one
    // does not wait for the others to be tested again.
    const answered = new Set<string>();
    const settle = (entry: QueueEntry, verdict: Verdict): void => {
        if (answered.has(entry.id)) return;
        answered.add(entry.id);
        // A refused session's next run does what was red and what never ran, and nothing that was green
        // (Jouni, 2026-12-25). A refusal before the batch had planned anything (a conflict, a fault of
        // the batch) says nothing new, so what an earlier run left stays. Landed, the record goes.
        if (verdict.status !== 'refused') writeLastRun(stateDir, entry.session, null);
        else if (red.unrun) writeLastRun(stateDir, entry.session, { head: entry.sha, red });
        queue.settle(entry, verdict);
    };
    const started = Date.now();
    try {
        await ensureTrain(cfg);
        await runBatch({ ...trainDeps(cfg), settle }, entries, batch);
    } catch (e) {
        // A fault of the run itself (the worktree, an install, git): the sessions not answered yet were not judged.
        // A failed git command's message is its command line and then git's own stderr: keep the
        // last lines of that, which say why, on the one line every waiting session reads.
        const lines = (e as Error).message.split('\n').map(l => l.trim()).filter(Boolean);
        const why = lines.length > 1 ? `${lines[0]}: ${lines.slice(1).slice(-3).join(' / ')}` : (lines[0] ?? String(e));
        const reason = `the batch stopped on a fault of its own, not on anybody's commits: ${why} Run pnpm ready again.`;
        say(reason);
        for (const entry of entries) settle(entry, { status: 'refused', reason, batch, log: logFile });
    }
    for (const entry of entries) settle(entry, { status: 'refused', reason: 'the batch gave no verdict for this entry; run pnpm ready again.', batch, log: logFile });
    say(`${batch}: ended after ${Math.max(1, Math.round((Date.now() - started) / 60_000))} min.`);
}

/** After its commits landed: put this worktree on main, where they now are under new ids. */
function followMain(head: string): void {
    if (git('rev-parse', 'HEAD') !== head || git('status', '--porcelain', '--untracked-files=no')) {
        console.log(`[ready] this worktree changed while it waited, so it is left as it is. The commits up to ${short(head)} are on main: git rebase origin/main brings the rest over them.`);
        return;
    }
    try {
        git('fetch', '-q', 'origin', 'main');
        // The session's own stamps meet main's under new ids: a stop on a computed file only is
        // resolved here as the batch resolved it (scripts/lib/ready-derived.ts), from aimeat/.
        const runScript = (script: string, args: string[]): number | null =>
            spawnSync(process.execPath, ['--import', 'tsx', script, ...args], { cwd: process.cwd(), stdio: 'ignore' }).status;
        for (const line of rebaseKeepingDerived({ git, ...scriptRunners(runScript) }, ['rebase', '-q', 'origin/main'])) console.log(`[ready] ${line}`);
        console.log(`[ready] this worktree is on main now (${short(git('rev-parse', 'HEAD'))}).`);
    } catch {
        try { git('rebase', '--abort'); } catch { /* no rebase was left open */ }
        console.log(`[ready] this worktree is still at ${short(head)}; its commits are on main under new ids: git rebase origin/main.`);
    }
}

/** A plain run: the session's commits go to main from its own worktree, now (scripts/lib/ready-direct.ts). */
function direct(session: string, stateDir: string): void {
    const node = (script: string, args: string[] = [], env: Record<string, string> = {}): number | null =>
        spawnSync(process.execPath, ['--import', 'tsx', script, ...args], { cwd: process.cwd(), stdio: 'inherit', env: { ...process.env, ...env } }).status;
    const say = (line: string): void => console.log(`[ready] ${line}`);
    const fresh = process.argv.includes('--fresh');
    const quiet = scriptRunners((script, args) => spawnSync(process.execPath, ['--import', 'tsx', script, ...args], { cwd: process.cwd(), stdio: 'ignore' }).status);
    const started = Date.now();
    const result = bringDirect({
        git, say,
        // A rebase that wants an editor gets one that says yes.
        rebase: () => rebaseKeepingDerived({ git: (...a) => git('-c', 'core.editor=true', ...a), ...quiet }, ['rebase', '-q', 'origin/main']),
        // The few checks after a rebase take no turn on the machine: they are seconds each.
        checks: (only, mainRed) => (only ? node('scripts/check-fast.ts', [`--only=${only.join(',')}`], { AIMEAT_CHECK_FAST_NO_LOCK: '1' })
            : node('scripts/check-fast.ts', [...(fresh ? ['--fresh'] : []), ...(mainRed?.length ? [`--main-red=${mainRed.join(',')}`] : [])])),
        units: () => node('scripts/test-changed.ts', fresh ? ['--fresh'] : []),
        typecheck: () => {
            say('the type check');
            return spawnSync(process.execPath, [path.join('node_modules', 'typescript', 'bin', 'tsc'), '--noEmit', '--incremental', '--tsBuildInfoFile', 'node_modules/.cache/tsc/backend.tsbuildinfo'], { cwd: process.cwd(), stdio: 'inherit' }).status;
        },
        push: sha => spawnSync('git', ['push', 'origin', `${sha}:refs/heads/main`], { cwd: process.cwd(), stdio: 'inherit' }).status,
        wasGreen: (kind, tree) => !fresh && existsSync(path.join(stateDir, kind, `${tree}.json`)),
        mainRed: process.argv.filter(a => a.startsWith('--main-red=')).flatMap(a => a.slice('--main-red='.length).split(',')).filter(Boolean),
    });
    if (!result.ok) refuse(result.reason);
    // What an earlier batch left red is done with: these commits are on main.
    writeLastRun(stateDir, session, null);
    say(`on main: ${short(result.main)}, in ${Math.max(1, Math.round((Date.now() - started) / 60_000))} min. CI runs there now: go on with the next work, and fix what CI finds red in your commits.`);
}

async function main(): Promise<void> {
    const flag = (name: string): boolean => process.argv.includes(name);
    const session = process.env.AIMEAT_SESSION?.trim();
    if (!session) refuse('AIMEAT_SESSION is not set.');
    if (git('status', '--porcelain', '--untracked-files=no')) refuse('the tree has uncommitted changes; commit them first, so the run tests what is committed.');

    git('fetch', '-q', 'origin', 'main');
    const ahead = Number(git('rev-list', '--count', 'origin/main..HEAD'));
    if (ahead === 0) refuse('nothing to bring: HEAD is origin/main.');
    const head = git('rev-parse', 'HEAD');

    const commonDir = path.resolve(git('rev-parse', '--git-common-dir'));
    const stateDir = path.join(commonDir, 'aimeat-ready');
    if (!flag('--full') && !flag('--no-merge')) { direct(session!, stateDir); return; }
    const queue = readyQueue(stateDir);
    // The commit stays reachable while it waits, whatever the session does with its HEAD meanwhile.
    const ref = `refs/aimeat-ready/${session}`;
    git('update-ref', ref, head);
    // A tree the session's own check:fast passed on (scripts/check-fast.ts records it): the batch runs
    // only the slow checks that run skipped, not the whole set again.
    const checked = existsSync(path.join(stateDir, 'checks', `${git('rev-parse', 'HEAD^{tree}')}.json`));
    // The same for its `pnpm test:changed` (scripts/test-changed.ts).
    const unitDone = !flag('--fresh') && existsSync(path.join(stateDir, 'units', `${git('rev-parse', 'HEAD^{tree}')}.json`));
    const again = flag('--full') || flag('--fresh') ? null : againAfterRed({ stateDir, session: session!, head, git });
    if (again) {
        const { checks, unit, suites, unrun } = again.red;
        console.log(`[ready] after a red: only what was red runs again (${[...checks, ...unit, ...suites].join(', ') || 'nothing was'})${unrun?.length ? `, and what has not run yet: ${unrun.join(', ')}` : ''}. What was green does not run again; --fresh runs everything.`);
    }
    const mine = queue.enqueue({
        session: session!, worktree: process.cwd(), sha: head,
        flags: { full: flag('--full'), fresh: flag('--fresh'), noChecks: flag('--no-checks'), noMerge: flag('--no-merge'), checked, unitDone, ...(again ? { again } : {}) },
    });
    process.on('exit', () => {
        queue.forget(mine);
        // Only while it still holds this run's commit: a newer run of the session may have moved it.
        try { git('update-ref', '-d', ref, head); } catch { /* removed already, moved by a newer run, or git is gone with the process */ }
    });
    console.log(`[ready] ${ahead} commit(s) at ${short(head)} in the queue. One run tests every waiting session's commits together, on this machine.`);

    const owner = { session: session!, worktree: process.cwd() };
    let verdict: Verdict | null;
    let told = '';
    for (;;) {
        verdict = queue.verdictFor(mine);
        if (verdict) break;
        // A newer pnpm ready of this session replaced the entry: no verdict comes for this one, and
        // driving batches for the others from here would go on after the shell that started it is gone.
        if (queue.lost(mine)) {
            console.error('[ready] a newer pnpm ready of this session took its place in the queue; this one stops. That run gives the verdict.');
            process.exit(1);
        }
        const { held, holder } = tryWholeRunLock(owner);
        if (held) {
            try {
                // Answered while the lock was changing hands: the batch before this one took it.
                if (!queue.verdictFor(mine)) await driveBatch(queue, mine, commonDir, stateDir);
            } finally {
                releaseMachineLock(held);
            }
            continue;
        }
        const line = holder
            ? `waiting: ${holder.session} has the machine for its run in ${holder.worktree} (since ${holder.at}). If that run is a batch this entry is in, the verdict comes when it ends; otherwise the next batch takes it.`
            : 'waiting: another run has the machine.';
        if (line !== told) { told = line; console.log(`[ready] ${line}`); }
        await sleep(2000);
    }

    for (const note of 'notes' in verdict ? verdict.notes : []) console.log(`[ready] ${note}`);
    if (verdict.status === 'refused') {
        console.error(`[ready] REFUSED (${verdict.batch}): ${verdict.reason}`);
        if (verdict.log) console.error(`[ready] Everything the run printed: ${verdict.log}`);
        console.error('[ready] Main is not touched by these commits. Fix what is red, run that test, commit, and run pnpm ready again: it runs only what was red and what has not run yet.');
        process.exit(1);
    }
    if (verdict.status === 'green') {
        console.log(`[ready] GREEN (${verdict.batch}). --no-merge: main is not touched.`);
        return;
    }
    console.log(`[ready] on main: ${short(verdict.main)} (${verdict.batch}${verdict.with.length ? `, together with ${verdict.with.join(', ')}` : ''}). CI runs there now.`);
    if (verdict.notes.some(n => n.startsWith('[main-red]'))) console.log('[ready] A line marked main-red above is broken on main without your commits: its repair is its own work.');
    if (verdict.notes.some(n => /\[(e2e|unit|batch)-flaky\]/.test(n))) console.log('[ready] A line marked flaky above was red once and green when run again: record it as an incident on Lifecycle Central.');
    followMain(head);
}

await main();
