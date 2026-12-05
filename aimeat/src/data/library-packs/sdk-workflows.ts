/**
 * @file sdk-workflows.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The registry entry of aimeat-workflows.js, the Agent Workflows client. Its own file
 *   because library-packs/sdk.ts is at the line ceiling; placed where it stood in SDK_PACKS, after
 *   aimeat-agents.
 * @structure WORKFLOWS_PACKS
 * @usage Spread into SDK_PACKS by library-packs/sdk.ts.
 * @version-history
 *   v1.4.0 — 2026-12-05 — The aiDoc names the step states not-taken and waiting-doer, branching with a
 *     step's `when` in place of required_to_function, and workspace workflows: the REST routes reach one
 *     with ?organism=&ws=, this library's functions do not, and a workspace question in pendingInputs()
 *     is answered elsewhere. The promptLine is unchanged: the library's functions are.
 *   v1.3.1 — 2026-11-15 — A step costs the scope its own endpoint asks for, not "its own door".
 *   v1.3.0 — 2026-10-20 — The aiDoc says a run asks its principal again before every step and ends
 *     "refused" with refusal.stoppedBefore when that principal is gone or lost a word (secaudit 2026-10, v64).
 *   v1.2.0 — 2026-09-26 — The aiDoc says an ai step's call holds its share of maxCostUsd until it
 *     answers (step.openCalls), the share is one attempt (step.attemptMaxUsd), and a step expected to
 *     cost more than the whole cap starts alone (secaudit 2026-09, A6-11).
 *   v1.1.0 — 2026-09-26 — The aiDoc says how maxCostUsd holds when ai steps run side by side, what
 *     it counts, and the run fields that show it (secaudit 2026-09, A6-11).
 *   v1.0.0 — 2026-09-26 — Moved unchanged from library-packs/sdk.ts (max-file-lines).
 */
import type { LibraryPack } from './types.js';

