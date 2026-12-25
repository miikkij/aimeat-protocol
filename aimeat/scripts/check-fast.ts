/**
 * @file scripts/check-fast.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The pre-commit hook's read-only checks, run several at a time.
 *
 *   WHY. Measured 2026-09-05, each hook command alone on a quiet machine: 33 of them cost 1.5 to
 *   15 s each and 130 s together, and the floor of 1.5 s is a tsx process starting, not the check.
 *   The hook ran them one after another. Every check here reads the tree and writes nothing (the
 *   `--check` modes compare a build against what is committed and leave it there), so they can
 *   overlap; four at a time brings the batch to about a third of the serial time.
 *
 *   WHAT STAYS OUTSIDE. Lint, the three type checks and the unit suite are long enough to be their
 *   own hook lines; check:silent-catch reads the staged files; check:invariants builds one compiler
 *   program for five gates and is a single line already. Anything that WRITES the tree (a build, a
 *   seed, a `--fix`) must never be added here: two writers on one file is a race, not a speed-up.
 *
 *   Output is buffered per check and printed whole when it finishes, so a red check reads as one
 *   block rather than interleaved lines. Every check runs; the exit code is 1 if any refused.
 *
 *   A SLOW CHECK THE CHANGE CAN REACH RUNS HERE TOO. check:field-reach and check:test-types carry the
 *   files they read (`reach` in scripts/lib/check-registry.mjs). A plain run takes each one when the
 *   change since origin/main holds such a file, in one lane beside the pool: field-reach was
 *   red in 46 of 90 red CI runs up to 2026-12-25, and no session had seen it before its push.
 * @structure CHECKS: the hook's set, each with the sentence the hook printed for it; run(): one pnpm
 *   script, buffered; main(): a pool of JOBS runners over CHECKS, a lane for the reached slow checks,
 *   a timing table, the verdict
 * @usage
 *   cd aimeat && pnpm check:fast              # the hook's set, four at a time
 *   cd aimeat && pnpm check:fast --jobs=8     # more, on a wider machine
 *   cd aimeat && pnpm check:fast --list       # the set, and nothing runs
 *   cd aimeat && pnpm check:fast --before-push  # every check but the CodeQL pass (pnpm ready runs it)
 *   cd aimeat && pnpm check:fast --slow-only    # the slow checks but CodeQL (pnpm ready, tree already green)
 *   cd aimeat && pnpm check:fast --only=check:deps,check:locales   # those checks alone (pnpm ready's second look)
 *   cd aimeat && pnpm check:fast --skip=check:field-reach   # all but those (CI's checks job; field-reach has its own job)
 *   cd aimeat && pnpm check:fast --all --write-durations    # rewrite scripts/lib/check-durations.json from this run
 *   cd aimeat && pnpm check:fast --fresh      # the whole set also after a red one; without it only the red ones run again
 *   cd aimeat && pnpm check:fast --main-red=check:locales   # main fails it without these commits (pnpm ready passes it on)
 * @version-history
 *   v1.8.1 — 2026-12-25 — `--only=` with a name that is no check is refused; it ran nothing and passed.
 *   v1.9.0 — 2026-12-25 — After a red, new work runs the whole set and only a fix runs the red alone
 *     (scripts/lib/red-left.ts). check:field-reach and check:test-types run when the change reaches them.
 *   v1.8.0 — 2026-12-25 — `--main-red=` leaves out what main itself fails, in a plain run.
 *   v1.7.0 — 2026-12-25 — A plain run after a red one runs only what was red (scripts/lib/red-left.ts).
 *   v1.6.0 — 2026-12-20 — The longest checks start first, by the seconds in scripts/lib/check-durations.json
 *     (CI's checks job: 7.3 min wall over 19.6 min of check time, where four at a time can reach about
 *     5); `--write-durations` rewrites that file. `--skip=` leaves checks out: CI runs check:field-reach
 *     in its own job, after the CodeQL measurement, beside the checks job.
 *   v1.5.0 — 2026-12-20 — `--before-push`, `--slow-only` and `--only=` (pnpm ready) also run
 *     check:invariants, the five compiler gates CI runs in its checks job; check:open-writes among them
 *     had turned CI red on main after a green ready run.
 *   v1.4.0 — 2026-11-29 — A plain run green on a clean tree is recorded, and `--slow-only` runs what it
 *     skipped: pnpm ready no longer runs the whole set again for a tree the session checked. `--only=`
 *     runs the named checks alone, for what was red.
 *   v1.3.0 — 2026-11-19 — `--before-push`: every check but the CodeQL pass (`githubOnly` in the
 *     registry), which pnpm ready runs before it pushes.
 *   v1.2.0 — 2026-11-15 — A workstation skips the checks marked `slow` in the registry (they run in CI,
 *     where CI is set, and on pnpm ready's branch); `--all` runs them here too.
 *   v1.1.0 — 2026-11-15 — One run at a time on a machine (scripts/lib/machine-lock.ts): a second
 *     session's run waits and says whom for. Three at once took 25-35 min each that afternoon.
 *     AIMEAT_CHECK_FAST_NO_LOCK=1 skips the lock (CI, where a runner holds one job).
 *  - 2026-09-08: implement the A1-A6 audit reliability and sampling corrections.
 *   v1.0.0 — 2026-09-05 — Initial. Written from the pipeline-cost analysis of the same day.
 */
