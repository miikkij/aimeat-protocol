/**
 * @file src/services/extension/host-bridge.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The one wrapper every host function of the extension sandbox is registered through:
 *   how a guest call crosses into the node and what it shares with the run's other calls. Moved out
 *   of runtime.ts by pure extraction at the line limit, with the bounds below added in the same change.
 *
 *   EVERY HOST CALL, THE LOG INCLUDED, PASSES FOUR THINGS (security review portion 26, coherence Q1):
 *   - an undefined or null argument is refused, naming the ctx method and the position;
 *   - the call budget: maxApiCalls for every call, and for ctx.log a line budget of its own, past which
 *     a line is dropped and the run goes on (F-ecca487478, F-0f35dec821);
 *   - the run's byte gate (host-bounds.ts createHostByteGate): a call is weighed by its argument
 *     characters before any is copied out of the sandbox, and waits when the run's calls in flight
 *     already hold the budget (F-54b5ef2397);
 *   - the run's stop (its deadline or its caller's abort): a call still running then is answered with
 *     the stop at once, so the sandbox is torn down without waiting for it, and the nested run that
 *     ctx.buy or ctx.ai.fn starts inherits the stop through `runStop` (F-72efb1473b).
 * @structure GUEST_CALL_NAMES · HostBridge · LogBudget · EXTENSION_RUN_ABORTED · drainJobs ·
 *   newGuestPromise(vm) · registerAsyncHostFn(vm, name, fn, bridge, log?) · registerLogFn(vm, name, fn, bridge, budget) ·
 *   inheritedRunStop()
 * @usage registerAsyncHostFn(vm, '__memory_get', async (key) => ctx.memory.get(key), bridge);
 * @version-history
 *   2026-12-22 — newGuestPromise: a host call no longer fails when the WASM memory grows while its
 *     promise is created.
 *   2026-12-18 — Initial: registerAsyncHostFn, registerLogFn and GUEST_CALL_NAMES moved from runtime.ts,
 *     with the byte gate, the run's stop, the log budget and the log size cap (security review portion 26).
 */
import { AsyncLocalStorage } from 'node:async_hooks';
import type { QuickJSContext, QuickJSDeferredPromise, QuickJSHandle } from 'quickjs-emscripten';
import { untilAborted } from './run-deadline.js';
import { hostCallWeight, type HostByteGate } from './host-bounds.js';

/** The message a run rejects with when its caller's signal aborts. */
export const EXTENSION_RUN_ABORTED = 'Extension run aborted';

/** Flush the guest microtask queue only while the runtime is still alive. */
export function drainJobs(vm: QuickJSContext): void {
    if (vm.runtime.alive) vm.runtime.executePendingJobs();
}

/** 4 kB: a promise and its two functions take a few hundred bytes. */
const PROMISE_HEADROOM = ' '.repeat(4096);

/**
 * A guest promise the host settles. Use this instead of vm.newPromise(): quickjs-emscripten (0.32.0)
 * reads the resolve and reject handles through a typed array it made before the engine call, and when
 * that call makes the WASM memory grow, the array is detached and newPromise() throws. A block
 * allocated and freed first makes any growth happen here, and leaves free memory for the promise.
 */
export function newGuestPromise(vm: QuickJSContext): QuickJSDeferredPromise {
    vm.newString(PROMISE_HEADROOM).dispose();
    return vm.newPromise();
}

/** The name a script author wrote, for each host function, so a refusal names `ctx.files.write`
 *  rather than the bridge's own `__files_write`. */
