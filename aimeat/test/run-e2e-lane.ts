/**
 * @file test/run-e2e-lane.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description One lane of the E2E runner: restart the node, run one suite, read its result, for
 *   every suite of the lane in turn. Moved out of run-e2e-ci.ts (which keeps the suite lists, the
 *   argument parsing and the summary) with the changes below.
 *
 *   WHAT CHANGED (QA audit 2026-10-16):
 *     - A TIME LIMIT PER SUITE (P1-06). A suite settled only when its process closed, and about 180
 *       suites end by letting the event loop empty, so one open socket held the lane until somebody
 *       stopped the run by hand. Each suite now gets SUITE_TIME_LIMIT_MS (15 minutes, a longer limit
 *       for the few that need it, AIMEAT_E2E_SUITE_TIMEOUT_MS overrides), after which its whole
 *       process tree is ended and the suite is TIMED OUT in the table; the lane goes on.
 *     - A RESTART ERROR NO LONGER ENDS THE RUN (P1-09). A failed stop, database clean or start
 *       rejected the lane and the run exited with one "Lane failed" line and no summary. The cycle is
 *       tried once more; when it fails again, this suite and the lane's remaining ones are NOT RUN with
 *       the reason, and the run still prints its table for everything that ran.
 *     - THE NODE'S OUTPUT IS KEPT FOR A RED SUITE (P1-07). helpers/runner-node-log.ts writes it per
 *       suite; a red suite's line is followed by the node's last lines and the file's path. A node
 *       that exits while the suite runs makes the suite red with NODE DIED.
 *     - SKIPS ARE COUNTED (P1-04, F7b-01). The suite's `K skipped` is read and shown in its own
 *       column; a suite with no test case is red (scripts/lib/e2e-results.ts decides the verdicts).
 * @structure SuiteResult · suiteTimeLimitMs() · suitePreloads() · NO_RUNNER_NODE_BASE · runLane() · midnightJobsWaitMs() · runTest() · endTree()
 * @usage Imported by test/run-e2e-ci.ts. Not a suite; it runs nothing on its own.
 * @version-history
 *   v1.9.0 -- 2026-12-26 -- On a developer's machine a slow suite is not a red one (Jouni, 2026-12-26): the
 *     waits inside it go on past their limits (helpers/patient-waits-load.mjs) and the suite itself has no
 *     time limit; a line every 15 minutes names a suite that still runs. GitHub keeps both limits.
 *   v1.8.0 -- 2026-12-24 -- Every suite starts with helpers/confirm-own-erasure.ts: the password a person
 *     types to delete their own account, for the suites that erase what they made as their last step.
 *   v1.7.0 -- 2026-12-22 -- Every suite starts with helpers/fetch-after-block.ts: a suite whose process
 *     stood still for seconds sent its next request on a connection the node had closed ("fetch failed").
 *   v1.6.0 -- 2026-12-06 -- No suite starts in the minute before or after 00:00 UTC
 *     (midnightJobsWaitMs), when the node's daily allowance changes every balance; e2e-concurrency
 *     read the allowance as a double-spend.
 *   v1.5.0 -- 2026-11-28 -- Before a suite runs, a port of its own that another program listens on is
 *     named (portsListenedOn), instead of reading 180 s later as a node that never answered.
 *   v1.4.0 -- 2026-11-23 -- LaneOptions.stop (`--stop-on-lost-lane`): a lane that cannot restart its
 *     node stops every lane before its next suite, instead of leaving the others to finish a run that
 *     is red already.
 *   v1.3.0 -- 2026-11-19 -- SuiteResult.flaky, set by --retry-red (test/run-e2e-retry.ts).
 *   v1.2.0 -- 2026-11-15 -- A suite on RUNNER_NODE_FREE gets its database emptied and no node started,
 *     and its E2E_BASE points at a port nothing listens on (NO_RUNNER_NODE_BASE). With two targets a
 *     lane boots the next suite's node on the second one while the current suite runs (`--preboot`);
 *     cycleMs is then the time the lane waited for that node. E2E report of 2026-11-15, 4.2.1 and 4.2.3.
 *   v1.1.0 -- 2026-10-16 -- A red suite's result carries its first failed tests (failures), which the
 *     runner writes as GitHub annotations in CI (scripts/lib/e2e-github-report.ts).
 *   v1.0.0 -- 2026-10-16 -- Extracted from run-e2e-ci.ts, with a per-suite time limit, a retried
 *     restart, the node's output for a red suite and a skip count (QA audit W12: P1-04, P1-06, P1-07,
 *     P1-09, F7b-01).
 */
