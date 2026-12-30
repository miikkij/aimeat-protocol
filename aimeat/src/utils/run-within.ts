/**
 * @file src/utils/run-within.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Runs one synchronous function with a real time limit. A script run through node:vm with
 *   `timeout` is stopped by V8 wherever it is, and that includes a function of this process it calls (the
 *   same means as testWithin in utils/regex-safety.ts, for a whole function instead of one match).
 *
 *   A run costs about 0.2 ms, because Node starts a timer thread for it: ask first whether the work is
 *   small (utils/schema-cost.ts isCheapCheck).
 *
 *   What the function was doing when it was stopped stays half done, and its `finally` blocks do not run.
 *   Give it a function that changes nothing but its own values. A limited run inside another one can take
 *   the stop of the outer one for itself, so code that runs inside asks the outer deadline too
 *   (utils/schema-pattern.ts withDeadline).
 * @structure runWithin(fn, ms)
 * @usage const out = runWithin(() => validate(value), 500); if (!out) refuse(); else use(out.value);
 * @version-history
 *   v1.0.0 — 2026-12-30 — Initial (security review portion 98, V8-3).
 */
import vm from 'node:vm';

const CALL = new vm.Script('__f()', { filename: 'run-within' });
const box: { __f?: () => unknown } = {};
const ctx: vm.Context = vm.createContext(box);
// The first run in a new context takes tens of milliseconds. Paid here, so no caller's limit is spent on it.
box.__f = () => true;
CALL.runInContext(ctx, { timeout: 5000 });
box.__f = undefined;

/** The value of `fn()`, or null when `ms` milliseconds were over first. What `fn` throws is thrown again. */
export function runWithin<T>(fn: () => T, ms: number): { value: T } | null {
  const outer = box.__f;
  box.__f = fn;
  try {
    return { value: CALL.runInContext(ctx, { timeout: Math.max(1, Math.ceil(ms)) }) as T };
  } catch (e) {
    if ((e as { code?: string } | null)?.code === 'ERR_SCRIPT_EXECUTION_TIMEOUT') return null;
    throw e;
  } finally {
    box.__f = outer;
  }
}
