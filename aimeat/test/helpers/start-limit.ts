/**
 * @file test/helpers/start-limit.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description How long a test waits for a process it started: until it answers or exits.
 *
 *   WHY THERE IS NO LIMIT ON A DEVELOPER'S MACHINE. The runner gave a node 60 s and a suite's own node
 *   180 s. With other sessions at work a start takes minutes, and on 2026-12-26 eighteen suites did not
 *   run at all on both backends while nothing was wrong. A process that exits is still reported at once,
 *   with its last lines, and a slow start says every minute that it is waited for (Jouni, 2026-12-26).
 *
 *   ON GITHUB THERE IS A CEILING, because a node did hang there for good (2026-09-10 to 2026-09-15), and
 *   without one the job's own time limit ends the run with no word about which suite it was.
 *
 *   AIMEAT_E2E_BOOT_MS (or AIMEAT_E2E_SERVER_READY_MS) sets a limit for a person who wants one.
 * @structure startLimitMs() · slowStartNotice(label)
 * @usage
 *   const limitMs = startLimitMs(); const still = slowStartNotice('the node');
 *   while (Date.now() - began < limitMs) { …; still(); }
 * @version-history
 *   v1.0.0 — 2026-12-26 — Initial.
 */

/** The ceiling on GitHub: far above any real start, below the time limit of every job. */
const CI_START_LIMIT_MS = 15 * 60_000;
const NOTICE_EVERY_MS = 60_000;

/** Milliseconds to wait for a started process. Infinity: as long as it lives. Never give it to setTimeout. */
export function startLimitMs(env: NodeJS.ProcessEnv = process.env): number {
    const asked = Number(env.AIMEAT_E2E_BOOT_MS || env.AIMEAT_E2E_SERVER_READY_MS);
    if (Number.isFinite(asked) && asked > 0) return asked;
    return env.GITHUB_ACTIONS === 'true' ? CI_START_LIMIT_MS : Infinity;
}

/** A function for the wait loop: one line a minute while `label` is still starting. */
export function slowStartNotice(label: string): () => void {
    const began = Date.now();
    let next = began + NOTICE_EVERY_MS;
    return () => {
        if (Date.now() < next) return;
        next += NOTICE_EVERY_MS;
        console.log(`  … ${label} is still starting after ${Math.round((Date.now() - began) / 1000)} s; it is alive, so the wait goes on.`);
    };
}