import { spawn } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { cpus } from 'node:os';
import { delimiter, join, relative } from 'node:path';
import { AUDIT_CHECKS, FAST_CHECKS, reaches } from './lib/check-registry.mjs';
import { acquireMachineLock, releaseMachineLock } from './lib/machine-lock.js';
import { recordGreen, redLeft, workNow, writeRedLeft, type WorkNow } from './lib/red-left.js';

interface Check {
    /** The pnpm script, with its arguments as the hook passed them. */
    script: string;
    /** What the hook said while running it. */
    label: string;
    /** Minutes on a workstation: run in CI and on `pnpm ready`'s branch, skipped locally unless --all. */
    slow?: boolean;
    /** The CodeQL pass: run on GitHub only, also by --before-push. */
    githubOnly?: boolean;
    /** What the check reads: a plain run takes a slow check when the change holds one of these files. */
    reach?: readonly RegExp[];
    /** Arguments a plain run adds to the script. */
    plainArgs?: string;
}

// A workstation runs the quick set; CI (and `--all`) runs everything. The slow eight took 1527 of
// 2158 s of check time on a quiet laptop on 2026-11-15, check:field-reach's CodeQL pass 793 s alone.
// `--before-push` (pnpm ready, before it pushes): every check but the CodeQL pass. The other seven
// slow ones took 101 s one after another on 2026-11-19; a red one found here costs minutes, found on
// GitHub it cost a 40-minute run.
const ALL = !!process.env.CI || process.argv.includes('--all');
const BEFORE_PUSH = !ALL && process.argv.includes('--before-push');
// `--slow-only` (pnpm ready, when the session ran check:fast green on the same tree): only what the
// session's own run skipped, the slow checks but the CodeQL pass.
const SLOW_ONLY = !ALL && process.argv.includes('--slow-only');
// `--only=check:a,check:b` (pnpm ready, a second look at what was red): those checks and no other.
const NAMED = process.argv.find(a => a.startsWith('--only='))?.slice('--only='.length).split(',').filter(Boolean) ?? null;
// `--skip=check:a,check:b` (CI's checks job): every check of the mode but those. CI runs
// check:field-reach in a job of its own, after the CodeQL measurement it reads.
const SKIP = process.argv.find(a => a.startsWith('--skip='))?.slice('--skip='.length).split(',').filter(Boolean) ?? [];
const PLAIN = !NAMED && !ALL && !BEFORE_PUSH && !SLOW_ONLY && SKIP.length === 0;
// A plain run after a red one in this worktree runs only the checks that were red, when what came since
// is the fix (Jouni, 2026-12-25; scripts/lib/red-left.ts). New work runs the whole set and the red.
// `--fresh` runs the whole set.
const START = PLAIN ? workNow(process.cwd()) : null;
const LEFT = START && !process.argv.includes('--fresh') ? redLeft(process.cwd(), 'checks', START) : null;
const NEW_WORK = LEFT && LEFT.newFiles?.length !== 0 ? LEFT : null;
const RED_BEFORE = LEFT && !NEW_WORK ? LEFT.red : null;
const ONLY = NAMED ?? RED_BEFORE;
// `--main-red=check:a` (pnpm ready): main fails these without the session's commits. They do not run,
// and the run stays a plain one: it keeps what is red and records the tree as green.
const MAIN_RED = process.argv.filter(a => a.startsWith('--main-red=')).flatMap(a => a.slice('--main-red='.length).split(',')).filter(Boolean);
/** A slow check this plain run takes, because the change can alter its answer; every one when the change is not known. */
const reached = (c: Check): boolean => PLAIN && !!c.reach && (START?.files?.some(f => reaches(c.reach!, f)) ?? true);
const nameOf = (c: Check): string => c.script.split(' ')[0]!;
const skip = (c: Check): boolean => [...SKIP, ...MAIN_RED].includes(nameOf(c)) || (ONLY ? !ONLY.includes(nameOf(c))
    : !ALL && (SLOW_ONLY ? !c.slow || !!c.githubOnly : BEFORE_PUSH ? !!c.githubOnly : !!c.slow && !reached(c) && !NEW_WORK?.red.includes(nameOf(c))));
