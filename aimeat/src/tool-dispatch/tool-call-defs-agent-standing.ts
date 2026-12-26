/**
 * @file src/tool-dispatch/tool-call-defs-agent-standing.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The part of the shell / local-call dispatch that sets a standing fact about one of
 *   the owner's agents: whether it takes new work at all (stop, start), where its finished
 *   work goes, and removing it or a task that waits.
 *
 *   Extracted from tool-call-defs-agent.ts when aimeat_agent_workplace_set pushed that file past
 *   the 800-line ceiling. A pure move for stop and start: same definitions, same handlers, spread
 *   into agentTools at the place they came from.
 * @structure agentStandingCliTools[] — the handler table, spread by tool-call-defs-agent.ts
 * @usage import { agentStandingCliTools } from './tool-call-defs-agent-standing.js';
 * @version-history
 *   2026-12-26 — aimeat_agent_workplace_set says when a move waits for a team's lead (security review portion 80).
 *   2026-12-25 — aimeat_task_start and aimeat_agent_task_start_set move here from tool-call-defs-agent.ts
 *     (max-file-lines): the first takes action and message, the second task_start_floor (security review,
 *     items E1.4 and E1.5).
 *   2026-12-24 — aimeat_agent_start sends reach to POST /v1/agent-stop/start, and aimeat_agent_stop sends
 *     drill_minutes (security review, item 50.5c; Jouni, 2026-12-24).
 *   2026-12-14 — aimeat_agent_stop refuses target_agent_name and reach together, as the node MCP tool
 *     does; given both, it stopped every agent the reach names (CLI ↔ MCP parity run).
 *   v1.1.0 — 2026-11-12 — aimeat_agent_delete → DELETE /v1/agents/:name and aimeat_task_delete →
 *     DELETE /v1/agents/:name/tasks/:id (wish-the-owner-s-ai-can-remove-an-agent-end-its-task-and-delete-a).
 *   v1.0.0 — 2026-10-11 — Extracted from tool-call-defs-agent.ts (max-file-lines), with
 *     aimeat_agent_workplace_set → PUT or DELETE /v1/agents/:name/workplace.
 */
import type { ConnectCliToolDefinition } from './tool-call-helpers.js';
import { requiredString, optionalString, optionalArray, optionalBoolean, optionalNumber } from './tool-call-helpers.js';

/** A refusal of the dispatch itself, for two parameters that contradict each other. */
const badInput = (message: string) => Promise.resolve({ ok: false as const, error: { code: 'INVALID_INPUT', message } });

