/**
 * @file src/tool-catalog/definitions/workflow-subflow.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The catalog definitions of aimeat_workflow_compare (a sub-workflow step's bound version against another
 *   version of its child, GET /v1/workflows/:id/steps/:stepId/compare) and aimeat_workflow_fork (copy a version of a
 *   workflow into a new workflow, POST /v1/workflows/:id/fork). Kept out of schedules-tasks-memory.ts, which is near the
 *   max-file-lines boundary, and spread back into it right after aimeat_workflow_run_log.
 * @structure workflowSubflowTools — two definitions
 * @usage import { workflowSubflowTools } from './workflow-subflow.js';  // spread in place
 * @version-history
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
        name: 'aimeat_workflow_compare',
        description: "Before you move a sub-workflow step (a step whose action is { kind: 'workflow' }) to a newer version of the workflow it runs, compare: the answer is the child's contract at `version` (the version published now when left out: what it needs, its declared variables and the records it reads, and what it writes) and `contract_diff` against the version the step is bound to, with `breaks`, each step of this workflow that would read a record the new version no longer writes, or a variable the step hands that the new version no longer takes, or one it now requires. Read-only. To move the step, save the workflow with that `version` in the step's action; a save whose move breaks something is refused CONTRACT_BROKEN until it says accept_contract_change: true. NOT_A_SUBFLOW_STEP when the step runs no sub-workflow. With organism_id and ws the workflow is that workspace's; a child in another workspace is compared only when you read that workspace.",
        caller: 'agent',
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
        caller: 'agent',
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
