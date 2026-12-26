/**
 * @file src/services/chat/threads.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Where a chat conversation lives: the person's own memory, under `chat.`.
 *
 *   Goose keeps its own session store, and it is a cache. The conversation is the person's, so the
 *   record here is the truth: if the agent process is replaced, restarted or swapped for a different
 *   engine entirely, the conversation survives.
 *
 *   The shape is chosen against a ceiling that is easy to walk into. A memory namespace holds 1000
 *   keys, and five conversations a day is 1825 keys a year, so one key per conversation forever is
 *   the wrong shape. Live conversations get a key each, because a person opens one at a time and
 *   expects to find it; older ones roll into one record per month. The same rule the node applies to
 *   anything that writes on a schedule: if keys per day times 365 exceeds 1000, the shape is wrong.
 * @structure
 *   - ChatThread / ChatTurn — the record
 *   - createThread() · appendTurn() · readThread() · listThreads() · archiveOverflow()
 *   - chatToolCopy() · CHAT_TOOL_COPY_NOTE — whether goose keeps its own copy after a delete
 *   - accountChatToolCopy() · erasedChatNote() — the same for the erasure of a whole account
 *   - showThread() · showThreads() — the same reads for a caller, through the classification check
 * @usage
 *   const thread = await createThread(storage, config, gaii, 'Pong');
 *   await appendTurn(storage, gaii, thread.id, { role: 'user', text: 'build me pong' }, { maxKb: config.memoryMaxValueSizeKb });
 *   const shown = await showThreads(storage, readerFor({ storage, config }, req.auth));
 * @version-history
 *   v1.4.2 — 2026-12-26 — The comment of chatToolCopy says when goose's copy goes on the shared key: a
 *     delete or an erasure ends that process after its turns (security review U5 decision 6,
 *     F-33a6bbc058). The two notes stay true as they are; no code change.
 *   v1.4.1 — 2026-12-24 — The notes say that goose's copy goes when its process ends (goose/process-store.ts).
 *   v1.4.0 — 2026-12-23 — Security review portion 42. A turn and a goose session are written on the
 *     version that was read, and never into a conversation that was deleted (F-6a77494eb4). A
 *     conversation keeps the bytes one memory value may hold, its newest turns, and a month's archive
 *     goes on in a second record when the first is full (F-5572626f9b). The erasure of an account says
 *     that goose keeps its copy, as the delete of one conversation does.
 *   v1.3.0 — 2026-10-29 — chatToolCopy(): a deleted conversation the chat tool has seen leaves its copy
 *     in goose's own store, which the node cannot delete with certainty, and the delete answer says so
 *     (secaudit2026oct26 round 8c, goose-chat-config.goose-root-retains-conversations-and-live-mcp-tokens).
 *   v1.2.0 — 2026-10-19 — archiveOverflow appends to the month record on its version (updateRecord),
 *     and a conversation already in it is not added again (wish-ei-atomisen-kirjoituksen-107-avointa-kohtaa-korjataan-raha-j).
 *   v1.1.0 — 2026-09-29 — TARGET-082 V4: showThread and showThreads, which pass the conversation
 *     records through the caller's ContentReader (presentMemories) before a turn or a title is
 *     returned. readThread and listThreads stay for the node's own read-to-update (appendTurn,
 *     setGooseSession, archiveOverflow, the chat session) and for existence checks.
 *   v1.0.0 — 2026-08-16 — Initial.
 */
import { randomBytes } from 'node:crypto';
import type { AimeatConfig } from '../../config.js';
import type { Storage } from '../../storage/interface.js';
import { logger } from '../../utils/logger.js';
import type { ContentReader } from '../classification/reader.js';
import { presentMemories, presentMemory } from '../classification/present-memory.js';
import { updateMemoryRecord, updateRecord, UNCHANGED } from '../record-cas.js';

/** One thing said, by either side, with whatever the agent did while saying it. */
export interface ChatTurn {
    role: 'user' | 'agent';
    text: string;
    at: string;
    /** Compact record of the tool calls this turn made, for the work log. */
    tools?: Array<{ title: string; status: string }>;
    /** The things this turn produced, as the page draws them: a page, an app, an image, a record.
     *  Kept ON the turn so reopening the conversation still hands them over — a card that existed
     *  only in the live stream is a link the person had one chance to click. */
    cards?: Array<{ kind: string; title: string; url?: string; image?: string; ref?: string }>;
    /** Which model answered. Shown per turn, so "quality may vary" is checkable. */
    model?: string;
    /** Storage keys of what the person attached, so the conversation still shows them when it is
     *  reopened. Keys, never bytes: the record is read on every list. */
    attachments?: string[];
    /** The name this field had for a day. Read on old records, written on none. */
    images?: string[];
}

