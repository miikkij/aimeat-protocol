/**
 * @file schedules-tasks-memory.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Schedule, workflow, task lifecycle, and agent memory (read/write/list/search) tool definitions.
 *   One slice of CLI_FALLBACK_TOOL_DEFINITIONS; re-assembled in order by definitions.ts.
 * @version-history
 *   2026-12-28 — aimeat_memory_read's othersText is `named`: a record can be what an incoming webhook received.
 *   2026-12-27 — aimeat_memory_write's tags state their limit.
 *   2026-12-26 — aimeat_schedule_create takes input_sources; `deliver` is for an ai schedule too.
 *   2026-12-26 — aimeat_agent_workplace_set says when a move waits for a team's lead (security review portion 80).
 *   2026-12-26 — aimeat_memory_write's ttl_hours takes null for no end and says its limits (security review U8, C3 and C4).
 *   2026-12-25 — aimeat_workflow_save says a save that sets costCapMorsels is refused.
 *   2026-12-25 — Every entry says whether its answer can hold another account's text (othersText).
 *   2026-12-25 — aimeat_agent_delete says what the providers of its accounts did not end (security review,
 *     decisions of portions 53 and 54).
 *   2026-12-25 — aimeat_task_start takes action (release, pause, request_changes) and message, and
 *     aimeat_agent_task_start_set takes task_start_floor (security review, items E1.4 and E1.5).
 *   2026-12-24 — aimeat_agent_start takes reach, and aimeat_agent_stop drill_minutes (security review, item 50.5c).
 *   2026-12-24 — aimeat_schedule_update and aimeat_schedule_delete say that a workflow's timer takes its time from the workflow.
 *   2026-12-23 — aimeat_workflow_publish takes draft_version and draft_at, the draft the caller read (security review
 *     portion 40, F-7bcc39bd37).
 *   2026-12-23 — aimeat_schedule_create: output_key says when replacing a record needs memory:write-as-owner (security review portion 33).
 *   2026-12-22 — aimeat_memory_delete and aimeat_memory_restore say that a full bin ends the time earlier.
 *   2026-12-15 — aimeat_memory_read's owner_scope says a private record answers READ_AS_OWNER_REQUIRED, even one
 *     the agent wrote, and aimeat_memory_list's says `omitted` counts what it left out (seventh chat walk).
 *   2026-12-14 — aimeat_memory_write says where a write without owner_scope lands and that owner_scope
 *     writes the person's own memory.
 *   2026-12-12 — aimeat_memory_restore says when a restore is refused for the owner's decision (review in
 *     portions, unit M1).
 *   2026-12-12 — AI functions phase 2: aimeat_schedule_create takes kind `function` with `function` and
 *     `function_version`; aimeat_workflow_save describes the `function` step and its cost.
 *   2026-12-09 — Sub-workflow steps (landing L5): aimeat_workflow_save describes the `workflow` step action, the bound
 *     version, `subflows`, `tree` and CONTRACT_BROKEN; aimeat_workflow_compare and aimeat_workflow_fork (workflow-subflow.ts)
 *     are spread in after aimeat_workflow_run_log.
 *   2026-12-08 — Cost guards (landing L4b): aimeat_workflow_save describes maxCostUsd required for a paid loop or
 *     fan-out, cost_confirmation and the answer's cost and tasks; aimeat_workflow_preflight the same; aimeat_workflow_answer
 *     the cost question (raise, stop) and the no-progress question (continue, stop); aimeat_task_complete takes cost_usd.
 *     By default nothing waits for a person (stop at the cap, end the loop at no progress); on_cost_limit and
 *     on_no_progress "ask" for the questions; the confirmation holds for a structure.
 *   2026-12-08 — aimeat_workflow_save describes a step's `join` and `for_each` (fan-out over a list), aimeat_workflow_preflight
 *     maxBranches (workflow pipelines plan, landing L4).
 *   2026-12-08 — aimeat_workflow_save describes `loops` (for and while over a block of steps, the limit question and
 *     its answers), aimeat_workflow_answer the limit question, aimeat_workflow_preflight maxRounds (plan, landing L3).
 *   2026-12-08 — aimeat_task_complete takes `model` and `provider`; aimeat_workflow_run_log (workflow-run-log.ts) is
 *     spread in after aimeat_workflow_run_get; aimeat_workflow_save's steps take feedback_key and the workflow
 *     log_retention_days (workflow pipelines plan, landing L2).
 *   2026-12-05 — aimeat_workflow_save names a group as a question's doer and the workflow's owner, who may publish.
 *   2026-12-05 — Every workflow tool takes organism_id and ws (WORKSPACE_WORKFLOW_INPUT), which make the call about a
 *     workspace workflow; aimeat_workflow_save says what one is. New: aimeat_workflow_publish, aimeat_workflow_consents and
 *     aimeat_workflow_consent_set. aimeat_workflow_pending_inputs names a workspace question's fields.
 *   2026-12-05 — Nine workflow tools, one REST route each: aimeat_workflow_run_get, _versions, _restore, _history,
 *     _fold, _preflight, _cancel, _rerun and _delete. aimeat_workflow_get says it answers `version` and `health`;
 *     aimeat_workflow_save takes expected_version.
 *   2026-11-27 — aimeat_task_event's details say what names the changed item: { key } on memory_write,
 *     { app } on app_publish (the node adds details.item with its title).
 *   2026-11-19 — aimeat_agent_task_start_set takes task_start_app_waits, and task_start may be left
 *     out to change only that (feature audit 2026-11-19, item 2.1).
 *   2026-11-14 — aimeat_task_event takes revision_requested, as POST …/tasks/:id/event does
 *     (AgentTaskEventSchema); both read the task through taskToActOn at the standard readiness level.
 *   2026-11-13 — aimeat_memory_list takes archived (unit 3b).
 *   2026-11-13 — aimeat_task_todo takes completed_at (unit 3b).
 *   2026-11-13 — aimeat_schedule_update takes purpose, constraints and input (unit 3b).
 *   2026-11-13 — aimeat_schedule_create takes enabled and constraints (unit 3b).
 *   2026-11-13 — aimeat_task_create takes rules, verification, todos, resources and parent_task_id
 *     (structure programme 2026-11, unit 3b).
 *   2026-11-10 — aimeat_memory_list takes `cursor`: a page in key order read in SQL batches, with
 *     next_cursor (GET /v1/memory?cursor; performance work, architecture item 4).
 *   2026-12-15 — aimeat_memory_write's `patch` says that ai_provenance describes the merged record and
 *     that a patch takes no group_id (sixth chat walk: a declared patch was refused while the note asked to declare).
 *   2026-11-09 — aimeat_memory_write's `tags` says that leaving it out keeps the record's tags.
 *   2026-11-09 — aimeat_memory_write takes `patch` (a JSON Merge Patch) in place of `value`;
 *     aimeat_memory_history: a memory entry's kept earlier versions and what each write changed;
 *     aimeat_context_check: a machine check of one context.
 *   2026-11-02 — aimeat_schedule_create and aimeat_schedule_update take `deliver` for an agent_task schedule.
 *   2026-10-28 — aimeat_agent_scope_narrow: the node never narrows by itself; call it only on the person's word.
 *   2026-10-27 — Every string field has a length limit from models/input-limits.ts (wish wish-sy-tteiden-validointi-pituusrajat-ja-roskan-torjunta-palveli).
 *   2026-10-18 — aimeat_agent_scope_narrow says the node narrows a ready `*` agent by itself at its next task.
 *   2026-10-17 — aimeat_memory_write takes visibility "organism:<organism id>" (plan doc-mvcn6c7e4e5q, V3.2).
 *   2026-10-15 — aimeat_task_request_changes leaves the catalog: no surface offers it any more (feature-list audit #79).
 *   2026-10-15 — aimeat_memory_read and aimeat_memory_list say a private record of the owner or a sibling needs memory:read-as-owner (feature-list audit #42).
 *   2026-10-15 — aimeat_memory_search states the match rule: word-start over key, tags and values, no field names (feature-list audit #52).
 *   2026-10-12 — aimeat_memory_delete and aimeat_memory_restore say what owner_scope reaches: the
 *     sibling agents, and the owner's own namespace with memory:write-as-owner.
 *   2026-10-13 — aimeat_workflow_save names the three events, the event_* variables a run an event
 *     starts carries, and coalesce.
 *   2026-10-12 — aimeat_task_request_changes declares connectorOnly: it is on both connector interfaces
 *     and not on the node MCP (V2_EXCLUDED), and it declared the node MCP.
 *   2026-11-12 — aimeat_agent_delete, aimeat_task_delete and aimeat_task_list's target_agent_name
 *     (wish-the-owner-s-ai-can-remove-an-agent-end-its-task-and-delete-a).
 *   2026-10-11 — aimeat_agent_workplace_set: where an agent's finished work goes.
 *   2026-10-11 — aimeat_agent_stop and aimeat_agent_start, beside aimeat_agent_task_start_set.
 *   2026-10-06 — aimeat_memory_write carries the bounds the node's MCP wrote by hand (value, tags,
 *     owner_scope, expected_version) and aimeat_workflow_save the node's fuller definition text, so
 *     every surface registers one schema (secaudit 2026-10 follow-up, Part B).
 *   2026-10-05 — The group is declared `as const satisfies`, its exact field schemas are here, and each
 *     definition carries its annotations, scope and surfaces (secaudit 2026-10, M3).
 *   2026-10-04 — aimeat_task_decline; aimeat_task_fail points to it for a refusal.
 *   2026-10-02 — aimeat_task_create takes `start`, propose_todos takes `effects` and says what to do
 *     next; aimeat_task_start and aimeat_agent_task_start_set.
 *   2026-10-20 — aimeat_schedule_create's kind says an extension schedule needs ext:invoke and every fire re-checks its maker (secaudit 2026-10, v52, v65).
 *   2026-09-29 — aimeat_schedule_create takes kind "refinery" (one mail refinery batch each fire, input { prefix }).
 *   2026-09-27 — aimeat_schedule_list takes detail (each schedule's prompt); aimeat_schedule_update takes prompt.
 *   2026-09-27 — Agent-facing texts use industry terms: door, surface and the house became endpoint, tool, interface, page or this server (docs/coding-guidelines/shell-and-git.md).
 *   v1.7.5 — 2026-09-26 — aimeat_workflow_save says an ai step's call holds its share of maxCostUsd
 *     until it answers, the share is one attempt, and a step expected to cost more than the whole cap
 *     starts alone (secaudit 2026-09, A6-11).
 *   v1.7.4 — 2026-09-26 — aimeat_workflow_save says how maxCostUsd holds when ai steps run side by
 *     side: each holds what it is expected to cost before it starts (secaudit 2026-09, A6-11).
 *   v1.7.3 — 2026-09-26 — aimeat_workflow_save says maxCostUsd counts the judging of a run's llm
 *     signals too, and that past the cap an llm signal passes unjudged (secaudit 2026-09, A6-11).
 *   v1.7.2 — 2026-09-26 — aimeat_schedule_create's input_keys and output_key say a record the node
 *     keeps for itself is refused with RESERVED_KEY (services/ai-job-keys.ts).
 *   v1.7.1 — 2026-09-26 — aimeat_workflow_save says costCapMorsels is removed in 4.0.0.
 *   v1.7.0 — 2026-09-25 — aimeat_workflow_save names work:request, the word an agent step costs.
 *   v1.6.0 — 2026-09-25 — aimeat_workflow_save says a trigger's run answers to whoever saved the
 *     workflow, and aimeat_workflow_get says a stopped or refused run carries its reason.
 *   v1.5.0 — 2026-09-25 — aimeat_workflow_save names maxCostUsd, the per-run cap on what a run's ai
 *     steps spend in US dollars, and says costCapMorsels does nothing.
 *   v1.4.2 — 2026-09-24 — aimeat_workflow_save says a workflow reading the owner's records costs memory:read.
 *   v1.4.1 — 2026-09-24 — aimeat_workflow_save names the permission each kind of step costs.
 *   v1.4.0 — 2026-09-05 — aimeat_schedule_create publishes `input` and `instance_id`, the two fields
 *     POST /v1/schedules has stored for an extension schedule since it was written and no tool
 *     surface sent. THE SAME DEFECT AS v1.3.0 BELOW, thirteen days later and in this same file: a
 *     route reads a field, no tool declares it, and the capability is invisible to everyone who only
 *     has the tools. What it cost this time: the AI Music Charts radar could only ever be put on a
 *     clock with its built-in thirty search terms, so it found the same tracks for six nights and
 *     added nothing, while the same action with a wider term list found sixty-three the bank had
 *     never held. The lesson, now in docs/pitfalls.md: when a route takes a field, grep the three
 *     tool surfaces for it before assuming the gap is in the route.
 *   v1.3.0 — 2026-08-30 — aimeat_workflow_run publishes `vars` and `target`, the two fields
 *     POST /v1/workflows/:id/run has always read and no tool surface sent.
 *   v1.2.0 — 2026-08-30 — aimeat_workflow_run and _get say that a signals-only check is not a run:
 *     it costs nothing and is kept apart from the run history and the health.
 *   v1.1.0 — 2026-08-14 — aimeat_task_create gains `scope`: the named parameters a receiving
 *     runner dispatches on, which the tool had no way to send.
 *   v1.0.0 — 2026-07-13 — Extracted from definitions.ts (pure extraction; no behavior change).
 */

