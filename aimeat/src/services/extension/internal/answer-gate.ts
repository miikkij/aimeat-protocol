/**
 * @file src/services/extension/internal/answer-gate.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The bound on what a run's host calls hold in the node while its sandbox thread is busy.
 *
 *   An answer is posted to the thread as a message, and the thread reads its messages only when the
 *   guest's code is not running. Until then every posted answer stays in the node's memory. The thread
 *   says when it has one (sandbox-thread.ts `took`), and a host call counts as in progress until then.
 *
 *   CALLS WAIT, NONE IS REFUSED. A call that reads stored content waits for one of STORED_READS places, and
 *   ctx.memory.search for the one place it has. Any other call starts at once: ctx.buy and ctx.ai.fn run
 *   long and together, and their number is the run's call budget. No call starts while the posted answers
 *   the thread has not read hold EXT_HOST_INFLIGHT_CHARS or more. Each kind waits in its own queue, first
 *   in first out, so one kind does not hold another back. ctx.fetch is not counted here: its slots
 *   (host-bounds.ts withFetchGate) are the operator's setting, and 0 there is no limit.
 *
 *   A WAIT ENDS WITH THE RUN. end() lets every held place go and drops the calls that have not started;
 *   nobody is left to read their answers.
 * @structure STORED_READS · AnswerPlace · AnswerGate · createAnswerGate(budget)
 * @usage
 *   const gate = createAnswerGate();                 // one per run
 *   const place = await gate.start('__memory_get');  // null: the run ended while the call waited
 *   place.posted(json.length); ... place.took();     // when the thread says it has the answer
 * @version-history
 *   v1.0.0 — 2026-12-28 — Initial (security review portion 86).
 */
import { EXT_HOST_INFLIGHT_CHARS } from './host-byte-gate.js';

/** Host calls of one run that read stored content and are in progress together. */
export const STORED_READS = 16;

/** The host calls that read stored content, whose answers can each hold a whole stored value or more. */
const STORED_READ_CALLS = new Set([
    '__memory_get', '__memory_get_versioned', '__memory_getPublic',
    '__person_get', '__person_getVersioned', '__person_read',
    '__ws_index', '__ws_get', '__ws_readRows', '__ws_readRow', '__dp_open', '__dp_rows',
]);
/** Bounded by the operator's own setting (host-bounds.ts), so neither counted nor held back here. */
const NOT_COUNTED = '__fetch';

/** One host call in progress. */
export interface AnswerPlace {
    /** Resolves when the thread has the answer, or when the run has ended. */
    readonly taken: Promise<void>;
    /** The answer was posted and holds this many characters until it is taken. */
    posted(chars: number): void;
    /** The thread has the answer. */
    took(): void;
}

export interface AnswerGate {
    /** Wait until this call may start. Null when the run ended first: the call is not made. */
    start(name: string): Promise<AnswerPlace | null>;
    /** The run has ended. */
    end(): void;
}

/** One queue: how many of its calls are in progress together, and the calls that wait. */
interface Lane { places: number; inProgress: number; waiting: Array<(place: AnswerPlace | null) => void> }
const laneOf = (places: number): Lane => ({ places, inProgress: 0, waiting: [] });

export function createAnswerGate(budget: number = EXT_HOST_INFLIGHT_CHARS): AnswerGate {
    let ended = false;
    /** Characters of posted answers the thread has not read. */
    let unread = 0;
    const reads = laneOf(STORED_READS), search = laneOf(1), other = laneOf(Number.POSITIVE_INFINITY);
    const lanes = [reads, search, other];
    const open = new Set<AnswerPlace>();

    const pump = (): void => {
        for (const lane of lanes) {
            while (lane.waiting.length && lane.inProgress < lane.places && unread < budget) {
                lane.inProgress++;
                lane.waiting.shift()!(placeIn(lane));
            }
        }
    };
    /** A place; `lane` is absent for a call that is not counted. */
    const placeIn = (lane?: Lane): AnswerPlace => {
        let chars = 0;
        let resolve: () => void = () => undefined;
        const taken = new Promise<void>(r => { resolve = r; });
        const place: AnswerPlace = {
            taken,
            posted(n) {
                if (!lane || !open.has(place)) return;
                chars = n;
                unread += n;
            },
            took() {
                if (!open.delete(place)) return;
                resolve();
                if (!lane) return;
                unread -= chars;
                lane.inProgress--;
                if (!ended) pump();
            },
        };
        open.add(place);
        return place;
    };

    return {
        start(name) {
            if (ended) return Promise.resolve(null);
            if (name === NOT_COUNTED) return Promise.resolve(placeIn());
            const lane = name === '__memory_search' ? search : STORED_READ_CALLS.has(name) ? reads : other;
            return new Promise(resolve => { lane.waiting.push(resolve); pump(); });
        },
        end() {
            ended = true;
            for (const place of [...open]) place.took();
            for (const lane of lanes) for (const drop of lane.waiting.splice(0)) drop(null);
        },
    };
}
