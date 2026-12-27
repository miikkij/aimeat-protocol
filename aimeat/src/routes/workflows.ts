/**
 * @file workflows.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Owner-facing REST API for Agent Workflows — declared, ordered agent pipelines with
 *   per-step input/output signals (the abstraction the bare scheduler lacks: it shows "did it
 *   fire", a workflow shows "did it produce"). Definitions are stored in the owner's own memory
 *   (`workflows.def.<id>`), so no new storage backend is needed. The deterministic engine + runs have
 *   shipped — runs start via `POST /:id/run` (manual/test) plus the def's scheduled/event triggers, and
 *   are cancellable. Save is rejected unless the graph is a DAG and every step's agent/offer is
 *   workflow-compatible (publishes its signals + deliverable.location). Authorable by the owner or
 *   an agent holding `workflow:write`. See docs/plans/2026-06-13-agent-workflows-node-plan.md §8.
 * @structure
 *   - GET    /v1/workflows                      list the owner's workflow defs
 *   - GET    /v1/workflows/pending-inputs       every waiting-human step across the owner's active runs
 *   - GET    /v1/workflows/:id                  one def
 *   - PUT    /v1/workflows/:id                  create/update (save-time validation)
 *   - DELETE /v1/workflows/:id                  remove def (?withRuns=true also drops its runs)
 *   - POST   /v1/workflows/:id/run              start a run (manual/test: signals-only | full, sandbox|live)
 *   - POST   /v1/workflows/:id/runs/:runId/cancel  abort an in-flight run
 *   - POST   /v1/workflows/:id/runs/:runId/run-as-owner  "Run as me" on a refused trigger start (owner only)
 *   - POST   /v1/workflows/:id/runs/:runId/steps/:stepId/answer  answer a waiting-human step
 *   - GET    /v1/workflows/:id/health           run-health trend over the last N runs
 *   - GET    /v1/workflows/:id/blueprint        derived structural graph (nodes + edges + keys), with sub-workflows and findings
 *   - GET    /v1/workflows/:id/check            the integrity check: { ok, findings, graph } with graph.mermaid
 *   - GET    /v1/workflows/:id/runs             list runs
 *   - GET    /v1/workflows/:id/runs/:runId      one run
 *   - GET    /v1/workflows/:id/runs/:runId/log  the run's log, its hash chain checked
 *   - GET    /v1/workflows/:id/steps/:stepId/compare  a sub-workflow step's bound version against another
 *   - POST   /v1/workflows/:id/fork             copy a version into a new workflow of the caller
 * @usage
 *   import { workflowsRouter } from './routes/workflows.js';
 *   app.use(workflowsRouter(config, storage));
 * @version-history
 *   2026-12-26 — A restore keeps a signal stored before SIGNAL_LIMITS (utils/signal-limits.ts).
 *   2026-12-25 — A save's `warnings` are those of after-save.ts alone; the costCapMorsels warning is gone.
 *   2026-12-24 — A run served with its observed values to an operator service's agent is one line on the
 *     person's feed (services/operator-services/read-log.ts; security review, item 49.5).
 *   2026-12-23 — Security review portion 40: a request without a workspace on an installed copy asks that its holder
 *     still reads the workspace (team.personal; F-37fd79ebfb); pending-inputs gives the record a question is about to
 *     a caller who may read it (about-read.ts; F-2c7b8f8bad). What follows a save, a delete and a start moved to
 *     services/workflow/after-save.ts, which the MCP tools call too (C6).
 *   2026-12-23 — The run log is served by the reader's classification labels, as the run is (security review portion
 *     39, coherence C4).
 *   2026-12-23 — run-as-owner starts the definition that was compared (trigger-authority.ts; security review
 *     portion 39, F-871db78284).
 *   2026-12-09 — Integrity and measurement (landing L6): GET /:id/check answers { ok, findings, graph } (integrity-check.ts);
 *     the blueprint is that graph (each node's findings, the sub-workflows' own graphs, graph.mermaid); the preflight answers
 *     `integrity`; a save answers `integrity` and is refused 409 CHILD_INPUT_MISSING or CHILD_OUTPUT_MISSING; the health
 *     answers `metrics` from the runs' logs (health-metrics.ts), and with `?metrics=false` the trend alone. A
 *     sub-workflow of another workspace is shown only to a caller who reads that workspace (team-store.ts readsWorkspace).
 *   2026-12-09 — Sub-workflow steps (landing L5): PUT answers a sub-workflow refusal with its own status and code
 *     (CONTRACT_BROKEN 409 with the diff, SUBFLOW_*, COST_CAP_REQUIRED) and a saved one answers `subflows` and `tree`;
 *     GET /:id/steps/:stepId/compare and POST /:id/fork (services/workflow/subflow-ops.ts).
 *   2026-12-08 — Cost guards (landing L4b): PUT answers 400 COST_CAP_REQUIRED or COST_CONFIRMATION_REQUIRED with
 *     details.cost, and a saved paid loop or fan-out answers `cost` and `tasks` beside the definition. A run of
 *     a paid loop or fan-out with no cap answers 400 COST_CAP_REQUIRED.
 *   2026-12-08 — The blueprint is imported from services/workflow/blueprint.ts, where it moved; it lists the
 *     workflow's loops, and the answer route takes a loop's limit question (workflow pipelines plan, landing L3).
 *   2026-12-08 — GET /:id/runs/:runId/log: the run's log with its hash chain checked, by the run route's own read
 *     rules (services/workflow/run-log-export.ts; workflow pipelines plan, landing L2).
 *   2026-12-05 — POST /:id/steps/:stepId/consent checks its body with a schema (check:write-validation).
 *   2026-12-05 — Each handler on an installed workflow reads the workspace itself and calls team.enter with it, in place of the team.target middleware, so check:field-reach sees the read of `ws`.
 *   2026-12-05 — A request that names a workspace (`?organism=&ws=`) is about that workspace's workflow: the
 *     definition is listed, read, drafted, published (POST /:id/publish) and deleted in workflows/team.ts, and every
 *     route on an installed workflow runs against the member who holds it, after the workspace's read or write rule.
 *     A personal delete of an installed copy answers 409 WORKSPACE_WORKFLOW.
 *   2026-12-05 — GET /:id answers `version` beside the definition, PUT /:id takes `?expected_version=N` (409
 *     VERSION_CONFLICT when the definition is at another version), GET /:id/versions and /:id/versions/:version read
 *     the kept versions, and POST /:id/versions/:version/restore saves one again as the newest
 *     (services/workflow-record/def-versions.ts). PUT and the restore share saveAndAnswer.
 *   2026-12-05 — GET /:id/history and POST /:id/history/fold: the summary lines of folded runs and the owner's
 *     own fold (services/workflow/run-retention.ts). POST /:id/runs/:runId/steps/:stepId/rerun continues a
 *     partial run from the step that failed (services/workflow/internal/engine-rerun.ts).
 *   2026-11-06 — DELETE /:id takes requireLocalSession() as PUT does (decision 13a of 2026-11-05, verb parity).
 *   2026-10-20 — GET /:id/preflight passes the caller: it evaluates every signal and, with
 *     llm.approved, asks the node's model about each llm leaf, so it costs the words a signals-only
 *     run costs and the model call goes out as that caller. GET /:id/runs and /:id/runs/:runId
 *     withhold a run's observed values from a caller that does not read the owner's records as the
 *     owner (secaudit 2026-10, wf-preflight-skips-step-authority and the run-read gap beside it).
 *   2026-10-20 — A save clears the workflow's open trigger refusal: the refusal pins the definition
 *     it refused, and "Run as me" on it now answers DEFINITION_CHANGED once the definition is
 *     replaced (secaudit 2026-10, wf-run-as-owner-not-bound-to-refused-snapshot).
 *   2026-10-15 — GET /:id/preflight answers a missing workflow 404 NOT_FOUND, as the contract and the
 *     other workflow routes do; it answered 404 with WORKFLOW_STALE (feature-list audit #87).
 *   v1.7.1 — 2026-10-05 — The account holder in person is asked with isOwnerInPerson (utils/gaii.ts;
 *     secaudit 2026-10, C4).
 *   v1.7.0 — 2026-09-29 — GET /:id/runs and /:id/runs/:runId read runs as the caller's classification
 *     reader, so an observed value the caller may not see is withheld (TARGET-082 V4).
 *   v1.6.1 — 2026-09-26 — PUT /:id and POST /:id/run take requireLocalSession(): a visitor signed in
 *     from another node saves and starts no workflow here (secaudit 2026-09, A6-4).
 *   v1.6.0 — 2026-09-25 — A save records who saved it (the session's identity, and an app's grant),
 *     which a trigger's run answers to. POST /:id/runs/:runId/run-as-owner is "Run as me" on a
 *     refused trigger start, behind requireOwnerPrincipal. Deleting a workflow closes its open
 *     refusal, and a refused start adds no duration to the health.
 *   v1.5.0 — 2026-09-25 — PUT /:id answers `warnings` beside the saved definition when the body set
 *     costCapMorsels, which does nothing; the per-run cap is maxCostUsd.
 *   v1.4.0 — 2026-09-24 — PUT /:id and POST /:id/run answer 403 SCOPE_DENIED, the missing words named,
 *     when a step needs a word its own door asks and the saving or starting principal lacks it
 *     (services/workflow-authority/step-authority.ts). workflow:write alone had published owner records and
 *     spent the owner's AI budget through a step. The owner in person passes.
 *   v1.3.0 — 2026-09-09 — POST /:id/run says when nothing started: `skipped: true` with the id of
 *     the run already in flight, and no "run started" row in the account feed. The engine had
 *     answered with that id bare and this route logged a start that never happened.
 *   v1.2.0 — 2026-08-30 — A signals-only check is not a run: the run list and the health leave it
 *     out unless asked (?include=checks | ?only=checks); GET /:id/preflight answers the confirmation
 *     before a run (agents, steps already satisfied, the longest timeout chain, the last run, vars).
 *   v1.1.0 — 2026-07-16 — Human-in-the-loop: GET /pending-inputs (registered BEFORE /:id — Express
 *     param order) + POST .../steps/:stepId/answer → engine.onHumanAnswer (409 when not parked).
 *   v1.0.1 — 2026-06-28 — Doc: the engine + runs have shipped (POST /:id/run + cancel + health); corrected
 *     the stale "engine = Phase 4 / runs empty until the engine ships" wording + listed the run endpoints.
 *   v1.0.0 — 2026-06-13 — Phase 3: memory-backed CRUD + blueprint; runs read-only (engine = Phase 4).
 */
