/**
 * @file src/services/extension/internal/host-byte-gate.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The one bound on what a run's host calls hold outside the sandbox at the same time
 *   (F-54b5ef2397). The bridge weighs each call by the characters of its arguments, and by what its
 *   answer will hold where that is large (a file read), before it copies a byte out of the sandbox.
 *   Calls whose weights fit in EXT_HOST_INFLIGHT_CHARS run together; a call past it waits its turn,
 *   first in first out, and the wait ends with the run. A call that is alone in flight always runs, so
 *   no single call the sandbox can hold is refused here. One script started 500 ctx.files.write calls
 *   with one 11 MB string, and the bridge held 500 host copies of it with an 8 MB buffer each before
 *   the first write settled.
 *
 *   This file imports nothing: the sandbox thread loads it (sandbox-thread-entry.ts), and everything
 *   the thread loads is added to the start of every run.
 * @structure EXT_HOST_INFLIGHT_CHARS · HostByteGate · hostCallWeight(name, argChars) · createHostByteGate(budget)
 * @usage
 *   const gate = createHostByteGate();   // one per run
 *   const release = await gate.acquire(hostCallWeight('__files_write', [12, 11_000_000, 2]));
 * @version-history
 *   2026-12-28 — The comment on the weight names where the other answers are bounded (answer-gate.ts).
 *   2026-12-26 — ctx.person.readFile weighs what ctx.files.read weighs.
 *   2026-12-22 — Initial: moved from host-bounds.ts, whose other imports the sandbox thread does not
 *     need. acquire() takes no signal: a run that is stopped ends with its thread.
 */

/**
 * The characters one run's host calls may hold in flight together: their arguments as the host
 * copied them, and the answer a file read builds. A legitimate 8 MB file write is about 11 million
 * characters of base64 and weighs twice that (the copy and the decoded buffer), so two or three such
 * writes run at once and the rest wait.
 */
export const EXT_HOST_INFLIGHT_CHARS = 64 * 1024 * 1024;

/**
 * What a ctx.files.read answer holds on the host while it is built: the bytes, their base64 and its
 * JSON, at the 8 MB a read may answer (MAX_EXT_FILE_BYTES in files.ts, which this file does not import).
 */
const FILE_READ_ANSWER_CHARS = 3 * 8 * 1024 * 1024;

export interface HostByteGate {
    /** Wait until `weight` fits; resolves with its release. */
    acquire(weight: number): Promise<() => void>;
}

/**
 * The weight of one host call: the characters of its arguments, doubled for a file write (the host
 * copy and the decoded buffer live together), plus the answer of a file read. Every other answer is
 * bounded in the node's thread (answer-gate.ts), and ctx.fetch by its own slots (host-bounds.ts).
 */
export function hostCallWeight(name: string, argChars: readonly number[]): number {
    const args = argChars.reduce((sum, n) => sum + n, 0);
    if (name === '__files_write') return 2 * args;
    if (name === '__files_read' || name === '__person_readFile') return args + FILE_READ_ANSWER_CHARS;
    return args;
}

/**
 * A FIFO gate on the weight of one run's host calls in flight. A call is admitted when its weight
 * fits beside what is in flight, or when nothing is in flight, so one call larger than the budget
 * still runs alone. Nothing is refused: a call past the budget waits until earlier ones settle.
 */
export function createHostByteGate(budget: number = EXT_HOST_INFLIGHT_CHARS): HostByteGate {
    let held = 0;
    const waiting: Array<{ weight: number; grant: () => void }> = [];
    const fits = (weight: number): boolean => held === 0 || held + weight <= budget;
    const pump = (): void => {
        while (waiting.length && fits(waiting[0].weight)) {
            const next = waiting.shift()!;
            held += next.weight;
            next.grant();
        }
    };
    const releaseOf = (weight: number): (() => void) => {
        let done = false;
        return () => { if (!done) { done = true; held -= weight; pump(); } };
    };
    return {
        acquire(weight) {
            const w = Math.max(0, weight);
            if (!waiting.length && fits(w)) { held += w; return Promise.resolve(releaseOf(w)); }
            return new Promise((resolve) => { waiting.push({ weight: w, grant: () => resolve(releaseOf(w)) }); });
        },
    };
}