export interface ChatThread {
    id: string;
    title: string;
    createdAt: string;
    updatedAt: string;
    /** goose's own session id, if one is currently attached. A cache: the turns are the truth. */
    gooseSessionId?: string;
    turns: ChatTurn[];
}

const LIVE_PREFIX = 'chat.thread.';
const ARCHIVE_PREFIX = 'chat.archive.';

/** How many conversations stay open before the oldest rolls into the month's archive. */
const MAX_LIVE_THREADS = 50;
/**
 * How much of one conversation is kept: this many turns, and the bytes one memory value may hold
 * (`quota.memory_max_value_size_kb`). The storage itself refuses no size, so both are kept here.
 * The oldest turns go first and the newest one always stays; goose does its own compaction for what
 * the model sees.
 */
const MAX_TURNS_PER_THREAD = 400;
/** The size of one memory value on a node that sets none (config.ts memoryMaxValueSizeKb). */
const DEFAULT_VALUE_KB = 1024;

const liveKey = (id: string) => `${LIVE_PREFIX}${id}`;
/** The month's archive record. A month past the value size goes on in `<month>.2`, `<month>.3` and so on. */
const archiveKey = (month: string, part: number) => `${ARCHIVE_PREFIX}${month}${part > 1 ? `.${part}` : ''}`;
const monthOf = (iso: string) => iso.slice(0, 7);
const bytesOf = (value: unknown): number => Buffer.byteLength(JSON.stringify(value), 'utf8');
/** What the record of a live conversation is written with, beside its value. */
const LIVE_RECORD = { visibility: 'private' as const, tags: ['chat', 'thread'], ttlHours: null };

/** Start a conversation. The title is a placeholder until the first turn gives it a better one. */
export async function createThread(
    storage: Storage, config: AimeatConfig, gaii: string, title = 'New chat',
): Promise<ChatThread> {
    const now = new Date().toISOString();
    const thread: ChatThread = {
        id: randomBytes(9).toString('base64url'),
        title, createdAt: now, updatedAt: now, turns: [],
    };
    await updateMemoryRecord(storage, gaii, liveKey(thread.id), () => ({ ...LIVE_RECORD, value: thread }));
    await archiveOverflow(storage, config, gaii);
    return thread;
}

/**
 * Change one live conversation on the version that was read, and only while it is there: a turn that
 * lands beside another keeps both, and a conversation the person deleted is never written again
 * (security review portion 42, F-6a77494eb4). `change` may run more than once. Null when it is gone.
 */
async function changeThread(
    storage: Storage, gaii: string, id: string, change: (thread: ChatThread) => ChatThread,
): Promise<ChatThread | null> {
    const written = await updateMemoryRecord(storage, gaii, liveKey(id), (rec) => {
        const thread = (rec?.value as ChatThread | undefined) ?? null;
        return thread ? { ...LIVE_RECORD, value: change(thread) } : UNCHANGED;
    });
    return (written?.value as ChatThread | undefined) ?? null;
}

/**
 * One conversation as stored, for the node's own read-to-update and for an existence check. What is
 * returned to a caller goes through showThread.
 */
export async function readThread(
    storage: Storage, gaii: string, id: string,
): Promise<ChatThread | null> {
    const rec = await threadRecord(storage, gaii, id);
    return (rec?.value as ChatThread | undefined) ?? null;
}

/** The stored record of one live conversation; the one read readThread and showThread share. */
const threadRecord = (storage: Storage, gaii: string, id: string) => storage.getMemory(gaii, liveKey(id));
/** The stored records of every live conversation; the one read listThreads and showThreads share. */
const threadRecords = (storage: Storage, gaii: string) => storage.listMemory(gaii, { prefix: LIVE_PREFIX });

const threadsOf = (records: ReadonlyArray<{ value: unknown }>): ChatThread[] => records
    .map((r) => r.value as ChatThread)
    .filter((t): t is ChatThread => !!t && typeof t.id === 'string')
    .sort((a, b) => (b.updatedAt ?? '').localeCompare(a.updatedAt ?? ''));