import { flexibleBoolean, memoryLifetimeInput } from '../input-schemas.js';
import { MEMORY_LIST_MAX_LIMIT } from '../../models/tool-input-vocabulary.js';
import { INPUT_LIMITS, documentText } from '../../models/input-limits.js';
import { z } from 'zod';
import { memoryWriteVisibilitySchema } from '../../utils/visibility-words.js';
import { NODE_SOURCE_IDS } from '../../data/schedule-node-sources.js';
import { agentEverywhere, type AimeatToolDefinition } from './types.js';
import { AI_PROVENANCE_TOOL_NOTE, aiProvenanceCatalogInput } from './ai-provenance-note.js';
import { workflowRunLogTools } from './workflow-run-log.js';
import { workflowSubflowTools } from './workflow-subflow.js';

/** A schedule's guards, as POST /v1/schedules and PATCH /v1/schedules/:id read them (services/schedule/constraints.ts). */
const SCHEDULE_CONSTRAINTS_INPUT = z.array(z.object({
    type: z.string().max(INPUT_LIMITS.name).describe("'max_runs' or 'daily_limit'."),
    enabled: z.boolean().optional().describe('true turns the guard on; a guard without it is stored off.'),
    params: z.record(z.string(), z.unknown()).optional().describe('{ limit: <number> }'),
})).max(20);
/**
 * The two ids that make a workflow tool's call about a workspace workflow, as `?organism=&ws=` does on
 * the REST routes (routes/workflows/team.ts). Both or neither; one without the other is INVALID_INPUT.
 */
const WORKSPACE_WORKFLOW_INPUT = {
    organism_id: { type: 'string', description: 'With ws: the id of the organism whose workspace holds the workflow. Leave both out for a workflow of your own.' },
    ws: { type: 'string', description: 'With organism_id: the id of the workspace that holds the workflow (aimeat_workspace_list gives it). Both or neither: one without the other is INVALID_INPUT.' },
} as const;
/** The same two ids where the tool is only for a workspace workflow. */
const WORKSPACE_WORKFLOW_REQUIRED = {
    organism_id: { type: 'string', required: true, description: 'The id of the organism whose workspace holds the workflow.' },
    ws: { type: 'string', required: true, description: 'The id of the workspace that holds the workflow (aimeat_workspace_list gives it).' },
} as const;
const SCHEDULE_CONSTRAINTS_TEXT ="Guards checked before every fire, each { type, enabled: true, params: { limit } }: 'max_runs' stops the schedule after `limit` runs; 'daily_limit' holds an ai schedule once the owner's AI spend today reaches `limit` US dollars. An unknown type is dropped.";

