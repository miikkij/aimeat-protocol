/**
 * @file test/vitest-waits.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The waits inside a unit test (`vi.waitFor`, `vi.waitUntil`, `expect.poll`) give up after
 *   WAIT_LIMIT_MS at the earliest. vitest's default is one second, and a loaded machine takes longer to
 *   do the awaited thing (2026-12-23). A wait ends as soon as its condition holds, so a longer limit
 *   costs a passing test nothing. Loaded before every test file (vitest.config.ts setupFiles).
 * @structure WAIT_LIMIT_MS · atLeast(options)
 * @usage setupFiles: ['./test/vitest-waits.ts']
 * @version-history
 *   v1.0.0 — 2026-12-23 — Initial (Jouni, 2026-12-23).
 */
import { expect, vi } from 'vitest';

/** The shortest time a wait gets. It is less than a test's own limit, so the wait's own message is shown. */
export const WAIT_LIMIT_MS = 5 * 60_000;

type Wait = number | { timeout?: number; interval?: number; message?: string } | undefined;

/** The options of a wait, with a limit of WAIT_LIMIT_MS or its own when that is longer. */
export function atLeast(options: Wait): { timeout: number; interval?: number; message?: string } {
    const own = typeof options === 'number' ? { timeout: options } : options ?? {};
    return { ...own, timeout: Math.max(own.timeout ?? 0, WAIT_LIMIT_MS) };
}

// The setup file runs once per test file; without isolation the same objects would be wrapped again.
const DONE = Symbol.for('aimeat.test-waits');
if (!(vi as unknown as Record<symbol, boolean>)[DONE]) {
    const { waitFor, waitUntil } = vi;
    const poll = expect.poll;
    Object.assign(vi, {
        [DONE]: true,
        waitFor: (callback: Parameters<typeof waitFor>[0], options?: Wait) => waitFor(callback, atLeast(options)),
        waitUntil: (callback: Parameters<typeof waitUntil>[0], options?: Wait) => waitUntil(callback, atLeast(options)),
    });
    Object.assign(expect, { poll: (fn: Parameters<typeof poll>[0], options?: Wait) => poll(fn, atLeast(options)) });
}