import { execFileSync, spawn, type ChildProcess } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { basename } from 'node:path';
import { anonymousModeFor, cleanDatabase, perSuiteCoverageEnv, pinnedEnv, startServer, stopServer, type RunnerTarget } from './run-e2e-server.js';
import { acquirePortLocks, portsListenedOn, releasePortLocks, suiteOwnPorts } from '../scripts/lib/e2e-ports.js';
import { classify, parseResults } from '../scripts/lib/e2e-results.js';
import { failedTestLines } from '../scripts/lib/e2e-github-report.js';
import { discardNodeLogOnClose, nodeLogPath, nodeLogTail } from './helpers/runner-node-log.js';
import { PAST_ITS_LIMIT } from './helpers/patient-waits.js';

export interface SuiteResult {
    name: string; passed: number; failed: number; skipped: number; total: number; time: string; exitCode: number;
    lane: number;
    /** Stop + clean + start before this suite, ms; 0 for a lane's first suite. */
    cycleMs: number;
    /** The node's anonymous mode for this suite: 'on', 'off', or 'external' (not the runner's). */
    anonymous: string;
    timedOut?: boolean;
    /** Set when the suite never started because the lane could not restart its node. */
    notRun?: string;
    /** Set when the lane's node exited while the suite ran. */
    nodeDied?: string;
    /** A red suite's first lines that report a failed test (empty for a green one). */
    failures?: string[];
    /** Set by `--retry-red` (test/run-e2e-retry.ts) when the suite was red in the run and green alone. */
    flaky?: { passed: number; total: number; note: string; failures: string[] };
}

/** A suite's source, or nothing when it cannot be read: such a suite has no port to lock. */
function readSource(suite: string): string {
    try { return readFileSync(suite, 'utf-8'); } catch { return ''; }
}

const DEFAULT_SUITE_TIME_LIMIT_MS = 15 * 60_000;
/**
 * Suites measured past a few minutes get more. e2e-connect-cli took 1428 s in the coverage sweep of
 * 2026-10-13 (the longest by far); every other suite finished under 180 s there.
 */
const SUITE_TIME_LIMIT_MS: Record<string, number> = {
    'e2e-connect-cli': 45 * 60_000,
};

/** Infinity on a developer's machine, where only AIMEAT_E2E_SUITE_TIMEOUT_MS sets one. Never give it to setTimeout. */
export function suiteTimeLimitMs(name: string, env: NodeJS.ProcessEnv = process.env): number {
    const asked = Number(env.AIMEAT_E2E_SUITE_TIMEOUT_MS);
    if (Number.isFinite(asked) && asked > 0) return Math.max(asked, SUITE_TIME_LIMIT_MS[name] ?? 0);
    if (env.GITHUB_ACTIONS !== 'true') return Infinity;
    return SUITE_TIME_LIMIT_MS[name] ?? DEFAULT_SUITE_TIME_LIMIT_MS;
}

/**
 * What Node loads before a suite. patient-waits-load comes before tsx, see its header; GitHub's machines
 * run one thing at a time and keep the limits written in the suites.
 */
export function suitePreloads(env: NodeJS.ProcessEnv = process.env): string[] {
    const patient = env.GITHUB_ACTIONS === 'true' ? [] : ['./test/helpers/patient-waits-load.mjs'];
    return [...patient, 'tsx', './test/helpers/fetch-after-block.ts', './test/helpers/confirm-own-erasure.ts'].flatMap((x) => ['--import', x]);
}

export interface LaneOptions {
    /** Who this run is for, recorded on the machine-wide port lock. */
    session: string;
    /** Whether a suite is in the guard tier, where a skipped test is red. */
    isGuard: (name: string) => boolean;
    /** Whether a suite talks to the runner's node; false for RUNNER_NODE_FREE (scripts/lib/e2e-suite-times.ts). */
    needsNode?: (name: string) => boolean;
    /**
     * One object for every lane of a run, given with `--stop-on-lost-lane` (test:e2e:reach). A
     * lane that cannot restart its node writes the reason here, and every lane reads it before its
     * next suite and reports the rest NOT RUN. The run is red from the moment a lane is lost, so
     * going on only holds the machine: on 2026-11-23 a sweep with three of four lanes lost ran 75
     * more minutes on the fourth. Without the object a lost lane leaves the other lanes running,
     * which is what the nightly wants: every result it can get.
     */
    stop?: { reason?: string };
}

/**
 * Where a suite that needs no runner node is pointed: a port nothing listens on (TCP 9, discard,
 * which no test machine serves). A suite on RUNNER_NODE_FREE that reaches for the runner's node gets
 * ECONNREFUSED and goes red, instead of passing against the previous suite's node.
 */
