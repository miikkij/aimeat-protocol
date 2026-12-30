/**
 * @file test/helpers/cpu-time.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The processor time this thread has used, for a test that holds a piece of code to one
 *   pass over its input. The clock on the wall also counts what other runs on the machine take
 *   (scripts/check-unit-clock-bounds.ts refuses it); the thread's own processor time does not.
 * @structure cpuNow()
 * @usage const from = cpuNow(); readOnce(long); expect(cpuNow() - from).toBeLessThan(400);
 * @version-history
 *   v1.0.0 — 2026-12-30 — Initial (security review portion 98).
 */

/** Milliseconds of processor time this thread has used since it started. */
export function cpuNow(): number {
  const { user, system } = process.threadCpuUsage();
  return (user + system) / 1000;
}
