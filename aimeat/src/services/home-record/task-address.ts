/**
 * @file src/services/home-record/task-address.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The address of one task on the home, where the person reads its result, its state and
 *   what it waits for (public/views/home/agent-work.js reads `agent` and `work`). The bell, the
 *   waiting notice and the event list all point there.
 *
 *   Until 2026-12-26 the event list pointed to `/v1/profile?tab=agents&task=<id>`, and no page reads
 *   `task` there, so a press on "Your agent finished: Weekly report" opened the list of agents. Rows
 *   already stored keep that address in the database; eventLinkNow() gives the right one as they are read.
 * @structure taskHomePath(agent, taskId) · serverWorkPath(scheduleId) · taskOfHomePath(link) · eventLinkNow(row)
 * @usage link: taskHomePath(task.agentGaii, task.id)
 * @version-history
 *   v1.0.0 — 2026-12-26 — Initial.
 */

/** The page of one task. `agent` is a GAII or the agent's short name. */
export function taskHomePath(agent: string, taskId: string): string {
    return `/v1/home?agent=${encodeURIComponent(agent.split('#')[0])}&work=${encodeURIComponent(taskId)}`;
}

/** The page of one piece of AI work this server runs on a clock (an `ai` schedule), with its latest answer. */
export function serverWorkPath(scheduleId: string): string {
    return `/v1/home?agents=1&s=${encodeURIComponent(scheduleId)}`;
}

/** The task an address of taskHomePath() opens, or null for any other address. */
export function taskOfHomePath(link: string | null | undefined): string | null {
    const query = link?.startsWith('/v1/home?') ? new URLSearchParams(link.slice('/v1/home?'.length)) : null;
    return (query?.get('agent') && query.get('work')) || null;
}

/** The start of the address event rows were stored with before 2026-12-26. */
const OLD_TASK_LINK = '/v1/profile?tab=agents&task=';

/** An event row's link, with the old task address replaced by the task's own page. */
export function eventLinkNow(row: { link: string; actorGaii: string; subject: string }): string {
    if (!row.link.startsWith(OLD_TASK_LINK) || !row.actorGaii.includes('#') || !row.subject) return row.link;
    return taskHomePath(row.actorGaii, row.subject);
}
