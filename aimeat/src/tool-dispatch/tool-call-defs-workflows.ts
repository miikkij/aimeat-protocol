/**
 * @file src/tool-dispatch/tool-call-defs-workflows.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Agent-workflow tools for the shell / local-call dispatch: save, get, run, answer a
 *   waiting human-input step, and list what is waiting; for a workspace workflow also publish and the
 *   member's consent to a step.
 * @structure workflowTools[] -- the shell handler table, registered by tool-call.ts
 * @usage import { workflowTools } from './tool-call-defs-workflows.js';
 * @version-history
 *   2026-12-25 -- aimeat_workflow_get's health names the tool that holds the metrics, as on the node MCP.
 *   2026-12-23 -- aimeat_workflow_publish forwards draft_version and draft_at, and aimeat_workflow_get answers a refused
 *     read with its code and reason; it answered an error with no text (security review portion 40, F-7bcc39bd37, F-37fd79ebfb).
 *   2026-12-09 -- aimeat_workflow_check and aimeat_workflow_health, proxies over GET /v1/workflows/:id/check and
 *     /health; aimeat_workflow_get asks the health's trend alone (?metrics=false), which reads no run log (landing L6).
 *   2026-12-09 -- aimeat_workflow_compare and aimeat_workflow_fork, proxies over GET /v1/workflows/:id/steps/:stepId/compare
 *     and POST /v1/workflows/:id/fork (landing L5).
 *   2026-12-08 -- aimeat_workflow_save's description names a step's `join` and `for_each` (landing L4).
 *   2026-12-08 -- aimeat_workflow_save's description names `loops` (workflow pipelines plan, landing L3).
 *   2026-12-08 -- aimeat_workflow_run_log, a proxy over GET /v1/workflows/:id/runs/:runId/log (limit, offset).
 *   2026-12-05 -- Every workflow tool forwards organism_id and ws as `organism=&ws=` on the REST route it
 *     calls, which makes the call about that workspace's workflow. New proxies: aimeat_workflow_publish,
 *     aimeat_workflow_consents and aimeat_workflow_consent_set.
 *   2026-12-05 -- aimeat_workflow_save forwards expected_version; aimeat_workflow_get answers version and
 *     health; nine new tools, each a proxy over one REST route: aimeat_workflow_run_get, _versions,
 *     _restore, _history, _fold, _preflight, _cancel, _rerun and _delete.
 *   2026-10-06 -- aimeat_workflow_save refuses propose and confirm_token by name instead of saving
 *     directly without them (secaudit 2026-10 follow-up, Part B).
 *   2026-09-27 -- Agent-facing texts use industry terms: door and surface became tool and interface (docs/coding-guidelines/shell-and-git.md).
 *   v1.3.3 -- 2026-09-26 -- aimeat_workflow_save's description says an ai step's call holds its share
 *     of maxCostUsd until it answers, the share is one attempt, and a step expected to cost more than
 *     the whole cap starts alone (secaudit 2026-09, A6-11).
 *   v1.3.2 -- 2026-09-26 -- aimeat_workflow_save's description says an ai step starts only when what
 *     it is expected to cost fits in what is left of maxCostUsd (secaudit 2026-09, A6-11).
 *   v1.3.1 -- 2026-09-26 -- maxCostUsd counts the judging of a run's llm signals too (secaudit
 *     2026-09, A6-11); aimeat_workflow_save's description says so.
 *   v1.3.0 -- 2026-09-25 -- aimeat_workflow_save's description names maxCostUsd, the per-run cap on
 *     what a run's ai steps spend in US dollars.
 *   v1.2.0 -- 2026-09-06 -- aimeat_workflow_answer stops reading the legacy `answer` object. It
 *     never worked (the route reads picks/other) and the dispatch refuses an undeclared name now,
 *     so the compatibility the comment promised could not happen.
 *   v1.1.0 -- 2026-08-30 -- aimeat_workflow_run forwards `vars` and `target`. This is the door a
 *     fleet daemon calls, and it sent only { mode }: a workflow that declares input ran at its
 *     defaults, every time, with nothing to say so.
 *   v1.0.0 -- 2026-08-16 -- Pure extraction from tool-call-defs-apps.ts (max-file-lines). Handlers
 *     unchanged; aimeat_workflow_answer had just been corrected to POST { picks, other } as the
 *     route reads, instead of { answer }, which it had never accepted.
 */
