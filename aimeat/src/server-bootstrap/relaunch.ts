/**
 * @file relaunch.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The last step of a restart the node does to itself: after the stop (index-start.ts
 *   handleShutdown), start the same command again as a new process, which reads its configuration
 *   again, and wait for it. The setup route asks for it after it saved the server settings to .env
 *   (routes/setup.ts POST /v1/setup/settings), so the first account is created on the name the
 *   operator chose and not on the one the node started with.
 *
 *   WHY THE OLD PROCESS WAITS BLOCKED. The process that holds the terminal, or that a service manager
 *   started, has to stay, or the terminal and the service manager lose the node. It waits in
 *   spawnSync, which blocks its event loop: the timers of the services the stop does not reach
 *   cannot run any more, so nothing of the old process acts on the old configuration beside the new
 *   one. It exits with the new process's exit code.
 *
 *   SIGNALS. Ctrl-C in a terminal reaches every process of the terminal: the new process stops itself
 *   and the old one, which ignores SIGINT, exits after it. A service manager stops every process of
 *   the service. A SIGTERM or a kill sent only to the old process ends it at once (its handler is
 *   removed), and the new process sees within two seconds that the old one is gone and stops itself
 *   (watchRelaunchParent), so it never runs on without the process its owner knows.
 *
 *   MORE THAN ONE RESTART. The second restart leaves two processes waiting, and the one in the middle
 *   is blocked, so it cannot see that the first one ended. The new process therefore gets the whole
 *   chain in AIMEAT_RELAUNCHED_FROM and stops when any process of it is gone; the ones in the middle
 *   then exit after it.
 *
 *   A CONTAINER'S FIRST PROCESS (pid 1) ignores a signal it does not handle, so it would not stop
 *   while it waits. It exits with code 75 instead, and the container's restart policy starts the
 *   node again; the compose files in this repository set `restart: unless-stopped`.
 *
 *   THE SETUP CODE. The new process waits for the same one-time setup code as the old one, so the
 *   person in the setup wizard does not need a new code from the log: the old process hands the
 *   code's SHA-256 digest (never the code) to the new one in AIMEAT_SETUP_CODE_CARRY, and the new
 *   process reads it once and removes it from its environment (takeCarriedSetupCode). A container's
 *   first process cannot hand it on, because the container starts the new process: there the start
 *   log prints a new code, and the wizard asks for it again.
 * @structure
 *   - RELAUNCH_EXIT_CODE — the exit code of a container's first process that restarts
 *   - relaunchProcess(extraEnv) — start the same command again and wait for it; never returns
 *   - watchRelaunchParent(onGone) — in the new process: stop when the old process is gone
 *   - takeCarriedSetupCode() — the setup code digest the old process handed on, read once
 * @usage
 *   relaunchProcess({ [SETUP_CODE_CARRY_ENV]: digest });   // index-start.ts, at the end of a restart
 *   watchRelaunchParent(() => void handleShutdown('...')); // index-start.ts, at start
 * @version-history
 *   v1.0.2 — 2026-12-26 — The new process gets no default of the node's mode as a setting: it applies the mode itself.
 *   v1.0.1 — 2026-12-25 — The new process watches every process of the chain, not only the last one: after two
 *     restarts a SIGTERM to the first process left the node running (e2e-node-backup on Linux).
 *   v1.0.0 — 2026-12-16 — Initial: the setup wizard restarts the node before it creates the first account.
 */
import { spawnSync } from 'node:child_process';
import { withoutModeDefaults } from '../config/node-mode.js';
import { logger } from '../utils/logger.js';

/** The environment variable that tells a new process which processes wait for it, comma-separated. */
const RELAUNCH_PARENT_ENV = 'AIMEAT_RELAUNCHED_FROM';
/** The environment variable that carries the setup code's digest to the new process. */
export const SETUP_CODE_CARRY_ENV = 'AIMEAT_SETUP_CODE_CARRY';
/** EX_TEMPFAIL: a container's first process exits with it, and its restart policy starts it again. */
export const RELAUNCH_EXIT_CODE = 75;
/** How often the new process checks that the old one still runs. */
const PARENT_CHECK_MS = 2000;
/** The processes that wait for this one, the first one first; empty when no restart started it. */
// process-local: the processes that started THIS one, read from its own environment.
let startedFrom: number[] = [];

/**
 * Start this process's command again as a new process and wait for it, after the stop has closed
 * the server and stopped the background work. Never returns: the process exits with the new
 * process's exit code, or with RELAUNCH_EXIT_CODE when it is a container's first process.
 */
export function relaunchProcess(extraEnv: Record<string, string>): never {
  if (process.pid === 1) {
    logger.warn(`Restart: this node is the first process of its container, so it exits with code ${RELAUNCH_EXIT_CODE} and the container's restart policy starts it again.`);
    process.exit(RELAUNCH_EXIT_CODE);
  }
  // SIGTERM and SIGHUP end this process at once from here on; SIGINT is left to the new process,
  // which gets it from the same terminal, and this process exits after it.
  process.removeAllListeners('SIGTERM');
  process.removeAllListeners('SIGHUP');
  process.removeAllListeners('SIGINT');
  process.on('SIGINT', () => { /* the new process stops on it; this one exits when it has */ });
  process.removeAllListeners('message');
  const args = [...process.execArgv, ...process.argv.slice(1)];
  logger.info('Restart: starting the node again with the same command');
  const result = spawnSync(process.execPath, args, {
    stdio: 'inherit',
    cwd: process.cwd(),
    env: { ...withoutModeDefaults(process.env), ...extraEnv, [RELAUNCH_PARENT_ENV]: [...startedFrom, process.pid].join(',') },
    windowsHide: true,
  });
  if (result.error) {
    logger.error('Restart: the node could not be started again; start it yourself', { error: result.error.message });
    process.exit(1);
  }
  process.exit(result.status ?? 1);
}

/**
 * In a process a restart started: call onGone once when a process of the chain that started it is
 * gone, so the node stops with it. Does nothing in a process that was not started by a restart.
 */
export function watchRelaunchParent(onGone: () => void): void {
  const raw = process.env[RELAUNCH_PARENT_ENV];
  delete process.env[RELAUNCH_PARENT_ENV];
  startedFrom = (raw ?? '').split(',').map(Number).filter(pid => Number.isInteger(pid) && pid > 1);
  if (startedFrom.length === 0) return;
  // A check of the operating system's process table, not of data: there is no event for "another
  // process ended" that works on Linux, macOS and Windows alike.
  // process-local: it watches the processes that started THIS one; another process has its own.
  const timer = setInterval(() => {
    const gone = startedFrom.find(pid => !isRunning(pid));
    if (gone === undefined) return;
    clearInterval(timer);
    logger.warn(`The process that started this node (pid ${gone}) has ended, so the node stops too.`);
    onGone();
  }, PARENT_CHECK_MS);
  timer.unref();
}

function isRunning(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    // EPERM: the process runs under another user, so it exists.
    return (err as NodeJS.ErrnoException).code === 'EPERM';
  }
}

/** The setup code digest a restart handed on (hex), read once and removed from the environment. */
export function takeCarriedSetupCode(): string | null {
  const raw = process.env[SETUP_CODE_CARRY_ENV];
  delete process.env[SETUP_CODE_CARRY_ENV];
  return raw && /^[0-9a-f]{64}$/.test(raw) ? raw : null;
}
