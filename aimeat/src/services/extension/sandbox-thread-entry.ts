/**
 * @file src/services/extension/sandbox-thread-entry.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The program of the sandbox thread (sandbox-thread.ts starts it): it runs one
 *   extension action at a time, each in a QuickJS WASM engine of its own. Host calls that pass the run's bounds
 *   (host-bridge.ts) leave as messages, and their answers settle the guest's promises.
 *
 *   ONE WASM MODULE PER RUN. The linear memory of a module grows to the high-water mark of everything
 *   that ran in it and never shrinks, so a module shared between runs kept gigabytes for the life of
 *   the process (memory trace 2026-08-17). A run's module is garbage once the run is over, and a thread whose run
 *   grew past KEEP_MAX_BYTES is ended, which returns the memory at once.
 *
 *   Everything imported here is loaded at the start of every thread: keep it to the engine and the bridge.
 * @structure KEEP_MAX_BYTES · setStringGlobal · callHost(name, args) · runGuest(job) · the message handler
 * @usage new Worker(new URL('./sandbox-thread-entry.js', import.meta.url))
 * @version-history
 *   2026-12-28 — Each answer is acknowledged to the node (`took`; internal/answer-gate.ts).
 *   2026-12-22 — Initial: the engine part of runtime.ts, moved into a thread of its own.
 */
import { parentPort } from 'node:worker_threads';
import { newQuickJSWASMModule, shouldInterruptAfterDeadline, type QuickJSContext } from 'quickjs-emscripten';
import { createHostByteGate } from './internal/host-byte-gate.js';
import { registerAsyncHostFn, registerLogFn, type HostBridge, type LogBudget } from './internal/host-bridge.js';
import type { FromThread, LogLevel, SandboxJob, ToThread } from './sandbox-thread.js';

/** The most WASM memory the last run of a waiting thread may leave behind; a module starts at 16 MB. */
const KEEP_MAX_BYTES = 32 * 1024 * 1024;

const port = parentPort!;
const post = (message: FromThread): void => port.postMessage(message);

// process-local: this thread's own host calls; no other thread or process answers them.
const pending = new Map<number, { resolve: (json: string) => void; reject: (err: Error) => void }>();
// process-local: numbers them.
let nextId = 1;

/** One host function, run in the node's thread; resolves with its answer as JSON text. */
function callHost(name: string, args: string[]): Promise<string> {
    const id = nextId++;
    return new Promise((resolve, reject) => {
        pending.set(id, { resolve, reject });
        post({ t: 'call', id, name, args });
    });
}

function setStringGlobal(vm: QuickJSContext, name: string, value: string | null): void {
    if (value === null) {
        vm.setProp(vm.global, name, vm.null);
        return;
    }
    const handle = vm.newString(value);
    vm.setProp(vm.global, name, handle);
    handle.dispose();
}

/** Run the program. `after.reusable` says whether the sandbox was torn down and left little memory. */
async function runGuest(job: SandboxJob, after: { reusable: boolean }): Promise<string> {
    const QuickJS = await newQuickJSWASMModule();
    const runtime = QuickJS.newRuntime();
    runtime.setMemoryLimit(job.memoryMb * 1024 * 1024);
    runtime.setMaxStackSize(1024 * 1024);
    runtime.setInterruptHandler(shouldInterruptAfterDeadline(Date.now() + job.timeoutMs));
    post({ t: 'started' });

    const vm = runtime.newContext();
    // executePendingJobs() (quickjs-emscripten 0.32.0) reads which context ran the jobs through a typed
    // array it made before them. When a job makes the WASM memory grow, that array is detached, the
    // library finds no context and calls runtime.newContext() for one that nobody disposes, and
    // JS_FreeRuntime then aborts the teardown. This runtime has one context, so the answer is this one.
    runtime.newContext = () => vm;

    // In-flight host calls whose guest promises have not settled yet. Disposing the runtime while any
    // are live trips the QuickJS JS_FreeRuntime gc assertion.
    const inflight = new Set<Promise<unknown>>();

    try {
        // One bridge per run: every host call shares its budget and its gate.
        const bridge: HostBridge = {
            counter: { count: 0 }, maxApiCalls: job.maxApiCalls, inflight, gate: createHostByteGate(),
        };
        for (const [name, value] of Object.entries(job.globals)) setStringGlobal(vm, name, value);
        for (const [name, present] of Object.entries(job.hostFns)) {
            registerAsyncHostFn(vm, name, present ? (...args) => callHost(name, args) : null, bridge);
        }

        // The log levels have their own line budget.
        const budget: LogBudget = { used: 0, max: job.maxApiCalls, onFirstDrop: () => post({ t: 'log', level: 'warn', line:
            `ctx.log: this run wrote ${job.maxApiCalls} lines, its limit (limits.max_api_calls); further lines are dropped.` }) };
        for (const level of ['info', 'warn', 'error'] satisfies LogLevel[]) {
            registerLogFn(vm, `__log_${level}`, (line, data) => post({ t: 'log', level, line, data }), bridge, budget);
        }

        const promiseHandle = vm.unwrapResult(vm.evalCode(job.script));
        // resolvePromise registers a .then() inside the guest VM.
        // executePendingJobs flushes the microtask queue so the callback fires.
        // Order matters: register first, flush second, then await.
        const resolveP = vm.resolvePromise(promiseHandle);
        runtime.executePendingJobs();
        // A promise that never settles is ended from outside: the run's wall-clock deadline ends this thread.
        const resolvedResult = await resolveP;
        promiseHandle.dispose();
        const resultHandle = vm.unwrapResult(resolvedResult);
        const resultJson = vm.getString(resultHandle);
        resultHandle.dispose();
        return resultJson;
    } finally {
        // The node cancels in-flight host I/O on 'finished'. Then every outstanding host call settles its
        // guest promise WHILE the VM is still alive, so its handles are disposed. A settling call can
        // enqueue a guest microtask that starts another host call, so loop until drained -- bounded by
        // maxApiCalls, and by the cancelled I/O making new fetches fail fast.
        post({ t: 'finished' });
        try {
            while (inflight.size > 0) {
                await Promise.allSettled([...inflight]);
                // Let the .settled -> executePendingJobs microtasks run before the re-check, so guest
                // reactions to the settlements are flushed.
                await Promise.resolve();
                if (runtime.alive) runtime.executePendingJobs();
            }
            if (vm.alive) vm.dispose();
            if (runtime.alive) runtime.dispose();
            after.reusable = QuickJS.getWasmMemory().buffer.byteLength <= KEEP_MAX_BYTES;
        } catch (teardownErr) {
            // Reported and swallowed, so a teardown failure never masks the script's real result or error.
            post({ t: 'teardown-failed', message: String(teardownErr) });
        }
    }
}

port.on('message', (m: ToThread) => {
    if (m.t === 'ping') { post({ t: 'pong' }); return; }
    if (m.t === 'answer') {
        // Said first: the node holds the answer, and the places of the calls behind it, until it is told.
        post({ t: 'took', id: m.id });
        const call = pending.get(m.id);
        pending.delete(m.id);
        if (m.json !== undefined) call?.resolve(m.json); else call?.reject(new Error(m.error ?? 'the host call failed'));
        return;
    }
    const after = { reusable: false };
    runGuest(m.job, after).then(
        (json) => post({ t: 'done', ...after, json }),
        (err: unknown) => post(err instanceof Error
            ? { t: 'failed', ...after, name: err.name, message: err.message, stack: err.stack }
            : { t: 'failed', ...after, name: 'Error', message: String(err) }),
    );
});