import { Router } from 'express';
import { pendingHumanInputs } from '../services/workflow/lifecycle.js';
import type { Request, Response } from 'express';
import type { AimeatConfig } from '../config.js';
import type { Storage } from '../storage/interface.js';
import type { Scheduler } from '../services/scheduler.js';
import type { WorkflowEngine } from '../services/workflow/engine.js';
import { success, error } from '../middleware/envelope.js';
import { requireAuth, requireScope, requireOwnerPrincipal, requireLocalSession } from '../auth/middleware.js';
import { denyScope403 } from '../auth/deny.js';
import type { WorkflowCaller } from '../services/workflow-authority/step-authority.js';
import { runRefusedAsOwner } from '../services/workflow-authority/trigger-authority.js';
import { resolveIdentity, isOwnerInPerson } from '../utils/gaii.js';
import { callerOf as callerContextOf } from '../middleware/caller.js';
import { readsAsOwner } from '../services/owner-scope/scope-read.js';
import { noteServiceRead } from '../services/operator-services/read-log.js';
import { runKey } from '../services/workflow-authority/run-store.js';
import { readerFor } from '../services/classification/reader.js';
import { emitChange } from '../services/event-bus.js';
import {
  getWorkflow, listWorkflows, saveWorkflow, deleteWorkflow,
  listRuns, getRun, validateWorkflow,
} from '../services/workflow/store.js';
import { buildBlueprint } from '../services/workflow/blueprint.js';
import { afterWorkflowSave, afterWorkflowDelete, noteRunStarted } from '../services/workflow/after-save.js';
import { foldRuns, readRunSummary, RETENTION } from '../services/workflow/run-retention.js';
import { readWorkflow, listDefVersions, getDefVersion, defInputOf } from '../services/workflow-record/def-versions.js';
import { preflightWorkflow } from '../services/workflow/preflight.js';
import { computeHealth, healthWithMetrics, HEALTH_TREND_RUNS } from '../services/workflow/health.js';
import { checkWorkflow } from '../services/workflow/integrity-check.js';
import { readsWorkspace } from '../services/workflow/team-store.js';
import { HUMAN_TIMEOUT_MIN_DEFAULT } from '../services/workflow/engine.js';
import { WorkflowHumanAnswerSchema, WorkflowStepConsentSchema } from '../models/workflow-schemas.js';
import { validateBody } from '../models/schemas.js';
import { teamWorkflowRoutes, teamTargetOf } from './workflows/team.js';
import { readAboutRecord } from '../services/workflow/about-read.js';
import { usableDefs } from '../services/workflow/team-holder.js';
import { presentMemory } from '../services/classification/present-memory.js';
import { readRunLog } from '../services/workflow/run-log-export.js';
import { compareSubflowStep, forkWorkflow } from '../services/workflow/subflow-ops.js';
import { WorkflowForkSchema } from '../models/workflow-subflow.js';

/** The largest record a waiting question carries with it; a larger one is named and opened where it lives. */
const ABOUT_MAX_CHARS = 8000;

/** What the "Run as me" door says to anything that is not the account holder in person. */
const RUN_AS_OWNER = 'This starts a workflow once on the account holder\'s own authority, so only they can press it. '
  + 'An agent starts a run on its own permissions with POST /v1/workflows/{id}/run.';

