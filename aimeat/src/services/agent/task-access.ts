/**
 * @file src/services/agent/task-access.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Who may give an agent a task, and who may act on a task, with the reads those
 *   questions sit around. The REST task routes (routes/agent-tasks/) and the task tools
 *   (mcp/agent-tasks.ts) both call it, so the two surfaces ask one gate around one read
 *   (structure programme 2026-11, unit 2b).
 *
 *   ACTING ON A TASK (mayActOnTask, the rule routes/agent-tasks.ts called canAccessTask): the owner
 *   in person on a task filed under their own account, or the agent the task is for. An app grant
 *   acts on no agent's task; on a task its owner holds without an agent (an order of an app's tool)
 *   it acts with task:write. It reads through mayReadTask with task:read. An MCP session is the
 *   agent itself, so for a tool the rule is "the task is mine".
 *
 *   READING A TASK (mayReadTask): the same, plus the agent that ordered the task (`createdBy`), a
 *   same-owner app grant holding task:read, and another agent of the same owner holding task:read and
 *   agent:write (task-rules.ts mayManageSiblingTasks), the rule that lists the agent's tasks, so the
 *   list and the detail answer one rule (Lifecycle Central decision of 2026-12-16). The REST detail and
 *   events reads and aimeat_task_get ask this one rule.
 *
 *   GIVING WORK (taskCreateTarget): the owner in person on their own agent (QA audit 2026-10-16,
 *   S2-03), an agent of the same owner, or a same-owner app grant holding task:write.
 * @structure actOnTaskRefusal(auth, task, nodeId) → code | null · mayActOnTask(auth, task, nodeId) · mayReadTask(auth, task, nodeId) · mayRateTask(auth, task, nodeId) ·
 *   taskToActOn(deps, auth, taskId) → { task } | refusal · taskToRead(deps, auth, taskId) → { task } | refusal ·
 *   taskCreateTarget(deps, auth, agentGaii) → { agent } | refusal
 * @usage
 *   const found = await taskToActOn({ storage, config }, req.auth!, id);   // a tool: caller().auth
 *   if (!found.ok) refuse(found.code);
 * @version-history
 *   2027-01-02 — An app grant acts on a task its owner holds only with task:write and reads it only
 *     with task:read; the refusal names the missing permission (actOnTaskRefusal).
 *   2026-12-26 — A task of an account the caller has no relation to reads as missing (consumer accounts phase 3).
 *   2026-12-16 — mayRateTask: the owner in person or a same-owner agent other than the task's own
 *     rates a finished task; an app grant and an ecosystem app no longer do (security review portion
 *     20, F-97c8086f67).
 *   2026-12-16 — mayReadTask admits another agent of the same owner holding task:read and agent:write,
 *     which lists the same tasks (decision-a-sibling-agent-reads-a-task-s-detail-by-the-same-rule-as-th,
 *     security review portion 20, portion 19 coherence remark 1).
 *   2026-12-16 — taskToRead: the read by id the detail, the events and aimeat_task_get share, which
 *     refuses a queued task to its own stopped agent with AGENT_STOPPED (security review portion 19,
 *     coherence C5).
 *   v1.1.0 — 2026-12-13 — mayReadTask admits the agent that ordered the task, read only, on a task
 *     under its own account: aimeat_task_get already did, and GET /v1/agents/{name}/tasks/{id} and
 *     its events did not (wish-teht-v-n-luonut-agentti-lukee-teht-v-n-my-s-rest-rajapinnall).
 *   v1.0.0 — 2026-11-13 — Moved from routes/agent-tasks.ts (canAccessTask, canReadTask) and the
 *     create route, and from the copies mcp/agent-tasks.ts held (structure programme 2026-11, unit 2b).
 */
import type { AimeatConfig } from '../../config.js';
import type { Storage, AgentRecord, AgentTaskRecord } from '../../storage/interface.js';
import { isOwnerInPerson, isValidGAII, mayActOnAgent } from '../../utils/gaii.js';
import { scopeIsCovered } from '../../utils/scope-coverage.js';
import { ownWaitingTaskHeld, ownWaitsRefusal } from './own-work-reads.js';
import { mayManageSiblingTasks } from './task-rules.js';
import { credentialKind } from '../caller-facts.js';
import { knownTask } from '../known/task.js';