import type { JsonObject, ConnectCliToolDefinition } from './tool-call-helpers.js';
import type { ApiResponse } from './api-client.js';
import { inputError, requiredString, optionalString, optionalArray, requiredRecord, optionalRecord, optionalNumber, optionalBoolean } from './tool-call-helpers.js';

/** The workflow id as a path segment. */
const wfId = (input: JsonObject): string => encodeURIComponent(requiredString(input, 'id'));

/** A required whole number, refused by name when it is missing. */
function requiredNumber(input: JsonObject, key: string): number {
    const n = optionalNumber(input, key);
    if (n === undefined) throw inputError(`Missing required number field: ${key}`);
    return n;
}

/** `expected_version=N` for a save that names the version it read; nothing when the caller gave none. */
function expectedVersionParam(input: JsonObject): string[] {
    const v = optionalNumber(input, 'expected_version');
    return v === undefined ? [] : [`expected_version=${encodeURIComponent(String(v))}`];
}

/**
 * `organism=` and `ws=` for a call about a workspace workflow, each as the caller gave it. The route
 * decides: both name the workspace's workflow, one without the other is its INVALID_INPUT.
 */
function workspaceParams(input: JsonObject): string[] {
    const organism = optionalString(input, 'organism_id');
    const ws = optionalString(input, 'ws');
    return [
        ...(organism === undefined ? [] : [`organism=${encodeURIComponent(organism)}`]),
        ...(ws === undefined ? [] : [`ws=${encodeURIComponent(ws)}`]),
    ];
}

/**
 * `?…` with a route's own query parameters and the caller's workspace parameters, or '' when there
 * are none. It goes at the end of a template literal path, never around one: the field-reach gate
 * reads the request path from the literal (scripts/inventory/codeql/field-reach-facts.ql pathPattern),
 * and a path built by a function call is one it cannot see.
 */
const query = (input: JsonObject, own: string[] = []): string => {
    const all = [...own, ...workspaceParams(input)];
    return all.length ? `?${all.join('&')}` : '';
};

/** The two input fields every workflow tool takes, published on the catalog entry as well. */
const WORKSPACE_INPUT = {
    organism_id: { type: 'string', description: 'With ws: the organism whose workspace holds the workflow. Leave both out for a workflow of your own.' },
    ws: { type: 'string', description: 'With organism_id: the workspace that holds the workflow. Both or neither.' },
} as const;

