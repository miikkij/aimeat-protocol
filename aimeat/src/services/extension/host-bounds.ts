/**
 * @file src/services/extension/host-bounds.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Bounds on the host memory one extension run can hold through its host calls. The
 *   sandbox's memory limit covers the guest only; an answer ctx.fetch reads is buffered in the
 *   node's own heap and off-heap memory until the call settles, and a script may start every one of
 *   its host calls at once without awaiting them.
 *
 *   FETCHES ARE QUEUED, NOT REFUSED. Many-source collectors start their fetches together, and they
 *   keep doing so: a run holds at most the operator's in-flight budget of answer buffers
 *   (extensions.fetch_inflight_mb, 128 MB by default; slots = that budget divided by the run's
 *   per-answer ceiling, at least one), and a call past the slots waits for one to free. The wait ends
 *   with the run's own deadline or teardown signal. With the defaults and the 4 MB ceiling a run has
 *   32 fetches in flight; with the 32 MB ceiling, 4. A budget of 0 is no limit: every call starts at once.
 *
 *   A PUBLIC READ BY OWNER NAME LOADS ONE ROW. ctx.memory.getPublic with a bare owner name resolves
 *   through that owner's agents; it listed every record of every agent under the key as a prefix,
 *   values included (every record at all for an empty key), and then kept the exact key.
 *   agentRecordByKey finds the holder from metadata and reads that one record.
 *
 *   EVERY HOST CALL PASSES ONE BYTE GATE PER RUN. The bridge (runtime.ts registerAsyncHostFn) weighs
 *   each call by the characters of its arguments, and by what its answer will hold where that is
 *   large (a file read), before it copies a byte out of the sandbox. Calls whose weights fit in
 *   EXT_HOST_INFLIGHT_CHARS run together; a call past it waits its turn, first in first out, and the
 *   wait ends with the run's deadline, its caller's abort or its teardown. A call that is alone in
 *   flight always runs, so no single call the sandbox can hold is refused here. One script started
 *   500 ctx.files.write calls with one 11 MB string, and the bridge held 500 host copies of it with
 *   an 8 MB buffer each before the first write settled (F-54b5ef2397).
 * @structure EXT_FETCH_INFLIGHT_BYTES · createFetchGate(capBytes, budgetMb) · withFetchGate(gate, fetch) ·
 *   agentRecordByKey(storage, owner, key) · EXT_HOST_INFLIGHT_CHARS · HostByteGate ·
 *   createHostByteGate(budget) · hostCallWeight(name, argChars)
 * @usage const gate = createFetchGate(deps.capabilities.fetchMaxBytes, config.extensionFetchInflightMb);
 *   ctx.fetch = withFetchGate(gate, async (url, opts, host) => { ... });
 *   const hostGate = createHostByteGate();   // one per run, in runInSandbox
 *   const release = await hostGate.acquire(hostCallWeight('__files_write', [12, 11_000_000, 2]), signal);
 * @version-history
 *   2026-12-18 — createHostByteGate and hostCallWeight: one in-flight bound per run on what every host
 *     call copies out of the sandbox and reads into its answer (F-54b5ef2397).
 *   v1.1.0 — 2026-10-25 — The in-flight budget is the operator setting extensions.fetch_inflight_mb
 *     (createFetchGate's budgetMb), 0 being no limit; EXT_FETCH_INFLIGHT_BYTES stays as its default
 *     (secaudit2026oct22, lead 782).
 *   v1.0.0 — 2026-10-25 — Initial (secaudit2026oct22).
 */
import type { Storage, MemoryRecord } from '../../storage/interface.js';
import { OUTBOUND_READ_MAX_BYTES } from '../../utils/read-capped.js';
import { EXT_FETCH_INFLIGHT_MB_DEFAULT } from '../../config/extension-load.js';

/** The most answer bytes one run's fetches may hold in flight together when the setting is absent. */
export const EXT_FETCH_INFLIGHT_BYTES = EXT_FETCH_INFLIGHT_MB_DEFAULT * 1024 * 1024;

export interface FetchGate {
    /** Fetches this run may have in flight at once. */
    readonly slots: number;
    /** Wait for a slot; resolves with its release. Rejects when `signal` aborts while waiting. */
    acquire(signal?: AbortSignal): Promise<() => void>;
}

/**
 * A FIFO gate sized so `slots` answers of `capBytes` (the run's per-answer ceiling) fit in `budgetMb`
 * megabytes (extensions.fetch_inflight_mb; EXT_FETCH_INFLIGHT_BYTES when absent). A budget of 0 is
 * no limit: every call gets a slot at once.
 */
