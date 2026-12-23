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
 *   for, and the new one begins when it has ended. Stop reaches the one that waits as well: it then
 *   begins as a stopped turn, which keeps the message and asks no model.
 * @structure RunningTurn · beginTurn(gaii, threadId) · stopTurn(gaii, threadId) · turnIsRunning(gaii, threadId)
 * @usage
 *   const turn = await beginTurn(gaii, threadId);
 *   if (!turn) return refuse(409);
 *   try { for await (const u of runChatTurn(deps, owner, threadId, text, turn.signal)) send(u); } finally { turn.end(); }
 * @version-history
 *   v1.0.1 — 2026-12-23 — Stop also reaches a message that waits for the stopped turn to end; it ran to its
 *     end and was paid (change prover of portion 42).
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
/** The turns that wait for a stopped one to end, by the same key. */
// process-local: a waiting turn is a request this process holds open
const waiting = new Map<string, Set<AbortController>>();

const keyOf = (gaii: string, threadId: string): string => `${gaii}:${threadId}`;

/** Wait for a turn that is ending. False when one is still being answered, or does not end in time. */
async function conversationIsFree(key: string): Promise<boolean> {
    const giveUpAt = Date.now() + STOPPED_WAIT_MS;
    for (let cur = running.get(key); cur; cur = running.get(key)) {
        const left = giveUpAt - Date.now();
        if (!(cur.abort.signal.aborted || cur.finishing) || left <= 0) return false;
        let timer: NodeJS.Timeout | undefined;
        await Promise.race([cur.ended, new Promise<void>((resolve) => { timer = setTimeout(resolve, left); })]);
        clearTimeout(timer);
    }
    return true;
}

/** Begin a turn, or null when this conversation has one that is still being answered. */
export async function beginTurn(gaii: string, threadId: string): Promise<RunningTurn | null> {
    const key = keyOf(gaii, threadId);
    const abort = new AbortController();
    if (running.has(key)) {
        const others = waiting.get(key) ?? new Set<AbortController>();
        waiting.set(key, others.add(abort));
        let free = true;
        // Asked again after the wait: another message that waited may have begun in the same moment.
        while (free && running.has(key)) free = await conversationIsFree(key);
        others.delete(abort);
        if (!others.size && waiting.get(key) === others) waiting.delete(key);
        if (!free) return null;
    }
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

/** Tell the running turn of this conversation to end, and one that waits for it. Whether there was one. */
export function stopTurn(gaii: string, threadId: string): boolean {
    const key = keyOf(gaii, threadId);
    const all = [running.get(key)?.abort, ...(waiting.get(key) ?? [])].filter((a) => a !== undefined);
    for (const a of all) a.abort();
    return all.length > 0;
}

/** Whether this conversation has a turn being answered now. */
export function turnIsRunning(gaii: string, threadId: string): boolean {
    return running.has(keyOf(gaii, threadId));
}
