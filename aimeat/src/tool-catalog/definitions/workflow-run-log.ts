/**
 * @file src/tool-catalog/definitions/workflow-run-log.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The catalog definition of aimeat_workflow_run_log, a workflow run's log with its hash
 *   chain checked (GET /v1/workflows/:id/runs/:runId/log). Kept out of schedules-tasks-memory.ts, which
 *   is near the max-file-lines boundary, and spread back into it right after aimeat_workflow_run_get.
 * @structure workflowRunLogTools — one definition
 * @usage import { workflowRunLogTools } from './workflow-run-log.js';  // spread in place
 * @version-history
 *   2026-12-25 — Every entry says whether its answer can hold another account's text (othersText).
 *   v1.1.0 — 2026-12-23 — Names `missing: 'end'` and the withheld event hashes (security review portion 39).
 *   v1.0.0 — 2026-12-08 — Initial (workflow pipelines plan, landing L2).
 */

import type { AimeatToolDefinition } from './types.js';
import { agentEverywhere } from './types.js';

export const workflowRunLogTools = [
    {
        name: 'aimeat_workflow_run_log',
        description: "Read ONE run's log (its audit trail): every event of the run in order (run-started, step-dispatched, step-produced, step-failed, step-skipped, step-not-taken, question-asked, question-answered, rerun, run-ended, run-cancelled), each with when, who acted with their full identity (or `engine`) and in whose name, the model and provider (an ai step's from the node's own call; an agent step's as the agent reported it, detail.model_source 'reported' or 'not-reported'), the AI provenance record id, the SHA-256 fingerprint of the step's output when it was accepted (`output_hash`), why a step failed (detail.failure) and the hash chain (`prev_hash`, `hash`). `chain` says whether every event still hashes to what was written: `ok: false` with `broken_at`, the first event that was changed afterwards, or, with `missing: 'end'`, the first event gone from the log's end. The first event names the definition version the run ran. Events come a page at a time (`limit`, default 200, at most 1000; `offset`; `page.next_offset`). With organism_id and ws it reads a run of that workspace's workflow; any member who reads the workspace may. A session that does not read the owner's records as the owner gets the events without the text they copied out of the work, and `output_hash`, and the event hashes made of what is withheld, read 'withheld'.",
        caller: 'agent', othersText: 'shared',
        visibility: agentEverywhere,
        annotations: { title: 'Workflow Run Log', readOnlyHint: true },
        scope: 'workflow:read',
        surfaces: ['agent'],
        input: {
            id: { type: 'string', required: true, description: 'The workflow id.' },
            run_id: { type: 'string', required: true, description: 'The run id (from aimeat_workflow_get recentRuns, or the answer of aimeat_workflow_run).' },
            limit: { type: 'number', description: 'Events in this page (default 200, at most 1000).' },
            offset: { type: 'number', description: 'Events to skip from the first; page.next_offset of the last answer.' },
            organism_id: { type: 'string', description: 'With ws: the id of the organism whose workspace holds the workflow. Leave both out for a workflow of your own.' },
            ws: { type: 'string', description: 'With organism_id: the id of the workspace that holds the workflow (aimeat_workspace_list gives it). Both or neither: one without the other is INVALID_INPUT.' },
        },
    },
] as const satisfies readonly AimeatToolDefinition[];
