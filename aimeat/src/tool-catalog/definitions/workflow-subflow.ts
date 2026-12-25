/**
 * @file src/tool-catalog/definitions/workflow-subflow.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The catalog definitions of aimeat_workflow_check (the integrity check and graph of a workflow and its
 *   sub-workflows, GET /v1/workflows/:id/check), aimeat_workflow_health (the trend and the metrics from the run logs,
 *   GET /v1/workflows/:id/health), aimeat_workflow_compare (a sub-workflow step's bound version against another
 *   version of its child, GET /v1/workflows/:id/steps/:stepId/compare) and aimeat_workflow_fork (copy a version of a
 *   workflow into a new workflow, POST /v1/workflows/:id/fork). Kept out of schedules-tasks-memory.ts, which is near the
 *   max-file-lines boundary, and spread back into it right after aimeat_workflow_run_log.
 * @structure workflowSubflowTools — four definitions
 * @usage import { workflowSubflowTools } from './workflow-subflow.js';  // spread in place
 * @version-history
 *   2026-12-25 — Every entry says whether its answer can hold another account's text (othersText).
 *   v1.1.0 — 2026-12-09 — aimeat_workflow_check and aimeat_workflow_health (workflow pipelines plan 5.6 and 5.7, landing L6).
 *   v1.0.0 — 2026-12-09 — Initial (workflow pipelines plan, landing L5).
 */

import type { AimeatToolDefinition } from './types.js';
import { agentEverywhere } from './types.js';

const WORKSPACE = {
    organism_id: { type: 'string', description: 'With ws: the id of the organism whose workspace holds the workflow. Leave both out for a workflow of your own.' },
    ws: { type: 'string', description: 'With organism_id: the id of the workspace that holds the workflow (aimeat_workspace_list gives it). Both or neither: one without the other is INVALID_INPUT.' },
} as const;

export const workflowSubflowTools = [
    {
        name: 'aimeat_workflow_check',
        description: "Check a saved workflow for loose ends, down through its sub-workflows at the versions its steps are bound to, and get it as a graph. The answer is { ok, findings, graph }: ok is false when a finding is an error. Each finding has severity (error, warning or info), code, message and the step, loop or sub-workflow (subflow: its path) it is about. Codes: DANGLING_INPUT, a record a step reads that no step writes and nothing the run is given provides (an error when a step that comes after others waits for it in its input check); UNREACHABLE, a step that can never run (its when asks an answer the question does not offer, or the conditions on the way to it exclude each other); UNUSED_OUTPUT (info), an output no step reads; NO_TIMEOUT, a step that waits the default time; LOOP_NO_MAX, LOOP_MAX_RANGE, LOOP_NESTED_PRODUCT and FANOUT_MAX_RANGE, the limits a save refuses; CHILD_INPUT_MISSING and CHILD_OUTPUT_MISSING, a sub-workflow that is not given what it needs, or no longer writes a record a step reads (a save refuses these two unless the definition says accept_contract_change: true); SUBFLOW_NOT_FOUND, SUBFLOW_VERSION_NOT_FOUND, SUBFLOW_CYCLE and SUBFLOW_DEPTH; CHECK_TOO_LARGE (a warning), when the record keys are too many or too long to compare them all, and then the findings that compare keys are left out; and for a definition that no longer saves (an offer changed), its refusals. graph is the blueprint (steps with the records each reads and writes, after edges, loops with their blocks, joins, fan-outs), each node with its findings, each sub-workflow's own graph in children, and graph.mermaid, a Mermaid flowchart to show the person or put in a workspace document as a ```mermaid block. A sub-workflow in a workspace you do not read is named and not shown. Read-only. The same findings come with aimeat_workflow_save (integrity) and aimeat_workflow_preflight.",
        caller: 'agent', othersText: 'shared',
        visibility: agentEverywhere,
        annotations: { title: 'Check Workflow Integrity', readOnlyHint: true },
        scope: 'workflow:read',
        surfaces: ['agent'],
        input: {
            id: { type: 'string', required: true, description: 'The workflow to check.' },
            ...WORKSPACE,
        },
    },
    {
        name: 'aimeat_workflow_health',
        description: "Where a workflow is slow and where its work comes back. The answer is the trend of its last 20 runs (each step's green and red counts, the last status, the mean duration) and `metrics`, read from the logs of its newest 50 runs (`metrics.sample` says how many were read, and `cut` when a run was left out to stay within 50 000 log events): per step and per doer the runs it ran in, its executions (one round's work each), mean_ms and p90_ms, rounds_mean, first_pass and first_pass_rate (it produced with no failed attempt, no continue and, inside a while loop, in one round, so a run a review sent back is no first-pass success), failures by code, cost_usd as the node measured it and reported_cost_usd as agents reported it. A doer is a person, an agent, `ai:<model>` or `engine`. Read-only. aimeat_workflow_get carries the trend alone.",
        caller: 'agent', othersText: 'shared',
        visibility: agentEverywhere,
        annotations: { title: 'Workflow Health', readOnlyHint: true },
        scope: 'workflow:read',
        surfaces: ['agent'],
        input: {
            id: { type: 'string', required: true, description: 'The workflow.' },
            ...WORKSPACE,
        },
    },
    {
        name: 'aimeat_workflow_compare',
        description: "Before you move a sub-workflow step (a step whose action is { kind: 'workflow' }) to a newer version of the workflow it runs, compare: the answer is the child's contract at `version` (the version published now when left out: what it needs, its declared variables and the records it reads, and what it writes) and `contract_diff` against the version the step is bound to, with `breaks`, each step of this workflow that would read a record the new version no longer writes, or a variable the step hands that the new version no longer takes, or one it now requires. Read-only. To move the step, save the workflow with that `version` in the step's action; a save whose move breaks something is refused CONTRACT_BROKEN until it says accept_contract_change: true. NOT_A_SUBFLOW_STEP when the step runs no sub-workflow. With organism_id and ws the workflow is that workspace's; a child in another workspace is compared only when you read that workspace.",
        caller: 'agent', othersText: 'shared',
        visibility: agentEverywhere,
        annotations: { title: 'Compare Sub-workflow Versions', readOnlyHint: true },
        scope: 'workflow:read',
        surfaces: ['agent'],
        input: {
            id: { type: 'string', required: true, description: 'The workflow that holds the sub-workflow step.' },
            step_id: { type: 'string', required: true, description: 'The sub-workflow step.' },
            version: { type: 'number', description: 'The version of the child to compare with; the version published now when left out.' },
            ...WORKSPACE,
        },
    },
    {
        name: 'aimeat_workflow_fork',
        description: "Copy one version of a workflow into a new workflow of your own: a personal workflow into your own workflows (a save like any other, held to every check), a workspace workflow (organism_id and ws) into a draft of the same workspace, which a manager publishes. The copy is a workflow of its own from then on, so a change to the original does not reach it; a sub-workflow step can then be bound to the copy. Use it when a parent needs a sub-workflow to stay as it is, or to change one without changing it for everyone who runs the original. ID_TAKEN when new_id exists.",
        caller: 'agent', othersText: 'shared',
        visibility: agentEverywhere,
        annotations: { title: 'Fork Workflow', readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
        scope: 'workflow:write',
        surfaces: ['agent'],
        input: {
            id: { type: 'string', required: true, description: 'The workflow to copy.' },
            new_id: { type: 'string', required: true, description: 'The id of the copy, a lowercase slug.' },
            version: { type: 'number', description: 'The version to copy; the current one when left out (aimeat_workflow_versions lists them).' },
            ...WORKSPACE,
        },
    },
] as const satisfies readonly AimeatToolDefinition[];