export function createFetchGate(capBytes: number = OUTBOUND_READ_MAX_BYTES, budgetMb?: number): FetchGate {
    const budgetBytes = typeof budgetMb === 'number' && Number.isFinite(budgetMb) && budgetMb >= 0
        ? budgetMb * 1024 * 1024 : EXT_FETCH_INFLIGHT_BYTES;
    const slots = budgetBytes === 0 ? Number.POSITIVE_INFINITY : Math.max(1, Math.floor(budgetBytes / Math.max(1, capBytes)));
    let inFlight = 0;
    const waiting: Array<() => void> = [];
    const release = (): void => {
        const next = waiting.shift();
        if (next) next(); else inFlight--;
    };
    return {
        slots,
        acquire(signal) {
            if (signal?.aborted) return Promise.reject(signal.reason);
            if (inFlight < slots) { inFlight++; return Promise.resolve(once(release)); }
            return new Promise((resolve, reject) => {
                const grant = (): void => { signal?.removeEventListener('abort', onAbort); resolve(once(release)); };
                const onAbort = (): void => {
                    const i = waiting.indexOf(grant);
                    if (i >= 0) waiting.splice(i, 1);
                    reject(signal!.reason);
                };
                waiting.push(grant);
                signal?.addEventListener('abort', onAbort, { once: true });
            });
        },
    };
}

function once(fn: () => void): () => void {
    let done = false;
    return () => { if (!done) { done = true; fn(); } };
}

/** `fetch` behind `gate`: the slot is held from the request until the answer has been read. */
export function withFetchGate<F extends (url: string, opts?: never, host?: { signal?: AbortSignal }) => Promise<unknown>>(
    gate: FetchGate, fetch: F,
): F {
    const call = fetch as unknown as (url: string, opts: unknown, host?: { signal?: AbortSignal }) => Promise<unknown>;
    return (async (url: string, opts: unknown, host?: { signal?: AbortSignal }) => {
        const release = await gate.acquire(host?.signal);
        try { return await call(url, opts, host); } finally { release(); }
    }) as unknown as F;
}

/**
 * The characters one run's host calls may hold in flight together: their arguments as the host
 * copied them, and the answer a file read builds. A legitimate 8 MB file write is about 11 million
 * characters of base64 and weighs twice that (the copy and the decoded buffer), so two or three such
 * writes run at once and the rest wait.
 */
export const EXT_HOST_INFLIGHT_CHARS = 64 * 1024 * 1024;

/**
 * What a ctx.files.read answer holds on the host while it is built: the bytes, their base64 and its
 * JSON, at the 8 MB a read may answer (MAX_EXT_FILE_BYTES in files.ts, which this file does not
 * import: the runtime reads this file, and files.ts brings the storage and classification modules).
 */
const FILE_READ_ANSWER_CHARS = 3 * 8 * 1024 * 1024;

export interface HostByteGate {
    /** Wait until `weight` fits; resolves with its release. Rejects when `signal` aborts while waiting. */
    acquire(weight: number, signal?: AbortSignal): Promise<() => void>;
    /** Weight in flight now (for tests and the teardown log). */
    inFlight(): number;
}

/**
 * The weight of one host call: the characters of its arguments, doubled for a file write (the host
 * copy and the decoded buffer live together), plus the answer of a file read. Every other answer is
 * either small or bounded by its own gate (ctx.fetch, ctx.memory.search).
 */
export function hostCallWeight(name: string, argChars: readonly number[]): number {
    const args = argChars.reduce((sum, n) => sum + n, 0);
    if (name === '__files_write') return 2 * args;
    if (name === '__files_read') return args + FILE_READ_ANSWER_CHARS;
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
    const releaseOf = (weight: number): (() => void) => once(() => { held -= weight; pump(); });
    return {
        inFlight: () => held,
        acquire(weight, signal) {
            if (signal?.aborted) return Promise.reject(signal.reason);
            const w = Math.max(0, weight);
            if (!waiting.length && fits(w)) { held += w; return Promise.resolve(releaseOf(w)); }
            return new Promise((resolve, reject) => {
                const entry = {
                    weight: w,
                    grant: (): void => { signal?.removeEventListener('abort', onAbort); resolve(releaseOf(w)); },
                };
                const onAbort = (): void => {
                    const i = waiting.indexOf(entry);
                    if (i >= 0) waiting.splice(i, 1);
                    reject(signal!.reason);
                    pump();
                };
                waiting.push(entry);
                signal?.addEventListener('abort', onAbort, { once: true });
            });
        },
    };
}

/**
 * The record under exactly `key` of the first of `owner`'s agents that holds one, in the order
 * getAgentsByOwner gives, whatever its visibility (the caller decides what may leave). Metadata
 * finds the holders; only their record is read.
 */
export async function agentRecordByKey(storage: Storage, owner: string, key: string): Promise<MemoryRecord | null> {
    if (!key) return null;
    const agents = await storage.getAgentsByOwner(owner);
    if (!agents.length) return null;
    const metas = await storage.listMemoryMetaForOwners(agents.map(a => a.gaii), { prefix: key });
    const holders = new Set(metas.filter(m => m.key === key).map(m => m.ownerGaii));
    for (const agent of agents) {
        if (!holders.has(agent.gaii)) continue;
        const record = await storage.getMemory(agent.gaii, key);
        if (record) return record;
    }
    return null;
}
