/**
 * @file test/helpers/thread-cpu.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The CPU time the calling thread spends on a piece of work, for a unit test that bounds
 *   how much work code does on a hostile input ("reads 100 000 slashes in linear time").
 *
 *   WHY NOT THE WALL CLOCK. `Date.now()` and `performance.now()` count the time the thread waited for
 *   a core as well as the time it ran. The unit files run in parallel, often beside other sessions'
 *   runs, so a wall-clock bound measured the machine's load: workflow-integrity, html-script-blocks-
 *   linear and classification-regex-safety went red only in the parallel run and green alone, again
 *   and again ([unit-flaky] incidents from 2026-10-18 to 2026-12-14). `process.threadCpuUsage()`
 *   (Node 23.9 and later) counts only the time this thread ran, so the number stays the work's own.
 *   It can still grow somewhat on a busy machine (a shared core runs slower), so a bound keeps the
 *   headroom it had; what it no longer counts is the time spent waiting.
 *
 *   On Windows the counter moves in steps of one clock tick (about 15.6 ms), so a reading can be one
 *   tick high or low; a bound under about 50 ms is not meaningful there.
 * @structure threadCpuMs() · cpuMs(fn) · cpuMsAsync(fn)
 * @usage
 *   const ms = cpuMs(() => stripTrailingSlashes(hostile));
 *   expect(ms).toBeLessThan(1000);
 * @version-history
 *   v1.0.0 -- 2026-12-14 -- Initial (wish-ep-vakaiden-testien-juurisyy-kelloon-sidotut-aikarajat-pois-).
 */

/** The calling thread's CPU time so far (user and system), in milliseconds. */
export function threadCpuMs(): number {
  const u = process.threadCpuUsage();
  return (u.user + u.system) / 1000;
}

/** The thread CPU time, in milliseconds, that `fn` took. */
export function cpuMs(fn: () => unknown): number {
  const start = threadCpuMs();
  fn();
  return threadCpuMs() - start;
}

/**
 * The thread CPU time, in milliseconds, that `fn` took, waits excluded. Work another task does on the
 * same thread while `fn` waits counts too, so use it on code that runs alone in its test.
 */
export async function cpuMsAsync(fn: () => Promise<unknown>): Promise<number> {
  const start = threadCpuMs();
  await fn();
  return threadCpuMs() - start;
}