export const GUEST_CALL_NAMES: Record<string, string> = {
    __memory_get: 'ctx.memory.get', __memory_get_versioned: 'ctx.memory.getVersioned',
    __memory_set: 'ctx.memory.set', __memory_search: 'ctx.memory.search',
    __memory_delete: 'ctx.memory.delete', __memory_getPublic: 'ctx.memory.getPublic',
    __fetch: 'ctx.fetch', __files_read: 'ctx.files.read', __files_write: 'ctx.files.write',
    __dp_publish: 'ctx.datapackage.publish', __dp_validate: 'ctx.datapackage.validate',
    __dp_infer: 'ctx.datapackage.inferSchema', __dp_open: 'ctx.datapackage.open',
    __dp_rows: 'ctx.datapackage.rows', __dp_fail: 'ctx.datapackage.fail',
    __ws_index: 'ctx.workspace.index', __ws_get: 'ctx.workspace.get', __ws_write: 'ctx.workspace.write',
    __ws_writeDoc: 'ctx.workspace.writeDoc', __ws_publish: 'ctx.workspace.publish',
    __ws_publishRecords: 'ctx.workspace.publishRecords', __ws_deleteRecords: 'ctx.workspace.deleteRecords',
    __ws_archiveRecords: 'ctx.workspace.archiveRecords',
    __ws_appendRows: 'ctx.workspace.appendRows', __ws_readRows: 'ctx.workspace.readRows',
    __ws_readRow: 'ctx.workspace.readRow',
    __ws_createWorkspace: 'ctx.workspace.createWorkspace', __ws_addSpace: 'ctx.workspace.addSpace',
    __cal_occurrences: 'ctx.calendar.occurrences', __cal_freeSlots: 'ctx.calendar.freeSlots',
    __cal_toInstant: 'ctx.calendar.toInstant', __cal_fromInstant: 'ctx.calendar.fromInstant',
    __cal_normalize: 'ctx.calendar.normalize', __cal_fromICS: 'ctx.calendar.fromICS', __cal_toICS: 'ctx.calendar.toICS',
    __wallet_consume: 'ctx.wallet.consume', __wallet_balance: 'ctx.wallet.getBalance',
    __ext_buy: 'ctx.buy', __ai_start: 'ctx.ai.start', __ai_result: 'ctx.ai.result', __ai_fn: 'ctx.ai.fn',
    __consent_check: 'ctx.consent.check', __consent_require: 'ctx.consent.require',
    __trust_getScore: 'ctx.trust.getScore', __notify: 'ctx.notify', __changed: 'ctx.changed', __email: 'ctx.email',
};

/**
 * What one run's host calls share, built once in runInSandbox and passed to every registration: the
 * call budget, the promises teardown waits for, the byte gate and the run's stop. Every host call,
 * the log included, goes through registerAsyncHostFn and so through all four.
 */
export interface HostBridge {
    counter: { count: number };
    maxApiCalls: number;
    inflight: Set<Promise<unknown>>;
    /** The characters of host calls in flight (host-bounds.ts createHostByteGate; F-54b5ef2397). */
    gate: HostByteGate;
    /** The run's deadline or its caller's abort. A host call still running then is answered with the
     *  stop at once, and one waiting at the gate gives up, so nothing holds the sandbox past it. */
    stop: AbortSignal;
}

/** The ctx.log lines of one run: counted against their own budget, which a run past it does not fail on. */
export interface LogBudget { used: number; max: number; onFirstDrop: () => void }

/** Characters of one ctx.log message, and of its data as JSON, that reach the node log. */
const LOG_MSG_MAX_CHARS = 2000;
const LOG_DATA_MAX_CHARS = 4000;

/** The length of a guest string without copying it to the host; 0 for anything else. */
function guestChars(vm: QuickJSContext, h: QuickJSHandle): number {
    if (vm.typeof(h) !== 'string') return 0;
    const len = vm.getProp(h, 'length');
    try { return vm.getNumber(len); } finally { len.dispose(); }
}

/** Host calls whose work waits on a nested run (ctx.buy's seller run, ctx.ai.fn's body): the run's stop goes with them. */
const CARRIES_RUN_STOP = new Set(['__ext_buy', '__ai_fn']);

/**
 * The run's stop, for a nested run that a host call starts and waits for (ctx.buy's seller run, an
 * extension body of ctx.ai.fn): executeExtensionAction joins it to its own signal, so the nested run
 * ends with the run that waits for it (F-72efb1473b). Every other host call runs with none, so a
 * background job a call queues does not inherit a stop that fires later.
 */
const runStop = new AsyncLocalStorage<AbortSignal | undefined>();

/** The stop of the run whose host call started this code, when that call waits for it; else undefined. */
export function inheritedRunStop(): AbortSignal | undefined {
    return runStop.getStore();
}