export const NO_RUNNER_NODE_BASE = 'http://127.0.0.1:9';

/** One node position of a lane: its target (port and database) and the node running there now. */
interface Slot { target: RunnerTarget; server: ChildProcess | null }

/**
 * Run one lane. `targets` holds one target, or two when the next suite's node is booted while the
 * current suite runs (`--preboot`): the lane then alternates between the two ports and databases,
 * and every suite still gets a node started for it alone on a database emptied for it alone.
 */
export async function runLane(lane: number, targets: RunnerTarget | RunnerTarget[], suites: string[], stream: boolean, opts: LaneOptions): Promise<SuiteResult[]> {
    const tag = stream ? '' : `[lane ${lane}] `;
    const results: SuiteResult[] = [];
    const slots: Slot[] = (Array.isArray(targets) ? targets : [targets]).map(target => ({ target, server: null }));
    const external = slots[0].target.external;
    const needsNode = opts.needsNode ?? (() => true);

    /**
     * Make `slot` ready for suite `name`: stop the node there (if any), empty its database, and start
     * a node for the suite unless the suite needs none. Tried twice.
     */
    async function prepare(slot: Slot, name: string): Promise<void> {
        let lastError: unknown;
        for (let attempt = 1; attempt <= 2; attempt++) {
            try {
                if (slot.server) {
                    await stopServer(slot.server, slot.target);
                    slot.server = null;
                }
                // The database is emptied BEFORE the first suite too, by the same call the loop makes
                // between suites: a solo run of any suite used to start on the previous run's data.
                // A suite that needs no runner node gets it emptied as well, because a node it starts
                // itself may be handed the lane's database through the pinned environment.
                await cleanDatabase(slot.target);
                if (needsNode(name)) slot.server = await startServer(slot.target, name);
                return;
            } catch (e) {
                lastError = e;
                console.error(`${tag}Restarting the node for ${name} failed (attempt ${attempt} of 2): ${(e as Error).message}`);
            }
        }
        throw lastError;
    }

    // With two slots, suite i runs on slot i % 2 while slot (i + 1) % 2 is prepared for suite i + 1.
    let ahead: Promise<void> | null = null;

    try {
        for (let i = 0; i < suites.length; i++) {
            const suite = suites[i];
            const name = basename(suite, '.ts');
            const slot = slots[i % slots.length];
            const target = slot.target;
            // The node starts per suite, because the suite decides its anonymous-mode setting
            // (ANONYMOUS_OFF_SUITES in run-e2e-server.ts). An external node has its own setting.
            const anonymous = external ? 'external' : !needsNode(name) ? 'no node' : anonymousModeFor(name) === 'false' ? 'off' : 'on';

            // Another lane lost its node and the run stops on that (LaneOptions.stop).
            if (opts.stop?.reason) {
                const reason = `the run stopped: ${opts.stop.reason}`;
                for (const rest of suites.slice(i)) {
                    const restName = basename(rest, '.ts');
                    console.error(`${tag}! ${restName}  NOT RUN (${reason})`);
                    results.push({ name: restName, passed: 0, failed: 0, skipped: 0, total: 0, time: '0.00s', exitCode: 1, lane, cycleMs: 0, anonymous, notRun: reason });
                }
                break;
            }

            let cycleMs = 0;
            if (!external) {
                const c0 = Date.now();
                try {
                    if (ahead) {
                        // Prepared while the previous suite ran. A failure there is retried here,
                        // in the foreground, before the suite is given up.
                        try { await ahead; } catch { await prepare(slot, name); }
                    } else {
                        await prepare(slot, name);
                    }
                } catch (e) {
                    // The run goes on: this suite and the rest of the lane are reported NOT RUN with
                    // the reason, and the other lanes' results reach the summary (QA audit P1-09).
                    const reason = `the lane's node could not be restarted: ${(e as Error).message.split('\n')[0]}`;
                    if (opts.stop && !opts.stop.reason) opts.stop.reason = `lane ${lane} could not restart its node for ${name}`;
                    for (const rest of suites.slice(i)) {
                        const restName = basename(rest, '.ts');
                        console.error(`${tag}! ${restName}  NOT RUN (${reason})`);
                        results.push({ name: restName, passed: 0, failed: 0, skipped: 0, total: 0, time: '0.00s', exitCode: 1, lane, cycleMs: 0, anonymous, notRun: reason });
                    }
                    break;
                }
                ahead = null;
                if (i > 0) cycleMs = Date.now() - c0;
                else if (slot.server) console.log(`${tag}Server ready on :${target.port}.\n`);
                // The next suite's node boots on the other slot while this suite runs. Its errors
                // are caught where it is awaited; this keeps an early rejection from going unhandled.
                if (slots.length > 1 && i + 1 < suites.length) {
                    ahead = prepare(slots[(i + 1) % slots.length], basename(suites[i + 1], '.ts'));
                    ahead.catch(() => { /* awaited and retried before the next suite */ });
                }
            }

            if (stream) {
                console.log(`\n${'─'.repeat(40)}`);
                console.log(`  ${name}  (anonymous mode ${anonymous})`);
                console.log(`${'─'.repeat(40)}`);
            }

            await waitOutMidnightJobs(`${tag}${name}`);

            // The ports this suite binds for itself are taken under the machine-wide lock first
            // (scripts/lib/e2e-ports.ts): another session that runs the same suite right now holds the
            // same numbers, and waiting the seconds it needs is the alternative to EADDRINUSE or to
            // a suite that talks to the other session's stub. The wait is not in the suite's time.
            const ownPorts = suiteOwnPorts(readSource(suite), Number(target.port));
            const held = await acquirePortLocks(ownPorts, { suite: name, session: opts.session }, {
                onWait: (port, holder) => console.log(`${tag}${name} waits for port ${port}, which ${holder ? `${holder.session} holds for ${holder.suite}` : 'another run holds'}.`),
            });
            // This run holds those ports' locks, so a listener on one is a program outside the tests or
            // a node a killed run left behind; the suite would wait for a node that cannot bind.
            for (const port of await portsListenedOn(held.ports)) {
                console.log(`${tag}${name}: port ${port} is this suite's own, and another program listens on it, not a test run. `
                    + `Its node cannot start there; find the program with \`netstat -ano | findstr :${port}\` (Windows) or \`lsof -i :${port}\`.`);
            }
            const t0 = Date.now();
            let output: string, exitCode: number, timedOut: boolean;
            const baseUrl = !external && !needsNode(name) ? NO_RUNNER_NODE_BASE : undefined;
            try { ({ output, exitCode, timedOut } = await runTest(suite, name, target, stream, baseUrl)); }
            finally { releasePortLocks(held); }
            const elapsed = ((Date.now() - t0) / 1000).toFixed(2);
            const parsed = parseResults(output);
            const node: ChildProcess | null = slot.server;
            const nodeDied = node && (node.exitCode !== null || node.signalCode !== null)
                ? `exit ${node.exitCode ?? node.signalCode}` : undefined;
            const result: SuiteResult = { name, ...parsed, time: `${elapsed}s`, exitCode, lane, cycleMs, anonymous, timedOut, nodeDied };
            const verdict = classify(result, { guard: opts.isGuard(name) });
            if (verdict.red) result.failures = failedTestLines(output);
            if (!stream) {
                console.log(`${tag}${verdict.mark} ${name}  ${parsed.passed}/${parsed.total}${parsed.skipped ? `, ${parsed.skipped} skipped` : ''} in ${elapsed}s, anonymous mode ${anonymous}${verdict.note ? `  ${verdict.note}` : ''}`);
                // A green suite's output is what the summary already says; a red one's is the point.
                if (verdict.red) console.log(output.trimEnd());
                // Except a wait that went past its limit: on a quiet machine it waits for nothing (helpers/whole-wait.ts).
                else for (const line of output.split('\n')) if (line.includes(PAST_ITS_LIMIT)) console.log(line.trimEnd());
            } else if (verdict.red && verdict.note) {
                console.log(`  ${verdict.note}`);
            }
            if (node) {
                if (verdict.red) {
                    const tail = nodeLogTail(node);
                    console.log(`${tag}The node's last lines during ${name} (whole output: ${nodeLogPath(node) ?? 'not kept'}):\n${tail ? tail.split('\n').map(l => `    ${l}`).join('\n') : '    (the node printed nothing)'}`);
                } else {
                    discardNodeLogOnClose(node);
                }
            }
            results.push(result);
        }
    } finally {
        // A node still booting on the other slot is waited for, so it is stopped below rather than
        // left running after the lane ends.
        if (ahead) await ahead.catch(() => { /* its node, if any, is stopped below */ });
        for (const slot of slots) {
            if (!slot.server) continue;
            // Reported, not thrown: a failure to shut down must not replace whatever error brought
            // us into this block, which is the thing the reader needs.
            await stopServer(slot.server, slot.target).catch((e: unknown) => {
                console.error(`${tag}Could not stop the test server: ${(e as Error).message}`);
            });
        }
    }
    return results;
}