export const WORKFLOWS_PACKS: LibraryPack[] = [
  {
    id: 'aimeat-workflows',
    kind: 'sdk',
    category: 'core',
    title: 'Agent Workflows',
    description: 'Agent Workflows client: list/save/run declared agent pipelines (signals-only or full, sandbox or live), read runs/health/blueprint, cancel, and the human-in-the-loop loop (pendingInputs + answer + watchRun).',
    url: '/v1/libs/aimeat-workflows.js',
    include: ['<script src="{{BASE_URL}}/v1/libs/aimeat-workflows.js"></script>'],
    requires: ['aimeat-auth'],
    license: 'MIT',
    apiSurface: 'AIMEAT.workflows',
    aiDoc: 'Agent Workflows — declared, ordered agent pipelines with per-step input/output signals ("did it produce", not just "did it fire"). list({includeHealth}), get/save/remove(id) — save validates server-side (DAG + workflow-compatible offers; errors in err.details.errors). blueprint(id) returns the derived graph { nodes:[{stepId, agents, offerId, reads, writes}], edges:[{from,to}] } — feed a canvas. run(id, {mode:"signals"|"full", sandbox, vars}) → {runId}; signals mode completes synchronously (instant health check), sandbox namespaces keys under wf-test.<runId>. so tests never touch prod data. runs(id)/getRun(id,runId) expose per-step states (pending|dispatched|green|input-red|output-red|timed-out|skipped|agent-offline|waiting-human|not-taken|waiting-doer) — render an execution log from them. "skipped" is a step a failed step before it held back; "not-taken" is skipped by choice: the step\'s own `when` did not hold (step.whenObserved says what it saw), or every step it comes after was not taken, and it is no failure, so a run of green and not-taken steps ends "done". "waiting-doer" occurs only in a workspace workflow (below). BRANCHING: a step field `when` (a signal, the same shape as success_signal) is checked when the step\'s turn comes, before its input; give each branch its own `when`, and a step after both branches (after:["a","b"]) runs when the branch that was taken produced. HUMAN-IN-THE-LOOP: a step with action {kind:"human-input", question:{prompt, options:[{id,label}]}, answer_to_key} puts the run in waiting-human and notifies the owner; pendingInputs() lists everything waiting; answer(id, runId, stepId, {picks:["option-id"], other}) resolves it (the answer JSON is written to answer_to_key so downstream steps branch on it with `when`, e.g. when {kind:"deterministic", key:"<answer_to_key>", op:"json_field", path:"pick", equals:"approve"}; branching with required_to_function makes the unchosen branch input-red and the run partial). WORKSPACE WORKFLOWS: a workflow may belong to a workspace of an organism, with each step done by the member its `by` names, a draft that a manager publishes, and the state "waiting-doer" while that member may not do the step (step.waitingDoer.reason). The REST routes reach one with ?organism=<id>&ws=<id> (GET/PUT/DELETE /v1/workflows/:id, /run, /runs/:runId, /publish, the answer route); this library\'s functions do not pass those two, so it reads and runs the owner\'s own workflows only. pendingInputs() also lists a workspace question put to the owner, with organism, ws and to; answer such a question on the Workflows page or through the REST route with ?organism=&ws=, never with answer(), which looks for a workflow of the owner\'s own. watchRun(id, runId, cb) re-fetches on the aimeat-live "workflows" SSE domain (polling fallback) and stops itself on a terminal run. App grant scopes: workflow:read for reads, workflow:write for save/run/answer, and each step also costs the scope its own endpoint asks for: work:request for an agent step (a workflow saved before 2026-09-25, which has no def.authority, keeps its agent steps free), ai:use for an ai step or llm.approved, ext:invoke for an extension step, memory:read + storage:write + memory:write for a datapackage step, memory:read + work:request for export-out, work:request for trigger-geai, and memory:read for a workflow that reads the owner\'s records (every signal leaf and every agent step reads one, and a signals-only check needs it too). A save or a run without it answers 403 SCOPE_DENIED naming the scope. COST: maxCostUsd on the definition caps what one run may spend on AI, in US dollars, its ai steps and the node\'s judging of its llm signals together. Before an ai step\'s model call starts, the node sets aside what one attempt is expected to cost (step.estimateUsd, the most one attempt cost in the workflow\'s last ten finished runs; with none, an equal share of the cap nobody holds), shown in step.openCalls [{attempt, reservedUsd}] until the call answers, also after a timeout or a retry moved the step on. The call starts only when that fits beside what the run has spent and what its open calls hold, so ai steps that fit together still run side by side, and one that does not fit stays pending while a call is open. A step expected to cost more than the whole cap starts alone while the run has spent less. With no call open, the run ends with status "stopped", run.costCap {capUsd, spentUsd, stoppedBefore, neededUsd?} and a run.reason sentence. Each step has its own costUsd and attemptMaxUsd (the most one attempt cost), and run.signalCostUsd is what the judging cost. costCapMorsels does nothing (a morsel is not money) and is removed in 4.0.0; until then a save that sets it answers with data.warnings. TRIGGERS: a save records its principal as def.savedBy, and a run the workflow\'s own trigger starts answers to it; when that principal is disconnected or no longer holds a word the steps need, nothing runs: the run list shows one record with status "refused", run.refusal {saverName, missing, attempts} and a run.reason, and the owner gets one notification with "Run as me" (POST /v1/workflows/:id/runs/:runId/run-as-owner, the owner in person only) and a link to approve the permissions again. IN FLIGHT: a run answers to the principal that started it (run.principal; for a trigger run, def.savedBy), and the node asks that principal again before every step it dispatches, retries included. When it is disconnected or lost a scope that step needs, that step and the open ones are skipped and the run ends "refused" with run.refusal.stoppedBefore naming the step, with the same notification.',
    changelog: [],
    interviewTriggers: ['workflow', 'pipeline', 'automation', 'mission', 'orchestrate', 'approval'],
    sizeEstimate: '~6KB',
    status: 'preview',
    modelTier: 'needs-doc',
    promptGroup: 'core',
    promptLine: '- aimeat-workflows.js — agent workflow pipelines: save/run/watch + human-approval steps (`AIMEAT.workflows`). Requires aimeat-auth.',
  },
];
