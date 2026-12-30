/**
 * @file src/services/agent-record/task-wake.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The delivery id of one "this task is runnable now" push. It lies here, and not beside the
 *   task rules in services/agent/, because a workflow sends the push too and services/agent/ imports
 *   services/workflow/.
 * @structure taskWakeId(taskId, status, at)
 * @usage emitDelivery({ target: task.agentGaii, kind: 'task_assigned', id: taskWakeId(task.id, task.status, now), payload: task });
 * @version-history
 *   2026-12-30 — Moved here unchanged from services/agent/task-rules.ts.
 */

/**
 * The delivery id of one "this task is runnable now" push.
 *
 * NOT THE TASK ID. The connector tunnel remembers every delivery id the agent acknowledged and skips
 * a later delivery with the same id (services/connect-tunnel/manager.ts, onDelivery). The create push used
 * the task id, so the Start push that followed it carried an id the agent had already acknowledged
 * and was dropped: the agent woke on its runtime's own re-list about 90 s later. The connector reads
 * the task id from the payload, never from the frame id, so a per-transition id changes nothing else.
 */
export function taskWakeId(taskId: string, status: string, at: string): string {
    return `${taskId}:${status}:${at}`;
}