type Deps = { storage: Storage; config: Pick<AimeatConfig, 'nodeId'> };

/** The token facts the task gates read. */
export interface TaskAuth {
    sub: string;
    owner?: string;
    roles: readonly string[];
    scopes?: readonly string[];
    federated?: boolean;
}

/**
 * Why a caller may not act on a task, or null when they may: the owner in person on a task filed
 * under their account, or the principal the task is for. An app grant carries its owner's GHII as
 * `sub`, so on a task the owner holds without an agent it compares equal; there the grant's own
 * task:write decides, as it does when an app creates or starts a task.
 */
export function actOnTaskRefusal(
    auth: TaskAuth, task: Pick<AgentTaskRecord, 'ownerGaii' | 'agentGaii'>, nodeId: string,
): 'NOT_YOURS' | 'APP_NEEDS_SCOPE' | null {
    if (isOwnerInPerson(auth)) return task.ownerGaii === `${auth.owner}@${nodeId}` ? null : 'NOT_YOURS';
    if (task.agentGaii !== auth.sub) return 'NOT_YOURS';
    if (auth.roles.includes('app') && !scopeIsCovered([...(auth.scopes ?? [])], 'task:write')) return 'APP_NEEDS_SCOPE';
    return null;
}

/** May this caller act on the task (actOnTaskRefusal)? */
export function mayActOnTask(auth: TaskAuth, task: Pick<AgentTaskRecord, 'ownerGaii' | 'agentGaii'>, nodeId: string): boolean {
    return actOnTaskRefusal(auth, task, nodeId) === null;
}

/**
 * mayActOnTask, the agent that ordered the task, or a same-owner app grant holding task:read.
 *
 * The orderer reads and never acts: an agent that gave another agent work has to see whether that
 * work finished, failed or was cancelled, and only the agent doing the work reports on it. The
 * match is the task's `createdBy` against the caller's own GAII, on a task filed under the caller's
 * own account; an absent `createdBy` (tasks written before the field existed) matches nobody.
 */
export function mayReadTask(auth: TaskAuth, task: Pick<AgentTaskRecord, 'ownerGaii' | 'agentGaii' | 'createdBy'>, nodeId: string): boolean {
    // An app grant reads with task:read and with nothing else, also a task its owner holds.
    if (auth.roles.includes('app')) {
        return scopeIsCovered([...(auth.scopes ?? [])], 'task:read') && task.ownerGaii === `${auth.owner}@${nodeId}`;
    }
    if (mayActOnTask(auth, task, nodeId)) return true;
    if (!auth.federated && !!task.createdBy && task.createdBy === auth.sub && isValidGAII(auth.sub)
        && task.ownerGaii === `${auth.owner}@${nodeId}`) return true;
    // Another agent of the same owner holding task:read and agent:write: the rule that lists the
    // agent's tasks (create-read.ts, sibling-tasks.ts) reads one of them too (decision of 2026-12-16).
    if (!auth.federated && task.ownerGaii === `${auth.owner}@${nodeId}`
        && mayManageSiblingTasks({ ownerInPerson: isOwnerInPerson(auth), app: false, principal: auth.sub, scopes: [...(auth.scopes ?? [])] }, task.agentGaii, 'task:read')) {
        return true;
    }
    return false;
}

/**
 * May this caller rate a finished task? The owner in person, or an agent of the same owner other than
 * the task's own (no self-rating). An app grant and an ecosystem app act in the owner's name and pass
 * an owner-name test, but a rating is the owner's or an agent's judgement of the work, recorded as
 * `human-owner` or `agent`: they are refused (security review portion 20, F-97c8086f67; the rule the
 * agent-tasks.ts header has stated since v1.9.0).
 */
export function mayRateTask(
    auth: TaskAuth, task: Pick<AgentTaskRecord, 'ownerGaii' | 'agentGaii'>, nodeId: string,
): { ok: true } | { ok: false; code: 'NOT_YOURS' | 'SELF_RATING' } {
    if (task.ownerGaii !== `${auth.owner}@${nodeId}` || auth.federated) return { ok: false, code: 'NOT_YOURS' };
    if (isOwnerInPerson(auth)) return { ok: true };
    const kind = credentialKind(auth);
    if (kind !== 'agent' && kind !== 'owner') return { ok: false, code: 'NOT_YOURS' };
    if (auth.sub === task.agentGaii) return { ok: false, code: 'SELF_RATING' };
    return { ok: true };
}