/**
 * The suites running right now. A suite runs in its own process group on POSIX, so the terminal's
 * Ctrl-C no longer reaches it: the runner ends them itself when it stops.
 */
const running = new Set<ChildProcess>();
function endRunning(): void { for (const c of running) endTree(c); }
process.once('exit', endRunning);
for (const signal of ['SIGINT', 'SIGTERM'] as const) {
    process.once(signal, () => { endRunning(); process.exit(130); });
}

/**
 * The node's daily jobs run at 00:00 UTC (src/services/core-jobs/job-seeding.ts): the daily allowance then adds
 * its morsels to every person. A suite that asserts an exact balance and runs across that moment sees
 * the extra morsels: on 2026-12-06 e2e-concurrency ran at 00:00:01, the allowance paid for a third
 * escrow hold, and the run read it as a double-spend. No suite starts in the minute before or after
 * 00:00 UTC; the wait is not in the suite's time.
 */
export function midnightJobsWaitMs(now: Date = new Date()): number {
    const msOfDay = now.getTime() % 86_400_000;
    const before = 60_000;
    const after = 60_000;
    if (msOfDay >= 86_400_000 - before) return 86_400_000 - msOfDay + after;
    if (msOfDay < after) return after - msOfDay;
    return 0;
}

async function waitOutMidnightJobs(label: string): Promise<void> {
    const ms = midnightJobsWaitMs();
    if (ms <= 0) return;
    console.log(`${label} waits ${Math.ceil(ms / 1000)} s: the node's daily jobs run at 00:00 UTC and change balances.`);
    await new Promise(r => setTimeout(r, ms));
}

