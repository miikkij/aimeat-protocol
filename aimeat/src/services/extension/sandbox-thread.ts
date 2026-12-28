/**
 * @file src/services/extension/sandbox-thread.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Runs one extension action in a worker thread of its own, from the node's side.
 *
 *   WHY A THREAD. QuickJS checks its interrupt handler only between its own instructions, about once
 *   in ten thousand calls and loop turns. The work inside one built-in call (a text search, a sort, a
 *   JSON.stringify) is never checked, so a script went on far past limits.timeout_ms; and because the
 *   sandbox ran in the node's own thread, no request was answered meanwhile and no timer of the node
 *   could end it. In a thread the node goes on answering, and terminate() ends the engine in any state.
 *
 *   THE TIME LIMIT HAS TWO PARTS. The interrupt handler in the thread ends ordinary guest code at the
 *   limit. From the limit on, this file also asks the thread every PING_MS whether it answers. A
 *   thread that waits for a host call answers at once and goes on; one that leaves OVERRUN_PINGS
 *   questions in a row unanswered is inside a call the engine cannot interrupt, and the run ends. The
 *   questions are counted, not the time, so a pause of the node itself ends no run.
 *
 *   ONE RUN AT A TIME IN A THREAD, AND A THREAD IS USED AGAIN. Every run has a WASM module of its own,
 *   which is the isolation between runs; the thread is only where it executes. A thread whose run
 *   ended with its sandbox torn down waits for the next run, up to IDLE_THREADS of them, because
 *   starting one costs about 60 ms and a run in a waiting one about 4 ms. A thread is ended when its
 *   run was stopped, when the teardown failed, or when the run's memory grew past what a waiting
 *   thread may hold (sandbox-thread-entry.ts KEEP_MAX_BYTES).
 *
 *   THE HOST FUNCTIONS STAY HERE. The thread holds the engine and its bounds (host-bridge.ts) and sends
 *   each admitted call as a message; the capability runs in the node's thread, in the async context of
 *   the run, so what it reads from AsyncLocalStorage (the request, the purchase chain) is the run's own.
 *
 *   AN ANSWER IS HELD UNTIL THE THREAD HAS IT. The thread reads a posted answer when the guest's code is
 *   not running, and says so (`took`). What the run's calls hold in the node until then is bounded
 *   (internal/answer-gate.ts): calls past the bound wait, and the wait ends with the run or its thread.
 * @structure SandboxJob · ToThread · FromThread · LogLevel · SandboxHost · PING_MS · OVERRUN_PINGS · IDLE_THREADS ·
 *   runInThread(job, host, signal, stopReason)
 * @usage
 *   const resultJson = await runInThread(job, { call, log, finished, overrun }, signal, stopReason);
 * @version-history
 *   2026-12-28 — The thread says when it has an answer (`took`), and what a run holds in the node until then
 *     is bounded (security review portion 86).
 *   2026-12-22 — Initial: the sandbox left the node's own thread.
 */
import { AsyncLocalStorage } from 'node:async_hooks';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import { SHARE_ENV, Worker } from 'node:worker_threads';
import { logger } from '../../utils/logger.js';
import { createAnswerGate, type AnswerPlace } from './internal/answer-gate.js';

/** What the thread needs to run one action; structured-clone serializable. */
export interface SandboxJob {
    /** The whole guest program: the prelude, the author's code and the call. Its value is a promise of JSON text. */
    script: string;
    /** Strings set on the guest's global object before the program runs; null stays null. */
    globals: Record<string, string | null>;
    /** Every host function by name, and whether this run has it. An absent one is null in the guest. */
    hostFns: Record<string, boolean>;
    memoryMb: number;
    timeoutMs: number;
    maxApiCalls: number;
}

export type LogLevel = 'info' | 'warn' | 'error';

export type ToThread =
    | { t: 'run'; job: SandboxJob }
    | { t: 'answer'; id: number; json?: string; error?: string }
    | { t: 'ping' };

export type FromThread =
    | { t: 'started' }
    | { t: 'pong' }
    | { t: 'call'; id: number; name: string; args: string[] }
    // The thread has read the answer of that call, so the node no longer holds it.
    | { t: 'took'; id: number }
    | { t: 'log'; level: LogLevel; line: string; data?: Record<string, unknown> }
    | { t: 'finished' }
    | { t: 'teardown-failed'; message: string }
    // The last message of a run. `reusable`: its sandbox is gone and the thread may take another run.
    | { t: 'done'; reusable: boolean; json: string }
    | { t: 'failed'; reusable: boolean; name: string; message: string; stack?: string };

/** What the node does for the run. */
export interface SandboxHost {
    /**
     * Run one host function. Its answer crosses as JSON; a rejection reaches the script as the message.
     * `taken` resolves when the thread has the answer, or when the run has ended.
     */
    call(name: string, args: string[], taken: Promise<void>): Promise<unknown>;
    log(level: LogLevel, line: string, data?: Record<string, unknown>): void;
    /** The script has ended. Host calls it did not wait for are still answered, so cancel their I/O here. */
    finished(): void;
    /** The thread is inside a call the engine cannot interrupt, past the time limit. Abort the run's signal here. */
    overrun(): void;
}

/** How often a run past its time limit is asked whether it answers. */
export const PING_MS = 250;
/** Questions in a row without an answer before the run is ended: two seconds. */
export const OVERRUN_PINGS = 8;
/** Threads that wait for the next run; a run past them starts a thread, which ends with it. */
export const IDLE_THREADS = 4;

