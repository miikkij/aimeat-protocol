/**
 * @file src/services/chat/turns.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The turns being answered now: at most one per conversation, and how each is stopped.
 *
 *   Until 2026-12-23 the chat route kept a set and a map, and wrote both without a look at what was
 *   there. A second turn of a running conversation replaced the first one's stopper, so Stop reached
 *   only the last turn, and one account could start any number of turns at once (security review
 *   portion 42, F-3e156d3403). Deleting a conversation left its turn running and paid
 *   (F-9a53dc25c2).
 *
 *   STOP, THEN A NEW MESSAGE. The page lets go of the turn as soon as the person presses Stop, and
 *   they may write again before the agent has ended. A turn that was told to stop is therefore waited
 *   for, and the new one begins when it has ended.
 * @structure RunningTurn · beginTurn(gaii, threadId) · stopTurn(gaii, threadId) · turnIsRunning(gaii, threadId)
 * @usage
 *   const turn = await beginTurn(gaii, threadId);
 *   if (!turn) return refuse(409);
 *   try { for await (const u of runChatTurn(deps, owner, threadId, text, turn.signal)) send(u); } finally { turn.end(); }
 * @version-history
 *   v1.0.0 — 2026-12-23 — Moved out of routes/chat.ts, with one turn per conversation (security review
 *     portion 42).
 */

/** One turn of one conversation, held until end() is called. */
export interface RunningTurn {
    /** Fires when the person stops the turn, or deletes its conversation. */
    signal: AbortSignal;
    /** The last event went out and the answer is being saved: the next turn waits for that rather than being refused. */
    finishing(): void;
    /** The turn is over; called once, in a finally block. */
    end(): void;
}

interface Entry { abort: AbortController; ended: Promise<void>; finishing: boolean }

/** How long a new turn waits for a stopped one to end. The agent gets 15 s to obey (session.ts). */
const STOPPED_WAIT_MS = 30_000;

/** The running turns by `<owner identity>:<thread id>`. */
// process-local: the agent process that answers a turn is a child of this process, and only this one can stop it
const running = new Map<string, Entry>();

const keyOf = (gaii: string, threadId: string): string => `${gaii}:${threadId}`;

/** Begin a turn, or null when this conversation has one that is still being answered. */
export async function beginTurn(gaii: string, threadId: string): Promise<RunningTurn | null> {
    const key = keyOf(gaii, threadId);
    const giveUpAt = Date.now() + STOPPED_WAIT_MS;
    for (let cur = running.get(key); cur; cur = running.get(key)) {
        const left = giveUpAt - Date.now();
        if (!(cur.abort.signal.aborted || cur.finishing) || left <= 0) return null;
        let timer: NodeJS.Timeout | undefined;
        await Promise.race([cur.ended, new Promise<void>((resolve) => { timer = setTimeout(resolve, left); })]);
        clearTimeout(timer);
    }
    const abort = new AbortController();
    let settle: () => void = () => undefined;
    const entry: Entry = { abort, ended: new Promise<void>((resolve) => { settle = resolve; }), finishing: false };
    running.set(key, entry);
    return {
        signal: abort.signal,
        finishing: () => { entry.finishing = true; },
        end: () => {
            if (running.get(key) === entry) running.delete(key);
            settle();
        },
    };
}

/** Tell the running turn of this conversation to end. Whether there was one. */
export function stopTurn(gaii: string, threadId: string): boolean {
    const cur = running.get(keyOf(gaii, threadId));
    cur?.abort.abort();
    return !!cur;
}

/** Whether this conversation has a turn being answered now. */
export function turnIsRunning(gaii: string, threadId: string): boolean {
    return running.has(keyOf(gaii, threadId));
}
