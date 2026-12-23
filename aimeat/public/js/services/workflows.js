/**
 * @file workflows.js
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Frontend API service for Agent Workflows (Profile › Workflows tab). Wraps the
 *   /v1/workflows endpoints (list / get / blueprint / runs / run / health / preflight / pending
 *   inputs / answer) and the three workflow prompts. All functions return the AIMEAT envelope;
 *   callers read `res.data`. The page looks at the person's own workflows or at one workspace's:
 *   `setScope` says which, and every per-workflow call then names that workspace to the route. A
 *   call that is about one known workspace (a question from another workspace, a consent) takes it
 *   as its own last argument.
 * @usage import { listWorkflows, getBlueprint, runWorkflow, preflight } from '/js/services/workflows.js';
 * @version-history
 *   v1.7.0 -- 2026-12-23 -- publishWorkflow names the draft the person saw (security review portion 40, F-7bcc39bd37).
 *   v1.6.0 -- 2026-12-09 -- checkWorkflow (the integrity check and its graph) and getRunLog (a run's log, a page at a time).
 *   v1.5.0 -- 2026-12-05 -- Workspace workflows: setScope and scopeOf (the workspace every call names), publishWorkflow, listWorkspaces, listConsents and setConsent; answerStep, getRun and cancelRun take the workspace a waiting question came from.
 *   v1.4.0 -- 2026-12-05 -- listVersions and restoreVersion: the kept versions of a definition and the restore of one.
 *   v1.3.0 -- 2026-12-05 -- runHistory and foldHistory: the summary lines of folded runs and the owner's own fold.
 *   v1.2.0 -- 2026-12-05 -- rerunStep: continue a partial run from the step that failed.
 *   v1.1.0 -- 2026-08-30 -- listRuns takes { checks }, runWorkflow takes { sandbox }; preflight,
 *     pendingInputs, answerStep, getPrompt (the three prompts for a person's own AI).
 *   v1.0.0 -- 2026-06-13 -- Phase 9: initial workflows service for the profile tab.
 */
import { apiGet, apiPost, apiPut, apiDelete } from '/js/api.js';

const enc = encodeURIComponent;

/** The workspace the page looks at: { organism, ws }, or null for the person's own workflows. */
let scope = null;

/** Choose what every following call is about: one workspace's workflows, or (null) the person's own. */
export function setScope(where) {
  scope = where?.organism && where?.ws ? { organism: where.organism, ws: where.ws } : null;
}
export const scopeOf = () => scope;

/**
 * A workflow route's address. `where` undefined takes the page's scope; a workspace names that one;
 * null is the person's own workflow whatever the page looks at.
 */
function at(path, where) {
  const w = where === undefined ? scope : where;
  if (!w?.organism || !w?.ws) return path;
  return `${path}${path.includes('?') ? '&' : '?'}organism=${enc(w.organism)}&ws=${enc(w.ws)}`;
}

/** Create/update a workflow definition (PUT /v1/workflows/:id). In a workspace this saves a draft. */
export async function putWorkflow(id, def, where) {
  return apiPut(at(`/v1/workflows/${enc(id)}`, where), def);
}

export async function deleteWorkflow(id) {
  return apiDelete(at(`/v1/workflows/${enc(id)}`));
}

/**
 * Publish a workspace workflow's draft and take the published version into use: { id, version, holder, consents }.
 * `draft` is the one the person saw ({ version, at }); null says none waited. Another one answers 409 DRAFT_CHANGED.
 */
export async function publishWorkflow(id, draft, where) {
  return apiPost(at(`/v1/workflows/${enc(id)}/publish`, where), draft ? { draft_version: draft.version, draft_at: draft.at } : { draft_version: 0 });
}

/** Read one agent's published offers (to pick a workflow-compatible offer in the form). */
export async function getAgentOffers(agentName) {
  return apiGet(`/v1/agents/${enc(agentName)}/offers`);
}

/** List the owner's workflow definitions: { workflows, count }. opts.include='health' attaches each
 *  workflow's run-health inline (avoids a per-workflow getHealth fan-out in the list view). In a
 *  workspace the answer is { workflows: [{ id, def, installed, draft, lastRun }], manager, may_write }. */
export async function listWorkflows(opts = {}) {
  return apiGet(at(`/v1/workflows${opts.include ? `?include=${enc(opts.include)}` : ''}`));
}

export async function getWorkflow(id) {
  return apiGet(at(`/v1/workflows/${enc(id)}`));
}

/** The person's workspaces that hold a workflow or a draft of one: { workspaces: [{ organism, organism_name, ws, ws_name, workflows, drafts, manager }] }. */
export async function listWorkspaces() {
  return apiGet('/v1/workflows/workspaces');
}

/** Derived structural graph: { workflowId, nodes, edges }. */
export async function getBlueprint(id) {
  return apiGet(at(`/v1/workflows/${enc(id)}/blueprint`));
}

/**
 * The integrity check of the saved workflow and its sub-workflows: { ok, findings, graph } (graph has
 * nodes, edges, loops, children and mermaid). Read-only.
 */
export async function checkWorkflow(id) {
  return apiGet(at(`/v1/workflows/${enc(id)}/check`));
}

/**
 * One run's log, a page of events at a time: { run, events, chain: { ok, broken_at }, page }.
 * @param {string} id
 * @param {string} runId
 * @param {{ offset?: number, limit?: number }} [opts]
 */