// From source (tsx, vitest) the thread loads TypeScript through tsx; the built node loads the .js file.
const FROM_SOURCE = import.meta.url.endsWith('.ts');
const ENTRY = new URL(FROM_SOURCE ? './sandbox-thread-entry.ts' : './sandbox-thread-entry.js', import.meta.url);

function startThread(): Worker {
    return new Worker(ENTRY, FROM_SOURCE
        ? { execArgv: ['--import', pathToFileURL(createRequire(import.meta.url).resolve('tsx')).href], env: SHARE_ENV }
        // No flag of the node's and no environment variable: the thread reads neither.
        : { execArgv: [], env: {} });
}

// process-local: threads of this process that wait for a run.
const idle: Worker[] = [];

/** Remove this file's listeners. removeAllListeners() with no name takes Node's own too, and the thread goes silent. */
function dropListeners(worker: Worker): void {
    for (const event of ['message', 'error', 'exit']) worker.removeAllListeners(event);
}

function takeThread(): Worker {
    const worker = idle.pop();
    if (!worker) return startThread();
    dropListeners(worker);
    worker.ref();
    return worker;
}

/** Let a thread wait for the next run, or end it when enough of them wait. */
function keepThread(worker: Worker): void {
    if (idle.length >= IDLE_THREADS) { void worker.terminate(); return; }
    const drop = (): void => {
        const i = idle.indexOf(worker);
        if (i >= 0) idle.splice(i, 1);
    };
    worker.on('exit', drop);
    worker.on('error', (err) => {
        drop();
        logger.warn('[extension-runtime] a waiting sandbox thread ended', { error: String(err) });
    });
    // A waiting thread does not keep the process running.
    worker.unref();
    idle.push(worker);
}

/**
 * Run `job` in a thread and answer the JSON text of its result. Rejects with the script's own error,
 * and with `stopReason()` as soon as `signal` aborts, which ends the thread.
 */
export function runInThread(job: SandboxJob, host: SandboxHost, signal: AbortSignal, stopReason: () => Error): Promise<string> {
    return new Promise<string>((resolve, reject) => {
        if (signal.aborted) { reject(stopReason()); return; }
        const worker = takeThread();
        let ended = false;
        let limit: ReturnType<typeof setTimeout> | undefined;
        let pings: ReturnType<typeof setInterval> | undefined;
        let unanswered = 0;

        const post = (message: ToThread): void => { if (!ended) worker.postMessage(message); };
        const end = (reusable: boolean, settle: () => void): void => {
            if (ended) return;
            ended = true;
            // The thread takes no more answers, so nothing waits for that any longer.
            answers.end();
            clearTimeout(limit);
            clearInterval(pings);
            signal.removeEventListener('abort', onAbort);
            if (reusable) {
                dropListeners(worker);
                keepThread(worker);
            } else {
                // Its listeners stay: an error it reports while it ends is ignored, not thrown.
                void worker.terminate();
            }
            settle();
        };
        const onAbort = (): void => end(false, () => reject(stopReason()));
        signal.addEventListener('abort', onAbort, { once: true });

        const askWhetherItAnswers = (): void => {
            if (unanswered >= OVERRUN_PINGS) { host.overrun(); return; }
            unanswered++;
            post({ t: 'ping' });
        };

        const answers = createAnswerGate();
        /** The calls whose answer the thread has not taken, by id. */
        const places = new Map<number, AnswerPlace>();
        const answer = async (id: number, name: string, args: string[]): Promise<void> => {
            const place = await answers.start(name);
            if (!place) return;
            places.set(id, place);
            let said: { json: string } | { error: string };
            try {
                said = { json: JSON.stringify((await host.call(name, args, place.taken)) ?? null) };
            } catch (err) {
                said = { error: err instanceof Error ? err.message : String(err) };
            }
            place.posted('json' in said ? said.json.length : said.error.length);
            post({ t: 'answer', id, ...said });
        };

        const onMessage = (m: FromThread): void => {
            if (ended) return;
            switch (m.t) {
                case 'started':
                    // process-local: watches this process's own thread; cleared when the run ends.
                    limit = setTimeout(() => { pings = setInterval(askWhetherItAnswers, PING_MS); }, job.timeoutMs);
                    return;
                case 'pong': unanswered = 0; return;
                case 'call': void answer(m.id, m.name, m.args); return;
                case 'took': places.get(m.id)?.took(); places.delete(m.id); return;
                case 'log': host.log(m.level, m.line, m.data); return;
                case 'finished': host.finished(); return;
                case 'teardown-failed':
                    console.warn('[extension-runtime] sandbox teardown failed; the module dies with this run:', m.message);
                    return;
                case 'done': end(m.reusable, () => resolve(m.json)); return;
                case 'failed': {
                    const err = new Error(m.message);
                    err.name = m.name;
                    if (m.stack) err.stack = m.stack;
                    end(m.reusable, () => reject(err));
                }
            }
        };
        // A worker's events fire outside the caller's async context; the snapshot puts the run's back.
        const inRunContext = AsyncLocalStorage.snapshot();
        worker.on('message', (m: FromThread) => inRunContext(onMessage, m));
        worker.on('error', (err) => end(false, () => reject(err)));
        worker.on('exit', () => end(false, () => reject(new Error('the sandbox thread ended before the run did'))));
        post({ t: 'run', job });
    });
}