export const workflowTools: ConnectCliToolDefinition[] = [
    // ── Agent Workflows (shell-callable parity with the MCP + connector surfaces) ──
    {
        name: 'aimeat_workflow_save',
        description: 'Create/update a workflow. `definition` is the full descriptor (title, description, trigger, vars[], steps[], on_step_fail, llm?, maxCostUsd?, loops?); validated against the offer contract + DAG on save. loops[{id, kind:"for"|"while", first, last, count?, while?, max (1..1000), feedback_key?}] repeat the block of steps from first to last: for runs it count rounds, while runs it again while its condition holds and asks the owner at max (answer with aimeat_workflow_answer: accept, more with other = the rounds to add, or stop); {round_<id>} is the round in key templates. A step with two or more predecessors may take join {mode any|count, count?, rest continue|cancel}; an agent or ai step may take for_each {from_key|from_var, path?, as, max 1..100, join?} and runs once per item, each branch with {<as>} and {<as>_index} in its keys.maxCostUsd (US dollars, per run) caps what a run spends on AI, its ai steps and the judging of its llm signals together: an ai step\'s model call starts only when what one attempt is expected to cost fits in what is left, and holds that share until the call answers, also after a timeout or a retry; otherwise the step waits for the open calls or stops the run. A step expected to cost more than the whole cap starts alone while the run has spent less.',
        input: {
            id: { type: 'string', required: true, description: 'Workflow id (lowercase slug); existing id = update.' },
            definition: { type: 'object', required: true, description: 'The workflow descriptor.' },
            expected_version: { type: 'number', description: 'The version you read (aimeat_workflow_get answers it as `version`). Given, the save lands only on that version; 0 means it must not exist yet.' },
            ...WORKSPACE_INPUT,
        },
        // Propose-then-confirm is the node MCP's operator flow, and PUT /v1/workflows/:id takes the
        // definition as its whole body with no field for either. Refused by name rather than dropped,
        // so a caller asking for a proposal is never told a direct save happened (secaudit 2026-10
        // follow-up, Part B). A workspace workflow's draft save reads no expected_version either, so
        // the node MCP refuses the pair and this proxy does the same rather than send what is ignored.
        handler: ({ client }, input) => {
            if (input.propose !== undefined || input.confirm_token !== undefined) {
                return Promise.resolve({ ok: false as const, error: { code: 'NOT_ON_THIS_SURFACE', message: 'propose and confirm_token run on the node\'s own MCP (the operator\'s propose-then-confirm flow). Here a workflow is saved directly: call again with id and definition only.' } });
            }
            if (workspaceParams(input).length && input.expected_version !== undefined) {
                return Promise.resolve({ ok: false as const, error: { code: 'INVALID_INPUT', message: 'expected_version is for a workflow of your own. A workspace workflow is saved as a draft with id and definition, and a manager of the workspace publishes it.' } });
            }
            return client.put(`/v1/workflows/${encodeURIComponent(requiredString(input, 'id'))}${query(input, expectedVersionParam(input))}`, requiredRecord(input, 'definition'));
        },
    },
    {
        name: 'aimeat_workflow_get',
        description: 'Inspect workflows. Omit id to list; pass an id for its definition (with `version`) + derived blueprint + recent runs + health. organism_id and ws read a workspace\'s workflows instead.',
        input: { id: { type: 'string', description: 'Omit to list; pass for one workflow.' }, ...WORKSPACE_INPUT },
        handler: async ({ client }, input) => {
            const id = optionalString(input, 'id');
            if (!id) return client.get(`/v1/workflows${query(input)}`);
            const enc = encodeURIComponent(id);
            const [def, bp, runs, health] = await Promise.all([
                client.get(`/v1/workflows/${enc}${query(input)}`),
                client.get(`/v1/workflows/${enc}/blueprint${query(input)}`),
                client.get(`/v1/workflows/${enc}/runs${query(input)}`),
                // The trend alone: the metrics read the run logs and are aimeat_workflow_health's.
                client.get(`/v1/workflows/${enc}/health${query(input, ['metrics=false'])}`),
            ]);
            // A refused read answers its own code and reason, as the node MCP does.
            if (def.ok === false) return def;
            const recentRuns = (((runs.data as { runs?: unknown[] } | undefined)?.runs) ?? []).slice(0, 5);
            const version = (def.data as { version?: number } | undefined)?.version;
            return { ok: def.ok, data: {
                definition: def.data ?? def, ...(typeof version === 'number' ? { version } : {}),
                blueprint: bp.ok === false ? null : (bp.data ?? null), recentRuns,
                health: health.ok === false || !health.data ? null : { ...(health.data as object), metrics_in: 'aimeat_workflow_health' },
            } } as ApiResponse;
        },
    },
    {
        name: 'aimeat_workflow_run',
        description: 'Run a workflow. mode="signals-only" evaluates signals against memory (no dispatch — instant health check); mode="full" executes the steps.',
        input: {
            id: { type: 'string', required: true, description: 'The workflow id.' },
            mode: { type: 'string', required: true, description: 'signals-only | full' },
            vars: { type: 'object', description: 'The run\'s input, as { varName: value } over the vars the workflow declares. A workflow that takes input is a constant without this.' },
            target: { type: 'string', description: 'With mode="full": "sandbox" writes every key behind a per-run prefix. Default "live".' },
            ...WORKSPACE_INPUT,
        },
        handler: ({ client }, input) => {
            const vars = optionalRecord(input, 'vars');
            const target = optionalString(input, 'target');
            return client.post(`/v1/workflows/${encodeURIComponent(requiredString(input, 'id'))}/run${query(input)}`, {
                mode: requiredString(input, 'mode'),
                ...(vars ? { vars } : {}),
                ...(target ? { target } : {}),
            });
        },
    },
    {
        // → POST /v1/workflows/:id/runs/:runId/steps/:stepId/answer — answer a paused human-input step.
        name: 'aimeat_workflow_answer',
        description: 'Answer a paused human-input step of a workflow run (resumes the run).',
        input: {
            workflow_id: { type: 'string', description: 'The workflow id. (`id` is accepted as the older spelling this tool used.)' },
            id: { type: 'string', description: 'Older spelling of workflow_id.' },
            run_id: { type: 'string', required: true, description: 'The run id (from aimeat_workflow_pending_inputs).' },
            step_id: { type: 'string', required: true, description: 'The paused step id awaiting input.' },
            picks: { type: 'array', description: 'Option ids from the pinned question (may be empty when answering with `other` alone).' },
            other: { type: 'string', description: 'Free-text answer; only when the question allows it.' },
            ...WORKSPACE_INPUT,
        },
        // NOT A DROPPED PARAMETER — A BROKEN TOOL. The route reads { picks, other } and this door
        // sent { answer: {...} }, so every human-input answer from /local/call was accepted as an
        // empty body and the run stayed parked.
        //
        // The `answer` object is no longer read. It never worked, so there is no caller to keep
        // working, and withDeclaredInputOnly refuses an undeclared parameter now — a handler still
        // reaching for `answer` could only ever have been reading a field the dispatch had already
        // refused. A caller sending it gets a refusal naming `picks` and `other`.
        handler: ({ client }, input) => {
            const workflowId = optionalString(input, 'workflow_id') ?? requiredString(input, 'id');
            const picks = optionalArray(input, 'picks') ?? [];
            const other = optionalString(input, 'other');
            const body: JsonObject = { picks };
            if (other !== undefined) body.other = other;
            return client.post(
                `/v1/workflows/${encodeURIComponent(workflowId)}/runs/${encodeURIComponent(requiredString(input, 'run_id'))}/steps/${encodeURIComponent(requiredString(input, 'step_id'))}/answer${query(input)}`,
                body,
            );
        },
    },
    // ── One REST route each. The route holds the scope check, the validation and every refusal. ──
    {
        // → GET /v1/workflows/:id/runs/:runId
        name: 'aimeat_workflow_run_get',
        description: 'Read one run of a workflow: its status, each step with its state, the version of the definition it ran and its reruns.',
        input: {
            id: { type: 'string', required: true, description: 'The workflow id.' },
            run_id: { type: 'string', required: true, description: 'The run id.' },
            ...WORKSPACE_INPUT,
        },
        handler: ({ client }, input) => client.get(`/v1/workflows/${wfId(input)}/runs/${encodeURIComponent(requiredString(input, 'run_id'))}${query(input)}`),
    },
    {
        // → GET /v1/workflows/:id/runs/:runId/log (?limit=&offset= page the events)
        name: 'aimeat_workflow_run_log',
        description: 'Read one run\'s log: every event with who acted, when, the model, the output fingerprint and the hash chain, whose check is `chain`. A page of events at a time (limit, offset).',
        input: {
            id: { type: 'string', required: true, description: 'The workflow id.' },
            run_id: { type: 'string', required: true, description: 'The run id.' },
            limit: { type: 'number', description: 'Events in this page (default 200, at most 1000).' },
            offset: { type: 'number', description: 'Events to skip from the first.' },
            ...WORKSPACE_INPUT,
        },
        handler: ({ client }, input) => {
            const limit = optionalNumber(input, 'limit');
            const offset = optionalNumber(input, 'offset');
            const page = [...(limit !== undefined ? [`limit=${encodeURIComponent(String(limit))}`] : []), ...(offset !== undefined ? [`offset=${encodeURIComponent(String(offset))}`] : [])];
            return client.get(`/v1/workflows/${wfId(input)}/runs/${encodeURIComponent(requiredString(input, 'run_id'))}/log${query(input, page)}`);
        },
    },
    {
        // → GET /v1/workflows/:id/check
        name: 'aimeat_workflow_check',
        description: 'Check a saved workflow and its sub-workflows for loose ends (records read that nothing writes, steps that never run, outputs nobody reads, missing timeouts, a sub-workflow that is not given what it needs or no longer writes what a step reads): { ok, findings, graph } with graph.mermaid. Read-only.',
        input: { id: { type: 'string', required: true, description: 'The workflow to check.' }, ...WORKSPACE_INPUT },
        handler: ({ client }, input) => client.get(`/v1/workflows/${wfId(input)}/check${query(input)}`),
    },
    {
        // → GET /v1/workflows/:id/health
        name: 'aimeat_workflow_health',
        description: 'Where a workflow is slow and where its work comes back: the trend of its last 20 runs and, from the logs of its newest 50 runs, per step and per doer the durations, rounds, first-pass rate, failures by code and cost.',
        input: { id: { type: 'string', required: true, description: 'The workflow.' }, ...WORKSPACE_INPUT },
        handler: ({ client }, input) => client.get(`/v1/workflows/${wfId(input)}/health${query(input)}`),
    },
    {
        // → GET /v1/workflows/:id/steps/:stepId/compare (?version=N)
        name: 'aimeat_workflow_compare',
        description: 'Compare a sub-workflow step\'s bound version with another version of the workflow it runs (the version published now by default): the contract diff and the steps it would break.',
        input: {
            id: { type: 'string', required: true, description: 'The workflow that holds the sub-workflow step.' },
            step_id: { type: 'string', required: true, description: 'The sub-workflow step.' },
            version: { type: 'number', description: 'The version of the child to compare with.' },
            ...WORKSPACE_INPUT,
        },
        handler: ({ client }, input) => {
            const version = optionalNumber(input, 'version');
            return client.get(`/v1/workflows/${wfId(input)}/steps/${encodeURIComponent(requiredString(input, 'step_id'))}/compare${query(input, version === undefined ? [] : [`version=${encodeURIComponent(String(version))}`])}`);
        },
    },
    {
        // → POST /v1/workflows/:id/fork { new_id, version? }
        name: 'aimeat_workflow_fork',
        description: 'Copy a version of a workflow into a new workflow of your own (a workspace workflow into a draft of the same workspace).',
        input: {
            id: { type: 'string', required: true, description: 'The workflow to copy.' },
            new_id: { type: 'string', required: true, description: 'The id of the copy.' },
            version: { type: 'number', description: 'The version to copy; the current one when left out.' },
            ...WORKSPACE_INPUT,
        },
        handler: ({ client }, input) => {
            const version = optionalNumber(input, 'version');
            return client.post(`/v1/workflows/${wfId(input)}/fork${query(input)}`, { new_id: requiredString(input, 'new_id'), ...(version !== undefined ? { version } : {}) });
        },
    },
    {
        // → GET /v1/workflows/:id/versions (?version=N adds that version's definition)
        name: 'aimeat_workflow_versions',
        description: 'The current version of a workflow definition and the kept earlier ones, newest first, each with what it changed. Pass version to get that version\'s whole definition as well.',
        input: {
            id: { type: 'string', required: true, description: 'The workflow id.' },
            version: { type: 'number', description: 'A kept version whose whole definition to add to the answer.' },
            ...WORKSPACE_INPUT,
        },
        handler: ({ client }, input) => {
            const version = optionalNumber(input, 'version');
            return client.get(`/v1/workflows/${wfId(input)}/versions${query(input, version === undefined ? [] : [`version=${encodeURIComponent(String(version))}`])}`);
        },
    },
    {
        // → POST /v1/workflows/:id/versions/:version/restore
        name: 'aimeat_workflow_restore',
        description: 'Save an earlier version of a workflow definition again as the newest one. The version in force now stays in the history.',
        input: {
            id: { type: 'string', required: true, description: 'The workflow id.' },
            version: { type: 'number', required: true, description: 'The kept version to save again.' },
            ...WORKSPACE_INPUT,
        },
        handler: ({ client }, input) => client.post(`/v1/workflows/${wfId(input)}/versions/${encodeURIComponent(String(requiredNumber(input, 'version')))}/restore${query(input)}`, {}),
    },
    {
        // → GET /v1/workflows/:id/history
        name: 'aimeat_workflow_history',
        description: 'The summary lines of a workflow\'s older runs, what it keeps, and how many stored runs a fold would take now (foldable).',
        input: { id: { type: 'string', required: true, description: 'The workflow id.' }, ...WORKSPACE_INPUT },
        handler: ({ client }, input) => client.get(`/v1/workflows/${wfId(input)}/history${query(input)}`),
    },
    {
        // → POST /v1/workflows/:id/history/fold
        name: 'aimeat_workflow_fold',
        description: 'Fold every stored run a workflow no longer keeps whole into a summary line and delete the run records. Cannot be undone.',
        input: { id: { type: 'string', required: true, description: 'The workflow id.' }, ...WORKSPACE_INPUT },
        handler: ({ client }, input) => client.post(`/v1/workflows/${wfId(input)}/history/fold${query(input)}`, {}),
    },
    {
        // → GET /v1/workflows/:id/preflight
        name: 'aimeat_workflow_preflight',
        description: 'What a run of this workflow would do if it started now, without starting anything.',
        input: { id: { type: 'string', required: true, description: 'The workflow id.' }, ...WORKSPACE_INPUT },
        handler: ({ client }, input) => client.get(`/v1/workflows/${wfId(input)}/preflight${query(input)}`),
    },
    {
        // → POST /v1/workflows/:id/runs/:runId/cancel
        name: 'aimeat_workflow_cancel',
        description: 'Stop a workflow run that is in flight. Its open steps are skipped; work already given to an agent is left as it is.',
        input: {
            id: { type: 'string', required: true, description: 'The workflow id.' },
            run_id: { type: 'string', required: true, description: 'The run to stop.' },
            ...WORKSPACE_INPUT,
        },
        handler: ({ client }, input) => client.post(`/v1/workflows/${wfId(input)}/runs/${encodeURIComponent(requiredString(input, 'run_id'))}/cancel${query(input)}`, {}),
    },
    {
        // → POST /v1/workflows/:id/runs/:runId/steps/:stepId/rerun
        name: 'aimeat_workflow_rerun',
        description: 'Continue a workflow run that ended partial from the step that failed, in the same run and under the same spending limit.',
        input: {
            id: { type: 'string', required: true, description: 'The workflow id.' },
            run_id: { type: 'string', required: true, description: 'The run that ended partial.' },
            step_id: { type: 'string', required: true, description: 'The step that failed.' },
            ...WORKSPACE_INPUT,
        },
        handler: ({ client }, input) => client.post(
            `/v1/workflows/${wfId(input)}/runs/${encodeURIComponent(requiredString(input, 'run_id'))}/steps/${encodeURIComponent(requiredString(input, 'step_id'))}/rerun${query(input)}`, {}),
    },
    {
        // → DELETE /v1/workflows/:id (?with_runs=true removes its runs and their summary lines)
        name: 'aimeat_workflow_delete',
        description: 'Delete a workflow, its trigger and its schedule. Cannot be undone. with_runs: true removes its runs and their summary lines too.',
        input: {
            id: { type: 'string', required: true, description: 'The workflow id.' },
            with_runs: { type: 'boolean', description: 'Remove the workflow\'s runs and their summary lines too. Default false.' },
            ...WORKSPACE_INPUT,
        },
        handler: ({ client }, input) => {
            const withRuns = optionalBoolean(input, 'with_runs');
            return client.delete(`/v1/workflows/${wfId(input)}${query(input, withRuns === undefined ? [] : [`with_runs=${withRuns ? 'true' : 'false'}`])}`);
        },
    },
    {
        // → GET /v1/workflows/pending-inputs — every run of the caller's workflows awaiting human input.
        name: 'aimeat_workflow_pending_inputs',
        // Workspace questions put to the caller are in the same list, each with its `organism` and `ws`.
        description: 'List workflow runs paused awaiting human input (answer them with aimeat_workflow_answer).',
        input: {},
        handler: ({ client }) => client.get('/v1/workflows/pending-inputs'),
    },
    // ── Workspace workflows only ──
    {
        // → POST /v1/workflows/:id/publish?organism=&ws=
        name: 'aimeat_workflow_publish',
        description: 'Publish a workspace workflow\'s draft so it runs. A manager of the workspace does this; each step given to another member then waits for that member\'s consent.',
        input: {
            id: { type: 'string', required: true, description: 'The workflow id in its workspace.' },
            organism_id: { type: 'string', required: true, description: 'The organism whose workspace holds the workflow.' },
            ws: { type: 'string', required: true, description: 'The workspace that holds the workflow.' },
            draft_version: { type: 'number', description: 'The version of the draft you read (definition.draft.version in aimeat_workflow_get); 0 when no draft waited.' },
            draft_at: { type: 'string', description: 'The time of the draft you read (definition.draft.at in aimeat_workflow_get).' },
        },
        handler: ({ client }, input) => client.post(`/v1/workflows/${wfId(input)}/publish${query(input)}`, {
            ...(input.draft_version !== undefined ? { draft_version: input.draft_version } : {}),
            ...(input.draft_at !== undefined ? { draft_at: input.draft_at } : {}),
        }),
    },
    {
        // → GET /v1/workflows/consents
        name: 'aimeat_workflow_consents',
        description: 'The steps of workspace workflows given to the owner, and where the owner\'s consent to each stands.',
        input: {},
        handler: ({ client }) => client.get('/v1/workflows/consents'),
    },
    {
        // → POST /v1/workflows/:id/steps/:stepId/consent?organism=&ws=
        name: 'aimeat_workflow_consent_set',
        description: 'Allow, decline or take back the owner\'s consent to one step of a workspace workflow given to them.',
        input: {
            id: { type: 'string', required: true, description: 'The workflow id in its workspace.' },
            step_id: { type: 'string', required: true, description: 'The step given to the owner.' },
            organism_id: { type: 'string', required: true, description: 'The organism whose workspace holds the workflow.' },
            ws: { type: 'string', required: true, description: 'The workspace that holds the workflow.' },
            decision: { type: 'string', required: true, description: 'allow | decline | withdraw' },
            days: { type: 'number', description: 'With allow: the consent ends after this many days.' },
            per_day: { type: 'number', description: 'With allow: the most times a day the step starts in the owner\'s name; 0 takes the limit off.' },
        },
        handler: ({ client }, input) => {
            const days = optionalNumber(input, 'days');
            const perDay = optionalNumber(input, 'per_day');
            return client.post(`/v1/workflows/${wfId(input)}/steps/${encodeURIComponent(requiredString(input, 'step_id'))}/consent${query(input)}`, {
                decision: requiredString(input, 'decision'),
                ...(days === undefined ? {} : { days }),
                ...(perDay === undefined ? {} : { per_day: perDay }),
            });
        },
    },
];
