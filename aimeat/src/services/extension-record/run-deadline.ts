/**
 * @file src/services/extension-record/run-deadline.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The wall-clock deadline of one extension run (QA audit S7-02). The CPU limit
 *   (limits.timeoutMs) is a QuickJS interrupt handler, which the engine calls only while guest code
 *   runs, so a script that awaits a promise that never settles ran for ever, and the scheduler's slot
 *   it held was never released. runtime.ts ends every run at this deadline. The stop a nested run
 *   inherits from the run that waits for it is here too.
 * @structure EXTENSION_RUN_TIMED_OUT · extensionWallClockMs(limits) · EXTENSION_RUN_ABORTED ·
 *   withRunStop(stop, fn) · inheritedRunStop()
 * @usage const deadline = AbortSignal.timeout(extensionWallClockMs(limits));
 * @version-history
 *   2026-12-22 — EXTENSION_RUN_ABORTED and the run's stop moved here from host-bridge.ts, which now runs
 *     in the sandbox thread. untilAborted is gone: a stopped run ends with its thread.
 *   v1.0.0 — 2026-10-16 — Initial (QA audit S7-02).
 */
import { AsyncLocalStorage } from 'node:async_hooks';
import type { ExtensionLimits } from './limits.js';

/** The start of the message a run gets when its wall-clock deadline passes. */
export const EXTENSION_RUN_TIMED_OUT = 'Extension run timed out';

/**
 * The wall-clock limit of one run: the limit's own value, or twelve times the CPU limit, at least one
 * minute. A run waits on host calls (a fetch may take up to min(timeout_ms, 30 s) each), so the wall
 * clock is wider than the CPU limit; it is what ends a run that waits for ever.
 */
export function extensionWallClockMs(limits: Pick<ExtensionLimits, 'timeoutMs' | 'wallClockMs'>): number {
    if (typeof limits.wallClockMs === 'number' && limits.wallClockMs > 0) return limits.wallClockMs;
    return Math.max(60_000, limits.timeoutMs * 12);
}

/** The message a run rejects with when its caller's signal aborts. */
export const EXTENSION_RUN_ABORTED = 'Extension run aborted';

/**
 * The run's stop, for a nested run that a host call starts and waits for (ctx.buy's seller run, an
 * extension body of ctx.ai.fn): executeExtensionAction joins it to its own signal, so the nested run
 * ends with the run that waits for it (F-72efb1473b). Every other host call runs with none, so a
 * background job a call queues does not inherit a stop that fires later.
 */
const runStop = new AsyncLocalStorage<AbortSignal | undefined>();

/** Run `fn` with `stop` as the stop a nested run inherits; undefined clears an inherited one. */
export function withRunStop<T>(stop: AbortSignal | undefined, fn: () => T): T {
    return runStop.run(stop, fn);
}

/** The stop of the run whose host call started this code, when that call waits for it; else undefined. */
export function inheritedRunStop(): AbortSignal | undefined {
    return runStop.getStore();
}