export function registerAsyncHostFn(
    vm: QuickJSContext,
    name: string,
    fn: ((...args: string[]) => Promise<unknown>) | null,
    bridge: HostBridge,
    log?: LogBudget,
): void {
    if (fn === null) {
        vm.setProp(vm.global, name, vm.null);
        return;
    }
    const { counter, maxApiCalls, inflight } = bridge;

    const fnHandle = vm.newFunction(name, (...argHandles: QuickJSHandle[]) => {
        // An undefined or null argument is REFUSED, never converted. getString() below turns any
        // value into its string form, so `ctx.files.write(input.key, input.b64)` with no key used to
        // reach the host as the key "undefined" (and "undefined" decodes as six bytes of base64), a
        // real file was written under that name, and the action returned normally, which a scheduled
        // run or a workflow step records as a success. Every optional argument is JSON-encoded by its
        // guest wrapper before it gets here, so a raw undefined or null at this point is always a
        // value the script meant to pass and did not have. Refused before the budget is counted: no
        // host work happens for it.
        const bad = argHandles.findIndex(h => vm.typeof(h) === 'undefined' || vm.sameValue(h, vm.null));
        if (bad !== -1) {
            const refusal = newGuestPromise(vm);
            const what = vm.typeof(argHandles[bad]) === 'undefined' ? 'undefined' : 'null';
            refusal.reject(vm.newString(`${GUEST_CALL_NAMES[name] ?? name}: argument ${bad + 1} is ${what}. `
                + 'Check the value before the call and throw with your own message when it is missing.'));
            refusal.settled.then(() => drainJobs(vm));
            return refusal.handle;
        }

        const promise = newGuestPromise(vm);

        // A log line counts against the run's log budget; past it the line is dropped and the run goes
        // on, with one line saying so (F-ecca487478, F-0f35dec821). Every other call counts against
        // maxApiCalls, before any argument is copied.
        if (log ? ++log.used > log.max : ++counter.count > maxApiCalls) {
            if (log && log.used === log.max + 1) log.onFirstDrop();
            if (log) promise.resolve(vm.null); else promise.reject(vm.newString('API call limit exceeded'));
            promise.settled.then(() => drainJobs(vm));
            return promise.handle;
        }

        // Weighed before a character leaves the sandbox, and copied only once the gate admits it: the
        // guest holds one string however many calls name it, and the host now holds a bounded number.
        const weight = hostCallWeight(name, argHandles.map(h => guestChars(vm, h)));
        const held = argHandles.map(h => h.dup());
        const dropHeld = (): void => { for (const h of held) if (h.alive) h.dispose(); };
        const hostCall: Promise<void> = (async () => {
            let release: (() => void) | null = null;
            try {
                release = await bridge.gate.acquire(weight, bridge.stop);
                const args = held.map(h => vm.getString(h));
                dropHeld();
                const work = runStop.run(CARRIES_RUN_STOP.has(name) ? bridge.stop : undefined, () => fn(...args));
                const result = await untilAborted(work, bridge.stop, () => new Error(EXTENSION_RUN_ABORTED));
                if (vm.alive) promise.resolve(vm.newString(JSON.stringify(result ?? null)));
            } catch (err: unknown) {
                if (vm.alive) promise.reject(vm.newString(err instanceof Error ? err.message : String(err)));
            } finally {
                if (vm.alive) dropHeld();
                release?.();
                if (vm.alive) promise.settled.then(() => drainJobs(vm));
            }
        })();

        // Track the in-flight call so teardown can wait for it to settle its
        // guest promise (and dispose those handles) BEFORE the runtime is freed.
        inflight.add(hostCall);
        void hostCall.finally(() => inflight.delete(hostCall));
        return promise.handle;
    });
    vm.setProp(vm.global, name, fnHandle);
    fnHandle.dispose();
}

/**
 * A ctx.log level, through the same bridge as every other host call: the gate weighs it and the run's
 * stop ends it. Its own budget counts the lines (the run's maxApiCalls of them); past it one warning
 * says so and the rest are dropped without failing the run. The message is cut to LOG_MSG_MAX_CHARS,
 * and data whose JSON is longer than LOG_DATA_MAX_CHARS is replaced by its length (F-ecca487478,
 * F-0f35dec821).
 */
export function registerLogFn(
    vm: QuickJSContext,
    name: string,
    fn: (msg: string, data?: Record<string, unknown>) => void,
    bridge: HostBridge,
    budget: LogBudget,
): void {
    registerAsyncHostFn(vm, name, async (msg, dataJson) => {
        const line = msg.length > LOG_MSG_MAX_CHARS ? `${msg.slice(0, LOG_MSG_MAX_CHARS)} [cut at ${LOG_MSG_MAX_CHARS} of ${msg.length} characters]` : msg;
        let data: Record<string, unknown> | undefined;
        if (dataJson.length > LOG_DATA_MAX_CHARS) data = { truncated: true, chars: dataJson.length };
        else if (dataJson) {
            // The prelude sends JSON.stringify of the script's value, so this parses; anything else is named, not thrown.
            try { data = JSON.parse(dataJson) as Record<string, unknown>; } catch (err) { data = { unreadable: String(err).slice(0, 200) }; }
        }
        fn(line, data);
        return null;
    }, bridge, budget);
}