const WRITE_DURATIONS = process.argv.includes('--write-durations');

/**
 * The seconds each check took in CI (scripts/lib/check-durations.json), read for the order alone:
 * the longest start first, so the last check to finish is not a long one started late. Measured
 * 2026-12-20 in CI: 7.3 min wall for 19.6 min of check time in the registry's order. A check the
 * file does not list ranks at 30 s, so a new one starts early rather than last.
 */
const DURATIONS_FILE = join(process.cwd(), 'scripts', 'lib', 'check-durations.json');
interface DurationsFile { about: string; measured: string; source: string; seconds: Record<string, number> }
const DURATIONS = JSON.parse(readFileSync(DURATIONS_FILE, 'utf8')) as DurationsFile;
const UNMEASURED_SECONDS = 30;
const secondsOf = (c: Check): number => DURATIONS.seconds[c.script] ?? UNMEASURED_SECONDS;
// pnpm ready's modes take the five compiler invariants too (AUDIT_CHECKS, marked slow): CI runs them
// in its checks job, and before 2026-12-20 nothing local but `pnpm gate` did, so a new open write
// passed ready and turned CI red on main. A plain run and CI (ALL) keep FAST_CHECKS.
const POOL = (BEFORE_PUSH || SLOW_ONLY || ONLY) ? AUDIT_CHECKS : FAST_CHECKS;
const SKIPPED: Check[] = POOL.filter(c => skip(c as Check));
const CHECKS: Check[] = POOL.filter(c => !skip(c as Check));

interface Outcome { check: Check; code: number; out: string; ms: number }

/** The package's scripts, read once: the command behind each check comes from here, not from pnpm. */
const SCRIPTS = (JSON.parse(readFileSync(join(process.cwd(), 'package.json'), 'utf8')) as { scripts: Record<string, string> }).scripts;

/**
 * The shell command for a check: the package.json script plus the arguments the hook passed after
 * `--`. Not `pnpm -s <name>`: under the git hook on Windows that string reached cmd.exe as
 * `check:fast` alone ("is not recognized as an internal or external command") while working from
 * every interactive shell, and a check runner that works everywhere but in the hook is no runner.
 * node_modules/.bin goes on PATH the way pnpm would put it, so `tsx` and `depcruise` resolve.
 */
function commandFor(check: Check): string {
    const [name, ...rest] = check.script.split(' ');
    const script = SCRIPTS[name];
    if (!script) throw new Error(`No script "${name}" in package.json`);
    return [script, ...rest.filter(a => a !== '--'), ...(PLAIN && check.plainArgs ? [check.plainArgs] : [])].join(' ');
}

const PATH_KEY = Object.keys(process.env).find(k => k.toUpperCase() === 'PATH') ?? 'PATH';
const BIN = join(process.cwd(), 'node_modules', '.bin');