export const schedulesTasksMemoryTools = [
    {
        name: 'aimeat_schedule_create',
        description: 'Create a recurring schedule the AIMEAT server runs on a cron schedule (survives your disconnect; the owner can pause/cancel it any time). FIRST, if a person asked for an AGENT that does something regularly ("every morning", "each week", "keep track of"), load the skill `node:aimeat-recurring-work` and follow it instead of assembling this yourself: they may already have an agent that does this, and a schedule you build here over a key nothing writes looks finished and stays empty. kind="ai" runs a server-side OpenRouter completion over predefined owner memory keys and stores the result (use for "translate the news every morning"); kind="agent_task" queues a task into your own queue each fire (for work needing your tools); kind="extension" runs an installed extension action with zero tokens (for fetch+store); kind="refinery" runs one batch of a mail refinery definition each fire (input: { prefix }, the definition being the owner\'s `<prefix>.config`; needs connections:read-through, ai:use, organism:rows and memory:write, and runs as you, so its mailbox must be one you connected). Prefer extension/ai over agent_task when no agent reasoning is required (AIMEAT-first). Pass a timezone for daily schedules.',
        caller: 'agent', othersText: 'none',
        visibility: agentEverywhere,
        annotations: { title: 'Create Schedule', readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
        // Creates work that will run.
        scope: 'task:write',
        surfaces: ['agent'],
        input: {
            kind: { type: 'string', required: true, description: 'ai | agent_task | extension | refinery | function. An extension schedule also needs ext:invoke, a function schedule ai:use and memory:write, and every fire checks again that its maker still exists and holds the permissions.', enum: ['ai', 'agent_task', 'extension', 'refinery', 'function'] },
            function: { type: 'string', description: 'function: the AI function to run each fire, aifn:<owner>/<name> as aimeat_capabilities_list gives it; its output object is stored at output_key. `input` is its input, checked against its input schema now.' },
            function_version: { type: 'string', description: 'function: the version to run each fire (MAJOR.MINOR.PATCH). Left out, each fire runs the function\x27s current version.', zod: z.string().max(20) },
            cron: { type: 'string', required: true, description: 'Cron expression, e.g. "0 7 * * *".' },
            display_name: { type: 'string', required: true, description: 'Human-readable label.' },
            timezone: { type: 'string', description: 'IANA timezone, e.g. "Europe/Helsinki".' },
            purpose: { type: 'string', description: 'Why this runs (shown to the owner).' },
            prompt: { type: 'string', description: 'ai: instruction applied to the input memory values.' },
            input_keys: { type: 'array', description: 'ai: owner memory keys fed in as context. Each one goes to the model provider, so a key naming a record this node keeps for itself (an AI key, a payout setting, a spend limit) is refused with RESERVED_KEY.', zod: z.array(z.string().max(INPUT_LIMITS.key)) },
            input_sources: { type: 'array', description: 'ai: lists of this server each run reads fresh and gives the model beside input_keys: "team_waiting" (what waits for the owner in their teams; needs organism:read) and "late_invoices" (the owner\x27s unpaid invoices past their due date; needs finance:read).', zod: z.array(z.enum(NODE_SOURCE_IDS)) },
            output_key: { type: 'string', description: 'ai: memory key for the result (auto-generated if omitted). A record this node keeps for itself is refused with RESERVED_KEY. A record there already that no AI wrote is replaced only when you hold memory:write-as-owner; without it, name a new key.' },
            task_title: { type: 'string', description: 'agent_task: title of the task created each fire.' },
            extension_name: { type: 'string', description: 'extension: installed extension name.' },
            action_id: { type: 'string', description: 'extension: action id to run.' },
            input: { type: 'object', description: 'refinery: { prefix }, the definition to run. extension: the action\'s own parameters, passed on every fire. Without this the action runs on its built-in defaults, which is rarely what a schedule is for: the AI Music Charts radar searched the same thirty terms every night for six days and added nothing, while the same action given a wider term list found sixty-three tracks it had never seen.' },
            instance_id: { type: 'string', description: 'extension: run the action on one named instance of the extension rather than the default one.' },
            task_description: { type: 'string', description: 'agent_task: the instruction for each created task.' },
            deliver: { type: 'string', enum: ['owner'], description: 'agent_task: "owner" makes the node send each finished task\x27s result to the owner itself (the bell, and email when the owner has a notification address), with the date written by the node. Use it when the person was promised the result, so it does not depend on the agent calling a tool. ai: "owner" sends each run\x27s answer the same way, and needs notifications:send.' },
            model: { type: 'string', description: '' },
            system_prompt: { type: 'string', description: '' },
            target_agent: { type: 'string', description: 'agent_task only: target agent name (defaults to yourself; must be same owner).' },
            description: { type: 'string', description: '' },
            // The two fields below are the ones POST /v1/schedules takes on task:write (structure
            // programme 2026-11, unit 3b); createScheduleRecord reads them for both callers.
            enabled: { type: 'boolean', description: 'false creates the schedule paused: it does not fire until aimeat_schedule_update sets enabled true. Default true.' },
            constraints: { type: 'array', description: SCHEDULE_CONSTRAINTS_TEXT, zod: SCHEDULE_CONSTRAINTS_INPUT },
        },
    },
    {
        name: 'aimeat_schedule_list',
        description: 'List the schedules you created (id, kind, cron, enabled, last/next run, run count); with workflow:read, the timers of your owner\x27s workflows too. Use before updating or deleting one. With detail: true each schedule also includes what it tells the model or the agent on every fire: `prompt` (an ai schedule\x27s instruction, or the description of the task an agent_task schedule creates), `system_prompt`, `task_title`, and its description, purpose and input.',
        caller: 'agent', othersText: 'none',
        visibility: agentEverywhere,
        annotations: { title: 'List Schedules', readOnlyHint: true },
        surfaces: ['agent'],
        input: {
            detail: { type: 'boolean', description: 'true also returns each schedule\x27s prompt, system prompt or task title, description, purpose and input.' },
        },
    },
    {
        name: 'aimeat_schedule_update',
        description: 'Update one of your schedules: pause/resume (enabled=false/true), change the cron, timezone, display name, or prompt. A new prompt replaces an ai schedule\x27s instruction or the description of the task an agent_task schedule creates, and keeps the rest of its input; other kinds have no prompt and refuse NO_PROMPT. Read the current one first with aimeat_schedule_list detail: true. Re-arms the live cron immediately. The timer of a workflow is paused and resumed here; its time is changed with aimeat_workflow_save (409 WORKFLOW_TIMER).',
        caller: 'agent', othersText: 'none',
        visibility: agentEverywhere,
        annotations: { title: 'Update Schedule', readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
        // Changes something that runs on its own afterwards.
        scope: 'workflow:write',
        surfaces: ['agent'],
        input: {
            schedule_id: { type: 'string', required: true, description: 'The schedule id.' },
            enabled: { type: 'boolean', description: 'false = pause, true = resume.' },
            cron: { type: 'string', description: 'New cron expression.' },
            timezone: { type: 'string', description: 'New IANA timezone.' },
            display_name: { type: 'string', description: 'New label.' },
            prompt: { type: 'string', description: 'New prompt: an ai schedule\x27s instruction, or the description of the task an agent_task schedule creates.' },
            deliver: { type: 'string', enum: ['owner', 'none'], description: 'agent_task and ai: "owner" makes the node send each finished task\x27s result, or each answer of the ai schedule (needs notifications:send), to the owner; "none" stops that.' },
            // The fields below are the ones PATCH /v1/schedules/:id takes on workflow:write
            // (structure programme 2026-11, unit 3b); updateScheduleRecord checks them for both callers.
            purpose: { type: 'string', description: 'Why this runs, shown to the owner.', zod: z.string().max(500) },
            constraints: { type: 'array', description: `Replaces the schedule's guards. ${SCHEDULE_CONSTRAINTS_TEXT}`, zod: SCHEDULE_CONSTRAINTS_INPUT },
            input: { type: 'object', description: "Replaces the schedule's input (see aimeat_schedule_create for what each kind takes). The node checks a new input by the same rules as at creation, and a new prompt given with it goes on top." },
        },
    },
    {
        name: 'aimeat_schedule_delete',
        description: 'Cancel and remove one of your schedules. Already-spawned task occurrences are left intact; only future fires stop. The timer of a workflow is taken off in the workflow, with aimeat_workflow_save and another trigger (409 WORKFLOW_TIMER); pause it here with aimeat_schedule_update.',
        caller: 'agent', othersText: 'none',
        visibility: agentEverywhere,
        annotations: { title: 'Delete Schedule', readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
        scope: 'memory:write',
        surfaces: ['agent'],
        input: { schedule_id: { type: 'string', required: true, description: 'The schedule id.' } },
    },
    {
        name: 'aimeat_schedule_trigger',
        description: 'Run one of your schedules once, right now, without waiting for its cron. Use it immediately after creating a schedule: a job that has never run is unproven, and this is how you find out before telling anyone it works. The reply says what actually happened — "created" queued a task, "ran" executed a server-side job, "busy" means a previous run is still going, "limited" means a constraint stopped it, "error" means it ran and failed. Only "created" and "ran" are success. Then read the key the job writes to and check there is content in it; that, not this reply, is the proof.',
        caller: 'agent', othersText: 'none',
        visibility: agentEverywhere,
        // Not idempotent: each call is another real run of the job, with whatever that job does to the
        // world. openWorld because the job it runs may itself reach outside the node (ai, extension).
        annotations: { title: 'Run Schedule Now', readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
        // Running a schedule now creates the same work its cron would, only sooner.
        scope: 'task:write',
        surfaces: ['agent'],
        input: { schedule_id: { type: 'string', required: true, description: 'The schedule id.' } },
    },
    {
        name: 'aimeat_schedule_report_internal',
        description: 'If you run your OWN recurring jobs outside AIMEAT (your own cron/heartbeat), report them here so the owner sees them in the scheduler. Pass your full current set each time (it replaces the previous report). AIMEAT only displays these — it does not run them.',
        caller: 'agent', othersText: 'none',
        visibility: agentEverywhere,
        annotations: { title: 'Report Internal Schedules', readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
        scope: 'memory:write',
        surfaces: ['agent'],
        input: {
            entries: { type: 'array', required: true, description: 'Array of {name, description?, purpose?, cron?, timezone?, schedule?, status?, kind?}.', zod: z.array(z.object({
        id: z.string().max(INPUT_LIMITS.id).optional(),
        name: z.string().max(INPUT_LIMITS.name),
        description: z.string().max(INPUT_LIMITS.description).optional(),
        purpose: z.string().max(INPUT_LIMITS.description).optional(),
        cron: z.string().max(INPUT_LIMITS.line).optional(),
        timezone: z.string().max(INPUT_LIMITS.id).optional(),
        schedule: z.string().max(INPUT_LIMITS.line).optional().describe('Human-readable schedule if no cron, e.g. "Every day 07:00".'),
        status: z.enum(['active', 'paused']).optional(),
        kind: z.string().max(INPUT_LIMITS.id).optional(),
      })) },
        },
    },
    {
        name: 'aimeat_workflow_save',
        description: 'Create or update an Agent Workflow: a declared, ordered set of steps with per-step input (required_to_function) and output (success_signal) signals, run by ONE trigger, with the signal checked after each step (so you see "did it produce", not just "did it fire"). Use instead of chaining separate schedules when steps depend on each other. Pass the whole descriptor as `definition`; each step names an agent + offer and inherits that offer\'s signals + deliverable location. Rejected at save if the after-graph is not a DAG or an offer is not workflow-compatible (must publish success_signal + required_to_function + deliverable.location). A schedule trigger creates one backing cron; an event trigger fires on a matching memory write (on:"memory.write", match.key), an offer order (on:"offer.ordered", match.offer), or rows appended to a workspace row space (on:"workspace.rows", match.organism and match.workspace required, match.space optional; one run per append call, and only while the workflow\'s owner is a member who may read that space). A run an event starts receives it as variables usable in key templates and sent to an agent step as var.<name>: event_on, event_at, event_folded, and event_key | event_offer | event_organism, event_workspace, event_space, event_count, event_row_ids. One run per workflow is live at a time: an event that arrives during a run starts nothing, unless the trigger says coalesce:true, which starts ONE more run when the live run ends for everything that arrived meanwhile (event_folded says how many events, event_at is the first one\'s time); do not set coalesce on a workflow whose own step writes what its trigger matches. A step costs the permission its own endpoint asks, at save and again at a full run: work:request for an agent step (giving an agent work; a workflow saved before 2026-09-25 keeps its agent steps free), ai:use for an ai step or llm.approved, ext:invoke for an extension step, memory:read + storage:write + memory:write for a datapackage step, memory:read + work:request for export-out, work:request for trigger-geai, work:request + ai:use for a function step ({ kind: "function", function: "aifn:<owner>/<name>", input: { field: "{var}" } or input_key, result_to_key }, which calls an AI function as the run\'s principal and is bound at save to the function\'s version then unless it names one), and memory:read for a workflow that reads the owner\'s records (every signal leaf and every agent step reads one; a signals-only check needs it too); without it the answer is SCOPE_DENIED naming the permission. maxCostUsd caps what one run may spend on AI, in US dollars, counting its ai steps and the node\'s model judging its llm signals. Before an ai step\'s model call starts, the node sets aside what one attempt is expected to cost (the most one attempt cost in the workflow\'s last ten finished runs, else an equal share of the cap nobody holds) and starts it only when that fits beside what the run has spent and what its open calls hold, so ai steps that fit together still run side by side. A call holds its share until it answers, also after a timeout or a retry moved its step on. A step that does not fit waits while a call is open; with none open, the run stops with status "stopped" and says why. A step expected to cost more than the whole cap starts alone while the run has spent less. Past the cap an llm signal is not judged and passes. A save that sets costCapMorsels is refused (a morsel is not money); use maxCostUsd. The save records you as the workflow\'s saver: a run its own trigger starts answers to you, and does not start (status "refused", the owner told once) when you are disconnected or no longer hold a permission its steps need. A workspace workflow is a workflow that belongs to a workspace of an organism, so its members share it: each step names the member who does it (`by: { owner: "<account>" }`; a question may instead name `by: { group: "<group id of the organism>" }` or `by: { role: "admin" | "member" }`, and the first answer decides), the workflow may name its `owner`, who is told when a step waits for its doer, its keys stay inside the workspace, and it is saved as a draft that runs nothing until a manager of the workspace, or its named owner, publishes it with aimeat_workflow_publish. Pass organism_id and ws to save one: any member who may write in the workspace saves the draft, the answer has draft_version and installed_version, and propose, confirm_token and expected_version are refused there. A step may run another workflow as its work: action { kind: "workflow", workflow: "<id>", version?, ws?, vars?: { childVar: "{parentVar}" } }; the step waits for that child run and is green when it ends done, else red with failure code CHILD_<STATUS> naming the child run. A personal workflow runs your own personal workflows; a workspace workflow runs a published workflow of its own workspace or of another workspace of the same organism (ws), which runs there with that workspace\'s rights and its doers\' consent. Leave version out and the save binds the step to the version published now and answers it in `subflows` (with the child\'s contract and price, and `tree`, what the whole tree may do); a newer version changes nothing until you save the step with it, and that save answers `contract_diff` and is refused CONTRACT_BROKEN when a step of yours would lose a record it reads, unless the definition says accept_contract_change: true (aimeat_workflow_compare shows it first). A cycle (A runs B runs A) and more than 5 levels of sub-workflows are refused; the child\'s required variables must be in vars; a child that spends AI in a loop or a fan-out makes this workflow need maxCostUsd, which then covers the whole tree; cancelling this run cancels its children.',
        caller: 'agent', othersText: 'none',
        visibility: agentEverywhere,
        annotations: { title: 'Save Workflow', readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
        // Agent Workflows (REST: PUT/run → workflow:write; GET → workflow:read)
        scope: 'workflow:write',
        surfaces: ['agent'],
        input: {
            id: { type: 'string', required: true, description: 'Workflow id (lowercase slug); existing id = update.' },
            definition: { type: 'object', required: true, description: 'The workflow descriptor: { title, description (both localized string | {locale:text}), trigger {kind:"schedule"|"manual"|"event", cron?, timezone?, on?, match?, coalesce?}, vars[], steps[{id, agent, offer, after?, description, required_to_function?, success_signal?, retry?, timeout_min, feedback_key?}], on_step_fail:"inspect", llm?{approved}, maxCostUsd?, log_retention_days?, loops?[{id, kind:"for"|"while", first, last, count?, while?, max, feedback_key?}] }. LOOPS repeat a block of steps (every step from `first` to `last` along the after edges) without a cycle: kind "for" runs it `count` rounds (a number or "{var}", count <= max); kind "while" runs it again after `last` while the `while` condition (deterministic, the grammar of a step\'s when) holds; `max` (1..1000) is required for both, and nested loops\' max values multiply to at most 1000. Key templates take `{round_<id>}` (1-based) for a record per round; from round 2 an agent step\'s task carries `round`, `previous_output` and the loop\'s feedback_key (templated with the round that just ended) as data. A while loop still true at max puts `last` in waiting-human with human.loop set and asks the workflow\'s owner: answer with aimeat_workflow_answer picks ["accept"], ["more"] with other = the number of rounds to add, or ["stop"]. A step outside a block that depends on a step inside it must come after `last`. A step with two or more `after` predecessors may take join {mode:"all"|"any"|"count", count?, rest?:"continue"|"cancel"}: any starts it when the first produced, count when `count` did; rest cancel skips the ones still open (skipReason join-cancelled, no failure); a join that can no longer hold fails JOIN_UNREACHABLE. An agent or ai step may take for_each {from_key | from_var, path?, as, max (1..100), join?}: it runs once per item of the list (a record, or a run variable holding a JSON list), each branch with {<as>} (the item) and {<as>_index} in its keys, prompt and success_signal, which must name one of them; an agent gets one task per branch (scope var.<as>, its own deliverable_key, workflow-branch); green when the join over the branches holds (all by default). An empty list skips the step (skipReason empty-list) and the next steps run; a list longer than max fails LIST_TOO_LONG and dispatches nothing.A step dispatched again (a retry) tells its agent `attempt`, `previous_failure` and, with feedback_key (a key template), the record of feedback to read as data. log_retention_days (1..3650) keeps a run\'s log (aimeat_workflow_run_log) that many days after the run ended when retention folds the run. Signals/deliverable.location are inherited from each step\'s offer; a step using an `llm` signal leaf requires llm.approved=true. maxCostUsd (US dollars, per run) caps what a run spends on AI, its ai steps and the judging of its llm signals together: an ai step\'s model call starts only when what one attempt is expected to cost fits in what is left, and holds that share until the call answers, also after a timeout or a retry; otherwise the step waits for the open calls or stops the run. A step expected to cost more than the whole cap starts alone while the run has spent less. Rejected if the graph is not a DAG or an offer is not workflow-compatible. PAID LOOPS AND FAN-OUTS: a loop whose block holds a paid step (an ai step, or a step whose checks have an llm leaf), or a paid for_each step, needs maxCostUsd (COST_CAP_REQUIRED names the steps and the worst case). When such a step may run more than 20 times in a run (rounds times branches), the definition needs a cost_confirmation, asked once: COST_CONFIRMATION_REQUIRED states the price and the exact object to send, with its `structure` hash; it holds while the loops\' limits, the branches, the paid steps and their models stay the same (a new price from past runs asks nothing; a definition saved again as read, or without cost_confirmation, keeps it), and a structural change asks again. The answer then carries `cost` {per_round_usd, worst_case_usd, rounds_covered_by_cap, basis: past-runs|model-price|none, note, max_paid_calls} and, for agent steps in a loop or fan-out, `tasks` {max_per_run}. In a run nothing waits for a person by default: the holder is told once at 80 % of the cap; at the cap the run ends stopped (reason cost-cap-reached) and the holder is told; a loop round whose paid steps produced exactly what the round before did ends the loop and the run goes on. on_cost_limit:"ask" makes the run pause at the cap with a question (raise with US dollars in other, or stop); on_no_progress:"ask" makes the loop pause with a question (continue or stop).' },            propose: { type: 'boolean', description: 'Operator flow (server MCP only): return a diff vs the current definition + a single-use confirm_token WITHOUT saving.' },
            confirm_token: { type: 'string', description: 'Token from the propose step — applies exactly the proposed definition.' },
            expected_version: { type: 'number', description: 'The version you read (aimeat_workflow_get answers it as `version`). Given, the save lands only when the workflow is still at that version, and is refused with VERSION_CONFLICT otherwise; 0 means it must not exist yet. Leave it out to overwrite whatever is there.' },
            ...WORKSPACE_WORKFLOW_INPUT,
        },
    },
    {
        name: 'aimeat_workflow_get',
        description: 'Inspect workflows. Omit id to list all your workflows; pass an id for its definition + the derived blueprint (the whole input→output flow + the memory keys each step touches) + recent runs. The recent runs are the ones that dispatched agents; a signals-only check is not a run and is not listed among them. A run the node ended itself has a reason: "stopped" at its spending limit (maxCostUsd), or "refused" when its trigger found the workflow\'s saver disconnected or short of a permission (the owner can run it once as themselves from the notification, or approve the permission again). Use before editing or running, and to read a run\'s outcome. The answer for one workflow also has `version`, the number aimeat_workflow_save takes as expected_version, and `health`, the trend over its last 20 runs. One run is aimeat_workflow_run_get, the earlier versions aimeat_workflow_versions, the older runs aimeat_workflow_history. With organism_id and ws it reads that workspace\'s workflows instead, for any member who reads the workspace: without id one line per workflow (installed, draft, last run); with id the installed definition, the draft waiting for a manager, `doers` (who does each step and whether that member allowed it), `health`, recent runs, and whether you are a manager (`manager`) and may save drafts (`may_write`).',
        caller: 'agent', othersText: 'shared',
        visibility: agentEverywhere,
        annotations: { title: 'Get Workflow', readOnlyHint: true },
        scope: 'workflow:read',
        surfaces: ['agent'],
        input: { id: { type: 'string', description: 'Omit to list; pass for one workflow\'s detail.' }, ...WORKSPACE_WORKFLOW_INPUT },
    },
    {
        name: 'aimeat_workflow_run_get',
        description: 'Read ONE run of a workflow: its status, each step with its state, what the definition and its checks were when it started (`defSnapshot`, `resolved`), the version of the definition it ran (`defVersion`), its variables, and `reruns` when it was continued from a failed step. Use it to say where a run is or why it ended; the step states are pending, dispatched, waiting-human, green, input-red, output-red, timed-out, agent-offline, skipped (a step before it failed) and not-taken (its `when` did not hold, which is no failure). A dispatched step with `waitingComputer` waits for the computer of its agent to connect, which is no failure either. A run older than the ones the workflow keeps answers NOT_FOUND: it is one line in aimeat_workflow_history. With organism_id and ws it reads a run of that workspace\'s workflow, with the values its steps observed; any member who reads the workspace may.',
        caller: 'agent', othersText: 'shared',
        visibility: agentEverywhere,
        annotations: { title: 'Get Workflow Run', readOnlyHint: true },
        scope: 'workflow:read',
        surfaces: ['agent'],
        input: {
            id: { type: 'string', required: true, description: 'The workflow id.' },
            run_id: { type: 'string', required: true, description: 'The run id (from aimeat_workflow_get recentRuns, or the answer of aimeat_workflow_run).' },
            ...WORKSPACE_WORKFLOW_INPUT,
        },
    },
    ...workflowRunLogTools,
    ...workflowSubflowTools,
    {
        name: 'aimeat_workflow_versions',
        description: 'The versions of a workflow definition. Every save writes a new version and keeps the one it replaced, 50 of them. The answer lists the current version and the kept earlier ones, newest first, each with when and by whom it was saved and what it changed against the one before: the steps added, removed and changed by id, whether the trigger changed, and the settings that differ. Pass `version` to get that version\'s whole definition as `definition` as well. Use it when a workflow stopped working after a change, to say what changed, and before aimeat_workflow_restore. With organism_id and ws it lists the installed versions of that workspace\'s workflow; any member who reads the workspace may.',
        caller: 'agent', othersText: 'shared',
        visibility: agentEverywhere,
        annotations: { title: 'Workflow Versions', readOnlyHint: true },
        scope: 'workflow:read',
        surfaces: ['agent'],
        input: {
            id: { type: 'string', required: true, description: 'The workflow id.' },
            version: { type: 'number', description: 'A kept version whose whole definition to add to the answer.' },
            ...WORKSPACE_WORKFLOW_INPUT,
        },
    },
    {
        name: 'aimeat_workflow_restore',
        description: 'Save an earlier version of a workflow definition again as the newest one. A restore is a save: the version in force now stays in the history, nothing is rewound, the trigger is synced, and you need what any save of that definition needs. Read the versions with aimeat_workflow_versions and say to the owner what the restore changes before you do it. ALREADY_CURRENT when the version is the current one; NOT_FOUND when it is not kept. With organism_id and ws it restores a version of that workspace\'s workflow: a manager of the workspace does this (MANAGER_REQUIRED otherwise), and the version is saved as the workspace\'s draft and published again at once.',
        caller: 'agent', othersText: 'none',
        visibility: agentEverywhere,
        annotations: { title: 'Restore Workflow Version', readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
        scope: 'workflow:write',
        surfaces: ['agent'],
        input: {
            id: { type: 'string', required: true, description: 'The workflow id.' },
            version: { type: 'number', required: true, description: 'The kept version to save again (from aimeat_workflow_versions).' },
            ...WORKSPACE_WORKFLOW_INPUT,
        },
    },
    {
        name: 'aimeat_workflow_history',
        description: 'The older runs of a workflow. A workflow keeps its 50 newest runs whole, its failed runs for 90 days and its 10 newest checks; an older run is folded into ONE summary line (the day, the result, the duration, what it spent on AI, the step counts) and its record is deleted. The answer has those lines newest first, `folded` (how many runs were ever folded), `foldable` (how many stored runs a fold would take now) and `keeps` (the limits). When a run ends the node folds the three oldest on its own, however many wait; aimeat_workflow_fold folds them all at once. With organism_id and ws it reads the history of that workspace\'s workflow; any member who reads the workspace may.',
        caller: 'agent', othersText: 'shared',
        visibility: agentEverywhere,
        annotations: { title: 'Workflow Run History', readOnlyHint: true },
        scope: 'workflow:read',
        surfaces: ['agent'],
        input: { id: { type: 'string', required: true, description: 'The workflow id.' }, ...WORKSPACE_WORKFLOW_INPUT },
    },
    {
        name: 'aimeat_workflow_fold',
        description: 'Fold every stored run a workflow no longer keeps whole into a summary line, and delete the run records. The step details and the values those runs observed are gone after it, and it CANNOT be undone. Read `foldable` from aimeat_workflow_history first, say the count to the owner, and fold only when they said yes. With organism_id and ws it folds the runs of that workspace\'s workflow: a manager of the workspace does this (MANAGER_REQUIRED otherwise).',
        caller: 'agent', othersText: 'none',
        visibility: agentEverywhere,
        annotations: { title: 'Fold Workflow Runs', readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
        scope: 'workflow:write',
        surfaces: ['agent'],
        input: { id: { type: 'string', required: true, description: 'The workflow id.' }, ...WORKSPACE_WORKFLOW_INPUT },
    },
    {
        name: 'aimeat_workflow_preflight',
        description: 'What a run of this workflow would do if it started now, without starting anything: the agents it would give work to, each step with what is in memory now and whether it would be skipped as already done, how many steps would run, the longest the steps may wait in all, the last run, the resolved variables, maxRounds (the most times one step may run over its loops) and maxBranches (the most branches one fan-out step may dispatch). A workflow with a paid loop or fan-out also gets `cost` {per_round_usd, worst_case_usd, rounds_covered_by_cap, basis, note, max_paid_calls}: null where no estimate exists, never a guess; agent steps in a loop or fan-out give `tasks` {max_per_run}. Show it to the owner before the first run of a workflow or after a change. It reads the owner\'s records as a check does, so it needs the same permissions; WORKFLOW_STALE means an offer a step names has changed or gone. With organism_id and ws it checks that workspace\'s published workflow; any member who reads the workspace may.',
        caller: 'agent', othersText: 'shared',
        visibility: agentEverywhere,
        annotations: { title: 'Preflight Workflow', readOnlyHint: true },
        scope: 'workflow:read',
        surfaces: ['agent'],
        input: { id: { type: 'string', required: true, description: 'The workflow id.' }, ...WORKSPACE_WORKFLOW_INPUT },
    },
    {
        name: 'aimeat_workflow_cancel',
        description: 'Stop a workflow run that is in flight (running or waiting for a step or a person). Its open steps are marked skipped and nothing after them starts; work already given to an agent is left as it is. A run that has ended while branches of a fan-out step go on (join rest continue) keeps its status, and those branches and their child runs stop. RUN_NOT_CANCELLABLE when the run is unknown, or has ended with nothing going on. Do not cancel a run only because it waits for the owner: a waiting run is doing what it should. With organism_id and ws it stops a run of that workspace\'s workflow; a member who may write in the workspace may.',
        caller: 'agent', othersText: 'none',
        visibility: agentEverywhere,
        annotations: { title: 'Cancel Workflow Run', readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
        scope: 'workflow:write',
        surfaces: ['agent'],
        input: {
            id: { type: 'string', required: true, description: 'The workflow id.' },
            run_id: { type: 'string', required: true, description: 'The run to stop.' },
            ...WORKSPACE_WORKFLOW_INPUT,
        },
    },
    {
        name: 'aimeat_workflow_rerun',
        description: 'Continue a workflow run that ended `partial` from the step that failed, in the SAME run. That step and every step after it that did not produce go back to pending and run again; the steps that produced are left alone; the run\'s spending limit keeps counting what it already spent. Fix the cause first (the missing input, the agent that was offline), then continue: a step that fails the same way ends the run partial again. You answer for the remaining steps, so you need what starting the run needs. STEP_NOT_FAILED when the step is not the failed one (continue from the step that failed, the skipped ones follow), RUN_NOT_PARTIAL when the run did not end with a failed step, RUN_IN_FLIGHT when another run of a workflow that does not allow overlap is live. With organism_id and ws it continues a run of that workspace\'s workflow; a member who may write in the workspace may.',
        caller: 'agent', othersText: 'none',
        visibility: agentEverywhere,
        annotations: { title: 'Continue Workflow Run', readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
        scope: 'workflow:write',
        surfaces: ['agent'],
        input: {
            id: { type: 'string', required: true, description: 'The workflow id.' },
            run_id: { type: 'string', required: true, description: 'The run that ended partial.' },
            step_id: { type: 'string', required: true, description: 'The step that failed (input-red, output-red, timed-out or agent-offline).' },
            ...WORKSPACE_WORKFLOW_INPUT,
        },
    },
    {
        name: 'aimeat_workflow_delete',
        description: 'Delete a workflow: its definition, its trigger and its schedule. It CANNOT be undone, so do it only when the owner asked for exactly this workflow to go. Without with_runs its runs stay readable by id; with_runs:true removes its run records and the summary lines of its older runs too. With organism_id and ws it deletes that workspace\'s workflow, its draft and its installed copy: a manager of the workspace does this (MANAGER_REQUIRED otherwise). The installed copy of a workspace workflow is never deleted without them (WORKSPACE_WORKFLOW).',
        caller: 'agent', othersText: 'none',
        visibility: agentEverywhere,
        annotations: { title: 'Delete Workflow', readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
        scope: 'workflow:write',
        surfaces: ['agent'],
        input: {
            id: { type: 'string', required: true, description: 'The workflow id.' },
            with_runs: { type: 'boolean', description: 'Remove the workflow\'s runs and their summary lines too. Default false.' },
            ...WORKSPACE_WORKFLOW_INPUT,
        },
    },
    {
        name: 'aimeat_workflow_run',
        description: 'Run a workflow. mode="signals-only" is a CHECK: it evaluates every step\'s signals against existing memory with NO dispatch, costs nothing, returns each step\'s verdict inline, and is kept apart from the runs (it does not appear in the run history or the health); mode="full" executes the steps live (dispatches the agent tasks, which takes time and spends their budget; poll aimeat_workflow_get for progress). Use signals-only to validate a workflow or to see what is already in memory before a full run. A full start while a live run of the same workflow is in flight starts NOTHING unless the definition sets parallel:true: the answer then has skipped:true and the id of the run that is running, not a new one. Read the flag before treating the id as yours. With organism_id and ws it starts that workspace\'s published workflow (a draft runs nothing): a member who may write in the workspace may, the run records that member as its starter, each step is done by the member the step names, and target "sandbox" is refused.',
        caller: 'agent', othersText: 'shared',
        visibility: agentEverywhere,
        annotations: { title: 'Run Workflow', readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
        scope: 'workflow:write',
        surfaces: ['agent'],
        input: {
            id: { type: 'string', required: true, description: 'The workflow id.' },
            mode: { type: 'string', required: true, description: 'signals-only | full', enum: ['signals-only', 'full'] },
            vars: { type: 'object', description: 'The run\'s input, as { varName: value } over the vars the workflow declares. A workflow that takes input is a constant without this. Anything it does not declare is ignored, and a declared var left out falls back to its default.', zod: z.record(z.string(), z.string().max(INPUT_LIMITS.text)) },
            target: { type: 'string', description: 'With mode="full": "sandbox" writes every key under a per-run prefix so a trial cannot touch what a live run produced. Default "live".', enum: ['live', 'sandbox'] },
            ...WORKSPACE_WORKFLOW_INPUT,
        },
    },
    {
        name: 'aimeat_workflow_pending_inputs',
        description: 'List every workflow step currently WAITING FOR HUMAN INPUT across the owner\'s active runs: the pinned question (prompt + options), when it was asked, and the deadline after which the step\'s timeout policy fires. Use to list "things waiting on the owner" — then relay the owner\'s decision with aimeat_workflow_answer. The list also has the questions of workspace workflows put to the owner (a workspace workflow belongs to a workspace, and each question names the members it is put to): such a question has organism_id and ws (pass both to aimeat_workflow_answer), `to` (the members it is put to), and, when its step says so, `work` (what kind of work it is for the person), `about_key` (the record it is about), `escalates_at` and `escalates_to` (when it moves on and to whom) and `escalated_from` (whom it was put to before).',
        caller: 'agent', othersText: 'named',
        visibility: agentEverywhere,
        annotations: { title: 'List Pending Workflow Inputs', readOnlyHint: true },
        // The words GET /v1/workflows/pending-inputs asks (secaudit 2026-10 follow-up, A4).
        scope: 'workflow:read',
        surfaces: ['agent'],
        input: {},
    },
    {
        name: 'aimeat_workflow_answer',
        description: 'Answer a workflow step that is waiting for human input (state "waiting-human") ON THE OWNER\'S BEHALF — only relay a decision the owner actually made (e.g. from a conversation or an inbox reply); never invent one. Picks are validated against the question pinned at ask time. The answer is written to the step\'s answer_to_key so downstream steps branch on it; the run then advances. A loop\'s limit question (the step\'s human.loop is set) takes picks ["accept"] (the loop ends, the run goes on), ["more"] with other = how many rounds to add (no step of the run runs more than 1000 times; the question says how many fit), or ["stop"] (the run is cancelled); exactly one pick, anything else is BAD_ANSWER. A loop\'s no-progress question (human.noProgress; only with the workflow\'s on_no_progress "ask") takes ["continue"] or ["stop"]. A run paused at its cost cap (the step\'s human.cost is set; only with on_cost_limit "ask") takes ["raise"] with other = the US dollars to add to this run\'s cap only (above 0, at most 10000), or ["stop"]; relay only an amount the owner chose. With organism_id and ws it answers a question of that workspace\'s workflow: only for an owner the question was put to (its `to` in aimeat_workflow_pending_inputs), and NOT_ASKED otherwise.',
        caller: 'agent', othersText: 'none',
        visibility: agentEverywhere,
        annotations: { title: 'Answer Workflow Input', readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
        scope: 'workflow:write',
        surfaces: ['agent'],
        input: {
            workflow_id: { type: 'string', required: true, description: 'The workflow id.' },
            run_id: { type: 'string', required: true, description: 'The run id (from aimeat_workflow_pending_inputs).' },
            step_id: { type: 'string', required: true, description: 'The waiting step id.' },
            picks: { type: 'array', required: true, description: 'Option ids from the pinned question (may be empty when answering with `other` alone).', zod: z.array(z.string().max(INPUT_LIMITS.id)) },
            other: { type: 'string', description: 'Free-text answer; only when the question allows it.' },
            ...WORKSPACE_WORKFLOW_INPUT,
        },
    },
    {
        name: 'aimeat_workflow_publish',
        description: 'Publish a workspace workflow, so it runs. A workspace workflow belongs to a workspace of an organism, each of its steps is done by the member the step names, and it is saved as a draft (aimeat_workflow_save with organism_id and ws) that runs nothing until it is published. A manager of the workspace publishes (its creator, or an admin or the creator of the organism; MANAGER_REQUIRED otherwise): the draft becomes the published version and is installed to run in that manager\'s name. Each agent step and ai step given to another member then waits until that member allows it, and the answer lists where each consent stands (`consents`: allowed, or waiting with the request the member answers). A member allows a step with aimeat_workflow_consent_set. Say to the owner what the workflow will do and who does each step before you publish. Read the draft first (aimeat_workflow_get with organism_id and ws) and send its `draft.version` and `draft.at` as draft_version and draft_at: when somebody saved another draft after you read it, nothing is published and the answer is DRAFT_CHANGED. Without them the draft that waits at that moment is published, and your owner\'s own steps in it are allowed with it. `warnings` in the answer names what is not as the definition says, for example a timer that stays paused.',
        caller: 'agent', othersText: 'none',
        visibility: agentEverywhere,
        annotations: { title: 'Publish Workspace Workflow', readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
        scope: 'workflow:write',
        surfaces: ['agent'],
        input: {
            id: { type: 'string', required: true, description: 'The workflow id in its workspace.' },
            ...WORKSPACE_WORKFLOW_REQUIRED,
            draft_version: { type: 'number', description: 'The version of the draft you read (`draft.version` in aimeat_workflow_get), a whole number; 0 when no draft waited and you take the published version into use.' },
            draft_at: { type: 'string', description: 'The time of the draft you read (`draft.at` in aimeat_workflow_get), as it was answered.' },
        },
    },
    {
        name: 'aimeat_workflow_consents',
        description: 'The steps of workspace workflows that are given to the owner, across every workspace, and where the owner\'s consent to each stands. A workspace workflow belongs to a workspace and each step is done by the member it names; an agent step gives work to that member\'s agent and an ai step runs on that member\'s AI account, so the step waits until the member allows it. Each entry has the organism and ws, the workflow, the step and its description, the kind (agent or ai), `state` (allowed, waiting, declined, withdrawn, expired, or changed when the published step is no longer the one allowed), `current` (false when the installed version no longer gives this step to the owner), who published it, and the dates. An entry with a daily limit has per_day and used_today. Use it when the owner asks what their workspaces\' workflows may do in their name; change one with aimeat_workflow_consent_set.',
        caller: 'agent', othersText: 'always',
        visibility: agentEverywhere,
        annotations: { title: 'List Workflow Step Consents', readOnlyHint: true },
        scope: 'workflow:read',
        surfaces: ['agent'],
        input: {},
    },
    {
        name: 'aimeat_workflow_consent_set',
        description: 'Allow, decline or take back the owner\'s consent to one step of a workspace workflow that is given to them. A workspace workflow belongs to a workspace and each step is done by the member it names: an agent step gives work to that member\'s agent and an ai step spends that member\'s AI account, so it runs only after that member allows it. decision "allow" lets the step run in the owner\'s name (days sets when the consent ends; without it, it does not end), and per_day sets the most times a day the step starts, a list step counted once per item; when the day is full the step waits until the next UTC day. On a step already allowed, per_day alone changes only the limit. "decline" answers a waiting request with no, "withdraw" takes an earlier consent back from the next step on. Only the member the step names decides (NOT_YOURS otherwise), and you need the permission the step spends: work:request for an agent step, ai:use for an ai step (SCOPE_DENIED otherwise). A question step needs no consent (INVALID_INPUT). Act only on the owner\'s own decision, and say what the step will do before you allow it.',
        caller: 'agent', othersText: 'none',
        visibility: agentEverywhere,
        annotations: { title: 'Set Workflow Step Consent', readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
        scope: 'workflow:write',
        surfaces: ['agent'],
        input: {
            id: { type: 'string', required: true, description: 'The workflow id in its workspace.' },
            step_id: { type: 'string', required: true, description: 'The step given to the owner (from aimeat_workflow_consents or the doers of aimeat_workflow_get).' },
            ...WORKSPACE_WORKFLOW_REQUIRED,
            decision: { type: 'string', required: true, description: 'allow | decline | withdraw', enum: ['allow', 'decline', 'withdraw'] },
            days: { type: 'number', description: 'With allow: the consent ends after this many days (1 to 3650). Leave it out for a consent that does not end.' },
            per_day: { type: 'number', description: 'With allow: the most times a day the step starts in the owner\'s name (1 to 100000); 0 takes the limit off. Leave it out to keep the limit as it is; there is none until one is set.' },
        },
    },
    {
        name: 'aimeat_task_list',
        description: 'List the tasks assigned TO this agent (paginated; optional status filter such as queued, active, done, failed, declined). Each entry includes title, status, and todo counts. Poll for queued work, then aimeat_task_get for full detail. To assign a task to another same-owner agent, use aimeat_task_create instead.',
        caller: 'agent', othersText: 'named',
        visibility: agentEverywhere,
        annotations: { title: 'List Tasks', readOnlyHint: true },
        // On `primitives`: Take work, hand it back.
        surfaces: ['agent', 'primitives', 'chat'],
        input: {
            status: { type: 'string', description: 'Optional task status filter.', zod: z.enum(['draft', 'queued', 'active', 'stalled', 'done', 'failed', 'declined']) },
            page: { type: 'number', description: 'Page number (default 1).' },
            per_page: { type: 'number', description: 'Results per page (default 20, max 100).' },
            target_agent_name: { type: 'string', description: "Another agent of the same owner whose tasks to list instead of your own, when the person asks what that agent is working on or why it does nothing. Needs the permissions task:read and agent:write. Leave it out for your own tasks.", zod: z.string().min(1).max(200) },
        },
    },
    {
        name: 'aimeat_task_create',
        description: 'Queue a task for one of your owner\'s agents (yourself or any same-owner agent). The owner sees it in their dashboard. Use this to ask another crew or worker to do something. Pass `files` to give the target agent documents to work on (an invoice PDF, a form, a dataset) — references only, never bytes; it reads them as presigned URLs via aimeat_task_get.',
        caller: 'agent', othersText: 'none',
        visibility: agentEverywhere,
        annotations: { title: 'Create Task', readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
        scope: 'task:write',
        surfaces: ['agent', 'chat'],
        input: {
            target_agent: { type: 'string', required: true, description: 'Name of the agent the task is FOR. Must be owned by the same owner as the calling agent.' },
            title: { type: 'string', required: true, description: 'Short human-readable title for the task.' },
            description: { type: 'string', required: true, description: 'The actual prompt / instruction for the target agent.' },
            status: { type: 'string', enum: ['draft', 'queued'], description: 'Default "queued" (visible to target immediately). Use "draft" for owner-review-first.' },
            files: { type: 'array', description: 'Up to 20 file REFERENCES the target agent needs: "<owner@node>/<storage key>" each (a bare key means one of your own files). You must be able to read each file yourself.', zod: z.array(z.string().max(INPUT_LIMITS.key)).max(20) },
            scope: { type: 'array', description: 'Named parameters the receiving runner DISPATCHES on, each { name, value, type?, description? }. A fleet runner recognises work by a `kind` entry here and takes its pointers (a memory key, an app id) from the others; the description is prose for a model, and a pointer put in the title is the standard way to build a task nothing picks up.', zod: z.array(z.object({
                name: z.string().max(INPUT_LIMITS.name).describe('Field name the receiving runner reads, e.g. "kind", "memory_key", "app_id".'),
                value: z.string().max(INPUT_LIMITS.text),
                type: z.enum(['text', 'url', 'memory_key', 'number', 'cron']).optional()
                    .describe('How to read the value. Defaults to "text".'),
                description: z.string().max(INPUT_LIMITS.description).optional().describe('What this field is for, for whoever reads the task.'),
            })).max(20) },
            start: { type: 'string', enum: ['automatic', 'confirm'], description: "How THIS task starts. 'confirm' = it waits for the owner's OK; 'automatic' = the agent proposes its plan and goes on (needs agent:write, never for your own task). Leave it out to use the agent's own setting. The answer's `start` says whether it runs now or waits, and why: tell the person." },
            // The fields below are the ones POST /v1/agents/:name/tasks takes on the same word
            // (structure programme 2026-11, unit 3b); createTask validates them for both callers.
            rules: { type: 'array', description: 'Rules the target agent must keep while it works, one sentence each (for example "Never send mail").', zod: z.array(z.string().max(INPUT_LIMITS.description)).max(50) },
            verification: { type: 'object', description: 'How the owner will judge the result: what they expect to get, and the checks that prove it.', zod: z.object({
                user_expects: z.string().max(INPUT_LIMITS.description).describe('What the owner expects to receive, in their words.'),
                technical_checks: z.array(z.string().max(INPUT_LIMITS.description)).max(50).describe('Checks that show the work is done.'),
            }) },
            todos: { type: 'array', description: "A plan given with the task: the steps in order. A step that spends money, sends mail as the owner or deletes the owner's data declares it in `effects`, and then the task waits for the owner's OK.", zod: z.array(z.object({
                id: z.string().max(INPUT_LIMITS.id).describe('Step id, unique in this task.'),
                order: z.number().describe('Position of the step, from 1.'),
                title: z.string().max(INPUT_LIMITS.title),
                description: z.string().max(INPUT_LIMITS.description).optional(),
                environment: z.enum(['aimeat', 'agent']).describe("'aimeat' when the step runs on this node, 'agent' when the agent runs it on its own side."),
                environment_reason: z.string().max(INPUT_LIMITS.line).optional(),
                verification: z.string().max(INPUT_LIMITS.description).optional(),
                estimate_minutes: z.number().optional(),
                effects: z.array(z.enum(['spend', 'send_as_owner', 'delete'])).max(3).optional(),
            })).max(100) },
            resources: { type: 'object', description: 'What the target agent may read for this task besides `files`: knowledge packages, memory keys and memory key prefixes.', zod: z.object({
                knowledge_packages: z.array(z.string().max(INPUT_LIMITS.key)).max(50).optional(),
                memory_keys: z.array(z.string().max(INPUT_LIMITS.key)).max(100).optional(),
                memory_prefixes: z.array(z.string().max(INPUT_LIMITS.key)).max(50).optional(),
            }) },
            parent_task_id: { type: 'string', description: 'The task this one is part of, when you split a larger task into pieces.', zod: z.string().max(INPUT_LIMITS.id) },
        },
    },
    {
        name: 'aimeat_task_get',
        description: 'Get the full detail of one task assigned to this agent: description, scope, rules, verification criteria, resources (including any attached FILES, each with a presigned download_url to fetch out-of-band), and the ordered todo list with per-todo status. Only the agent the task belongs to may read it. Call after aimeat_task_list to load everything needed before proposing todos or starting work.',
        caller: 'agent', othersText: 'named',
        visibility: agentEverywhere,
        annotations: { title: 'Get Task', readOnlyHint: true },
        surfaces: ['agent', 'chat'],
        input: { task_id: { type: 'string', required: true, description: 'Task identifier.' } },
    },
    {
        name: 'aimeat_task_propose_todos',
        description: "Propose TODOs for a queued task, a task that started on its own and has no plan yet (e.g. the Hello Integration test task), or re-propose after the owner has requested changes. The server preserves the prior proposal as outdated history. Mark each step that spends money, sends mail or a message in the owner's name, or deletes the owner's data with `effects`: such a plan waits for the owner's OK whatever the agent's setting. The answer's `next` says what to do: 'go_on' (the task is active, carry out the plan) or 'wait_for_owner' (the owner has been told; do nothing until the task is active).",
        caller: 'agent', othersText: 'none',
        visibility: agentEverywhere,
        annotations: { title: 'Propose Task TODOs', readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
        surfaces: ['agent'],
        input: {
            task_id: { type: 'string', required: true, description: 'Task identifier.' },
            todos: { type: 'array', required: true, description: "Array of TODOs with title, optional description, verification, estimate_minutes, and effects (any of 'spend', 'send_as_owner', 'delete').", zod: z.array(z.object({
                title: z.string().max(INPUT_LIMITS.title).describe('TODO title'),
                description: z.string().max(INPUT_LIMITS.description).optional().describe('TODO details'),
                verification: z.string().max(INPUT_LIMITS.description).optional().describe('How completion can be verified'),
                estimate_minutes: z.number().optional().describe('Estimated work time in minutes'),
                effects: z.array(z.enum(['spend', 'send_as_owner', 'delete'])).optional()
                    .describe("Declare what this step does that the owner must see first: 'spend' (money), 'send_as_owner' (mail or a message in the owner's name), 'delete' (removes the owner's data). A plan with any of these waits for the owner's OK."),
            })) },
        },
    },
    {
        name: 'aimeat_task_start',
        description: "Start a task that waits for the owner's OK, because the owner told you to (\"go ahead\", \"start it\"). Only on the owner's word, and only for another of their agents: never your own task. A task held because its agent can spend money, send mail as the owner or delete as the owner, or because its plan says it will, starts when you hold agent:write, agent:permissions-add and the same permission yourself; otherwise it is refused, and you tell the person to press Start in the notification they got or in Tasks. With `action` you steer such a task instead: \"release\" lets the agent see a draft, \"pause\" pauses a running task, \"request_changes\" with `message` sends the agent's plan back for changes, and \"start\" (the default) also starts a paused or stalled task again. These, and starting a paused or stalled task, need agent:write beside task:write.",
        caller: 'agent', othersText: 'none',
        visibility: agentEverywhere,
        annotations: { title: 'Start a Waiting Task', readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
        // Starts work that was waiting for the owner's OK, on the owner's word.
        scope: 'task:write',
        // On `agent`: The person's own AI starting a waiting task on their word, and setting whether an agent's
        // tasks start on their own at all.
        surfaces: ['agent'],
        input: {
            task_id: { type: 'string', required: true, description: 'The task, from aimeat_task_list.' },
            action: { type: 'string', enum: ['start', 'release', 'pause', 'request_changes'], description: 'What to do with it. Default: start.' },
            message: { type: 'string', description: 'With request_changes: what to change, in words the agent reads.', zod: z.string().min(1).max(4096).optional() },
        },
    },
    {
        name: 'aimeat_task_delete',
        description: "Remove a task that is not running: one of your own, or one of another agent of the same owner when the person tells you to (\"get rid of that waiting task\", \"clear what the news agent has queued\"). Find the task with aimeat_task_list (target_agent_name for another agent's). The task and its event history are removed for good; what the agent already produced stays in its memory. A task of another agent needs the permissions task:write and agent:write. An ACTIVE task is refused with INVALID_STATE: a running task is paused by the person in their Tasks view, or it finishes, and it is removed after that. To refuse your own task and keep it in the list with your reason, use aimeat_task_decline.",
        caller: 'agent', othersText: 'none',
        visibility: agentEverywhere,
        annotations: { title: 'Remove a Task', readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
        // Ends work that was queued: the word that creates and starts a task.
        scope: 'task:write',
        // On `agent`: the person's own AI clearing away work that waits, on their word.
        surfaces: ['agent'],
        input: { task_id: { type: 'string', required: true, description: 'The task to remove, from aimeat_task_list.', zod: z.string().min(1).max(256) } },
    },
    {
        name: 'aimeat_agent_scope_narrow',
        description: "Replace one of the owner's agents' \"all permissions\" (*) with the named permissions it actually used, as the node recorded them. Use it only when the person agrees after you showed them the list (aimeat_agents_list: task_start_wildcard.proposal) and told them what it takes away: everything the agent has not used so far. The node never makes this narrowing by itself; the agent keeps all permissions until the person decides. Refused when nothing it used is on record yet. Needs agent:permissions.",
        caller: 'agent', othersText: 'none',
        visibility: agentEverywhere,
        annotations: { title: 'Narrow an Agent to What It Used', readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
        // Takes an agent's * away for the words it used: changing a sibling's permissions, the word
        // POST /v1/agents/:name/scope-narrowing asks too.
        scope: 'agent:permissions',
        surfaces: ['agent'],
        input: { target_agent_name: { type: 'string', required: true, description: 'The agent holding * to narrow (same owner as you).' } },
    },
    {
        name: 'aimeat_agent_task_start_set',
        description: "Set whether one of the owner's agents starts its tasks on its own ('automatic': it proposes its plan and goes on, and the owner sees what was done) or waits for the owner's OK on each ('confirm'). Use it when the person says so (\"let the concierge start its tasks by itself\"). null leaves it to the agent's mode again. Never for yourself. An agent that can spend money, send mail as the owner or delete as the owner always waits whatever this says; the answer's task_start_held_by names those permissions. An app the person let start tasks may still start such a waiting task, and the person is told each time; task_start_app_waits true makes it wait for the person also then (\"don't let apps start the buyer's tasks\"), false lets the app start it again. Send task_start, task_start_app_waits or both; or, on its own, task_start_floor: the permissions from task_start_held_by that no longer hold the agent's tasks, which needs agent:permissions-add too and only names permissions you hold yourself. Do that only when the person says the agent may work without their OK.",
        caller: 'agent', othersText: 'none',
        visibility: agentEverywhere,
        annotations: { title: 'Set How an Agent\'s Tasks Start', readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
        // Changes whether an agent's work starts without asking: the agent:write word, like its mode.
        scope: 'agent:write',
        surfaces: ['agent'],
        input: {
            target_agent_name: { type: 'string', required: true, description: 'The agent this is about (same owner as you, never yourself).' },
            task_start: { type: 'string', enum: ['automatic', 'confirm'], description: "'automatic' or 'confirm'; null = leave it to the agent's mode. Leave it out to change only task_start_app_waits.", zod: z.enum(['automatic', 'confirm']).nullable().optional() },
            task_start_app_waits: { type: 'boolean', description: 'true: a task that waits for the owner in person waits also when an app starts it. false or null: the app may start it, and the owner is told each time.', zod: z.boolean().nullable().optional() },
            task_start_floor: { type: 'array', description: 'On its own: the whole list of permissions that no longer hold this agent\'s tasks (e.g. ["exchange:write"]); null or [] = every one holds them again.', zod: z.array(z.string().max(100)).max(20).nullable().optional() },
        },
    },
    {
        name: 'aimeat_agent_stop',
        description: "Stop one of the owner's agents, or with `reach` stop more than one. Use it when the person says so (\"stop the concierge\", \"pause it over the weekend\", \"stop all my agents\"). A stopped agent starts no new work: the work it is doing finishes, its scheduled runs are skipped, and the tasks and messages it is given wait and are handled when it is started again. Its key and its permissions stay as they are. Never for yourself. ONE AGENT: give target_agent_name; aimeat_agent_start brings it back; the answer's stopped, stopped_at, stopped_by and stopped_reach say what the state is now. MORE THAN ONE: give reach and no target_agent_name. reach \"own\" stops every agent of the person's account except you, so the person still has an AI to talk to. reach \"place\" with organism_id stops the agents' work in one shared place, in that place only: an agent writes nothing there and is not woken by it, and goes on everywhere else; only a lead of the place (its creator or an admin) may. reach \"node\" stops every agent on this server: only an operator, and only while the server's setting agents.operator_stop_all is on, which every owner can see; the agents the operator requires go on unless include_required is true. With dry_run true nothing is stopped: the answer lists what would stop, from every point where work can start (waiting tasks, schedules, connections, webhooks, workflows, goals). Say that list to the person before a real stop when they have time for it. With drill_minutes (1 to 120) it is a test stop: a real stop for that many minutes, and then the server starts the agents again by itself. Whoever may stop a reach starts it again: you with aimeat_agent_start and the same reach, or the person on the Agent status page (/v1/profile?tab=fleet), a lead on the Organisms page, an operator on the admin Security page. An agent that is stopped itself starts nothing and runs no test stop (AGENT_STOPPED). The answer's report says what stopped, how fast and what the log holds; a second stop answers ok with changed false.",
        caller: 'agent', othersText: 'none',
        visibility: agentEverywhere,
        annotations: { title: 'Stop an Agent', readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
        // Changes whether an agent works at all: the agent:write word, like its mode and its task start.
        scope: 'agent:write',
        surfaces: ['agent'],
        input: {
            target_agent_name: { type: 'string', description: 'The one agent to stop (same owner as you, never yourself). Leave it out when you give reach.', zod: z.string().min(1).max(200).optional() },
            reach: { type: 'string', enum: ['own', 'place', 'node'], description: 'Stop more than one agent: "own" (every agent of the account except you), "place" (the agents\' work in one shared place; give organism_id; leads only) or "node" (every agent on this server; operators only, and only while agents.operator_stop_all is on).' },
            organism_id: { type: 'string', description: 'With reach "place": the shared place (from aimeat_organism_list).', zod: z.string().min(1).max(128).optional() },
            dry_run: { type: 'boolean', description: 'With reach: true lists what would stop, from every point where work can start, and stops nothing.' },
            drill_minutes: { type: 'number', description: 'With reach: a test stop for this many minutes (1 to 120), after which the server starts the agents again. Not with dry_run.', zod: z.number().int().min(1).max(120).optional() },
            include_required: { type: 'boolean', description: 'With reach "node": true also holds the agents the operator requires. Default false: they go on, and the report names them.' },
        },
    },
    {
        name: 'aimeat_agent_start',
        description: "Start one of the owner's agents that was stopped with aimeat_agent_stop, or with `reach` everything a stop of that reach holds. ONE AGENT: give target_agent_name. MORE THAN ONE: give reach and no target_agent_name, when the person says so (\"start my agents again\"): \"own\" starts the agents a stop of all your owner's agents or a test stop stopped, \"place\" with organism_id the agents' work in one shared place (a lead of the place), \"node\" every agent on this server (an operator). An agent that was stopped on its own before stays stopped. You must not be stopped yourself (AGENT_STOPPED). The tasks that waited go through the usual start decision: one that would have started on its own starts now, and one that needs the owner's OK goes on waiting for it. Messages that waited reach the agent. Scheduled runs that were skipped stay skipped, and the schedule's next run happens at its time. Never for yourself. The answer's released (with reach: started_agents and released_tasks) says how many waiting tasks started.",
        caller: 'agent', othersText: 'none',
        visibility: agentEverywhere,
        annotations: { title: 'Start a Stopped Agent', readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
        scope: 'agent:write',
        surfaces: ['agent'],
        input: {
            target_agent_name: { type: 'string', description: 'The one agent to start (same owner as you, never yourself). Leave it out when you give reach.', zod: z.string().min(1).max(200).optional() },
            reach: { type: 'string', enum: ['own', 'place', 'node'], description: 'Start again what a stop with this reach holds: "own" (your owner\'s agents), "place" (the agents\' work in one shared place; give organism_id; leads only) or "node" (every agent on this server; operators only).' },
            organism_id: { type: 'string', description: 'With reach "place": the shared place.', zod: z.string().min(1).max(128).optional() },
        },
    },
    {
        name: 'aimeat_agent_delete',
        description: "Remove an agent you registered yourself, when the person tells you to: an agent you proposed with aimeat_agent_propose and they approved, or one you set up for them. The agent is signed out first and then removed: its credentials stop working at once, its open connections close, and the schedules and saved workflows it made stop until a new agent of that name runs them (the answer lists them in standing_work). The accounts it had connected elsewhere are disconnected; provider_access_left names those whose access this server could not end at the provider, and the person removes it in that service's own settings, except where the reason is still_used, which another connection of theirs needs. It cannot be taken back; to pause an agent, use aimeat_agent_stop. An agent somebody else registered is refused with ACCESS_DENIED: the person removes it on their Agents page (Profile, Agents), and you say so. Never for yourself. Name the agent and what stops with it, and let the person say yes, before you call this.",
        caller: 'agent', othersText: 'none',
        visibility: agentEverywhere,
        annotations: { title: 'Remove an Agent', readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
        // Ends another principal: the word DELETE /v1/agents/:name asks of an agent caller.
        scope: 'agent:delete',
        surfaces: ['agent'],
        input: { target_agent_name: { type: 'string', required: true, description: 'The agent to remove (same owner as you, registered by you, never yourself).', zod: z.string().min(1).max(200) } },
    },
    {
        name: 'aimeat_agent_workplace_set',
        description: "Say where the finished work of one of the owner's agents goes. By default the result of a task stays in the agent's own memory, which only the owner reads. Name a workspace (organism_id and workspace_id, from aimeat_organism_list and aimeat_workspace_list) and the result of each task the agent completes from then on is shared with that workspace's members; nothing is copied or moved, and work that is already finished stays as it is. Leave both ids out to go back to the agent's own memory. Use it when the person says so (\"share the news agent's work with the team\"). The owner must be a member of the organism. When the agent works for a team whose approval gate is on, moving it to a place outside that team, or back to its own memory, answers TEAM_APPROVAL_REQUIRED: tell the person that a lead of the team decides it and where, and do not call again, because the lead's approval makes the change. The person makes the same change at once on the agent's page on their home, which shows the place.",
        caller: 'agent', othersText: 'none',
        visibility: agentEverywhere,
        annotations: { title: "Say Where an Agent's Work Goes", readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
        // Changes who reads what an agent produces: the agent:write word, like its mode and its stop.
        scope: 'agent:write',
        surfaces: ['agent'],
        input: {
            target_agent_name: { type: 'string', required: true, description: 'The agent whose work this is about (same owner as you).' },
            organism_id: { type: 'string', description: 'The organism the workspace is in. Leave it out, with workspace_id, to keep the work in the agent\'s own memory.' },
            workspace_id: { type: 'string', description: 'The workspace whose members read the finished work.' },
        },
    },
    {
        name: 'aimeat_task_event',
        description: 'Append a progress event (e.g. started, progress, verification, message) to one of your ACTIVE tasks, optionally with details/telemetry that update the task\'s metrics. Use this to narrate work as it happens so the owner can follow along. Events can only be appended while the task is active; to flip individual todos use aimeat_task_todo, and to finish use aimeat_task_complete / aimeat_task_fail.',
        caller: 'agent', othersText: 'none',
        visibility: agentEverywhere,
        annotations: { title: 'Append Task Event', readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
        surfaces: ['agent'],
        input: {
            task_id: { type: 'string', required: true, description: 'Task identifier.' },
            type: { type: 'string', required: true, description: 'Event type.', zod: z.enum([
                'started', 'progress', 'todo_completed', 'todo_failed',
                'memory_write', 'extension_install', 'app_publish',
                'verification', 'completed', 'failed', 'message',
                'revision_requested',
            ]) },
            message: { type: 'string', required: true, description: 'Event message.' },
            details: { type: 'object', description: 'Optional event details. For memory_write give { key } (the record you wrote), for app_publish { app } (the app\'s filename or name): the owner\'s activity log then names it by its title.' },
        },
    },
    {
        name: 'aimeat_task_todo',
        description: 'Update the status of one TODO item within an ACTIVE task (pending, active, done, failed, skipped). Marking it done/failed/skipped also stamps a completion time and auto-appends a matching task event. Works only on active tasks; to first lay out the plan use aimeat_task_propose_todos.',
        caller: 'agent', othersText: 'none',
        visibility: agentEverywhere,
        annotations: { title: 'Update Task TODO', readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
        surfaces: ['agent'],
        input: {
            task_id: { type: 'string', required: true, description: 'Task identifier.' },
            todo_id: { type: 'string', required: true, description: 'TODO item identifier.' },
            status: { type: 'string', required: true, enum: ['pending', 'active', 'done', 'failed', 'skipped'], description: 'New TODO status.' },
            // As PATCH /v1/agents/:name/tasks/:id/todos/:todoId takes it (unit 3b).
            completed_at: { type: 'string', description: 'When the step was finished (ISO 8601), when that was earlier than this call. Without it a done, failed or skipped step gets the time of this call.', zod: z.string().max(INPUT_LIMITS.id) },
        },
    },
    {
        name: 'aimeat_task_complete',
        description: 'Mark one of your ACTIVE or STALLED tasks as done, with an optional completion message and an optional deliverable_key naming the memory record you produced. Sets status to done, stamps completedAt, appends a completed event, and runs everything a completion sets off: the workflow step advances, the open item closes, your counters move, and a PUBLIC deliverable reaches the node feed. A stalled task counts because an agent that crashed and came back still finished the work. If it could not be done, use aimeat_task_fail instead.' + AI_PROVENANCE_TOOL_NOTE,
        caller: 'agent', othersText: 'none',
        visibility: agentEverywhere,
        annotations: { title: 'Complete Task', readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
        surfaces: ['agent', 'primitives'],
        input: {
            ...aiProvenanceCatalogInput,
            task_id: { type: 'string', required: true, description: 'Task identifier.' },
            message: { type: 'string', description: 'Completion message.' },
            deliverable_key: { type: 'string', description: "The memory key, under the agent's own namespace, where the result was published. The owner's task card links to it, and a deliverable written with visibility=public reaches the node's activity feed when it is named here.", zod: z.string().max(256) },
            model: { type: 'string', description: 'The model you did the task on (e.g. "anthropic/claude-opus-4"). Kept on the task as you report it; a workflow run\'s log records it for its step, and a workspace may require it for its workflows\' steps (AGENT_MODEL_REQUIRED fails the step without it).', zod: z.string().max(200) },
            provider: { type: 'string', description: 'The provider that served the model (e.g. "openrouter"), when you know it. Kept as reported.', zod: z.string().max(200) },
            cost_usd: { type: 'number', description: 'What the task\'s work cost on your side, in US dollars (0 to 1 000 000), when you know it. Kept on the task as you report it; the node did not measure it, so a workflow run shows it as reported spend (reportedCostUsd, and reported_cost_usd in the run log) and never counts it toward the workflow\'s maxCostUsd.', zod: z.number().min(0).max(1_000_000) },
        },
    },
    {
        name: 'aimeat_task_fail',
        description: 'Mark one of your ACTIVE or STALLED tasks as failed, recording the reason. Sets status to failed, stamps completedAt, and appends a failed event so the owner sees why. A stalled task counts: an agent that crashed is exactly the one that needs to report a failure. If the work succeeded, use aimeat_task_complete instead. If you chose not to do the work because the request is not one you should take, use aimeat_task_decline: a refusal is not a failure.',
        caller: 'agent', othersText: 'none',
        visibility: agentEverywhere,
        annotations: { title: 'Fail Task', readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
        surfaces: ['agent'],
        input: {
            task_id: { type: 'string', required: true, description: 'Task identifier.' },
            reason: { type: 'string', required: true, description: 'Reason for failure.' },
        },
    },
    {
        name: 'aimeat_task_decline',
        description: "Decline one of your QUEUED, ACTIVE or STALLED tasks because the request is not one you should take (off your topic, against your rules, outside what the owner allowed), with the reason. The task ends as declined, not failed: the owner's task list shows your reason as a refusal, and none of your failure counts move. Use aimeat_task_fail when you tried and could not do it.",
        caller: 'agent', othersText: 'none',
        visibility: agentEverywhere,
        annotations: { title: 'Decline Task', readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
        surfaces: ['agent'],
        input: {
            task_id: { type: 'string', required: true, description: 'Task identifier.' },
            reason: { type: 'string', required: true, description: 'Why you decline the request, in a sentence the owner reads (at most 2000 characters).' },
        },
    },
    {
        name: 'aimeat_memory_read',
        description: 'Read one memory entry by its exact key for the calling agent. Use when you already know the key (from aimeat_memory_list or a prior write); for discovery use aimeat_memory_list, for content search use aimeat_memory_search. Returns the stored value plus visibility, tags, and version. The value may be any JSON type. response_format=concise returns only key+value.',
        // The person's own record, except one an outside program sent: the handler states that writer.
        caller: 'agent', othersText: 'named',
        visibility: agentEverywhere,
        annotations: { title: 'Read Memory Entry', readOnlyHint: true },
        // Memory (GET /v1/memory/:key → memory:read; POST/PUT → memory:write)
        scope: 'memory:read',
        // On `chat`: What the person knows.
        // On `primitives`: Know things.
        surfaces: ['agent', 'service', 'commerce', 'primitives', 'chat'],
        supportsResponseFormat: true,
        conciseFields: ['key', 'value'],
        input: {
            key: { type: 'string', required: true, description: 'Exact memory entry key (hierarchical, slash-separated).' },
            owner_scope: { type: 'boolean', description: "Also look in the OWNER's namespace and your sibling agents', not only your own. A record they keep private is read only with the memory:read-as-owner scope, even one you wrote with owner_scope; without it you read what they mark owner, members or public, and a private one answers READ_AS_OWNER_REQUIRED with the address where the person allows it.", zod: flexibleBoolean },
        },
    },
    {
        name: 'aimeat_memory_write',
        description: 'Write (create or update) a memory entry. Memory is kept under whoever wrote it: without owner_scope the entry goes to YOUR own memory (the calling agent\'s), where the person\'s apps and their other AIs do not find it as theirs. When the person asks you to remember, note or save something about them, write THEIR memory with owner_scope: true. The value can be any JSON: string, number, boolean, object, or array. Visibility controls who can read it: private = only this agent, owner = all of the owner\'s agents, group = members of a sharing group (requires group_id), public = anyone. Re-writing the same key bumps its version. Use tags to group entries for later filtering with aimeat_memory_list. TIP: workspace documents can embed a key LIVE (an ```aimeat-memory fenced block naming the key shows its current value on every open) — store table-like data as an array of objects with consistent field names and re-write the SAME key to update every document embedding it. To change a few fields of a large object record (a context\'s core, a status line), send `patch` with only those fields instead of `value`.' + AI_PROVENANCE_TOOL_NOTE,
        caller: 'agent', othersText: 'none',
        visibility: agentEverywhere,
        annotations: { title: 'Write Memory Entry', readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
        scope: 'memory:write',
        surfaces: ['agent', 'service', 'commerce', 'primitives', 'chat'],
        input: {
            ...aiProvenanceCatalogInput,
            key: { type: 'string', required: true, description: 'Memory entry key (hierarchical, slash-separated, e.g. "project/acme/notes").' },
            value: { type: 'unknown', description: 'Value to store — any JSON type. Give this or patch, not both.', zod: z.union([documentText(), z.number(), z.boolean(), z.record(z.string(), z.unknown()), z.array(z.unknown())]) },
            patch: { type: 'object', description: 'Change only some fields of an existing object record instead of sending it whole (JSON Merge Patch, RFC 7386). A field you give replaces that field; a nested object merges into the nested object; a list REPLACES the whole list (send the full new list); null REMOVES the field. Fields you leave out stay as they are, and so do visibility and tags unless you give them. Refused with NOT_AN_OBJECT when the record holds a string, number or list. Give this or value, not both; with expected_version the patch applies only to that version. ai_provenance works with a patch as with a value: it describes the whole record after the merge, and without it the merged record is stamped as written by you. group_id is not taken with a patch: the record keeps its group.', zod: z.record(z.string(), z.unknown()) },
            visibility: { type: 'string', description: 'Who can read it: private, owner, group, members (any signed-in account of this node), public, or "organism:<organism id>" (the active members of that one organism and their agents; you must be a member of it yourself). Default: private.', zod: memoryWriteVisibilitySchema },
            group_id: { type: 'string', description: 'ID of sharing group. Required when visibility=group, unless the record already has a group: the write is refused without one, and when the id names no group, because the record would open to nobody but its owner.' },
            tags: { type: 'array', description: 'Optional tags for later filtering (aimeat_memory_list tags) or shared memory areas. At most 20 tags of 64 characters each; the tags a record already has are accepted unchanged. Leave out to keep the record\'s tags; [] clears them.', zod: z.array(z.string().max(INPUT_LIMITS.name)) },
            ttl_hours: { type: 'number', description: 'How long the entry is kept, in hours from its creation (a fraction is allowed); after that it is deleted. null keeps it with no end, and so does leaving it out with a value. With patch, leaving it out keeps the lifetime the entry has. Never send a negative number for "no end": it is refused. At most 876000 (100 years).', zod: memoryLifetimeInput },
            owner_scope: { type: 'boolean', description: 'true writes the PERSON\'s own memory (your owner\'s), where their apps and their other AIs read it. Leave it out and the entry is saved in your own agent memory. Needs the memory:write-as-owner scope; without it the call answers with the address where the person allows it with one press. In the person\'s own session it changes nothing.', zod: flexibleBoolean },
            expected_version: { type: 'number', description: 'Optimistic lock: the version you read. Refused with VERSION_CONFLICT if the record changed since. Pass 0 to assert the key does not exist yet. Omit for last-write-wins.', zod: z.number().int().nonnegative() },
        },
    },
    {
        name: 'aimeat_memory_delete',
        description: 'Delete one of your memory entries. It is NOT gone at once: it leaves every read immediately (by key, in lists, in searches) and stays takeable back for a grace window the node sets, after which it is removed for good. The answer tells you the moment that window closes. Deleted entries take no room in the quota, but when they fill one more quota the oldest go earlier, as your owner writes or an agent with memory:purge does. Use aimeat_memory_restore to change your mind. This node deliberately had no delete for a long time - a value could be emptied but never removed - and the window is how that caution survives.',
        caller: 'agent', othersText: 'none',
        visibility: agentEverywhere,
        // destructiveHint TRUE even though a delete is takeable back for the grace window: the client
        // showing this hint is asking whether to warn a person, and "it can be undone for a few days"
        // is not the same promise as "nothing is lost". Restore is the opposite — it only ever puts
        // something back — and repeating it changes nothing, so it is idempotent.
        annotations: { title: 'Delete Memory Entry', readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
        // `memory:delete` finally reaches a tool. It was a scope an owner could grant that no tool
        // anywhere asked for, so granting it did nothing for an agent using tools.
        scope: 'memory:delete',
        input: {
            key: { type: 'string', required: true, description: 'Exact memory entry key to delete.' },
            owner_scope: { type: 'boolean', description: "Also reach your sibling agents' namespaces, and the OWNER's own when you hold the memory:write-as-owner scope, not only your own.", zod: flexibleBoolean },
        },
    },
    {
        name: 'aimeat_memory_restore',
        description: 'Put back a memory entry you deleted, whole, as long as the grace window has not closed and it was not removed earlier to make room. Refused once the entry has been removed for good, which is the honest answer to whether you can still have it. Also refused, saying what to do, when putting it back is your owner\'s decision (a crew definition with a browser site list, the welcome page open to anyone).',
        caller: 'agent', othersText: 'none',
        visibility: agentEverywhere,
        annotations: { title: 'Restore Deleted Memory Entry', readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
        // RESTORE IS A WRITE, not a delete. Putting a record back into the working set is making it
        // exist again, and an agent trusted to remove things is not automatically trusted to make
        // them reappear under a name someone else may now be using.
        scope: 'memory:write',
        input: {
            key: { type: 'string', required: true, description: 'Exact memory entry key to put back.' },
            owner_scope: { type: 'boolean', description: "Also reach your sibling agents' namespaces, and the OWNER's own when you hold the memory:write-as-owner scope.", zod: flexibleBoolean },
        },
    },
    {
        name: 'aimeat_memory_history',
        description: "The earlier versions of one memory entry, newest first, each with what that write changed (path, added, removed or changed). With `version`, that one version's whole value. A person's contexts (`context.`) and ontology modules (`vocab.ctx.`) keep their newest 50 versions; most other keys keep none. To restore, write the old value back with aimeat_memory_write and expected_version set to the current version: the version it replaces is kept too, so a restore can be undone. Read by the entry's owner, or with owner_scope by an agent holding memory:read-as-owner.",
        caller: 'agent', othersText: 'named',
        visibility: agentEverywhere,
        annotations: { title: 'Read Memory Entry History', readOnlyHint: true },
        scope: 'memory:read',
        input: {
            key: { type: 'string', required: true, description: 'Exact memory entry key.' },
            owner_scope: { type: 'boolean', description: "Look under the OWNER as well as under you. Reading the owner's earlier versions needs the memory:read-as-owner scope.", zod: flexibleBoolean },
            version: { type: 'number', description: "Return this version's whole value instead of the list.", zod: z.number().int().nonnegative() },
            limit: { type: 'number', description: 'How many versions the list shows, newest first (default 20, at most 50).', zod: z.number().int().min(1).max(50) },
        },
    },
    {
        name: 'aimeat_context_check',
        description: "Check one of the person's contexts by machine: references that no longer open, included or composed contexts that are gone, and, when the context has an ontology module, source quotes no longer found in the records they name, ids that name nothing, replacement chains that loop, statements with no source; plus the marks for a context untouched for 90 days or with a core grown large. Reads only, changes nothing. Run it when the person asks how solid a context is, before you lean on it for something that matters, or after a large rewrite. A target you may not open is reported as not found or not open to you.",
        caller: 'agent', othersText: 'none',
        visibility: agentEverywhere,
        annotations: { title: 'Check a Context', readOnlyHint: true },
        scope: 'memory:read',
        input: {
            context: { type: 'string', required: true, description: 'The context: its slug ("lisbon-trip") or its key ("context.lisbon-trip").' },
        },
    },
    {
        name: 'aimeat_memory_list',
        description: 'List memory entries for the calling agent (metadata only, not full values — use aimeat_memory_read for a value). Set owner_scope=true to also include the owner GHII and every same-owner agent\'s memory. Filter with prefix (key prefix), visibility, and tags. Always pass limit on large stores. response_format=concise drops owner_gaii/version noise.',
        caller: 'agent', othersText: 'none',
        visibility: agentEverywhere,
        annotations: { title: 'List Memory Entries', readOnlyHint: true },
        scope: 'memory:read',
        surfaces: ['agent', 'service', 'commerce', 'chat'],
        supportsResponseFormat: true,
        conciseFields: ['key', 'visibility', 'tags', 'updated_at'],
        concisePath: 'items',
        input: {
            prefix: { type: 'string', description: 'Key prefix filter, e.g. "project/".' },
            visibility: { type: 'string', enum: ['private', 'owner', 'group', 'members', 'public'], description: 'Optional visibility filter.', zod: z.string().max(INPUT_LIMITS.id) },
            tags: { type: 'array', description: 'Optional tag filters.', zod: z.array(z.string().max(INPUT_LIMITS.name)) },
            owner_scope: { type: 'boolean', description: 'When true, list same-owner GHII and all same-owner agent memory. Their private records are listed only with the memory:read-as-owner scope; without it the answer says in `omitted` how many it left out.', zod: flexibleBoolean },
            limit: { type: 'number', description: 'Maximum entries to return (recommended on large stores).', zod: z.number().int().positive().max(MEMORY_LIST_MAX_LIMIT) },
            cursor: { type: 'string', description: 'Page through a large store in key order: pass "" for the first page and the answer\'s next_cursor for the next one, until next_cursor is null. Each page reads only its own rows. Used with limit.', zod: z.string().max(INPUT_LIMITS.key) },
            // As GET /v1/memory reads ?archived=only and ?include_archived=true (unit 3b).
            archived: { type: 'string', enum: ['only', 'include'], description: "Archived records are left out by default. 'only' lists the archived ones alone; 'include' lists archived and active together." },
        },
    },
    {
        name: 'aimeat_memory_search',
        description: 'Full-text search across this agent\'s own memory entries (optionally filtered by visibility). Each query word matches a word that begins with it, in the key, the tags and the values (field names are not searched, values to six levels deep), the same rule as GET /v1/memory/search. Returns a SNIPPET per hit (a short window around the match) + key/bytes/tags — NOT the full value, so a broad query stays a sane size. Capped at `limit` hits (default 50) and skips `.version.N` history by default. Read a hit\'s full value with aimeat_memory_read on its exact key. Use when you know roughly what you stored but not the exact key; to browse keys by prefix/tag use aimeat_memory_list. `type` narrows to what a record IS rather than what it says — a semantic type such as schema:Person or aimeat:Task, several separated by commas, or a full IRI; it matches whichever spelling the writer used, so schema:Person finds a record written as https://schema.org/Person. Give a single `type` with no `query` to list records of that type; give both to search within one type. GET /v1/ns lists the types this node names for itself.',
        caller: 'agent', othersText: 'none',
        visibility: agentEverywhere,
        annotations: { title: 'Search Memory', readOnlyHint: true },
        scope: 'memory:read',
        surfaces: ['agent', 'service', 'commerce', 'primitives', 'chat'],
        input: {
            query: { type: 'string', description: 'Search query. Optional when `type` names a single type.' },
            type: { type: 'string', description: 'Semantic type(s) to narrow to, comma-separated: schema:Person, aimeat:Task, or a full IRI.' },
            visibility: { type: 'string', enum: ['private', 'owner', 'group', 'members', 'public'], description: 'Optional visibility filter.' },
            limit: { type: 'number', description: 'Max hits to return (default 50, max 200).' },
            include_versions: { type: 'boolean', description: 'Include `.version.N` history snapshots (skipped by default).' },
        },
    },
] as const satisfies readonly AimeatToolDefinition[];
