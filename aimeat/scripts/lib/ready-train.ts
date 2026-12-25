/**
 * @file scripts/lib/ready-train.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What a batch of pnpm ready runs for real: the worktree it tests in, the stages (the
 *   checks, the unit suite, the build, the sweeps) and the push. scripts/lib/ready-batch.ts decides
 *   what happens to each waiting session; this file starts the processes it asks for.
 *
 *   A WORKTREE OF THE BATCH'S OWN. A batch tests commits of several sessions, so it cannot test in
 *   any one session's worktree. It has `.worktrees/ready-train`, made once per machine by the recipe
 *   every worktree is made by (.claude/hooks/worktree-create.sh: its own install, its own E2E port and
 *   database). No session works there. Each batch puts it on the candidate commit, removes what the
 *   last batch left untracked, and installs again when the candidate's lockfile is not the one
 *   installed. A session's own worktree is never touched by a batch.
 *
 *   ITS E2E PORT IS ITS OWN. scripts/test-env-init.ts gives a worktree of this name TRAIN_PORT
 *   (scripts/lib/worktree-ports.ts), the first port past the range a session can claim.
 *
 *   OUTPUT GOES TO THE BATCH'S LOG, NOT TO THE SCREEN. The unit suite alone prints tens of thousands
 *   of lines, and the session that drives a batch is one of several whose commits are in it. Every
 *   step's output is appended to the batch's log (scripts/lib/ready-queue.ts logFile); the screen gets
 *   one line when a step starts and one when it ends, and a red step's last lines go into the reason
 *   the refused session reads.
 *
 *   THE OUTPUT REACHES THE LOG THROUGH A PIPE, NEVER AS THE CHILD'S OWN FILE. Git Bash cannot write
 *   to a file opened for append that it is handed as its output: it exits 1 at its first line, with
 *   nothing written (measured 2026-11-23). The worktree recipe is a bash script, and so is the
 *   pre-push hook a `git push` runs, so a batch given the log as a file descriptor could make no
 *   worktree and push nothing. A pipe is what every shell is started with.
 *
 *   A RED STAGE'S PROBE is the narrowest command that shows the same red: the checks again; the red
 *   unit files alone; the red suites alone, from a build of the commit checked out. A file or a suite
 *   that does not exist on that commit (a later session of the batch added it) is green there, since
 *   a commit cannot be red for a test it does not have. When the red shows from the first commit on, the
 *   same files or suites run on main itself, at most MAIN_LOOK of them (scripts/lib/ready-main-red.ts).
 * @structure TrainConfig · ensureTrain() · trainDeps()
 * @usage
 *   const cfg = { commonDir, stateDir, sessionAimeat, lanes, pgLanes, noMerge, logFile, say };
 *   await ensureTrain(cfg);
 *   const verdicts = await runBatch(trainDeps(cfg), entries, batchId);
 * @version-history
 *   v2.1.0 — 2026-12-25 — The fewest suites that prove the change (fewestSuites), not the list filled up to
 *     fifty, and none the session saw green on the same code (scripts/lib/suite-green.ts). capSuites is gone.
 *   v2.0.0 — 2026-12-25 — After a red only what was red runs again, and what never ran: in a refused session's
 *     next run and in the batch's next round (scripts/lib/ready-left.ts, which holds the choice).
 *   v1.16.0 — 2026-12-25 — The unit stages and the sweeps answer whether main fails the same tests
 *     (onMain, scripts/lib/ready-main-red.ts). A run again with no file changed runs only what was red.
 *     The push names no CI state: a red CI stops no push.
 *   v1.15.0 — 2026-12-24 — A chosen set of unit files runs four at a time and takes no machine lock: a run
 *     of five minutes waited an hour for another session's whole unit run.
 *   v1.14.0 — 2026-12-24 — A unit stage runs the change's own unit files, those the last run was red for
 *     and at most UNIT_CAP others, the closest ones (scripts/lib/unit-use.ts); CI runs the rest.
 *   v1.13.0 — 2026-12-23 — The two unit stages are one function. A unit file that a record proves green on
 *     the same code is not run again (scripts/lib/unit-green.ts), a first run and a run after a red alike;
 *     the PostgreSQL files run four at a time, each on its own database, and only a red one is
 *     recorded and probed.
 *   v1.12.1 — 2026-12-23 — The second look at the PostgreSQL unit files runs only the red ones.
 *   v1.12.0 — 2026-12-23 — Fifty suites at most, not ten, ranked by how much they use the changed code and
 *     not by the alphabet (capSuites); they run on PostgreSQL, and on SQLite too only for a change under
 *     src/storage/ (suitesByBackend).
 *   v1.11.1 — 2026-12-23 — The PostgreSQL unit stage and its rerun start on an empty database
 *     (scripts/lib/ready-pg-unit.ts emptyPgUnitDatabase).
 *   v1.11.0 — 2026-12-22 — trackUnrun: the stages after a red one are recorded as not run, so the next
 *     run tests them. Nine commits reached main with no unit test and no suite run on them.
 *   v1.10.0 — 2026-12-20 — A change to code or tests runs the unit files with a PostgreSQL half that it
 *     reaches on PostgreSQL too (scripts/lib/ready-pg-unit.ts), before the push instead of in CI after it.
 *   v1.9.0 — 2026-12-20 — The candidate and the rebase before the push go through a stop on a computed
 *     file (scripts/lib/ready-derived.ts): main moving during a green run with another session's review
 *     stamps no longer refuses it, and a refusal there names the files that stopped it.
 *   v1.8.0 — 2026-12-20 — The push runs with AIMEAT_READY_GREEN=1: a red CI that only other sessions'
 *     commits made does not stop a batch whose stages were green (scripts/ci-state.mjs).
 *   v1.7.1 — 2026-11-29 — capSuites: a suite whose own file changed always runs, and the rest rank by the
 *     words of the changed files' names and folders; a run dropped the changed e2e-app-join for two
 *     suites picked by name.
 *   v1.7.0 — 2026-11-29 — The four suites that take minutes each (NIGHTLY_ONLY_SUITES) run only at night,
 *     unless their own file changed or they were red last time.
 *   v1.6.0 — 2026-11-29 — At most MAX_SUITES reached suites a run (capSuites), what was red always;
 *     the compile runs only when its inputs changed since the last build (BUILD_INPUTS), and a page,
 *     style or locale change copies the assets alone.
 *   v1.5.0 — 2026-11-29 — PostgreSQL runs only for a change under src/storage/ (and for what was red
 *     there); again after a red, only the new commits' reach and what was red; a red check's second
 *     look runs that check alone; the stages record what they find red (RedRecord).
 *   v1.4.0 — 2026-11-29 — The minimum a change reaches: a few suites, not the full sweep, for a change
 *     on every request's path (ready-reach.ts); no full SQLite sweep for a wide text change; only the
 *     slow checks when every session's check:fast was green on its tree, and nothing at all for words
 *     no suite quotes on such a tree. A change only to words, pages, styles or locales runs no checks
 *     on such a tree and its suites on SQLite alone. --full still runs the full sweep.
 *   v1.3.0 — 2026-11-25 — More than 40 suites reach the runner as a file (--tests-file): 758 names
 *     made a command line Windows refused.
 *   v1.2.0 — 2026-11-25 — The batch's worktree takes the PostgreSQL account of the session that runs
 *     the batch, when its own differs.
 *   v1.1.0 — 2026-11-24 — A code change runs the E2E suites it can reach (ready-reach.ts) and the unit
 *     files it reaches (vitest --changed); --full and the nightly run everything (Jouni, 2026-11-24).
 *   v1.0.1 — 2026-11-23 — A sweep's probe answers green only when every red suite ran again: it ran
 *     the first 20 and answered for all of them.
 *   v1.0.0 — 2026-11-23 — Initial (wish-pnpm-ready-valmis-ty-mainiin-nopeasti-yht-turvallisesti).
 */
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { appendFileSync, closeSync, createWriteStream, existsSync, mkdirSync, openSync, readFileSync, readSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { flakyLine, readRunResults } from './e2e-run-results.js';
import { changeKey, greenSuites, withoutGreen } from './suite-green.js';
import type { BatchDeps, Stage, StageResult } from './ready-batch.js';
import { rebaseKeepingDerived, scriptRunners } from './ready-derived.js';
import { trackUnrun, whatIsLeft, type Part, type RedRecord } from './ready-left.js';
import { comparedWithMain, MAIN_LOOK, suiteReds, unitReds, type RedTests } from './ready-main-red.js';
import { passedStore, type PassedStore } from './ready-passed.js';
import type { QueueEntry } from './ready-queue.js';
import { rankSuites, registeredSuites } from './ready-reach.js';
import { readyScope, type ReadyScope } from './ready-scope.js';
import { postgresUnitFiles } from './postgres-unit-files.js';
import { PG_UNIT_WORKERS, pgUnitEnv, unitFilesReached, writeUnitFiles } from './ready-pg-unit.js';
import { closestUnitFiles, importGraph, testsReaching } from './unit-use.js';
import { pruneGreen, selectUnproven } from './unit-green.js';
import { failedFiles, runUnitWithRerun, type RunCommand } from './unit-rerun.js';
import { envPortOf, pgAccountOf, TRAIN_PORT, TRAIN_WORKTREE } from './worktree-ports.js';

/** A test node gets this long to start in a sweep (the runner's own limit is 60 s, for a quiet machine). */
const NODE_START_MS = '180000';
/** A probe runs this many red suites first: enough to see a red early, whatever its size. The rest run only when these were green. */
const FIRST_PROBE_SUITES = 20;

/** What `pnpm build` compiles or vendors: when none of it changed, dist/ needs only its assets copied. */
const BUILD_INPUTS = ['aimeat/src', 'aimeat/bin', 'aimeat/public/lib', 'aimeat/tsconfig.json', 'aimeat/package.json', 'aimeat/pnpm-lock.yaml', 'aimeat/scripts/clean-dist.mjs', 'aimeat/scripts/vendor-libs.mjs', 'aimeat/scripts/copy-dist-assets.mjs', 'aimeat/scripts/write-build-stamp.mjs'];

/**
 * The most suites pnpm ready runs beside the change's own: the rest wait for CI's guard tier, the
 * nightly or `--full`. fewestSuites() needs far fewer for most changes; it was fifty from 2026-12-23, and
 * every change that reached more was filled up to the fifty (Jouni, 2026-12-25).
 */
export const MAX_SUITES = 20;

/**
 * Suites that take minutes each (measured in the 2026-11-28 sweep: e2e-connect-cli 15 to 29 min, the
 * others 5 to 7): the nightly runs them, pnpm ready only when the suite's own file changed or it was
 * red in the session's last run (Jouni, 2026-11-29).
 */
export const NIGHTLY_ONLY_SUITES = new Set(['e2e-connect-cli', 'e2e-setup-code', 'e2e-federation-peer-consent', 'e2e-two-process-leases']);

const NAME_NOISE = new Set(['index', 'test', 'tests', 'aimeat', 'routes', 'route', 'service', 'services', 'storage', 'methods', 'providers', 'public', 'views', 'profile', 'shared', 'utils', 'helpers', 'postgres', 'kysely', 'sqlite']);
const nameTokens = (s: string): string[] => s.toLowerCase().split(/[^a-z0-9]+/).filter(t => t.length >= 4 && !NAME_NOISE.has(t));

/**
 * The fewest of the reached suites that prove the change: one for each thing it needs proven (`needs`,
 * CodeReach.needs), and no second one for the same thing (Jouni, 2026-12-25). Each step takes the suite
 * that proves the most things still open; between equals the one that uses the change more (`weight`), then
 * the one whose name shares more words with the changed files' names, then a draw by `seed` (the
 * candidate's tree), so the alphabet decides nothing. A suite whose own file changed always runs. `cap` is
 * the most, own ones beside. `left` is how many reached suites wait for CI and the nightly.
 */
export function fewestSuites(reached: string[], changed: string[], o: { needs: string[][]; weight?: Record<string, number>; seed?: string; cap?: number }): { run: string[]; left: number } {
    const { weight = {}, seed = '', cap = MAX_SUITES } = o;
    const here = new Set(reached);
    const run = new Set(reached.filter(s => changed.includes(`aimeat/test/${s}.ts`)));
    const most = run.size + cap;
    // The words of the changed files' names and of their folders, so a change in src/services/join/
    // ranks e2e-app-join above a suite that only shares the alphabet's first letter.
    const words = new Set(changed.flatMap(f => f.split('/').flatMap(p => nameTokens(p.replace(/\.[^.]+$/, '')))));
    const shared = (s: string): number => nameTokens(s).filter(t => words.has(t)).length;
    let open = o.needs.map(n => n.filter(s => here.has(s))).filter(n => n.length && !n.some(s => run.has(s)));
    while (open.length && run.size < most) {
        const proves = new Map<string, number>();
        for (const n of open) for (const s of new Set(n)) proves.set(s, (proves.get(s) ?? 0) + 1);
        // A stable sort: equal ones keep the order by name words and draw.
        const best = rankSuites([...proves.keys()], shared, seed)
            .sort((a, b) => proves.get(b)! - proves.get(a)! || (weight[b] ?? 0) - (weight[a] ?? 0))[0]!;
        run.add(best);
        open = open.filter(n => !n.includes(best));
    }
    return { run: [...run].sort(), left: reached.length - run.size };
}

/**
 * Which backend runs the picked suites. PostgreSQL, the production backend, runs all of them. SQLite
 * runs them too only for a change under src/storage/, where each backend has code of its own, and
 * alone on a machine without a PostgreSQL test environment (Jouni, 2026-12-23). What was red in the
 * session's last run runs again on the backend it was red on.
 */
export function suitesByBackend(picked: string[], o: { storage: boolean; postgres: boolean; red: string[] }): { postgres: string[]; sqlite: string[] } {
    const wasRed = (backend: string): string[] => o.red.filter(s => s.startsWith(`${backend}:`)).map(s => s.slice(backend.length + 1));
    const list = (names: string[]): string[] => [...new Set(names)].sort();
    return {
        postgres: list([...(o.postgres ? picked : []), ...wasRed('postgres')]),
        sqlite: list([...(o.storage || !o.postgres ? picked : []), ...wasRed('sqlite')]),
    };
}

/** The browser's own files and the locales: a change only here touches no database and no server code. */
const FRONT_ONLY = /^aimeat\/(?:public|locales)\//;
/** The colour codes a test runner prints, which a reason read as plain text does not want. */
const COLOUR_CODES = new RegExp(`${String.fromCharCode(27)}\\[[0-9;]*m`, 'g');

export interface TrainConfig {
    /** Git's common directory, absolute. */
    commonDir: string;
    /** `<common>/aimeat-ready`: the queue, the green-step records and the installed-lockfile mark. */
    stateDir: string;
    /** The driving session's package folder (aimeat/): the worktree recipe is run from it. */
    sessionAimeat: string;
    /** The sweep's lanes on SQLite and on PostgreSQL (scripts/lib/ready-lanes.ts). */
    lanes: number;
    pgLanes: number;
    /** Test and do not push (`pnpm ready --no-merge`). */
    noMerge: boolean;
    /** The batch's log file. */
    logFile: string;
    /** One line to the driving session's screen and to the log. */
    say: (line: string) => void;
    /** What this batch found red, filled by the stages: a refused session's next run starts from it. */
    red?: RedRecord;
}

interface RunOptions { cwd: string; env?: Record<string, string> }

/**
 * The suite names for the runner: `--test=` each, or past 40 one `--tests-file=` the runner reads as
 * if each line were a `--test=`. 758 `--test=` arguments made a command line Windows refused ("The
 * command line is too long", 2026-11-24), as pnpm gate's did on 2026-10-12. `stem` is a path relative
 * to the package folder with no space in it, since the command goes through a shell on Windows.
 */
export function suiteArgs(aimeat: string, stem: string, names: string[]): string[] {
    if (names.length <= 40) return names.map(s => `--test=${s}`);
    const list = `${stem}.suites.txt`;
    mkdirSync(path.dirname(path.join(aimeat, list)), { recursive: true });
    writeFileSync(path.join(aimeat, list), names.join('\n') + '\n', 'utf-8');
    return [`--tests-file=${list}`];
}

const trainRoot = (cfg: TrainConfig): string => path.join(path.dirname(cfg.commonDir), '.worktrees', TRAIN_WORKTREE);
const trainAimeat = (cfg: TrainConfig): string => path.join(trainRoot(cfg), 'aimeat');

/**
 * How a command is started. Only pnpm needs the shell on Windows (it is a .cmd); node and git run as
 * themselves, because a path with a space in it (C:\Program Files\nodejs\node.exe) is split by the
 * shell. Through the shell the command is one string, an argument with a space in it in double
 * quotes: Node warns about an argument list given to a shell, which it joins without quoting.
 */
function startOf(cmd: string, args: string[]): { file: string; args: string[]; shell: boolean } {
    if (!(process.platform === 'win32' && cmd === 'pnpm')) return { file: cmd, args, shell: false };
    return { file: [cmd, ...args.map(a => (/\s/.test(a) ? `"${a}"` : a))].join(' '), args: [], shell: true };
}
const header = (cfg: TrainConfig, title: string, cmd: string, args: string[]): void =>
    appendFileSync(cfg.logFile, `\n===== ${new Date().toISOString()} ${title}\n$ ${cmd} ${args.join(' ')}\n`);

/**
 * Run one command with its output piped into the batch's log as it comes (header: why a pipe).
 * Returns its exit status, null when it could not be started or did not exit by itself.
 */
async function runLogged(cfg: TrainConfig, title: string, cmd: string, args: string[], opts: RunOptions): Promise<number | null> {
    header(cfg, title, cmd, args);
    const out = createWriteStream(cfg.logFile, { flags: 'a' });
    const start = startOf(cmd, args);
    const child = spawn(start.file, start.args, { cwd: opts.cwd, stdio: ['ignore', 'pipe', 'pipe'], shell: start.shell, env: { ...process.env, ...opts.env } });
    child.stdout.pipe(out, { end: false });
    child.stderr.pipe(out, { end: false });
    const status = await new Promise<number | null>((settle) => {
        child.on('error', (e) => { out.write(`could not start ${cmd}: ${e.message}\n`); settle(null); });
        child.on('close', code => settle(code));
    });
    await new Promise<void>(done => out.end(() => done()));
    return status;
}

/**
 * The same for a caller that cannot wait on a promise (scripts/lib/unit-rerun.ts takes a function
 * that returns the status): the output is held until the command ends, then appended.
 */
function runLoggedSync(cfg: TrainConfig, title: string, cmd: string, args: string[], opts: RunOptions): number | null {
    header(cfg, title, cmd, args);
    const start = startOf(cmd, args);
    const r = spawnSync(start.file, start.args, { cwd: opts.cwd, stdio: ['ignore', 'pipe', 'pipe'], shell: start.shell, env: { ...process.env, ...opts.env }, maxBuffer: 1024 * 1024 * 1024 });
    appendFileSync(cfg.logFile, r.stdout ?? '');
    appendFileSync(cfg.logFile, r.stderr ?? '');
    if (r.error) appendFileSync(cfg.logFile, `could not run ${cmd}: ${r.error.message}\n`);
    return r.status;
}

/** The last lines the log got since `from` (a byte offset): what a refused session reads first. */
function logTail(cfg: TrainConfig, from: number, lines = 25, chars = 2500): string {
    try {
        const size = statSync(cfg.logFile).size;
        const start = Math.max(from, size - 64 * 1024);
        const buf = Buffer.alloc(size - start);
        const fd = openSync(cfg.logFile, 'r');
        try { readSync(fd, buf, 0, buf.length, start); } finally { closeSync(fd); }
        const text = buf.toString('utf-8').replace(COLOUR_CODES, '');
        return text.split(/\r?\n/).filter(l => l.trim()).slice(-lines).join('\n').slice(-chars);
    } catch {
        return ''; // the tail is a help; the log's path is in the verdict either way
    }
}

const logSize = (cfg: TrainConfig): number => { try { return statSync(cfg.logFile).size; } catch { return 0; } };

/** A step line on the screen and in the log when it starts and when it ends, with how long it took. */
async function timed<T>(cfg: TrainConfig, title: string, run: () => T | Promise<T>, green: (r: T) => boolean): Promise<T> {
    const t0 = Date.now();
    cfg.say(title);
    const r = await run();
    cfg.say(`${title}: ${green(r) ? 'green' : 'RED'} in ${Math.max(1, Math.round((Date.now() - t0) / 60_000))} min`);
    return r;
}

/**
 * Make the batch's worktree when this machine has none (or one whose install never finished): the
 * recipe every worktree is made by.
 */
export async function ensureTrain(cfg: TrainConfig): Promise<void> {
    const installed = (): boolean => existsSync(path.join(trainAimeat(cfg), 'node_modules', '.bin'));
    if (installed()) return;
    cfg.say(`making the batch's worktree .worktrees/${TRAIN_WORKTREE} (once on a machine; it installs its own dependencies)`);
    const status = await runLogged(cfg, `the worktree recipe for ${TRAIN_WORKTREE}`, process.execPath, ['scripts/agent-session.mjs', 'worktree', TRAIN_WORKTREE], { cwd: cfg.sessionAimeat });
    if (status !== 0 || !installed()) {
        throw new Error(`the batch's worktree .worktrees/${TRAIN_WORKTREE} could not be made (exit ${status}); the log has the recipe's lines: ${cfg.logFile}`);
    }
}

/** The real git, checkout, stages and push of a batch, in the batch's worktree. */
export function trainDeps(cfg: TrainConfig): BatchDeps {
    const root = trainRoot(cfg);
    const aimeat = trainAimeat(cfg);
    const git = (...args: string[]): string => execFileSync('git', ['-C', root, ...args], {
        encoding: 'utf8', maxBuffer: 256 * 1024 * 1024, stdio: ['ignore', 'pipe', 'pipe'],
        // A rebase that wants an editor gets one that says yes.
        env: { ...process.env, GIT_EDITOR: 'true' },
    }).trim();
    const tree = (): string => git('rev-parse', 'HEAD^{tree}');
    // A rebase through a stop on a computed file, its scripts run in the batch's worktree and logged
    // into the batch's log (scripts/lib/ready-derived.ts).
    const runScript = (script: string, args: string[]): number | null =>
        runLoggedSync(cfg, `${script} ${args.join(' ')}`, process.execPath, ['--import', 'tsx', script, ...args], { cwd: aimeat });
    const rebase = (args: string[]): string[] => rebaseKeepingDerived({ git, ...scriptRunners(runScript) }, args);
    const installedMark = path.join(cfg.stateDir, 'train-installed');
    const lockHash = (): string => createHash('sha256').update(readFileSync(path.join(aimeat, 'pnpm-lock.yaml'))).digest('hex');

    /**
     * dist/ holds the build of this tree. The compile (tsc, about three minutes) runs only when what it
     * compiles changed since the last build in this worktree (BUILD_INPUTS, recorded in dist/); a
     * change of pages, styles or locales alone copies the assets again, in seconds (Jouni, 2026-11-29).
     */
    let builtTree: string | null = null;
    const buildMark = path.join(aimeat, 'dist', '.ready-build-inputs');
    const buildInputs = (): string => BUILD_INPUTS.map(p => { try { return git('rev-parse', `HEAD:${p}`); } catch { return '-'; } }).join(' ');
    const ensureBuilt = async (): Promise<boolean> => {
        const now = tree();
        if (builtTree === now) return true;
        const inputs = buildInputs();
        let had = '';
        try { had = readFileSync(buildMark, 'utf-8').trim(); } catch { /* no build recorded: compile */ }
        let status: number | null;
        if (had === inputs && existsSync(path.join(aimeat, 'dist', 'src', 'index.js'))) {
            status = await timed(cfg, 'the assets for the last build (the code did not change: no compile)', async () => {
                const copy = await runLogged(cfg, 'copy-dist-assets', process.execPath, ['scripts/copy-dist-assets.mjs'], { cwd: aimeat });
                return copy === 0 ? await runLogged(cfg, 'write-build-stamp', process.execPath, ['scripts/write-build-stamp.mjs'], { cwd: aimeat }) : copy;
            }, s => s === 0);
        } else {
            status = await timed(cfg, 'the build the sweep starts its nodes from (pnpm build)', () => runLogged(cfg, 'pnpm build', 'pnpm', ['build'], { cwd: aimeat }), s => s === 0);
            if (status === 0) writeFileSync(buildMark, `${inputs}\n`, 'utf-8');
        }
        builtTree = status === 0 ? now : null;
        return status === 0;
    };

    // Every session's check:fast was green on its tree: only the slow checks that run skips.
    // `only`: the checks that were red in this session's last run, alone.
    const checksStage = (slowOnly: boolean, only: string[] = []): Stage => {
        const mode = only.length ? `--only=${only.join(',')}` : slowOnly ? '--slow-only' : '--before-push';
        const name = `the checks (check:fast ${mode})`;
        const run = (m = mode): Promise<number | null> => runLogged(cfg, 'the checks', process.execPath, ['--import', 'tsx', 'scripts/check-fast.ts', m], { cwd: aimeat });
        return {
            name,
            part: 'checks',
            ...(only.length ? { owes: { checks: only } } : {}),
            run: async (): Promise<StageResult> => {
                const from = logSize(cfg);
                if (await timed(cfg, name, () => run(), s => s === 0) === 0) return { ok: true };
                const red = [...logTail(cfg, from, 400, 64 * 1024).matchAll(/^✗ (\S+)/gm)].map(m => m[1]!);
                cfg.red?.checks.push(...red);
                return {
                    ok: false,
                    detail: `${red.length ? red.join(', ') : 'see the log'}\n${logTail(cfg, from)}`,
                    // The second look runs only what was red, not the green checks again.
                    probe: async () => await run(red.length ? `--only=${red.join(',')}` : mode) !== 0,
                };
            },
        };
    };

    /** The unit files the candidate reaches through their imports, listed once for both unit stages. */
    let reached: { tree: string; files: string[] } | null = null;
    const unitReach = (): string[] => {
        const now = tree();
        if (reached?.tree !== now) reached = { tree: now, files: unitFilesReached(aimeat, 'origin/main') };
        return reached.files;
    };

    // Of the unit files the change reaches: its own, what the last run was red for (`red`) and the closest
    // others, UNIT_CAP at most (scripts/lib/unit-use.ts; Jouni, 2026-12-24), without those a record proves green on the same code already
    // (scripts/lib/unit-green.ts; Jouni, 2026-12-23), unless --full asked for all of them (`all`). --fresh
    // (`passed` null) skips none. CI and the nightly run every unit file.
    // `pg`: the ones with a PostgreSQL half, run against the batch's server, each file on a database of its
    // own. CI's job for them runs only after the push.
    // `only`: after a red, the files that were red and the fix's own test files, and no other.
    // `changed` are the files of the sessions the stage has never run for: in a batch beside a continued
    // session, the files that reach only the continued one are left out (`partly`).
    interface UnitOptions { all?: boolean; pg?: boolean; changed?: string[]; red?: string[]; only?: string[]; partly?: boolean }
    const unitStage = (passed: PassedStore | null, o: UnitOptions = {}): Stage => {
        const name = `${o.pg ? 'the unit files with a PostgreSQL half, on PostgreSQL' : 'the unit suite'}${o.only ? ' (only what was red)' : ''}`;
        const key = o.pg ? 'pg-unit' : 'unit';
        const owes = o.only ? { owes: { unit: o.only.map(f => (o.pg ? `postgres:${f}` : f)) } } : {};
        return { name, part: key, ...owes, run: async (): Promise<StageResult> => {
            const before = passed?.at(key);
            if (before) { cfg.say(`${name}: green on this same tree at ${before}, not run again`); return { ok: true }; }
            const env: Record<string, string> = o.pg ? { ...pgUnitEnv(pgAccountOf(aimeat)!.url), AIMEAT_VITEST_NO_LOCK: '1' } : {};
            if (!o.all) {
                let chosen: { run: string[]; proven: string[] };
                let left: number;
                let all: number;
                try {
                    const pgFiles = o.pg ? new Set(postgresUnitFiles(aimeat)) : null;
                    const graph = o.only ? null : importGraph(aimeat);
                    const mine = graph && o.partly ? testsReaching(graph, o.changed ?? []) : null;
                    const always = o.red ?? [];
                    const reach = (o.only ? o.only.filter(f => existsSync(path.join(aimeat, f))) : unitReach())
                        .filter(f => (!pgFiles || pgFiles.has(f)) && (!mine || mine.has(f) || always.includes(f)));
                    const near = graph ? closestUnitFiles({ files: reach, changed: o.changed ?? [], graph, always }) : { run: reach, left: [] };
                    // A file that was red runs also when the change of today no longer reaches it.
                    const files = [...new Set([...near.run, ...always.filter(f => existsSync(path.join(aimeat, f)))])].sort();
                    left = near.left.length;
                    all = reach.length;
                    chosen = passed ? selectUnproven({ aimeat, files, kind: o.pg ? 'pg' : 'unit' }) : { run: files, proven: [] };
                } catch (e) {
                    return { ok: false, detail: `could not list the unit files the change reaches: ${e instanceof Error ? e.message : String(e)}`, probe: async () => true };
                }
                const { run, proven } = chosen;
                cfg.say(o.only ? `${name}: ${run.length} file(s) to run, ${proven.length} green on the same code already` : `${name}: the change reaches ${all} file(s)${left ? `, and CI runs the ${left} farthest from it after the push` : ''}; ${proven.length} green on the same code already, ${run.length} to run`);
                if (run.length === 0) { passed?.add(key); return { ok: true }; }
                env.AIMEAT_UNIT_FILES = writeUnitFiles(run);
                // A chosen set is short and runs few files at a time, so it takes no turn after a whole unit run.
                env.AIMEAT_VITEST_NO_LOCK = '1';
            }
            const from = logSize(cfg);
            let report: string | null = null;
            let again: string[] = [];
            // What the rule's own runs name: the report of the first, the files of the second.
            const run: RunCommand = (cmd, args, cwd) => {
                report = args.find(a => a.startsWith('--outputFile.json='))?.slice('--outputFile.json='.length) ?? report;
                const alone = args.indexOf('--no-file-parallelism');
                if (alone >= 0) again = args.slice(alone + 1);
                return runLoggedSync(cfg, name, cmd, args, { cwd, env });
            };
            const cmd = ['pnpm', 'exec', 'vitest', 'run', ...(o.pg || !o.all ? [`--maxWorkers=${PG_UNIT_WORKERS}`] : [])];
            const r = await timed(cfg, name, () => runUnitWithRerun({ cwd: aimeat, cmd, tag: 'ready', run }), x => x.ok);
            if (r.ok) {
                passed?.add(key);
                return { ok: true, notes: r.passedAlone.map(f => `[unit-flaky] ${f}: red in the parallel run, green alone`) };
            }
            const files = again.length ? again : (report ? failedFiles(report) ?? [] : []);
            const names = files.map(f => f.replace(/\\/g, '/').replace(/^.*?\/aimeat\//, ''));
            cfg.red?.unit.push(...names.map(f => (o.pg ? `postgres:${f}` : f)));
            // A probe runs on another commit, so it names its files itself and not through the list.
            const probeEnv = Object.fromEntries(Object.entries(env).filter(([k]) => k !== 'AIMEAT_UNIT_FILES'));
            return {
                ok: false,
                detail: `${files.length ? `${files.length} unit file(s): ${names.slice(0, 8).join(', ')}${names.length > 8 ? ', …' : ''}` : 'no failed file could be read from the report'}\n${logTail(cfg, from)}`,
                probe: async () => {
                    if (files.length === 0) {
                        const every: Record<string, string> = o.pg ? { AIMEAT_UNIT_FILES: writeUnitFiles(postgresUnitFiles(aimeat)) } : {};
                        return await runLogged(cfg, `${name} again`, 'pnpm', cmd.slice(1), { cwd: aimeat, env: { ...probeEnv, ...every } }) !== 0;
                    }
                    const here = files.filter(f => existsSync(f));
                    if (here.length === 0) return false;
                    return await runLogged(cfg, `${name}: the red files again, alone`, 'pnpm', ['-s', 'exec', 'vitest', 'run', '--no-file-parallelism', ...here], { cwd: aimeat, env: probeEnv }) !== 0;
                },
                onMain: files.length === 0 || files.length > MAIN_LOOK || !report ? undefined : async () => {
                    const redNow = async (): Promise<RedTests> => {
                        const there = files.filter(f => existsSync(f));
                        if (there.length === 0) return new Map();
                        const out = `test-results/ready-batch/unit-again-${Date.now()}.json`;
                        await runLogged(cfg, `${name}: the red files, compared with main`, 'pnpm', ['-s', 'exec', 'vitest', 'run', '--no-file-parallelism', '--reporter=default', '--reporter=json', `--outputFile.json=${out}`, ...there], { cwd: aimeat, env: probeEnv });
                        return unitReds(path.join(aimeat, out));
                    };
                    return comparedWithMain(new Map([...unitReds(report!)].filter(([f]) => names.includes(f))), redNow);
                },
            };
        } };
    };

    // `onlyRed`: the suites are what was red and the fix's own, not a part run for the first time.
    const sweepStage = (passed: PassedStore | null, name: string, script: string, lanes: number, suites: string[], key: string, onlyRed = false): Stage => ({
        name,
        part: script.includes('postgres') ? 'postgres' : 'sqlite',
        ...(onlyRed ? { owes: { suites: suites.map(s => `${script.includes('postgres') ? 'postgres' : 'sqlite'}:${s}`) } } : {}),
        run: async (): Promise<StageResult> => {
            const before = passed?.at(key);
            if (before) { cfg.say(`${name}: green on this same tree at ${before}, not run again`); return { ok: true }; }
            const env = { AIMEAT_E2E_NODE_ENTRY: 'dist', AIMEAT_E2E_SERVER_READY_MS: process.env.AIMEAT_E2E_SERVER_READY_MS ?? NODE_START_MS };
            const from = logSize(cfg);
            if (!await ensureBuilt()) {
                return { ok: false, detail: `pnpm build failed\n${logTail(cfg, from)}`, probe: async () => !await ensureBuilt() };
            }
            // A path from the package folder, with no space in it: the command goes through a shell on Windows.
            const resultsArg = `test-results/ready-batch/${key.replace(/[^A-Za-z0-9]+/g, '-').slice(0, 60)}-${Date.now()}.json`;
            const args = [script, '--retry-red', '--stop-on-lost-lane', `--workers=${lanes}`, ...suiteArgs(aimeat, resultsArg, suites), `--results-out=${resultsArg}`];
            const status = await timed(cfg, name, () => runLogged(cfg, name, 'pnpm', args, { cwd: aimeat, env }), s => s === 0);
            let red: string[] = [];
            let redTests: RedTests = new Map();
            const notes: string[] = [];
            try {
                const read = readRunResults(path.join(aimeat, resultsArg));
                redTests = suiteReds(read.suites);
                red = read.suites.filter(s => s.red).map(s => s.name);
                for (const s of read.suites) if (s.flaky) notes.push(flakyLine(read.dbType, s.name, s.flaky));
            } catch { /* a run that ended before its summary wrote no results: the probe runs it whole */ }
            if (status === 0) { passed?.add(key); return { ok: true, notes }; }
            const backend = script.includes('postgres') ? 'postgres' : 'sqlite';
            cfg.red?.suites.push(...(red.length ? red : suites).map(s => `${backend}:${s}`));
            return {
                ok: false,
                detail: `${red.length ? `${red.length} suite(s): ${red.slice(0, 10).join(', ')}${red.length > 10 ? ', …' : ''}` : 'the run ended without a result for its suites'}\n${logTail(cfg, from)}`,
                probe: async () => {
                    if (!await ensureBuilt()) return true;
                    if (red.length === 0) return await runLogged(cfg, `${name} again`, 'pnpm', args.filter(a => !a.startsWith('--results-out=')), { cwd: aimeat, env }) !== 0;
                    const here = red.filter(s => existsSync(path.join(aimeat, 'test', `${s}.ts`)));
                    if (here.length === 0) return false;
                    const again = async (some: string[]): Promise<boolean> =>
                        await runLogged(cfg, `${name}: ${some.length} red suite(s) again`, 'pnpm', [script, '--retry-red', `--workers=${Math.min(lanes, some.length)}`, ...suiteArgs(aimeat, `${resultsArg}.again`, some)], { cwd: aimeat, env }) !== 0;
                    // Red is known from the first of them. Green is known only when every one ran: the
                    // batch reads a green probe as a red that did not repeat, and goes on to the push.
                    if (await again(here.slice(0, FIRST_PROBE_SUITES))) return true;
                    return here.length > FIRST_PROBE_SUITES && await again(here.slice(FIRST_PROBE_SUITES));
                },
                onMain: red.length === 0 || red.length > MAIN_LOOK ? undefined : async () => {
                    const redNow = async (): Promise<RedTests> => {
                        const there = red.filter(s => existsSync(path.join(aimeat, 'test', `${s}.ts`)));
                        if (there.length === 0) return new Map();
                        if (!await ensureBuilt()) throw new Error('pnpm build failed');
                        const out = `${resultsArg}.again-${Date.now()}.json`;
                        await runLogged(cfg, `${name}: the red suites, compared with main`, 'pnpm', [script, '--retry-red', `--workers=${Math.min(lanes, there.length)}`, ...suiteArgs(aimeat, out, there), `--results-out=${out}`], { cwd: aimeat, env });
                        return suiteReds(readRunResults(path.join(aimeat, out)).suites);
                    };
                    return comparedWithMain(redTests, redNow);
                },
            };
        },
    });

    return {
        git,
        rebase,
        log: cfg.say,
        logFile: cfg.logFile,
        fetchMain: () => { git('fetch', '-q', 'origin', 'main'); return git('rev-parse', 'origin/main'); },
        checkout: async (commit) => {
            git('checkout', '-q', '-f', '--detach', commit);
            git('clean', '-fdq');
            const want = lockHash();
            let have = '';
            try { have = readFileSync(installedMark, 'utf-8').trim(); } catch { /* never installed by a batch: install now */ }
            if (have !== want) {
                const status = await timed(cfg, 'the install for this lockfile (pnpm install --frozen-lockfile)', () => runLogged(cfg, 'pnpm install', 'pnpm', ['install', '--frozen-lockfile'], { cwd: aimeat }), s => s === 0);
                if (status !== 0) throw new Error(`pnpm install --frozen-lockfile failed in the batch's worktree (exit ${status}); log: ${cfg.logFile}`);
                writeFileSync(installedMark, `${want}\n`, 'utf-8');
                builtTree = null;
            }
            // The worktree's env files were written when it was made, by the test:env:init of main as
            // it was then. One made before that script knew this worktree's port has a hashed one,
            // which a session can hold too: the candidate's script writes the right one.
            // The PostgreSQL account comes from the session that runs the batch, whose own tests
            // reach the server; the recipe wrote the example's CI account, which a developer's
            // server rarely has, and the PostgreSQL stage went red after the whole SQLite one.
            const own = pgAccountOf(cfg.sessionAimeat);
            const accountDiffers = own !== null && own.account !== pgAccountOf(aimeat)?.account;
            if (envPortOf(aimeat) !== TRAIN_PORT || accountDiffers) {
                if (accountDiffers) cfg.say("the batch's worktree takes the PostgreSQL account of this session's test env");
                await runLogged(cfg, 'pnpm test:env:init --force', 'pnpm', ['test:env:init', '--force'], { cwd: aimeat, env: own ? { AIMEAT_TEST_DATABASE_URL: own.url } : {} });
                if (envPortOf(aimeat) !== TRAIN_PORT) throw new Error(`the batch's worktree has E2E port ${envPortOf(aimeat)}, not ${TRAIN_PORT}, and pnpm test:env:init --force did not change it; log: ${cfg.logFile}`);
            }
        },
        plan: async (entries: QueueEntry[], round: number) => {
            const full = entries.some(e => e.flags.full);
            const passed = entries.some(e => e.flags.fresh) ? null : passedStore(cfg.stateDir, tree());
            const stages: Stage[] = [];
            pruneGreen(aimeat);
            // WHAT IS LEFT (scripts/lib/ready-left.ts; Jouni, 2026-12-25). A session that was refused before
            // owes what was red and what never ran; from the second round on, so does everyone in the batch.
            const carry = round > 1 && cfg.red ? structuredClone(cfg.red) : undefined;
            if (cfg.red) Object.assign(cfg.red, { checks: [], unit: [], suites: [], unrun: undefined });
            const sessions = entries.map(e => ({ files: git('diff', '--name-only', `origin/main...${e.sha}`).split('\n').filter(Boolean), flags: e.flags }));
            const left = whatIsLeft(sessions, carry);
            const { red } = left;
            const never = (p: Part): boolean => !carry || (carry.unrun ?? []).includes(p);
            const whole = (p: Part): boolean => (full ? never(p) : left.whole.has(p));
            const postgres = existsSync(path.join(aimeat, '.env.test.postgres-kysely'));
            const noChecks = entries.every(e => e.flags.noChecks);

            if (full) {
                cfg.say(`--full: the checks, every unit file and the full sweep on both backends, ${cfg.lanes} lanes on SQLite and ${cfg.pgLanes} on PostgreSQL`);
                if (whole('checks')) stages.push(checksStage(false));
                if (whole('unit')) stages.push(unitStage(passed, { all: true }));
                if (whole('sqlite')) stages.push(sweepStage(passed, 'the full E2E sweep on SQLite', 'test:e2e:sqlite', cfg.lanes, [], 'sqlite:full'));
                if (whole('postgres')) stages.push(sweepStage(passed, 'the full E2E sweep on PostgreSQL', 'test:e2e:postgres-kysely', cfg.pgLanes, [], 'postgres:full'));
                if (!carry) return trackUnrun(stages, cfg.red);
            }
            // What the files of the sessions that owe a part whole reach (scripts/lib/ready-scope.ts).
            const scopes = new Map<string, ReadyScope>();
            const scopeOf = (p: Part): ReadyScope => {
                const files = left.files[p];
                const key = files.join('\n');
                if (!scopes.has(key)) scopes.set(key, readyScope(root, 'origin/main', files));
                return scopes.get(key)!;
            };

            // The checks: those that were red, and for a session whose checks never ran, all of them. A tree
            // its check:fast passed runs only the slow ones that run skips, and none for words, pages, styles
            // and locales.
            if (!noChecks) {
                const owing = entries.filter(e => !e.flags.again || (e.flags.again.red.unrun ?? []).includes('checks'));
                const checked = owing.every(e => e.flags.checked);
                const run = !full && whole('checks') && !(checked && scopeOf('checks').code.every(f => FRONT_ONLY.test(f)));
                if (red.checks.length && !(run && !checked)) stages.push(checksStage(false, red.checks));
                if (run) stages.push(checksStage(checked));
            }

            // The unit files. After a red: the red ones and the fix's own test files.
            const inPackage = (files: string[]): string[] => files.filter(f => f.startsWith('aimeat/')).map(f => f.slice('aimeat/'.length));
            const ownTests = inPackage(left.fix).filter(f => /^test\/unit\/.*\.test\.ts$/.test(f));
            for (const pg of postgres ? [false, true] : [false]) {
                const part: Part = pg ? 'pg-unit' : 'unit';
                const wasRed = red.unit.filter(f => f.startsWith('postgres:') === pg).map(f => f.replace(/^postgres:/, ''));
                const again = [...new Set([...wasRed, ...(never(part) ? ownTests : [])])].sort();
                let run = !full && whole(part);
                if (run) {
                    const scope = scopeOf(part);
                    // Words only, quoted by no suite, checked: nothing it changed can be tested here. And
                    // only a change to code or tests runs the PostgreSQL halves.
                    if (scope.code.length === 0 && (pg || (scope.suites.length === 0 && entries.every(e => e.flags.checked)))) run = false;
                }
                const partly = sessions.some(s => s.files.some(f => !left.files[part].includes(f)));
                if (run) stages.push(unitStage(passed, { pg, changed: inPackage(left.files[part]), red: again, partly }));
                else if (again.length) stages.push(unitStage(passed, { pg, only: again }));
            }

            // The suites. For a session whose suites never ran: the fewest that prove its change, without
            // those it saw green itself on the same code (scripts/lib/suite-green.ts); the nightly and --full
            // run the rest, and CI runs the guard tier on both backends on main after the push. After a red:
            // the red ones and the fix's own.
            const notes: string[] = [];
            const proven = passed ? greenSuites(cfg.stateDir, changeKey(git)) : new Set<string>();
            const ownSuites = registeredSuites(aimeat).map(s => path.basename(s, '.ts')).filter(s => left.fix.includes(`aimeat/test/${s}.ts`));
            const suitesOf = (backend: 'postgres' | 'sqlite'): string[] => {
                const first = never(backend) && backend === (postgres ? 'postgres' : 'sqlite') ? ownSuites : [];
                const again = [...red.suites.filter(s => s.startsWith(`${backend}:`)).map(s => s.slice(backend.length + 1)), ...first]
                    .filter(s => existsSync(path.join(aimeat, 'test', `${s}.ts`)));
                if (full || !whole(backend)) return [...new Set(again)].sort();
                const scope = scopeOf(backend);
                const files = left.files[backend];
                // A suite whose own file changed is the change's own test, words included.
                const slow = scope.suites.filter(s => NIGHTLY_ONLY_SUITES.has(s) && !files.includes(`aimeat/test/${s}.ts`));
                const capped = fewestSuites(scope.suites.filter(s => !slow.includes(s)), files, { needs: scope.needs, weight: scope.weight, seed: tree() });
                if (capped.left) notes.push(`${capped.left} more reached suite(s) wait for the nightly or --full`);
                if (slow.length) notes.push(`the slow ${slow.join(', ')} wait for the nightly`);
                const storage = scope.code.some(f => f.startsWith('aimeat/src/storage/'));
                const mine = suitesByBackend(capped.run, { storage, postgres, red: [] })[backend];
                const open = withoutGreen(mine, proven, backend, storage);
                if (open.length < mine.length) notes.push(`${mine.length - open.length} suite(s) were green on this same code already and do not run again`);
                return [...new Set([...open, ...again])].sort();
            };
            const pgSuites = suitesOf('postgres');
            const sqliteSuites = suitesOf('sqlite');
            const title = (p: Part): string => (whole(p) ? 'the suites the change reaches' : 'only the suites that were red,');
            if (pgSuites.length) stages.push(sweepStage(passed, `${title('postgres')} on PostgreSQL`, 'test:e2e:postgres-kysely', cfg.pgLanes, pgSuites, `postgres:${pgSuites.join(',')}`, !whole('postgres')));
            if (sqliteSuites.length) stages.push(sweepStage(passed, `${title('sqlite')} on SQLite`, 'test:e2e:sqlite', cfg.lanes, sqliteSuites, `sqlite:${sqliteSuites.join(',')}`, !whole('sqlite')));
            const count = entries.filter(e => e.flags.again).length;
            cfg.say([
                carry || count ? `after a red (${carry ? 'in this batch' : `${count} of ${entries.length} session(s)`}): ${red.checks.length} check(s), ${red.unit.length} unit file(s) and ${red.suites.length} suite(s) were red and run again; what was green does not` : `the candidate: ${sessions.reduce((n, s) => n + s.files.length, 0)} changed file(s)`,
                stages.length ? `runs ${stages.map(s => s.name).join('; ')}` : 'nothing to run',
                pgSuites.length ? `PostgreSQL: ${pgSuites.join(', ')}` : (sqliteSuites.length && !postgres ? 'no PostgreSQL test environment here (.env.test.postgres-kysely), so the suites run on SQLite' : ''),
                sqliteSuites.length ? `SQLite: ${sqliteSuites.join(', ')}` : (pgSuites.length ? 'SQLite only for a storage change' : ''),
                ...new Set(notes),
                'CI runs on main after the push; the nightly runs the full sweep.',
            ].filter(Boolean).join('. '));
            return trackUnrun(stages, cfg.red);
        },
        push: async (tip, base) => {
            if (cfg.noMerge) return { ok: true, main: null };
            git('checkout', '-q', '-f', '--detach', tip);
            git('fetch', '-q', 'origin', 'main');
            if (git('rev-parse', 'origin/main') !== base) {
                cfg.say('main moved during the run; rebasing the tested commits onto it.');
                try {
                    // A stop on a computed file only (another session's review stamps) is resolved:
                    // the tested code is unchanged, so the push goes on without a new run.
                    for (const line of rebase(['rebase', '-q', 'origin/main'])) cfg.say(line);
                } catch {
                    let files = '';
                    try { files = git('diff', '--name-only', '--diff-filter=U').split('\n').filter(Boolean).slice(0, 8).join(', '); } catch { /* the names are a help */ }
                    try { git('rebase', '--abort'); } catch { /* no rebase was left open */ }
                    return { ok: false, reason: `main moved during the run, and the tested commits no longer apply on it${files ? `: conflict in ${files}` : ''}. Run pnpm ready again: the next batch starts from main as it is now.` };
                }
            }
            const from = logSize(cfg);
            const status = await timed(cfg, 'the push to main', () => runLogged(cfg, 'the push to main', 'git', ['-C', root, 'push', 'origin', 'HEAD:main'], { cwd: root }), s => s === 0);
            if (status !== 0) return { ok: false, reason: `every stage was green, and the push to main was refused (the pre-push hook or the remote):\n${logTail(cfg, from)}` };
            return { ok: true, main: git('rev-parse', 'HEAD') };
        },
    };
}