/** End a suite's process and every process it started (a suite may run nodes of its own). */
function endTree(child: ChildProcess): void {
    if (child.pid === undefined || child.exitCode !== null) return;
    try {
        if (process.platform === 'win32') execFileSync('taskkill', ['/pid', String(child.pid), '/T', '/F'], { stdio: 'ignore' });
        else process.kill(-child.pid, 'SIGKILL');
    } catch {
        child.kill('SIGKILL');
    }
}

/** Run one suite with the runner's pins, under its time limit. `baseUrl` overrides E2E_BASE. */
export function runTest(suitePath: string, name: string, target: RunnerTarget, stream: boolean, baseUrl?: string): Promise<{ output: string; exitCode: number; timedOut: boolean }> {
    return new Promise((settle) => {
        // The suite gets the SAME pins as the server. A suite derives what it expects from its own
        // environment, so any pin it cannot see is a place where the two can disagree about what is
        // being tested: e2e-x402-testnet skips when the off-chain double is in use, could not see
        // that it was, and so ran its real-network acceptance cases against the double.
        const child = spawn('node', [...suitePreloads(), suitePath], {
            env: { ...process.env, ...pinnedEnv(target, name), ...perSuiteCoverageEnv(name), E2E_BASE: baseUrl ?? target.baseUrl },
            stdio: ['ignore', 'pipe', 'pipe'],
            cwd: process.cwd(),
            // Its own process group on POSIX, so the time limit can end the suite and every node or
            // stub it started with one signal.
            detached: process.platform !== 'win32',
        });

        running.add(child);
        let output = '';
        child.stdout?.on('data', (d: Buffer) => {
            const s = d.toString();
            output += s;
            if (stream) process.stdout.write(s);
        });
        child.stderr?.on('data', (d: Buffer) => {
            const s = d.toString();
            output += s;
            if (stream) process.stderr.write(s);
        });

        const limitMs = suiteTimeLimitMs(name);
        let timedOut = false;
        const startedAt = Date.now();
        const stillRuns = setInterval(() => console.log(`  … ${name} still runs after ${Math.round((Date.now() - startedAt) / 60_000)} min.`), DEFAULT_SUITE_TIME_LIMIT_MS);
        const timer = limitMs === Infinity ? undefined : setTimeout(() => {
            timedOut = true;
            const line = `\n✗ ${name} reached its time limit of ${Math.round(limitMs / 60_000)} min and was ended with every process it started (AIMEAT_E2E_SUITE_TIMEOUT_MS changes the limit).\n`;
            output += line;
            if (stream) process.stdout.write(line);
            endTree(child);
        }, limitMs);

        child.on('close', (code) => {
            running.delete(child);
            clearTimeout(timer);
            clearInterval(stillRuns);
            settle({ output, exitCode: timedOut ? 124 : code ?? 1, timedOut });
        });
    });
}