/** Every live conversation, newest first, as stored: for the node's own archive roll-over. */
export async function listThreads(storage: Storage, gaii: string): Promise<ChatThread[]> {
    return threadsOf(await threadRecords(storage, gaii));
}

/** One conversation of the reader's own, or null when it is absent or the reader may not see it. */
export async function showThread(storage: Storage, reader: ContentReader, id: string): Promise<ChatThread | null> {
    const rec = await threadRecord(storage, reader.identity, id);
    const shown = rec ? await presentMemory(reader, rec) : null;
    return (shown?.value as ChatThread | undefined) ?? null;
}

/** The reader's live conversations it may see, newest first. */
export async function showThreads(storage: Storage, reader: ContentReader): Promise<ChatThread[]> {
    return threadsOf(await presentMemories(reader, await threadRecords(storage, reader.identity)));
}

/**
 * Attach (or forget) the goose session a conversation is currently running on. False when the
 * conversation is gone, so the caller ends the session it just opened (services/chat/session.ts).
 */
export async function setGooseSession(
    storage: Storage, gaii: string, id: string, gooseSessionId: string | undefined,
): Promise<boolean> {
    return !!await changeThread(storage, gaii, id,
        (thread) => ({ ...thread, gooseSessionId, updatedAt: new Date().toISOString() }));
}

/**
 * The turns that fit `room` bytes beside the rest of the record, newest first to be kept: the oldest
 * go, and the newest one always stays.
 */
function turnsThatFit(thread: ChatThread, room: number): ChatTurn[] {
    let left = room - bytesOf({ ...thread, turns: [] });
    let from = thread.turns.length;
    while (from > 0) {
        left -= bytesOf(thread.turns[from - 1]) + 1;
        if (left < 0 && from < thread.turns.length) break;
        from--;
    }
    return from ? thread.turns.slice(from) : thread.turns;
}

/**
 * Add one turn. Returns the thread as stored, or null when the conversation is gone.
 *
 * The first thing a person says becomes the title, because a list of conversations all called "New
 * chat" is a list nobody can use.
 *
 * The oldest turns go when the conversation is past MAX_TURNS_PER_THREAD or past `maxKb`, the size of
 * one memory value. A conversation stored before it was measured may be larger than that: it keeps
 * the size it has and does not grow, so no stored conversation is cut down by a new message
 * (security review portion 42, F-5572626f9b).
 */
export async function appendTurn(
    storage: Storage, gaii: string, id: string, turn: ChatTurn, opts: { maxKb?: number } = {},
): Promise<ChatThread | null> {
    const maxBytes = (opts.maxKb || DEFAULT_VALUE_KB) * 1024;
    let dropped = 0;
    const written = await changeThread(storage, gaii, id, (stored) => {
        const thread: ChatThread = { ...stored, turns: [...stored.turns, turn].slice(-MAX_TURNS_PER_THREAD), updatedAt: turn.at };
        if (thread.title === 'New chat' && turn.role === 'user' && turn.text.trim()) {
            thread.title = turn.text.trim().slice(0, 60);
        }
        thread.turns = turnsThatFit(thread, Math.max(maxBytes, bytesOf(stored)));
        dropped = stored.turns.length + 1 - thread.turns.length;
        return thread;
    });
    if (dropped > 0) logger.info(`[chat] thread ${id}: dropped ${dropped} oldest turn(s) to stay under the value ceiling`);
    return written;
}

/** Throw a conversation away entirely. */
export async function deleteThread(storage: Storage, gaii: string, id: string): Promise<void> {
    await storage.deleteMemory(gaii, liveKey(id));
}

/**
 * Whether the chat tool (goose) can still have its own copy of a conversation when the node deletes it.
 *
 * A goose process keeps its sessions and logs in a folder of its own, in a format that is goose's and
 * that this node has no call to delete one conversation from. The node deletes the whole folder when
 * the process ends (services/goose/process-store.ts), which can be after this delete: a person's own
 * process ends after its idle time, and the shared-key process, which a delete or an erasure of a
 * conversation it ran ends, after its turns in flight (services/chat/session.ts endChatSession,
 * retireSharedChatProcess). A thread only
 * knows its current goose session, not the ones a reset left behind, and goose's logs carry what was
 * sent. So the answer is `kept` for a conversation the chat tool has seen (a turn, or a goose session),
 * with the note that says when the copy goes, and `none` for one it never saw.
 */