export const agentStandingCliTools: ConnectCliToolDefinition[] = [
    {
        name: 'aimeat_task_start',
        description: "Start a task that waits for the owner's OK, on the owner's word. Never your own task; a task held because its agent can spend, send or delete as the owner is refused, and only the owner can start it. action \"release\" lets the agent see a draft, \"pause\" pauses a running task, \"request_changes\" with message sends its plan back; these, and starting a paused or stalled task, need agent:write beside task:write.",
        input: {
            task_id: { type: 'string', required: true, description: 'The task.' },
            action: { type: 'string', enum: ['start', 'release', 'pause', 'request_changes'], description: 'What to do with it. Default: start.' },
            message: { type: 'string', description: 'With request_changes: what to change.' },
        },
        // The routes read the task by id; the name segment is the caller's own and decides nothing.
        handler: ({ client, agentPath }, input) => {
            const id = encodeURIComponent(requiredString(input, 'task_id'));
            const action = optionalString(input, 'action') ?? 'start';
            if (input.message !== undefined && action !== 'request_changes') return badInput('message goes with action "request_changes".');
            switch (action) {
                case 'start': return client.post(`/v1/agents/${agentPath}/tasks/${id}/start`, {});
                case 'release': return client.post(`/v1/agents/${agentPath}/tasks/${id}/queue`, {});
                case 'pause': return client.post(`/v1/agents/${agentPath}/tasks/${id}/pause`, {});
                case 'request_changes': return client.post(`/v1/agents/${agentPath}/tasks/${id}/request-changes`, { message: input.message });
                default: return badInput('action is start, release, pause or request_changes.');
            }
        },
    },
    {
        name: 'aimeat_agent_task_start_set',
        description: "Set whether one of the owner's agents starts its tasks on its own ('automatic') or waits for the owner's OK on each ('confirm'); null leaves it to the agent's mode. On its own, task_start_floor names the permissions that no longer hold its tasks (needs agent:permissions-add, and only permissions you hold). Never for yourself.",
        input: {
            target_agent_name: { type: 'string', required: true, description: 'The agent this is about.' },
            task_start: { type: 'string', enum: ['automatic', 'confirm'], description: "'automatic', 'confirm', or null; leave it out to change only task_start_app_waits." },
            task_start_app_waits: { type: 'boolean', description: 'true: a task that waits for the owner waits also when an app starts it; false or null: the app may start it.' },
            task_start_floor: { type: 'array', description: 'On its own: the whole list of permissions that no longer hold its tasks; null or [] = every one holds them again.' },
        },
        // null is a VALUE here: read explicitly, the route decides the vocabulary. A field left out is
        // not sent, so the route tells "leave it" from "clear it".
        handler: ({ client }, input) => {
            const name = encodeURIComponent(requiredString(input, 'target_agent_name'));
            if (input.task_start_floor !== undefined) {
                if (input.task_start !== undefined || input.task_start_app_waits !== undefined) return badInput('Send task_start_floor on its own.');
                return client.patch(`/v1/agents/${name}/task-start-floor`, {
                    task_start_floor: input.task_start_floor === null ? null : optionalArray(input, 'task_start_floor') ?? null,
                });
            }
            return client.patch(`/v1/agents/${name}/task-start`, {
                ...(input.task_start === undefined ? {}
                    : { task_start: input.task_start === null ? null : requiredString(input, 'task_start') }),
                ...(input.task_start_app_waits === undefined ? {}
                    : { task_start_app_waits: input.task_start_app_waits === null ? null : optionalBoolean(input, 'task_start_app_waits') ?? null }),
            });
        },
    },
    {
        name: 'aimeat_agent_stop',
        description: "Stop one of the owner's agents (target_agent_name), or with reach more than one: \"own\" every agent of the account except you, \"place\" the agents' work in one shared place (organism_id; leads only), \"node\" every agent on this server (operators only, while agents.operator_stop_all is on). A stopped agent starts no new work, the work it is doing finishes, scheduled runs are skipped, and what it is given waits. dry_run true lists what would stop and stops nothing. drill_minutes is a test stop for that many minutes, after which the server starts the agents again. aimeat_agent_start with the same reach starts them again. Never for yourself.",
        input: {
            target_agent_name: { type: 'string', description: 'The one agent to stop. Leave it out when you give reach.' },
            reach: { type: 'string', description: 'Stop more than one agent: "own", "place" (with organism_id) or "node".' },
            organism_id: { type: 'string', description: 'With reach "place": the shared place.' },
            dry_run: { type: 'boolean', description: 'With reach: true lists what would stop and stops nothing.' },
            drill_minutes: { type: 'number', description: 'With reach: a test stop for 1 to 120 minutes. Not with dry_run.' },
            include_required: { type: 'boolean', description: 'With reach "node": true also holds the agents the operator requires.' },
        },
        // Each address is written out in its own call, so the field-reach check can read which
        // route this tool is the twin of.
        handler: ({ client }, input) => {
            const reach = optionalString(input, 'reach');
            // As the node MCP tool: one agent or more than one, never both. Given both, this handler
            // read the reach and stopped every agent it names, the one asked for among them.
            if (reach && optionalString(input, 'target_agent_name')) {
                return Promise.resolve({ ok: false as const, error: { code: 'INVALID_INPUT', message: 'Give target_agent_name for one agent, or reach for more than one, not both.' } });
            }
            if (reach) {
                return client.post('/v1/agent-stop', {
                    reach, organism_id: optionalString(input, 'organism_id'),
                    dry_run: optionalBoolean(input, 'dry_run'), drill_minutes: optionalNumber(input, 'drill_minutes'), include_required: optionalBoolean(input, 'include_required'),
                });
            }
            return client.post(`/v1/agents/${encodeURIComponent(requiredString(input, 'target_agent_name'))}/stop`, {});
        },
    },
    {
        name: 'aimeat_agent_start',
        description: "Start one of the owner's agents that was stopped (target_agent_name), or with reach everything a stop of that reach holds: \"own\", \"place\" (organism_id; leads only) or \"node\" (operators only). Waiting tasks go through the usual start decision and waiting messages reach it; skipped scheduled runs stay skipped. Never for yourself, and not while you are stopped yourself.",
        input: {
            target_agent_name: { type: 'string', description: 'The one agent to start. Leave it out when you give reach.' },
            reach: { type: 'string', description: 'Start again what a stop holds: "own", "place" (with organism_id) or "node".' },
            organism_id: { type: 'string', description: 'With reach "place": the shared place.' },
        },
        handler: ({ client }, input) => {
            const reach = optionalString(input, 'reach');
            if (reach && optionalString(input, 'target_agent_name')) {
                return Promise.resolve({ ok: false as const, error: { code: 'INVALID_INPUT', message: 'Give target_agent_name for one agent, or reach for more than one, not both.' } });
            }
            if (reach) return client.post('/v1/agent-stop/start', { reach, organism_id: optionalString(input, 'organism_id') });
            return client.post(`/v1/agents/${encodeURIComponent(requiredString(input, 'target_agent_name'))}/start`, {});
        },
    },
    {
        name: 'aimeat_agent_workplace_set',
        description: "Say where the finished work of one of the owner's agents goes: a workspace (organism_id and workspace_id), whose members then read the result of each task it completes, or with both ids left out the agent's own memory. Nothing is copied or moved. A move out of a team whose approval gate is on waits for a lead (TEAM_APPROVAL_REQUIRED), and the lead's approval makes it.",
        input: {
            target_agent_name: { type: 'string', required: true, description: 'The agent whose work this is about.' },
            organism_id: { type: 'string', description: 'The organism the workspace is in. Leave it out, with workspace_id, to keep the work in the agent\'s own memory.' },
            workspace_id: { type: 'string', description: 'The workspace whose members read the finished work.' },
        },
        // The address is written out in each call, so the field-reach check can read which route
        // this tool is the twin of.
        handler: ({ client }, input) => {
            const name = encodeURIComponent(requiredString(input, 'target_agent_name'));
            const organismId = optionalString(input, 'organism_id');
            const workspaceId = optionalString(input, 'workspace_id');
            if (!organismId && !workspaceId) return client.delete(`/v1/agents/${name}/workplace`);
            return client.put(`/v1/agents/${name}/workplace`, { organism_id: organismId, workspace_id: workspaceId });
        },
    },
    {
        name: 'aimeat_agent_delete',
        description: "Remove an agent you registered yourself (one you proposed and the owner approved, or one you set up), on the owner's word. It is signed out and removed, what it made on a schedule stops, and it cannot be taken back; aimeat_agent_stop pauses instead. Never for yourself. Needs agent:delete.",
        input: { target_agent_name: { type: 'string', required: true, description: 'The agent to remove (registered by you).' } },
        handler: ({ client }, input) => client.delete(`/v1/agents/${encodeURIComponent(requiredString(input, 'target_agent_name'))}`),
    },
    {
        name: 'aimeat_task_delete',
        description: "Remove a task that is not running: your own, or one of another agent of the same owner on the owner's word (task:write and agent:write). The task and its event history go; what the agent produced stays. An active task is refused.",
        input: { task_id: { type: 'string', required: true, description: 'The task to remove, from aimeat_task_list.' } },
        // The route reads the task by id; the name segment is the caller's own and decides nothing.
        handler: ({ client, agentPath }, input) => client.delete(`/v1/agents/${agentPath}/tasks/${encodeURIComponent(requiredString(input, 'task_id'))}`),
    },
];