export function workflowsRouter(config: AimeatConfig, storage: Storage, scheduler: Scheduler, engine: WorkflowEngine): Router {
  const router = Router();

  // Workflows belong to the owner (GHII), shared across all their agents. Resolve to the owner GHII
  // namespace for storage regardless of whether the caller is the owner or one of their agents.
  // A request that names a workspace (?organism=&ws=) is about that workspace's workflow, which
  // the engine holds under the member who published it (workflows/team.ts sets the target).
  const ownerGhiiOf = (req: Request): string => teamTargetOf(req)?.holderGhii ?? `${req.auth!.owner}@${config.nodeId}`;
  const ownerNameOf = (req: Request): string => teamTargetOf(req)?.holderName ?? req.auth!.owner;
  /** The id the engine knows the workflow by: the request's own, or a workspace workflow's installed id. */
  const idOf = (req: Request): string => teamTargetOf(req)?.installedId ?? (req.params.id as string);
  /** A route of the workflow the request named, for an answer's next steps. */
  const at = (req: Request, path = ''): string => {
    const t = teamTargetOf(req);
    return t ? `/v1/workflows/${t.id}${path}?${team.query(t.where)}` : `/v1/workflows/${req.params.id as string}${path}`;
  };

  /** The principal saving or starting a workflow, which answers for its steps (step-authority.ts), and
   *  whom a save records as its saver for the trigger's check at start (trigger-authority.ts). */
  const callerOf = (req: Request): WorkflowCaller => ({
    roles: req.auth!.roles, scopes: req.auth!.scopes ?? [], federated: req.auth!.federated === true,
    principal: resolveIdentity(req.auth!, config.nodeId),
    ...(req.auth!.app_grant ? { appGrant: req.auth!.app_grant } : {}),
  });
  const team = teamWorkflowRoutes(config, storage, scheduler, callerOf);

  /** True when this caller reads the owner's records as the owner (services/owner-scope/scope-read.ts):
   *  a run's observed values are the owner's record content, so everyone else is served without them.
   *  A workspace workflow's observed values are workspace records, which its readers read anyway. */
  const readsOwnerRecords = (req: Request): boolean => !!teamTargetOf(req) || readsAsOwner(callerContextOf(req, config.nodeId, storage));
  /** The runs of the person's own workflow served with those values, for their feed line on an operator service's reads. */
  const noteRunsRead = (req: Request, id: string, runIds: readonly string[]): void => {
    if (!teamTargetOf(req) && readsOwnerRecords(req)) noteServiceRead(callerContextOf(req, config.nodeId, storage).principal, runIds.map(runId => ({ key: runKey(id, runId) })));
  };

  // GET /v1/workflows — list the owner's workflows. ?include=health attaches each workflow's run-health
  // inline (replaces the list view's per-workflow GET /:id/health fan-out).
  router.get('/v1/workflows', requireAuth(), requireScope('workflow:read'), async (req: Request, res: Response) => {
    const where = team.whereOf(req);
    if (where === 'invalid') { team.invalidWhere(res); return; }
    if (where) { await team.list(req, res, where); return; }
    const owner = ownerGhiiOf(req);
    const include = String(req.query.include ?? '').split(',').map(s => s.trim());
    // The installed copy of a workspace workflow is held in its publisher's keyspace and belongs to
    // its workspace's list, where every member sees it. The person's own list leaves it out unless
    // asked (`include=installed`).
    const defs = await usableDefs({ storage, config }, owner, (await listWorkflows(storage, owner)).filter(d => !d.scope || include.includes('installed')));
    if (include.includes('health')) {
      const workflows = await Promise.all(defs.map(async (def) => {
        const runs = (await listRuns(storage, owner, def.id)).slice(0, 20);
        return { ...def, health: computeHealth(def, runs) };
      }));
      res.json(success(config.nodeId, { workflows, count: workflows.length }));
      return;
    }
    res.json(success(config.nodeId, { workflows: defs, count: defs.length }));
  });

  // GET /v1/workflows/pending-inputs — every waiting-human step across this owner's active runs, so a
  // dashboard can badge "things waiting on you" without walking all runs. Registered BEFORE /:id so
  // Express doesn't swallow it as a workflow id.
  router.get('/v1/workflows/pending-inputs', requireAuth(), requireScope('workflow:read'), async (req: Request, res: Response) => {
    const owner = ownerGhiiOf(req);
    // services/workflow/lifecycle.ts — aimeat_workflow_pending_inputs walks the same runs.
    const inputs = await pendingHumanInputs(storage, config.nodeId, owner, HUMAN_TIMEOUT_MIN_DEFAULT, config);
    // The record a question is about goes with the question, so the person decides on what they
    // see and not on a key: shown as this caller is shown any record, and left out when it is large.
    // A caller that may not read the record gets the key alone (about-read.ts), as on MCP.
    const reader = readerFor({ storage, config }, req.auth);
    const who = callerContextOf(req, config.nodeId, storage);
    const withAbout = await Promise.all(inputs.map(async (input) => {
      if (!input.aboutKey) return input;
      const stored = await readAboutRecord({ storage, config }, who, input);
      const shown = stored ? await presentMemory(reader, stored) : null;
      if (!shown) return input;
      const small = JSON.stringify(shown.value ?? null).length <= ABOUT_MAX_CHARS;
      return { ...input, about: small ? { key: input.aboutKey, value: shown.value } : { key: input.aboutKey, too_large: true } };
    }));
    res.json(success(config.nodeId, { inputs: withAbout, count: withAbout.length }));
  });

  // GET /v1/workflows/:id — one def.
  // GET /v1/workflows/workspaces : the caller's workspaces that hold a workflow or a draft of one,
  // which is how the Workflows page offers each of them beside the caller's own workflows.
  router.get('/v1/workflows/workspaces', requireAuth(), requireScope('workflow:read'), async (req: Request, res: Response) => {
    await team.workspaces(req, res);
  });

  // GET /v1/workflows/consents : the steps of workspace workflows this account allowed, was asked to
  // allow, declined or took back. Before /:id, like pending-inputs.
  router.get('/v1/workflows/consents', requireAuth(), requireScope('workflow:read'), async (req: Request, res: Response) => {
    await team.consents(req, res);
  });

  // POST /v1/workflows/:id/steps/:stepId/consent?organism=&ws= : the member a step of a workspace
  // workflow names allows it, declines it or takes the consent back.
  router.post('/v1/workflows/:id/steps/:stepId/consent', requireAuth(), requireLocalSession(), requireScope('workflow:write'), validateBody(WorkflowStepConsentSchema, config.nodeId), async (req: Request, res: Response) => {
    const where = team.whereOf(req);
    if (!where || where === 'invalid') { team.invalidWhere(res); return; }
    await team.consent(req, res, where);
  });

  router.get('/v1/workflows/:id', requireAuth(), requireScope('workflow:read'), async (req: Request, res: Response) => {
    const where = team.whereOf(req);
    if (where === 'invalid') { team.invalidWhere(res); return; }
    if (where) { await team.get(req, res, where); return; }
    if (!(await team.personal(req, res))) return;
    const id = idOf(req);
    const stored = await readWorkflow(storage, ownerGhiiOf(req), id);
    if (!stored) { res.status(404).json(error(config.nodeId, 'NOT_FOUND', `Workflow "${id}" not found`)); return; }
    // `version` rides beside the definition: the version a save names in `expected_version`.
    res.json(success(config.nodeId, { ...stored.def, version: stored.version }, [
      { description: 'The earlier versions', method: 'GET', url: `/v1/workflows/${id}/versions` },
    ]));
  });

  // Save a definition and do what follows a save: the trigger's schedule or index, the open
  // refusal, the live event and the account feed. PUT and the restore of an earlier version share it,
  // so a restored version is held to every check a save is and takes effect the same way.
  const saveAndAnswer = async (req: Request, res: Response, id: string, body: unknown, expectedVersion: number | undefined, restoredFrom?: number): Promise<void> => {
    const createdBy = resolveIdentity(req.auth!, config.nodeId);
    const result = await saveWorkflow(storage, config, ownerGhiiOf(req), req.auth!.owner, id, body, createdBy, callerOf(req), { expectedVersion, storedDefinition: restoredFrom !== undefined });
    if (result.denied) {
      denyScope403(req, res, result.denied.needed, result.denied.message);
      return;
    }
    if (result.conflict) {
      res.status(409).json(error(config.nodeId, 'VERSION_CONFLICT', result.errors?.[0] ?? 'The workflow changed since it was read.', undefined, { current_version: result.conflict.currentVersion }));
      return;
    }
    // A paid loop or fan-out without maxCostUsd, or past 20 paid runs without the confirmed price (cost-save.ts).
    if (result.costRefusal) {
      res.status(400).json(error(config.nodeId, result.costRefusal.code, result.errors?.[0] ?? 'The workflow\'s cost guard refused the save.', undefined, { errors: result.errors, cost: result.costRefusal.cost }));
      return;
    }
    // A sub-workflow step refused (subflow-validation.ts): its own status and code, CONTRACT_BROKEN with the diff.
    if (result.refusal) {
      res.status(result.refusal.status).json(error(config.nodeId, result.refusal.code, result.refusal.message, undefined, { errors: result.errors, ...(result.refusal.details ?? {}) }));
      return;
    }
    if (!result.ok) {
      res.status(400).json(error(config.nodeId, 'WORKFLOW_INVALID', 'This workflow has something wrong in it and was not saved. The details below say which step.', undefined, { errors: result.errors }));
      return;
    }
    // The timer or the trigger index, the open refusal, the live event and the activity row, as on every other save.
    // `warnings`: saved, and the timer stays paused. Beside the definition rather than instead of it, so a caller
    // reading the saved workflow reads the same shape as before.
    const warnings = await afterWorkflowSave({ storage, config }, { def: result.def!, version: result.version, holderGhii: ownerGhiiOf(req), by: createdBy }, scheduler);
    res.json(success(config.nodeId, {
      ...result.def!, version: result.version,
      ...(restoredFrom !== undefined ? { restored_from: restoredFrom } : {}),
      ...(warnings.length ? { warnings } : {}),
      // A paid loop or fan-out: its price; repeated agent steps: the most tasks a run gives (cost-estimate.ts).
      ...(result.cost ? { cost: result.cost } : {}), ...(result.tasks ? { tasks: result.tasks } : {}),
      // Sub-workflow steps: each one's bound version, contract and price, and the whole tree's (subflow-validation.ts).
      ...(result.subflows ? { subflows: result.subflows, tree: result.tree } : {}),
      // The integrity findings that did not refuse the save: loose ends, steps that never run, missing timeouts (integrity.ts).
      ...(result.integrity ? { integrity: result.integrity } : {}),
    }, [
      { description: 'View the blueprint', method: 'GET', url: `/v1/workflows/${id}/blueprint` },
    ]));
  };

  /** `?expected_version=N` on a save: a whole number, or absent. Anything else is the caller's mistake. */
  const expectedVersionOf = (req: Request): number | undefined | 'invalid' => {
    const raw = req.query.expected_version;
    if (raw === undefined) return undefined;
    const n = Number(raw);
    return typeof raw === 'string' && /^\d+$/.test(raw) && Number.isSafeInteger(n) ? n : 'invalid';
  };

  // GET /v1/workflows/:id/versions — the current version and the kept earlier ones, newest first,
  // each with what it changed (services/workflow-record/def-versions.ts). `?version=N` adds that kept
  // version's whole definition to the answer, as `definition`.
  router.get('/v1/workflows/:id/versions', requireAuth(), requireScope('workflow:read'), async (req: Request, res: Response) => {
    if (!(await team.enter(req, res, team.whereOf(req), 'read'))) return;
    const id = idOf(req);
    const listed = await listDefVersions(storage, ownerGhiiOf(req), id);
    if (!listed) { res.status(404).json(error(config.nodeId, 'NOT_FOUND', `Workflow "${id}" not found`)); return; }
    const raw = req.query.version;
    if (raw === undefined) { res.json(success(config.nodeId, listed)); return; }
    const version = typeof raw === 'string' && /^\d+$/.test(raw) ? Number(raw) : NaN;
    const def = Number.isSafeInteger(version) && version > 0 ? await getDefVersion(storage, ownerGhiiOf(req), id, version) : null;
    if (!def) { res.status(404).json(error(config.nodeId, 'NOT_FOUND', `Version ${String(raw)} of workflow "${id}" is not kept`, undefined, { kept: listed.versions.map(v => v.version) })); return; }
    res.json(success(config.nodeId, { ...listed, version, definition: def }));
  });

  // POST /v1/workflows/:id/versions/:version/restore — save an earlier version again as the newest
  // one. A save like any other: the caller needs what the steps need, the trigger is synced, and the
  // version that was current stays in the history.
  router.post('/v1/workflows/:id/versions/:version/restore', requireAuth(), requireLocalSession(), requireScope('workflow:write'), async (req: Request, res: Response) => {
    if (!(await team.enter(req, res, team.whereOf(req), 'manage'))) return;
    const id = idOf(req);
    const version = Number(req.params.version);
    const stored = await readWorkflow(storage, ownerGhiiOf(req), id);
    if (!stored) { res.status(404).json(error(config.nodeId, 'NOT_FOUND', `Workflow "${id}" not found`)); return; }
    if (stored.version === version) { res.status(409).json(error(config.nodeId, 'ALREADY_CURRENT', `Version ${version} is the current version of workflow "${id}".`)); return; }
    const def = Number.isSafeInteger(version) && version > 0 ? await getDefVersion(storage, ownerGhiiOf(req), id, version) : null;
    if (!def) { res.status(404).json(error(config.nodeId, 'NOT_FOUND', `Version ${String(req.params.version)} of workflow "${id}" is not kept`)); return; }
    // Written on the version just read, so a save that lands between the read and this one is not lost.
    // A workspace workflow's earlier version goes back through its workspace: a draft, then a publish.
    const t = teamTargetOf(req);
    if (t) { await team.restore(req, res, t, defInputOf(def), version); return; }
    await saveAndAnswer(req, res, id, defInputOf(def), stored.version, version);
  });

  // PUT /v1/workflows/:id — create or update (validated against the offer contract + DAG).
  // A visitor signed in from another node saves and starts nothing here: a workflow is this node's
  // own automation, stored and run under an account of this node, and a visitor has none.
  router.put('/v1/workflows/:id', requireAuth(), requireLocalSession(), requireScope('workflow:write'), async (req: Request, res: Response) => {
    const where = team.whereOf(req);
    if (where === 'invalid') { team.invalidWhere(res); return; }
    if (where) { await team.save(req, res, where); return; }
    const expected = expectedVersionOf(req);
    if (expected === 'invalid') { res.status(400).json(error(config.nodeId, 'INVALID_INPUT', 'expected_version is the whole number GET /v1/workflows/:id answered as version (0 for a workflow that must not exist yet).')); return; }
    await saveAndAnswer(req, res, req.params.id as string, req.body, expected);
  });

  // DELETE /v1/workflows/:id — remove the def (and optionally its runs).
  // requireLocalSession as on PUT: a visitor has no account here, and its owner named `<visitor>@<this node>`.
  router.delete('/v1/workflows/:id', requireAuth(), requireLocalSession(), requireScope('workflow:write'), async (req: Request, res: Response) => {
    const id = idOf(req);
    // `with_runs` is the spelling the tools use; `withRuns` is the older one and still read.
    const where = team.whereOf(req);
    if (where === 'invalid') { team.invalidWhere(res); return; }
    if (where) { await team.remove(req, res, where); return; }
    const withRuns = req.query.withRuns === 'true' || req.query.with_runs === 'true';
    // The installed copy of a workspace workflow goes with its workspace record, never alone: a
    // personal delete would leave the workspace's workflow published and running nothing.
    const scoped = (await getWorkflow(storage, ownerGhiiOf(req), id))?.scope;
    if (scoped) {
      res.status(409).json(error(config.nodeId, 'WORKSPACE_WORKFLOW', `"${id}" is the installed copy of the workspace workflow "${scoped.id}". Delete it in its workspace.`, undefined, undefined, [
        { description: 'Delete the workspace workflow', method: 'DELETE', url: `/v1/workflows/${scoped.id}?${team.query(scoped)}` },
      ]));
      return;
    }
    const ok = await deleteWorkflow(storage, ownerGhiiOf(req), id, { withRuns });
    if (!ok) { res.status(404).json(error(config.nodeId, 'NOT_FOUND', `Workflow "${id}" not found`)); return; }
    const holderGhii = ownerGhiiOf(req);
    await afterWorkflowDelete({ storage, config }, { id, holderGhii, deleted: { accountGhii: holderGhii, by: resolveIdentity(req.auth!, config.nodeId), name: id } }, scheduler);
    res.json(success(config.nodeId, { deleted: id, runsDropped: withRuns }));
  });

  // POST /v1/workflows/:id/run — manual / test run.
  // body: { mode: 'signals-only'|'full', target?: 'sandbox'|'live' (full only), vars?: {} }.
  // full + target='sandbox' namespaces all keys under wf-test.<runId>. so it never clobbers prod.
  // POST /v1/workflows/:id/publish?organism=&ws= : publish a workspace workflow's draft and install
  // the published version. A personal workflow has no draft: its save is what runs.
  router.post('/v1/workflows/:id/publish', requireAuth(), requireLocalSession(), requireScope('workflow:write'), async (req: Request, res: Response) => {
    const where = team.whereOf(req);
    if (where === 'invalid') { team.invalidWhere(res); return; }
    if (!where) {
      res.status(400).json(error(config.nodeId, 'INVALID_INPUT', 'Publishing is for a workspace workflow: name its workspace with organism and ws. A personal workflow runs as it was saved.'));
      return;
    }
    await team.publish(req, res, where);
  });

  router.post('/v1/workflows/:id/run', requireAuth(), requireLocalSession(), requireScope('workflow:write'), async (req: Request, res: Response) => {
    if (!(await team.enter(req, res, team.whereOf(req), 'write'))) return;
    const id = idOf(req);
    const mode = req.body?.mode === 'full'
      ? (req.body?.target === 'sandbox' ? 'full-sandbox' : 'full-live')
      : 'signals-only';
    const vars = (req.body?.vars && typeof req.body.vars === 'object') ? req.body.vars as Record<string, string> : undefined;
    const result = await engine.startRun(ownerGhiiOf(req), ownerNameOf(req), id, {
      mode, vars, caller: callerOf(req),
      ...(teamTargetOf(req) ? { startedBy: req.auth!.owner } : {}),
    });
    if ('error' in result) {
      if (result.denied) {
        denyScope403(req, res, result.denied.needed, result.denied.message);
        return;
      }
      // A paid loop or fan-out with no spending limit does not start (cost-guards.ts refuseUncappedStart).
      // HOLDER_LEFT: the member who published a workspace workflow no longer reads its workspace (team-holder.ts).
      if (result.code) { res.status(result.code === 'HOLDER_LEFT' ? 409 : 400).json(error(config.nodeId, result.code, result.error[0] ?? 'Could not start the run', undefined, { errors: result.error })); return; }
      res.status(400).json(error(config.nodeId, 'WORKFLOW_RUN_FAILED', 'Could not start the run', undefined, { errors: result.error }));
      return;
    }
    // NOTHING STARTED. A run of this workflow is already in flight and the definition does not allow
    // overlap. Said in the payload, with the id of the run that IS running, and with no "run
    // started" row in the account feed: that row was written for every skipped start until
    // 2026-09-09, and a partner's intake read the familiar-looking id as its own new run. Still 200,
    // because the scheduler and every caller written so far treat a non-2xx here as a failure to
    // retry, and a skip is not that.
    if (result.skipped) {
      res.json(success(config.nodeId, {
        runId: result.runId, mode, skipped: true,
        reason: 'a run of this workflow is already in flight; nothing was started. Wait for it, or set parallel: true on the workflow to let runs overlap.',
      }, [
        { description: 'View the run that is in flight', method: 'GET', url: at(req, `/runs/${result.runId}`) },
      ]));
      return;
    }
    noteRunStarted({ storage, config }, { holderGhii: ownerGhiiOf(req), workflowId: id, runId: result.runId, mode, by: resolveIdentity(req.auth!, config.nodeId) });

    // SIGNALS-ONLY ANSWERS THE QUESTION IT WAS ASKED. The run completes synchronously, so the
    // verdicts exist by the time we reply — and the tool catalog has always described this mode as
    // "an instant health check — returns each step's verdict inline". This route returned
    // `{ runId, mode }`, so the caller got a receipt and had to go read the run to learn anything.
    // The node's own MCP surface did return them, which is what made it invisible: only callers on
    // the REST route (and therefore the CONNECTOR, a thin proxy over it) saw the empty version, and
    // a crew checking a pipeline before a scheduled edition is exactly such a caller (2026-08-01).
    //
    // `vars` rides along because it is the other thing a pre-flight check needs and cannot otherwise
    // see: it is where `<run-date>` became a concrete date, and a wrong date there is the difference
    // between a run that publishes and one that greens every step against yesterday's output.
    if (mode === 'signals-only') {
      // By id: the run list leaves checks out, and this is a check.
      const run = await getRun(storage, ownerGhiiOf(req), id, result.runId);
      if (run) {
        res.json(success(config.nodeId, {
          runId: result.runId, mode, status: run.status, vars: run.vars,
          steps: Object.fromEntries(Object.entries(run.steps).map(([k, s]) => [k, {
            state: s.state, reads: s.reads, writes: s.writes,
          }])),
        }, [
          { description: 'View the run', method: 'GET', url: at(req, `/runs/${result.runId}`) },
        ]));
        return;
      }
    }
    res.json(success(config.nodeId, { runId: result.runId, mode }, [
      { description: 'View the run', method: 'GET', url: at(req, `/runs/${result.runId}`) },
    ]));
  });

  // POST /v1/workflows/:id/runs/:runId/run-as-owner — "Run as me", on a run the trigger could not
  // start because its saver no longer holds what the steps need: start it once on the owner's own
  // authority. The owner's door, so an agent cannot use it to step past its own permissions; the
  // refusal keeps the run it led to, so a second press starts nothing (trigger-authority.ts).
  router.post('/v1/workflows/:id/runs/:runId/run-as-owner', requireAuth(), requireOwnerPrincipal(RUN_AS_OWNER), async (req: Request, res: Response) => {
    if (!(await team.personal(req, res))) return;
    const id = idOf(req);
    const refusedRunId = req.params.runId as string;
    const ownerGhii = ownerGhiiOf(req);
    const result = await runRefusedAsOwner(
      { storage, config },
      (o, n, w, pinned) => engine.startRun(o, n, w, { mode: 'full-live', caller: { roles: ['owner'], scopes: [] }, pinned }),
      ownerGhii, req.auth!.owner, id, refusedRunId,
    );
    if (!result.ok) {
      const status = result.code === 'NOT_FOUND' ? 404 : result.code === 'START_FAILED' ? 400 : 409;
      const details = { ...(result.errors ? { errors: result.errors } : {}), ...(result.runId ? { runId: result.runId } : {}) };
      res.status(status).json(error(config.nodeId, result.code === 'START_FAILED' ? 'WORKFLOW_RUN_FAILED' : result.code, result.message, undefined,
        Object.keys(details).length ? details : undefined));
      return;
    }
    noteRunStarted({ storage, config }, { holderGhii: ownerGhii, workflowId: id, runId: result.runId!, mode: 'full-live', by: resolveIdentity(req.auth!, config.nodeId) });
    res.json(success(config.nodeId, { runId: result.runId, refusedRunId, mode: 'full-live' }, [
      { description: 'View the run', method: 'GET', url: at(req, `/runs/${result.runId}`) },
    ]));
  });

  // POST /v1/workflows/:id/runs/:runId/cancel — abort an in-flight run (stuck/gone-wrong).
  router.post('/v1/workflows/:id/runs/:runId/cancel', requireAuth(), requireScope('workflow:write'), async (req: Request, res: Response) => {
    if (!(await team.enter(req, res, team.whereOf(req), 'write'))) return;
    const id = idOf(req);
    const runId = req.params.runId as string;
    const ok = await engine.cancelRun(ownerGhiiOf(req), id, runId);
    if (!ok) { res.status(409).json(error(config.nodeId, 'RUN_NOT_CANCELLABLE', 'Run not found or already finished')); return; }
    emitChange('workflows');
    res.json(success(config.nodeId, { cancelled: runId }));
  });

  // POST /v1/workflows/:id/runs/:runId/steps/:stepId/rerun — continue a run that ended `partial`
  // from the step that failed. The step and the steps that waited for it run again in the SAME run,
  // under the same cost cap; steps that produced are left as they are. The caller answers for the
  // steps from here on, so it needs what starting the run needs (services/workflow/internal/engine-rerun.ts).
  router.post('/v1/workflows/:id/runs/:runId/steps/:stepId/rerun', requireAuth(), requireLocalSession(), requireScope('workflow:write'), async (req: Request, res: Response) => {
    if (!(await team.enter(req, res, team.whereOf(req), 'write'))) return;
    const id = idOf(req);
    const runId = req.params.runId as string;
    const stepId = req.params.stepId as string;
    const result = await engine.rerunStep(ownerGhiiOf(req), id, runId, stepId, callerOf(req), resolveIdentity(req.auth!, config.nodeId));
    if (!result.ok) {
      if (result.code === 'SCOPE_DENIED') { denyScope403(req, res, result.needed, result.message); return; }
      const status = result.code === 'NOT_FOUND' || result.code === 'STEP_NOT_FOUND' ? 404 : 409;
      res.status(status).json(error(config.nodeId, result.code, result.message, undefined, result.code === 'RUN_IN_FLIGHT' ? { runId: result.runId } : undefined));
      return;
    }
    emitChange('workflows');
    res.json(success(config.nodeId, { runId, stepId, reset: result.reset }, [
      { description: 'View the run', method: 'GET', url: at(req, `/runs/${runId}`) },
    ]));
  });

  // POST /v1/workflows/:id/runs/:runId/steps/:stepId/answer — answer a waiting-human step.
  // body: { picks: string[], other?: string }. Validated against the question PINNED at ask time;
  // 409 when the step isn't parked (unknown / already answered / timed out).
  router.post('/v1/workflows/:id/runs/:runId/steps/:stepId/answer', requireAuth(), requireScope('workflow:write'), async (req: Request, res: Response) => {
    if (!(await team.enter(req, res, team.whereOf(req), 'read'))) return;
    const id = idOf(req);
    const runId = req.params.runId as string;
    const stepId = req.params.stepId as string;
    const parsed = WorkflowHumanAnswerSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json(error(config.nodeId, 'INVALID_ANSWER', 'Invalid answer body', undefined,
        { errors: parsed.error.issues.map(i => `${i.path.join('.')}: ${i.message}`) }));
      return;
    }
    const by = resolveIdentity(req.auth!, config.nodeId);
    // Only a signed-in PERSON may upgrade the reviewed content's provenance to "a human read this".
    // An agent, an ecosystem app or a hosted app answering through this same door still answers —
    // the step goes green and the run advances — it just does not become editorial control. Every
    // other principal class arrives here with roles that say what it is, so this is read rather
    // than inferred from the identity string. See engine-human.ts for what it gates.
    const byIsHuman = isOwnerInPerson(req.auth);
    // A workspace workflow's question is answered by a member it was put to: the engine judges the
    // answerer's account against the names fixed when it was asked.
    const result = await engine.onHumanAnswer(ownerGhiiOf(req), id, runId, stepId, {
      ...parsed.data, by, byIsHuman,
      ...(teamTargetOf(req) ? { owner: req.auth!.owner, scopes: req.auth!.scopes ?? [] } : {}),
    });
    if (!result.ok) {
      const status = result.code === 'NOT_FOUND' ? 404 : result.code === 'BAD_ANSWER' ? 400 : result.code === 'NOT_ASKED' ? 403 : 409;
      const code = result.code === 'NOT_WAITING' ? 'WORKFLOW_STEP_NOT_WAITING' : result.code;
      res.status(status).json(error(config.nodeId, code, result.error));
      return;
    }
    emitChange('workflows');
    res.json(success(config.nodeId, { answered: stepId, runId }, [
      { description: 'View the run', method: 'GET', url: at(req, `/runs/${runId}`) },
    ]));
  });

  // GET /v1/workflows/:id/health — run-health trend derived from the last N runs, and `metrics` from their logs
  // (per step and per doer: durations, rounds, first-pass rate, failures, cost; services/workflow/internal/health-metrics.ts).
  router.get('/v1/workflows/:id/health', requireAuth(), requireScope('workflow:read'), async (req: Request, res: Response) => {
    if (!(await team.enter(req, res, team.whereOf(req), 'read'))) return;
    const id = idOf(req);
    const def = await getWorkflow(storage, ownerGhiiOf(req), id);
    if (!def) { res.status(404).json(error(config.nodeId, 'NOT_FOUND', `Workflow "${id}" not found`)); return; }
    const runs = await listRuns(storage, ownerGhiiOf(req), id);
    // ?metrics=false: the trend alone, which reads no run log (a read of the workflow composed from this route asks it).
    if (req.query.metrics === 'false') { res.json(success(config.nodeId, computeHealth(def, runs.slice(0, HEALTH_TREND_RUNS)))); return; }
    res.json(success(config.nodeId, await healthWithMetrics(storage, ownerGhiiOf(req), def, runs)));
  });

  /** Whether this caller reads a workspace: a sub-workflow in another workspace is shown in a graph only then. */
  const mayReadOf = (req: Request) => readsWorkspace({ storage, config }, callerContextOf(req, config.nodeId, storage));

  // GET /v1/workflows/:id/blueprint — the derived "whole workflow" graph: steps, edges, loops, joins, fan-outs,
  // the sub-workflows' own graphs at their bound versions, and each node's integrity findings (integrity-graph.ts).
  router.get('/v1/workflows/:id/blueprint', requireAuth(), requireScope('workflow:read'), async (req: Request, res: Response) => {
    if (!(await team.enter(req, res, team.whereOf(req), 'read'))) return;
    const id = idOf(req);
    const def = await getWorkflow(storage, ownerGhiiOf(req), id);
    if (!def) { res.status(404).json(error(config.nodeId, 'NOT_FOUND', `Workflow "${id}" not found`)); return; }
    // Re-resolve against the agents' CURRENT offers (they may have changed since save).
    const v = await validateWorkflow(storage, config, ownerNameOf(req), def, def.scope);
    if (!v.ok || !v.resolved) {
      res.status(409).json(error(config.nodeId, 'WORKFLOW_STALE', 'One of the offers this workflow uses has changed or gone. Open it and pick a replacement.', undefined, { errors: v.errors }));
      return;
    }
    const report = await checkWorkflow({ storage, config }, ownerGhiiOf(req), ownerNameOf(req), id, { def, validated: v, mayRead: mayReadOf(req) });
    res.json(success(config.nodeId, report?.graph ?? buildBlueprint(def, v.resolved)));
  });

  // GET /v1/workflows/:id/check — the integrity check of the saved workflow and its sub-workflows: { ok, findings,
  // graph } with graph.mermaid. Read-only; a definition that no longer saves is reported, not refused (integrity-check.ts).
  router.get('/v1/workflows/:id/check', requireAuth(), requireScope('workflow:read'), async (req: Request, res: Response) => {
    if (!(await team.enter(req, res, team.whereOf(req), 'read'))) return;
    const id = idOf(req);
    const report = await checkWorkflow({ storage, config }, ownerGhiiOf(req), ownerNameOf(req), id, { mayRead: mayReadOf(req) });
    if (!report) { res.status(404).json(error(config.nodeId, 'NOT_FOUND', `Workflow "${id}" not found`)); return; }
    res.json(success(config.nodeId, report, [
      { description: 'Fix it: save the workflow', method: 'PUT', url: at(req) },
      { description: 'Where its runs are slow or come back', method: 'GET', url: at(req, '/health') },
    ]));
  });

  // GET /v1/workflows/:id/steps/:stepId/compare?version=N — a sub-workflow step's bound version against another version
  // of its child (the version published now by default): the contract diff and what in this workflow would break.
  // Read-only; moving the step is a save that names the version (services/workflow/subflow-ops.ts).
  router.get('/v1/workflows/:id/steps/:stepId/compare', requireAuth(), requireScope('workflow:read'), async (req: Request, res: Response) => {
    if (!(await team.enter(req, res, team.whereOf(req), 'read'))) return;
    const raw = req.query.version;
    const version = raw === undefined ? undefined : typeof raw === 'string' && /^\d+$/.test(raw) && Number(raw) > 0 ? Number(raw) : NaN;
    if (Number.isNaN(version)) { res.status(400).json(error(config.nodeId, 'INVALID_INPUT', 'version is a whole number from 1.')); return; }
    const out = await compareSubflowStep({ storage, config }, callerContextOf(req, config.nodeId, storage), { holderGhii: ownerGhiiOf(req), id: idOf(req) }, req.params.stepId as string, version);
    if (!out.ok) { res.status(out.status).json(error(config.nodeId, out.code, out.message, undefined, out.details)); return; }
    res.json(success(config.nodeId, out.data, [
      { description: 'Move the step to this version: save the workflow with it in the step\'s action', method: 'PUT', url: at(req) },
    ]));
  });

  // POST /v1/workflows/:id/fork { new_id, version? } — copy a version of a workflow into a new workflow of the caller:
  // a personal one into the caller's own workflows, a workspace one into a draft of the same workspace (subflow-ops.ts).
  router.post('/v1/workflows/:id/fork', requireAuth(), requireLocalSession(), requireScope('workflow:write'), validateBody(WorkflowForkSchema, config.nodeId), async (req: Request, res: Response) => {
    if (!(await team.enter(req, res, team.whereOf(req), 'read'))) return;
    const newId = req.body.new_id as string;
    const version = req.body.version as number | undefined;
    const t = teamTargetOf(req);
    const out = await forkWorkflow({ storage, config }, callerContextOf(req, config.nodeId, storage), callerOf(req),
      { holderGhii: ownerGhiiOf(req), id: idOf(req), name: req.params.id as string, ...(t ? { where: t.where } : {}) }, newId, version);
    if (!out.ok) { res.status(out.status).json(error(config.nodeId, out.code, out.message, undefined, out.details)); return; }
    const { save, ...data } = out.data;
    // A personal copy is a save like any other: its trigger is synced (a workspace draft runs nothing until it is published).
    const warnings = save?.def ? await afterWorkflowSave({ storage, config }, { def: save.def, version: save.version, holderGhii: `${req.auth!.owner}@${config.nodeId}`, by: resolveIdentity(req.auth!, config.nodeId) }, scheduler) : [];
    emitChange('workflows');
    res.json(success(config.nodeId, { ...data, ...(warnings.length ? { warnings } : {}) }, [
      { description: 'Read the copy', method: 'GET', url: t ? `/v1/workflows/${newId}?${team.query(t.where)}` : `/v1/workflows/${newId}` },
    ]));
  });

  // GET /v1/workflows/:id/runs — the runs, newest first. A signals-only check is not a run and is
  // left out; ?include=checks lists both (each record says its mode), ?only=checks the checks alone.
  router.get('/v1/workflows/:id/runs', requireAuth(), requireScope('workflow:read'), async (req: Request, res: Response) => {
    if (!(await team.enter(req, res, team.whereOf(req), 'read'))) return;
    const id = idOf(req);
    const checks = req.query.only === 'checks' ? 'only' : String(req.query.include ?? '').split(',').includes('checks') ? 'include' : 'exclude';
    const all = await listRuns(storage, ownerGhiiOf(req), id, {
      checks, reader: readerFor({ storage, config }, req.auth), asOwner: readsOwnerRecords(req),
    });
    // ?limit=N: a run record carries the pinned definition and every step's observations, so a
    // cover that wants each workflow's LAST run should not be handed a hundred of them.
    const limit = Math.min(Math.max(0, parseInt(String(req.query.limit ?? '0'), 10) || 0), 200);
    const runs = limit ? all.slice(0, limit) : all;
    noteRunsRead(req, id, runs.map(r => r.runId));
    res.json(success(config.nodeId, { runs, count: all.length, checks }));
  });

  // GET /v1/workflows/:id/history — the summary lines of the runs that were folded, what the
  // workflow keeps, and how many stored runs could be folded now (services/workflow/run-retention.ts).
  router.get('/v1/workflows/:id/history', requireAuth(), requireScope('workflow:read'), async (req: Request, res: Response) => {
    if (!(await team.enter(req, res, team.whereOf(req), 'read'))) return;
    const id = idOf(req);
    const ownerGhii = ownerGhiiOf(req);
    if (!(await getWorkflow(storage, ownerGhii, id))) { res.status(404).json(error(config.nodeId, 'NOT_FOUND', `Workflow "${id}" not found`)); return; }
    const [summary, pending] = await Promise.all([
      readRunSummary(storage, ownerGhii, id),
      foldRuns(storage, ownerGhii, id, { auto: false, dryRun: true }),
    ]);
    res.json(success(config.nodeId, {
      runs: summary.runs, count: summary.runs.length, folded: summary.folded, foldable: pending.waiting,
      keeps: { runs: RETENTION.keepRuns, failed_days: RETENTION.keepFailedDays, checks: RETENTION.keepChecks, summary_lines: RETENTION.summaryMax },
    }));
  });

  // POST /v1/workflows/:id/history/fold — fold every stored run the workflow no longer keeps whole
  // into a summary line and delete it. The owner's (or their agent's) own request: the automatic
  // fold takes only a few runs at a time, so a workflow with a backlog waits for this.
  router.post('/v1/workflows/:id/history/fold', requireAuth(), requireLocalSession(), requireScope('workflow:write'), async (req: Request, res: Response) => {
    if (!(await team.enter(req, res, team.whereOf(req), 'manage'))) return;
    const id = idOf(req);
    const ownerGhii = ownerGhiiOf(req);
    if (!(await getWorkflow(storage, ownerGhii, id))) { res.status(404).json(error(config.nodeId, 'NOT_FOUND', `Workflow "${id}" not found`)); return; }
    const result = await foldRuns(storage, ownerGhii, id, { auto: false });
    emitChange('workflows');
    res.json(success(config.nodeId, { folded: result.folded, dropped: result.dropped }, [
      { description: 'The summary lines', method: 'GET', url: at(req, '/history') },
    ]));
  });

  // GET /v1/workflows/:id/preflight — what a run would do now: the agents it dispatches, the steps
  // already satisfied in memory (skipped when skip_done is on), the longest timeout chain, the last
  // run and the resolved variables. Reads memory the way a check does; persists nothing.
  router.get('/v1/workflows/:id/preflight', requireAuth(), requireScope('workflow:read'), async (req: Request, res: Response) => {
    if (!(await team.enter(req, res, team.whereOf(req), 'read'))) return;
    const id = idOf(req);
    const result = await preflightWorkflow({ storage, config, engine }, ownerGhiiOf(req), ownerNameOf(req), id, undefined, callerOf(req), { mayRead: mayReadOf(req) });
    // A missing workflow is NOT_FOUND, as on every other workflow route; WORKFLOW_STALE is for one
    // that exists and whose offers changed (feature-list audit #87).
    if (!result.ok && result.notFound) {
      res.status(404).json(error(config.nodeId, 'NOT_FOUND', `Workflow "${id}" not found`));
      return;
    }
    // A preflight reads the owner's records and can spend the owner's AI, so it costs what the run
    // door charges for the same work (step-authority.ts, signals-only).
    if (!result.ok && result.denied) {
      denyScope403(req, res, result.denied.needed, result.denied.message);
      return;
    }
    if (!result.ok) {
      res.status(409).json(error(config.nodeId, 'WORKFLOW_STALE', 'This workflow cannot run as it is: one of its offers has changed or gone. Open it and pick a replacement.', undefined, { errors: result.errors }));
      return;
    }
    res.json(success(config.nodeId, result.preflight, [
      { description: 'Run it', method: 'POST', url: at(req, '/run') },
    ]));
  });

  // GET /v1/workflows/:id/runs/:runId — one run.
  router.get('/v1/workflows/:id/runs/:runId', requireAuth(), requireScope('workflow:read'), async (req: Request, res: Response) => {
    if (!(await team.enter(req, res, team.whereOf(req), 'read'))) return;
    const id = idOf(req);
    const runId = req.params.runId as string;
    // A run holds what its signals read out of the owner's records, so a caller that does not read
    // those records as the owner is served the states without the values (run-redaction.ts).
    const run = await getRun(storage, ownerGhiiOf(req), id, runId,
      readerFor({ storage, config }, req.auth), { asOwner: readsOwnerRecords(req) });
    if (!run) { res.status(404).json(error(config.nodeId, 'NOT_FOUND', `Run "${runId}" not found`)); return; }
    noteRunsRead(req, id, [runId]);
    res.json(success(config.nodeId, run));
  });

  // GET /v1/workflows/:id/runs/:runId/log — the run's log (ajokirja) with its hash chain checked, a page of
  // events at a time (?limit=&offset=). Who may read it is who may read the run, by the same rules; a
  // caller that does not read the owner's records as the owner gets the events without the text they
  // copied out of the work (services/workflow/run-log-export.ts).
  router.get('/v1/workflows/:id/runs/:runId/log', requireAuth(), requireScope('workflow:read'), async (req: Request, res: Response) => {
    if (!(await team.enter(req, res, team.whereOf(req), 'read'))) return;
    const id = idOf(req);
    const runId = req.params.runId as string;
    const num = (v: unknown): number | undefined => (typeof v === 'string' && /^\d+$/.test(v) ? Number(v) : undefined);
    const log = await readRunLog(storage, ownerGhiiOf(req), id, runId, { limit: num(req.query.limit), offset: num(req.query.offset), asOwner: readsOwnerRecords(req), reader: readerFor({ storage, config }, req.auth) });
    if (!log) { res.status(404).json(error(config.nodeId, 'NOT_FOUND', `Run "${runId}" not found`)); return; }
    noteRunsRead(req, id, [runId]);
    res.json(success(config.nodeId, log, [
      { description: 'The run', method: 'GET', url: at(req, `/runs/${runId}`) },
      ...(log.page.next_offset !== null ? [{ description: 'The next page of events', method: 'GET', url: `${at(req, `/runs/${runId}/log`)}${teamTargetOf(req) ? '&' : '?'}offset=${log.page.next_offset}&limit=${log.page.limit}` }] : []),
    ]));
  });

  return router;
}