export function chatToolCopy(thread: Pick<ChatThread, 'turns' | 'gooseSessionId'>): 'kept' | 'none' {
    return thread.turns.length > 0 || !!thread.gooseSessionId ? 'kept' : 'none';
}

/** What the delete answer says when the chat tool can still have its copy. */
export const CHAT_TOOL_COPY_NOTE = 'The conversation is deleted from your AIMEAT. The chat tool that answered in it keeps its own copy of the conversation text in a temporary folder on this server while it runs; AIMEAT deletes that folder when the chat tool stops, which is some time after the last chat message or when the server restarts.';

/** The deletion log line of an account erasure (services/owner/erasure.ts) whose conversations left such a copy. */
const COPY_LOG_LINE = 'chat_tool_copy:kept';

/** That line, when the account has a conversation the chat tool has seen; read before the erasure deletes them. */
export async function accountChatToolCopy(storage: Storage, gaii: string): Promise<string | null> {
    if ((await storage.listMemory(gaii, { prefix: ARCHIVE_PREFIX })).length) return COPY_LOG_LINE;
    return (await listThreads(storage, gaii)).some((t) => chatToolCopy({ ...t, turns: t.turns ?? [] }) === 'kept') ? COPY_LOG_LINE : null;
}

/** The `note` of an erasure's answer when the chat tool keeps its copy, else nothing. */
export function erasedChatNote(deletionLog: readonly string[]): { note?: string } {
    return deletionLog.includes(COPY_LOG_LINE)
        ? { note: 'The account is erased from this AIMEAT. The chat tool that answered in its conversations keeps its own copy of their text in a temporary folder on this server while it runs; AIMEAT deletes that folder when the chat tool stops, which is some time after the last chat message or when the server restarts.' }
        : {};
}

/** Put one conversation into the first record of its month that has room for it, unless one holds it already. */
async function archiveThread(storage: Storage, gaii: string, thread: ChatThread, maxBytes: number): Promise<void> {
    const month = monthOf(thread.updatedAt ?? thread.createdAt ?? new Date().toISOString());
    const size = bytesOf(thread);
    for (let part = 1; ; part++) {
        let full = false;
        // On the month record's version: a conversation another roll-over archived into the same
        // month meanwhile stays, and one it already archived is not added twice.
        await updateRecord(storage, gaii, archiveKey(month, part),
            (v) => ({ threads: (v as { threads?: ChatThread[] } | undefined)?.threads ?? [] }),
            (bundle) => {
                full = false;
                if (bundle.threads.some((t) => t?.id === thread.id)) return UNCHANGED;
                // A record that holds nothing yet takes the conversation whatever its size.
                full = bundle.threads.length > 0 && bytesOf(bundle) + size + 1 > maxBytes;
                return full ? UNCHANGED : { threads: [...bundle.threads, thread] };
            },
            { tag: 'chat', tags: ['chat', 'archive'], visibility: 'private' });
        if (!full) return;
    }
}

/**
 * Roll the oldest conversations into the month they belong to, once there are more open than the
 * ceiling allows.
 *
 * Archived conversations stay readable — they are one record per month rather than one each — and
 * the key count stops growing with use, which is the whole point. A month's record holds what one
 * memory value may hold; the next conversation of that month then starts the month's next record.
 */
export async function archiveOverflow(
    storage: Storage, config: AimeatConfig, gaii: string,
): Promise<number> {
    const max = Math.max(1, config.chatMaxLiveThreads);
    const threads = await listThreads(storage, gaii);
    if (threads.length <= max) return 0;

    const overflow = threads.slice(max);
    let archived = 0;
    for (const thread of overflow) {
        await archiveThread(storage, gaii, thread, (config.memoryMaxValueSizeKb || DEFAULT_VALUE_KB) * 1024);
        await storage.deleteMemory(gaii, liveKey(thread.id));
        archived++;
    }
    if (archived > 0) logger.info(`[chat] archived ${archived} conversation(s) for ${gaii}`);
    return archived;
}

export { MAX_LIVE_THREADS, MAX_TURNS_PER_THREAD, LIVE_PREFIX, ARCHIVE_PREFIX };