/** The task a caller may act on, or why not: it does not exist as far as they may know, or it is not theirs. */
export async function taskToActOn(
    deps: Deps, auth: TaskAuth, taskId: string,
): Promise<{ ok: true; task: AgentTaskRecord } | { ok: false; code: 'NOT_FOUND' | 'NOT_YOURS' | 'APP_NEEDS_SCOPE' }> {
    const task = await knownTask(deps.storage, deps.config.nodeId, { principal: auth.sub, owner: auth.owner, auth }, taskId);
    if (!task) return { ok: false, code: 'NOT_FOUND' };
    const refused = actOnTaskRefusal(auth, task, deps.config.nodeId);
    return refused ? { ok: false, code: refused } : { ok: true, task };
}

/**
 * The task a caller may read by its id (mayReadTask), or why not: it does not exist, it is not the
 * caller's to read, or it is a queued task of the caller's own agent while that agent is stopped
 * (start point 9, services/agent/own-work-reads.ts). GET /v1/agents/{name}/tasks/{id}, its events and
 * aimeat_task_get read through this one function.
 */
export async function taskToRead(
    deps: Deps, auth: TaskAuth, taskId: string,
): Promise<{ ok: true; task: AgentTaskRecord } | { ok: false; code: 'NOT_FOUND' } | { ok: false; code: 'NOT_YOURS' }
    | ({ ok: false } & ReturnType<typeof ownWaitsRefusal>)> {
    const task = await knownTask(deps.storage, deps.config.nodeId, { principal: auth.sub, owner: auth.owner, auth }, taskId);
    if (!task) return { ok: false, code: 'NOT_FOUND' };
    if (!mayReadTask(auth, task, deps.config.nodeId)) return { ok: false, code: 'NOT_YOURS' };
    if (await ownWaitingTaskHeld(deps.storage, auth.sub, task)) return { ok: false, ...ownWaitsRefusal('task') };
    return { ok: true, task };
}

/** Why a caller may not give an agent work. */
export type TaskCreateRefusal =
    | 'NOT_FOUND'          // no such agent
    | 'NOT_A_GIVER'        // neither the owner in person, an agent, nor an app grant
    | 'NOT_YOURS'          // the owner in person, on another account's agent
    | 'AGENT_OTHER_OWNER'  // an agent, on another owner's agent
    | 'APP_NEEDS_SCOPE'    // an app grant without task:write
    | 'APP_OTHER_OWNER';   // an app grant, on another owner's agent

/** The agent a caller may give a task to, or the refusal. The agent is read first, as the route always did. */
export async function taskCreateTarget(
    deps: Deps, auth: TaskAuth, agentGaii: string,
): Promise<{ ok: true; agent: AgentRecord } | { ok: false; code: TaskCreateRefusal }> {
    const agent = await deps.storage.getAgent(agentGaii);
    if (!agent) return { ok: false, code: 'NOT_FOUND' };
    // Moved unchanged from the create route (routes/agent-tasks/create-read.ts).
    const callerRoles = auth.roles;
    const isOwner = isOwnerInPerson(auth);
    const isAgent = callerRoles.includes('agent');
    const isApp = callerRoles.includes('app');
    if (!isOwner && !isAgent && !isApp) return { ok: false, code: 'NOT_A_GIVER' };
    if (isOwner && !mayActOnAgent(auth, agentGaii, deps.config.nodeId)) return { ok: false, code: 'NOT_YOURS' };
    if (isAgent && agent.owner !== auth.owner) return { ok: false, code: 'AGENT_OTHER_OWNER' };
    if (isApp) {
        if (!scopeIsCovered([...(auth.scopes ?? [])], 'task:write')) return { ok: false, code: 'APP_NEEDS_SCOPE' };
        if (agent.owner !== auth.owner) return { ok: false, code: 'APP_OTHER_OWNER' };
    }
    return { ok: true, agent };
}