function run(check: Check): Promise<Outcome> {
    return new Promise((settle) => {
        const t0 = Date.now();
        // One command string through the shell (tsx is tsx.cmd on Windows, which only a shell can
        // start). Every script and flag here is a literal from package.json and CHECKS.
        const child = spawn(commandFor(check), {
            shell: true,
            stdio: ['ignore', 'pipe', 'pipe'],
            cwd: process.cwd(),
            env: { ...process.env, [PATH_KEY]: `${BIN}${delimiter}${process.env[PATH_KEY] ?? ''}` },
        });
        let out = '';
        child.stdout?.on('data', (d: Buffer) => { out += d.toString(); });
        child.stderr?.on('data', (d: Buffer) => { out += d.toString(); });
        child.on('close', (code) => settle({ check, code: code ?? 1, out, ms: Date.now() - t0 }));
    });
}

async function main(): Promise<void> {
    const args = process.argv.slice(2);
    if (args.includes('--list')) {
        for (const c of CHECKS) console.log(`  ${c.script.padEnd(32)} ${c.label}`);
        console.log(`\n  ${CHECKS.length} checks`);
        return;
    }
    const jobsArg = args.find(a => a.startsWith('--jobs='));
    const jobs = jobsArg ? Math.max(1, Number(jobsArg.slice('--jobs='.length)) || 1) : Math.max(2, Math.min(4, cpus().length - 1));

    // CI's field-reach job names one check: a name the registry no longer has would run nothing and pass.
    const unknown = (NAMED ?? []).filter(n => !AUDIT_CHECKS.some(c => c.script.split(' ')[0] === n));
    if (NAMED && (unknown.length || !NAMED.length)) {
        console.error(`[check:fast] --only names no check of the registry: ${unknown.join(', ') || '(nothing)'}`);
        process.exit(1);
    }

    // One run at a time on this machine: two runs compete for the same cores and both take many
    // times longer than running one after the other.
    const useLock = !process.env.CI && process.env.AIMEAT_CHECK_FAST_NO_LOCK !== '1';
    const lock = useLock
        ? await acquireMachineLock('check-fast', { session: process.env.AIMEAT_SESSION || '(no session)', worktree: process.cwd() }, {
            onWait: h => console.log(`[check:fast] waiting: ${h ? `${h.session} runs it in ${h.worktree} (since ${h.at})` : 'another run holds it'}; one run at a time on this machine`),
        })
        : null;
    process.on('exit', () => { if (lock) releaseMachineLock(lock); });

    const t0 = Date.now();
    // A stable sort: checks of equal seconds keep the registry's order.
    const queue = CHECKS.filter(c => !reached(c)).sort((a, b) => secondsOf(b) - secondsOf(a));
    // In a lane of their own beside the pool, so they take no place from the short ones, and one after the
    // other, because each needs several gigabytes.
    const lane = CHECKS.filter(reached).sort((a, b) => secondsOf(b) - secondsOf(a));
    const done: Outcome[] = [];
    console.log(`[check:fast] ${CHECKS.length} checks, ${jobs} at a time, the longest first (seconds measured ${DURATIONS.measured}, ${DURATIONS.source})\n`);
    if (SKIP.length) console.log(`[check:fast] left out with --skip: ${SKIP.join(', ')}\n`);
    if (MAIN_RED.length) console.log(`[check:fast] main fails these without the session's commits, so they do not run: ${MAIN_RED.join(', ')}\n`);
    const modeSkipped = SKIPPED.filter(c => ![...SKIP, ...MAIN_RED].includes(c.script.split(' ')[0]!));
    // Under --only the rest is simply not named, and listing a hundred of them says nothing.
    if (NEW_WORK) console.log(`[check:fast] after a red (${NEW_WORK.red.join(', ')}) the whole set runs, because the change has new work since: ${NEW_WORK.newFiles ? `${NEW_WORK.newFiles.slice(0, 8).join(', ')}${NEW_WORK.newFiles.length > 8 ? ` and ${NEW_WORK.newFiles.length - 8} more` : ''}` : 'its files are not on record'}\n`);
    if (lane.length) console.log(`[check:fast] the change reaches these slow checks, so they run beside the others: ${lane.map(nameOf).join(', ')}\n`);
    if (RED_BEFORE) console.log('[check:fast] after a red: what came since is its fix, so only what was red runs again. --fresh runs the whole set.\n');
    else if (ONLY && modeSkipped.length) console.log(`[check:fast] ${modeSkipped.length} checks not named with --only\n`);
    else if (modeSkipped.length) console.log(`[check:fast] ${modeSkipped.length} ${SLOW_ONLY ? 'checks ran green in the session on this tree' : BEFORE_PUSH ? 'check runs on GitHub only' : "slow checks run in CI and on pnpm ready's branch, not here (--all runs them)"}:${modeSkipped.map(c => c.script).join(', ')}\n`);

    const take = async (check: Check): Promise<void> => {
        const o = await run(check);
        done.push(o);
        const mark = o.code === 0 ? '✓' : '✗';
        // A check that could not measure passes here and says so (check:field-reach without CodeQL).
        const unmeasured = o.code === 0 ? o.out.split('\n').find(l => l.includes('NOT MEASURED'))?.trim() : undefined;
        console.log(`${unmeasured ? '–' : mark} ${o.check.script}  (${(o.ms / 1000).toFixed(1)}s) — ${unmeasured ?? o.check.label}`);
        // A green check's own output is noise across thirty of them; a red one's is the point.
        if (o.code !== 0) console.log(o.out.trimEnd().split('\n').map(l => `    ${l}`).join('\n'));
    };
    const worker = async (from: Check[]): Promise<void> => {
        for (let next = from.shift(); next; next = from.shift()) await take(next);
    };
    await Promise.all([worker(lane), ...Array.from({ length: jobs }, () => worker(queue))]);

    const failed = done.filter(o => o.code !== 0);
    const wall = (Date.now() - t0) / 1000;
    const cpu = done.reduce((s, o) => s + o.ms, 0) / 1000;
    console.log('');
    console.log(`  ${done.length} checks, ${wall.toFixed(1)}s wall, ${cpu.toFixed(1)}s of check time`);
    const slow = [...done].sort((a, b) => b.ms - a.ms).slice(0, 5);
    console.log(`  slowest: ${slow.map(o => `${o.check.script} ${(o.ms / 1000).toFixed(1)}s`).join(', ')}`);
    if (WRITE_DURATIONS) writeDurations(done);
    if (START) writeRedLeft(process.cwd(), 'checks', { red: failed.map(o => nameOf(o.check)), output: failed.map(o => o.out).join('\n'), start: START });
    if (failed.length > 0) {
        console.error(`\n✖ ${failed.length} check(s) refused: ${failed.map(o => o.check.script).join(', ')}`);
        if (PLAIN) console.error('  Fix them and run it again: only these run, unless the change has new work by then.');
        process.exit(1);
    }
    console.log('  ✓ all pass');
    if (START) recordGreenTree(START);
}

