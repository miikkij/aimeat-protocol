/**
 * @file src/services/task/outcome.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What a finished task actually produced, in one place, for every door that reports a
 *   task.
 *
 *   THE HOLE THIS CLOSES, and it was found by a crew rather than by us. A task-runner completed a
 *   real job in 104 seconds, the task went to `done`, and the answer could not be read back from
 *   anywhere: `aimeat_task_get` returns fifteen fields and not one of them is the output. The
 *   completion MESSAGE — the agent's own sentence about what it did — is written to the 'completed'
 *   event and nowhere else, and `deliverableKey` is on the record but was never returned. So the
 *   caller saw `status: "done"` and had to already know that a second, differently-shaped endpoint
 *   exists before it could find out what happened. A finished task whose result nobody can reach is
 *   indistinguishable from one that produced nothing.
 *
 *   WHY NOT A NEW COLUMN. The two facts already exist: the sentence is on the terminal event, the
 *   pointer is on the record. A `completionMessage` column would be a third copy of something
 *   stored twice, on both providers, with a migration — to fix a READ. The read is what was broken.
 *
 *   The deliverable is returned as an ADDRESS, not as content. It is a memory key under the agent's
 *   own namespace and may be any size; a task read that inlined it would make every listing as
 *   expensive as its largest output.
 * @structure taskOutcome() — the terminal event plus the deliverable pointer, or null while running
 * @usage
 *   import { taskOutcome } from './outcome.js';
 *   const outcome = await taskOutcome(storage, task);   // null unless done/failed/declined
 * @version-history
 *   2026-12-26 — `shared_with` names a place only while the task's owner is an active member of its
 *     organism; otherwise it holds the ids (security review portion 79, lead 5).
 *   v1.2.1 — 2026-12-26 — The terminal event is looked for from the last page of events back (up to
 *     four pages), so a task with more than 50 events names its completion message (security review
 *     portion 70, note of unit u013).
 *   v1.2.0 — 2026-10-11 — `shared_with` on the read of one task (`withPlace`): the workspaces the
 *     result is shared with, by name.
 *   v1.1.0 — 2026-10-04 — A declined task has an outcome too: state 'declined', and the agent's
 *     reason from the 'declined' event as the message.
 *   v1.0.0 — 2026-08-16 — Initial. Reported by crewaimeat-dev against aimeat-crewai 0.20.0: a
 *     completed task-runner leaves its output where the caller cannot read it.
 */
import type { Storage, AgentTaskRecord, AgentTaskEventRecord } from '../../storage/interface.js';
import { activeOrganismsOf, placeNames } from '../agent/ties.js';
import { localAccountName } from '../../utils/gaii.js';

/** What a finished task produced. Null while it is still running — an unfinished task has no
 *  outcome, and reporting an empty one would read as "finished with nothing". */
export interface TaskOutcome {
    /** 'done', 'failed' or 'declined' — the task's end status. */
    state: 'done' | 'failed' | 'declined';
    /** The agent's own sentence about what it did, from the terminal event. For a declined task, the
     *  reason the agent gave for refusing. */
    message: string;
    at: string;
    /** Memory key under the AGENT's namespace where the deliverable was published, when one was
     *  named. The pointer, never the content: an output may be megabytes. */
    deliverable_key?: string;
    /** A ready-to-follow address for that key, so a caller does not have to assemble one. */
    deliverable_url?: string;
    /**
     * The workspaces the result is shared with, when it is (services/agent/workplace.ts shares a
     * finished task's result with the workspace the owner named). Only on a read that asked for
     * it with `withPlace`, because it costs a memory read and a name lookup per task; absent when
     * the result is private, public, or was not found.
     */
    shared_with?: Array<{ organism_id: string; organism_name: string; workspace_id: string; workspace_name: string }>;
}

/** The result record of a finished task: the key it named, else the first record tagged with it. */
async function resultRecord(storage: Storage, task: AgentTaskRecord) {
    if (task.deliverableKey) {
        const named = await storage.getMemory(task.agentGaii, task.deliverableKey);
        if (named) return named;
    }
    return (await storage.listMemory(task.agentGaii, { tags: [`task:${task.id}`] }))[0] ?? null;
}

