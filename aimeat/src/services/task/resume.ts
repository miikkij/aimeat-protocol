/**
 * @file src/services/task/resume.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Bringing a stalled task back when its agent shows up again.
 *
 *   The stall detector marks a task 'stalled' after a quiet period. If the agent then posts an event
 *   or ticks a todo, it is evidently back, and the task resumes — which is why there is no separate
 *   "restart" call for the ordinary case of an agent that briefly crashed and recovered.
 *
 *   It lives here because both doors need it and only one had it. The HTTP door auto-resumed on both
 *   paths; the MCP tools refused outright ("Events can only be appended to active tasks"), so an
 *   agent that came back could neither report the progress it had made nor tick off the work it had
 *   finished, and the stall detector's verdict was permanent on the surface the agent actually uses.
 * @structure
 *   - resumeIfStalled() — flips a stalled task to active and appends the matching 'started' event
 * @usage
 *   await resumeIfStalled(storage, task, 'agent posted a new event');
 *   if (task.status !== 'active') return refuse(...);
 * @version-history
 *   2026-12-16 — The resume moves the task only from 'stalled' as read (storage updateAgentTaskIf) and
 *     takes over the stored task, its version included; a task ended meanwhile stays ended (security
 *     review portion 19, C3).
 *   v1.0.0 — 2026-08-11 — Extracted from routes/agent-tasks/completion.ts so the MCP tools get it too.
 */
import { randomUUID } from 'node:crypto';
import type { Storage, AgentTaskRecord } from '../../storage/interface.js';
import { mayMoveFrom } from '../agent/task-rules.js';

/**
 * Resume `task` if it is stalled. Mutates `task.status` in place so the caller's own status check
 * below it sees the new state, exactly as the HTTP handlers did when this was written inline.
 *
 * `because` completes the sentence "Task auto-resumed from stalled (…)" in the event message, so the
 * history says which signal brought it back.
 */
export async function resumeIfStalled(
    storage: Storage,
    task: AgentTaskRecord,
    because: string,
): Promise<void> {
    if (!mayMoveFrom('resume', task.status)) return;
    const now = new Date().toISOString();
    // Only from 'stalled' as read: a task another writer ended or restarted meanwhile is taken as it
    // is now, so the caller's own check decides on that and nothing ended comes back to active.
    const moved = await storage.updateAgentTaskIf(task.id, { status: [task.status] }, { status: 'active', lastEventAt: now, updatedAt: now });
    if (!moved) {
        const current = await storage.getAgentTask(task.id);
        if (current) Object.assign(task, current);
        return;
    }
    await storage.appendTaskEvent({
        id: randomUUID(),
        taskId: task.id,
        type: 'started',
        message: `Task auto-resumed from stalled (${because})`,
        timestamp: now,
    });
    Object.assign(task, moved);
}