/**
 * `--write-durations`: this run's seconds into scripts/lib/check-durations.json, longest first. A check
 * this run did not take keeps its old seconds; one the registry no longer holds is dropped. Written
 * after every check has finished, so no check reads the file while it changes.
 */
function writeDurations(done: Outcome[]): void {
    const known = new Set<string>([...AUDIT_CHECKS, ...FAST_CHECKS].map(c => (c as Check).script));
    const seconds: Record<string, number> = {};
    for (const [script, s] of Object.entries(DURATIONS.seconds)) if (known.has(script)) seconds[script] = s;
    for (const o of done) seconds[o.check.script] = Math.round(o.ms / 1000);
    const sorted = Object.fromEntries(Object.entries(seconds).sort((a, b) => b[1] - a[1]));
    const next: DurationsFile = {
        about: DURATIONS.about,
        measured: new Date().toISOString().slice(0, 10),
        source: `pnpm check:fast on ${process.env.CI ? 'CI' : 'a workstation'}, ${cpus().length} cores`,
        seconds: sorted,
    };
    writeFileSync(DURATIONS_FILE, `${JSON.stringify(next, null, 4)}\n`, 'utf-8');
    console.log(`  durations written: ${relative(process.cwd(), DURATIONS_FILE)} (${Object.keys(sorted).length} checks)`);
}

/**
 * A plain run that passed on a clean tree is written down under git's common directory, so pnpm ready
 * runs only the slow checks for that tree instead of the whole set again (scripts/ready.ts).
 */
function recordGreenTree(start: WorkNow): void {
    try {
        if (!recordGreen(process.cwd(), 'checks', start) && start.tree) console.log('  (the tree changed during the run, so pnpm ready runs the checks for the new one)');
    } catch (e) {
        console.log(`  (the green run could not be recorded for pnpm ready: ${(e as Error).message.split('\n')[0]})`);
    }
}

await main();