/**
 * Where a finished task's result is shared, with names; empty when it is not shared with a workspace. A
 * place the owner is no longer an active member of is named by its ids: the sharing still holds, and the
 * names are its members' to read (services/agent/ties.ts).
 */
async function sharedWith(storage: Storage, task: AgentTaskRecord): Promise<NonNullable<TaskOutcome['shared_with']>> {
    const rec = await resultRecord(storage, task);
    if (!rec || rec.visibility !== 'workspace' || !rec.workspaceRef) return [];
    const refs = rec.workspaceRef.split(/\s+/).filter(Boolean).map(ref => {
        const slash = ref.indexOf('/');
        return { organism_id: ref.slice(0, slash), workspace_id: ref.slice(slash + 1) };
    }).filter(r => r.organism_id && r.workspace_id);
    const memberOf = await activeOrganismsOf(storage, localAccountName(task.ownerGaii));
    const names = await placeNames(storage, refs.filter(r => memberOf.has(r.organism_id)));
    return refs.map(r => ({
        ...r,
        organism_name: names.org.get(r.organism_id) ?? r.organism_id,
        workspace_name: names.ws.get(`${r.organism_id}::${r.workspace_id}`) ?? r.workspace_id,
    }));
}

const TERMINAL = new Set(['completed', 'failed', 'declined']);
/** Events read per page. */
const EVENTS_PAGE = 50;
/** The most pages read back from the newest: a terminal event this far from the end is not looked for. */
const EVENT_PAGES_BACK = 4;

/**
 * The newest terminal event of a task. listTaskEvents orders oldest-first, so the pages are read from
 * the last one back: a task with more than one page of events has its completion on a later page
 * than the first (until 2026-12-26 only the first 50 events were read).
 */
async function latestTerminalEvent(storage: Storage, taskId: string): Promise<AgentTaskEventRecord | undefined> {
    const first = await storage.listTaskEvents(taskId, { page: 1, perPage: EVENTS_PAGE });
    const pages = Math.max(1, Math.ceil(first.total / EVENTS_PAGE));
    for (let page = pages; page >= Math.max(1, pages - EVENT_PAGES_BACK + 1); page--) {
        const { events } = page === 1 ? first : await storage.listTaskEvents(taskId, { page, perPage: EVENTS_PAGE });
        const found = [...events].reverse().find(e => TERMINAL.has(e.type));
        if (found) return found;
    }
    return undefined;
}

/**
 * The outcome of a task, or null if it has not finished.
 *
 * Reads the events newest-first and takes the first terminal one, so a task that was completed,
 * reopened and completed again reports the LATEST completion rather than the first — which is what
 * "what happened" means to whoever is asking.
 */
export async function taskOutcome(
    storage: Storage, task: AgentTaskRecord,
    /** `withPlace`: also say which workspaces the result is shared with. For the read of ONE task. */
    opts: { withPlace?: boolean } = {},
): Promise<TaskOutcome | null> {
    if (task.status !== 'done' && task.status !== 'failed' && task.status !== 'declined') return null;
    const shared = opts.withPlace && task.status === 'done' ? await sharedWith(storage, task) : [];

    const terminal = await latestTerminalEvent(storage, task.id);

    return {
        state: task.status,
        // A task can reach a terminal state without a terminal event — an owner-side cancel, an
        // older record from before the event existed. Saying so beats an empty string that reads
        // like an agent who had nothing to report.
        message: terminal?.message ?? '(no completion message was recorded)',
        at: terminal?.timestamp ?? task.completedAt ?? task.updatedAt,
        ...(task.deliverableKey ? {
            deliverable_key: task.deliverableKey,
            deliverable_url: `/v1/memory/${encodeURIComponent(task.agentGaii)}/${encodeURIComponent(task.deliverableKey)}`,
        } : {}),
        ...(shared.length > 0 ? { shared_with: shared } : {}),
    };
}
