/**
 * @file src/services/task/move.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The one conditional write every writer of a classic task's status goes through.
 *
 *   A writer reads the task, decides on that copy (services/agent/task-rules.ts TASK_MOVES_FROM), and
 *   then writes. Until 2026-12-16 the write was unconditional, so a move decided on a copy landed over
 *   whatever another writer had done in between: a completion made a task the owner had just paused
 *   done, the stall detector wrote `stalled` over `done`, and two completions at the same moment both
 *   ran the completion's events and fan-out (security review portion 19, F-71e42000c5, F-2549d462f9,
 *   C3). The goal end and the onboarding close had already moved to one conditional statement each
 *   (2026-12-12, 2026-12-13); this is the general form, storage updateAgentTaskIf.
 *
 *   moveTask writes only while the stored task is still in the status the writer read. A writer that
 *   lost answers 409 INVALID_STATE, the code each route already gave a task in the wrong status, and
 *   runs none of its events or side effects. moveTaskOnVersion is for the writes that merge into a
 *   field read from the copy (a todo tick, the telemetry an event adds): it writes only at the version
 *   read, and on a lost race reads the task again and merges once more, so neither write is lost.
 * @structure moveTask · moveTaskOnVersion · taskChangedRefusal
 * @usage
 *   const moved = await moveTask(storage, task, { status: 'paused', updatedAt: now });
 *   if (!moved.ok) return res.status(moved.status).json(error(nodeId, moved.code, moved.message));
 * @version-history
 *   2026-12-25 — moveTask takes `opts.version`: a writer that decided on the plan writes only while the
 *     task is the version it read (security review, item E1.8).
 *   2026-12-16 — moveTaskOnVersion takes a merge that awaits (an agent's PATCH of a plan reads the
 *     task's events and its agent to decide the hold).
 *   v1.0.0 — 2026-12-16 — Initial (security review portion 19, C3).
 */
import type { Storage, AgentTaskRecord } from '../../storage/interface.js';

/** The answer of a writer whose move another writer got to first. */
export interface TaskMoveRefusal { ok: false; status: 409; code: 'INVALID_STATE'; message: string }

/** What the refusal says: what the task was when read, and what it is now. */
export function taskChangedRefusal(read: string, now: string | null | undefined): TaskMoveRefusal {
    return {
        ok: false, status: 409, code: 'INVALID_STATE',
        message: now === read
            ? `The task changed while this was being done: it is still ${now}, but not as it was read. Read it again and decide on what it is now.`
            : now
            ? `The task changed while this was being done: it was ${read} and is now ${now}. Read it again and decide on what it is now.`
            : 'The task was removed while this was being done.',
    };
}

/**
 * Write `updates` only while the task is still in `task.status`, the status its writer read and
 * decided on. The task as stored after the write, or the 409 refusal. `opts.version`, the
 * `updatedAt` read, is for a decision that read more than the status: a new plan leaves a queued task
 * queued.
 */
export async function moveTask(
    storage: Pick<Storage, 'updateAgentTaskIf' | 'getAgentTask'>,
    task: Pick<AgentTaskRecord, 'id' | 'status'>,
    updates: Partial<AgentTaskRecord>,
    opts: { version?: string } = {},
): Promise<{ ok: true; task: AgentTaskRecord } | TaskMoveRefusal> {
    const when = { status: [task.status], ...(opts.version !== undefined ? { updatedAt: opts.version } : {}) };
    const moved = await storage.updateAgentTaskIf(task.id, when, updates);
    if (moved) return { ok: true, task: moved };
    return taskChangedRefusal(task.status, (await storage.getAgentTask(task.id))?.status);
}

/** How many times a merge is tried again after another write landed first. */
const VERSION_RETRIES = 5;

/**
 * Write what `merge` makes of the task, only while the task is in one of `statuses` and still at the
 * version `merge` read. When another write landed first, the task is read again and merged again;
 * when it left `statuses`, the 409 refusal.
 */
export async function moveTaskOnVersion(
    storage: Pick<Storage, 'updateAgentTaskIf' | 'getAgentTask'>,
    task: AgentTaskRecord,
    statuses: readonly string[],
    merge: (current: AgentTaskRecord) => Partial<AgentTaskRecord> | Promise<Partial<AgentTaskRecord>>,
): Promise<{ ok: true; task: AgentTaskRecord } | TaskMoveRefusal> {
    let current: AgentTaskRecord | null = task;
    for (let attempt = 0; attempt < VERSION_RETRIES && current; attempt++) {
        if (!statuses.includes(current.status)) return taskChangedRefusal(task.status, current.status);
        const updates = await merge(current);
        // The version written differs from the version replaced, also for two writes in one millisecond.
        if (updates.updatedAt !== undefined && updates.updatedAt <= current.updatedAt) {
            updates.updatedAt = new Date(Date.parse(current.updatedAt) + 1).toISOString();
        }
        const moved = await storage.updateAgentTaskIf(current.id, { status: statuses, updatedAt: current.updatedAt }, updates);
        if (moved) return { ok: true, task: moved };
        current = await storage.getAgentTask(task.id);
    }
    return taskChangedRefusal(task.status, current?.status);
}