export async function getRunLog(id, runId, opts = {}) {
  const q = new URLSearchParams();
  if (opts.offset) q.set('offset', String(opts.offset));
  if (opts.limit) q.set('limit', String(opts.limit));
  const qs = q.toString();
  return apiGet(at(`/v1/workflows/${enc(id)}/runs/${enc(runId)}/log${qs ? '?' + qs : ''}`));
}

/** Run-health trend over recent runs: { sample, lastStatus, steps:[{stepId,green,red}] , … }, and `metrics` per step and doer. */
export async function getHealth(id) {
  return apiGet(at(`/v1/workflows/${enc(id)}/health`));
}

/**
 * List runs (newest first): { runs, count, checks }. A check (signals-only) is not a run and is
 * left out unless `checks` is 'include' or 'only'.
 * @param {string} id
 * @param {{ checks?: 'exclude' | 'include' | 'only', limit?: number }} [opts]
 */
export async function listRuns(id, opts = {}) {
  const q = new URLSearchParams();
  if (opts.checks === 'only') q.set('only', 'checks');
  if (opts.checks === 'include') q.set('include', 'checks');
  if (opts.limit) q.set('limit', String(opts.limit));
  const qs = q.toString();
  return apiGet(at(`/v1/workflows/${enc(id)}/runs${qs ? '?' + qs : ''}`));
}

export async function getRun(id, runId, where) {
  return apiGet(at(`/v1/workflows/${enc(id)}/runs/${enc(runId)}`, where));
}

/**
 * Start a run. mode: 'signals-only' (a check: reads memory, dispatches nothing) | 'full'.
 * @param {string} id
 * @param {'signals-only' | 'full'} mode
 * @param {Record<string, string>} [vars]
 * @param {{ sandbox?: boolean }} [opts]
 */
export async function runWorkflow(id, mode, vars, opts = {}) {
  return apiPost(at(`/v1/workflows/${enc(id)}/run`), {
    mode,
    ...(mode === 'full' && opts.sandbox ? { target: 'sandbox' } : {}),
    ...(vars ? { vars } : {}),
  });
}

/** What a run would do now: agents, steps already satisfied, the longest timeout chain, the last run, vars. */
export async function preflight(id) {
  return apiGet(at(`/v1/workflows/${enc(id)}/preflight`));
}

/** Cancel an in-flight run (stuck / gone wrong). */
export async function cancelRun(id, runId, where) {
  return apiPost(at(`/v1/workflows/${enc(id)}/runs/${enc(runId)}/cancel`, where), {});
}

/** Continue a run that ended partial from the step that failed: { runId, stepId, reset }. */
export async function rerunStep(id, runId, stepId) {
  return apiPost(at(`/v1/workflows/${enc(id)}/runs/${enc(runId)}/steps/${enc(stepId)}/rerun`), {});
}

/** The current version of a definition and the kept earlier ones, newest first, each with what it changed: { current, kept, keeps, versions }. */
export async function listVersions(id) {
  return apiGet(at(`/v1/workflows/${enc(id)}/versions`));
}

/** Save an earlier version again as the newest one: the saved definition with `version` and `restored_from`. */
export async function restoreVersion(id, version) {
  return apiPost(at(`/v1/workflows/${enc(id)}/versions/${enc(String(version))}/restore`), {});
}

/** The summary lines of a workflow's folded runs, what it keeps, and how many stored runs could be folded: { runs, count, folded, foldable, keeps }. */
export async function runHistory(id) {
  return apiGet(at(`/v1/workflows/${enc(id)}/history`));
}

/** Fold every stored run the workflow no longer keeps whole into a summary line: { folded, dropped }. */
export async function foldHistory(id) {
  return apiPost(at(`/v1/workflows/${enc(id)}/history/fold`), {});
}

/** Every step that waits for this person, their own workflows' and the workspace workflows' alike: { inputs, count }. */
export async function pendingInputs() {
  return apiGet('/v1/workflows/pending-inputs');
}

/** Answer a waiting step: { picks: string[], other?: string }. `where` is the question's own workspace. */
export async function answerStep(id, runId, stepId, answer, where) {
  return apiPost(at(`/v1/workflows/${enc(id)}/runs/${enc(runId)}/steps/${enc(stepId)}/answer`, where), answer);
}

/** The steps of workspace workflows this person allowed, was asked to allow, declined or took back: { consents, count }. */
export async function listConsents() {
  return apiGet('/v1/workflows/consents');
}

/** Allow, decline or take back the consent to a step given to this person, or set its daily limit (0 takes it off): { step, state, expires, per_day }. */
export async function setConsent(where, id, stepId, decision, days, perDay) {
  return apiPost(at(`/v1/workflows/${enc(id)}/steps/${enc(stepId)}/consent`, where), { decision, ...(days ? { days } : {}), ...(perDay === undefined ? {} : { per_day: perDay }) });
}

/**
 * One of the three prompts for a person's own AI: 'improve-mcp' (needs the workflow id),
 * 'create-mcp', 'create-chat'. Returns the envelope; `data.prompt` is the text.
 * @param {'improve-mcp' | 'create-mcp' | 'create-chat'} kind
 * @param {string} [id]
 */
export async function getPrompt(kind, id) {
  return apiGet(`/v1/templates/workflow-${kind}${id ? `?id=${enc(id)}` : ''}`);
}
