/**
 * @file src/services/schedule/internal/write-types.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Who writes a schedule and what a refused write answers: the types the schedule write
 *   (services/schedule/write.ts) shares with the input of each kind (services/schedule/internal/kind-input.ts).
 *   Moved out of write.ts unchanged, so that the two files do not import each other. write.ts exports
 *   them under the same names.
 * @structure ScheduleWriteCaller · ScheduleWriteErrorCode · ScheduleWriteRefusal
 * @usage import type { ScheduleWriteCaller } from '../write.js';
 * @version-history
 *   2026-12-24 — WORKFLOW_TIMER: the time of a workflow's timer is changed in the workflow (workflow-timer.ts).
 *   v1.0.0 — 2026-12-23 — Moved out of write.ts, the types unchanged (security review portion 40, C1).
 */

/** Who is asking, in the terms every surface can supply. */
export interface ScheduleWriteCaller {
    /** Bare owner name behind the session (`req.auth!.owner`, or the owner part of an agent GAII). */
    owner: string;
    /** Who created it, already resolved: resolveIdentity() on HTTP, the agent GAII over MCP. */
    identity: string;
    /** True only for a session acting as the owner themselves. Drives the scope bypass and canManage. */
    isOwnerSession: boolean;
    scopes: string[];
    /** The session's roles, for the reader a file-access check runs as (services/file-refs/file-refs.ts). */
    roles?: string[];
    /** The app grant an app's token was issued under (`req.auth.app_grant`): the schedule fires as
     *  that app, while the grant is live (services/schedule/actor.ts). */
    appGrant?: string;
    /** True for an app's session (CallerContext kind 'app'): it manages only its own schedules. */
    isApp?: boolean;
    /**
     * True for an ecosystem app's session (CallerContext kind 'ecosystem'). A GEAI is a separately
     * consented third party, not one of the owner's agents, so it manages only what it made itself.
     * Without this flag it reached canManageSchedule's agent branch (secaudit 2026-10).
     */
    isEcosystem?: boolean;
}

export type ScheduleWriteErrorCode =
    | 'INVALID_KIND' | 'SCOPE_DENIED' | 'INVALID_CRON'
    // The operator's limits on one owner's schedules (services/schedule-record/load-limits.ts).
    | 'SCHEDULE_TOO_FREQUENT' | 'SCHEDULE_LIMIT'
    | 'NOT_FOUND' | 'FORBIDDEN'
    // The timer of a workflow takes its time from the workflow (services/schedule/workflow-timer.ts).
    | 'WORKFLOW_TIMER'
    | 'INVALID_INPUT' | 'CONNECTION_UNAVAILABLE' | 'NO_SUCH_FILE' | 'FILE_ACCESS_DENIED'
    | 'AGENT_NOT_FOUND' | 'AGENT_REQUIRED'
    | 'INVALID_EXTENSION_JOB' | 'EXTENSION_NOT_FOUND'
    | 'INVALID_AI_JOB' | 'NAMESPACE_DENIED' | 'RESERVED_KEY' | 'NOT_ORGANISM_MEMBER'
    | 'INVALID_TASK_TEMPLATE'
    // A prompt edit on a kind that runs with structured input (services/schedule/prompt.ts).
    | 'NO_PROMPT'
    | 'INVALID_ECO_JOB' | 'ECO_APP_NOT_FOUND' | 'CAPABILITY_NOT_DECLARED'
    // A function schedule (services/ai-functions/job.ts startFunctionJob): the function's own refusals, passed through.
    | 'INVALID_FUNCTION_JOB' | 'CAPABILITY_GONE' | 'INPUT_SHAPE' | 'INPUT_TOO_LARGE' | 'VERSION_NOT_FOUND' | 'INVALID_BODY'
    | 'SCHEDULER_UNAVAILABLE' | 'TRIGGER_FAILED';

export interface ScheduleWriteRefusal {
    ok: false;
    status: number;
    code: ScheduleWriteErrorCode;
    message: string;
}
