/**
 * @file src/routes/workflows/team.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The workspace half of the workflow routes. A request on /v1/workflows that names a
 *   workspace (`?organism=<id>&ws=<id>`) is about that workspace's workflow. For the routes that
 *   work on an installed workflow (its runs, its history, a run's steps) the handler calls `enter`
 *   with the workspace it read from the request: `enter` finds the member whose engine keyspace
 *   holds the workflow and checks what the caller is in the workspace, and the route then runs its
 *   one implementation against that holder. The handler reads the workspace itself, so the
 *   parameter measurement (check:field-reach) sees that the route reads `ws`. The definition itself has its
 *   own handlers here, because a workspace workflow is drafted and published as a workspace record
 *   (services/workflow/team-store.ts) and a personal one is saved to the owner's memory.
 * @structure teamTargetOf · teamWorkflowRoutes → { whereOf, enter, list, get, save, publish, remove, restore }
 * @usage const team = teamWorkflowRoutes(config, storage, scheduler, callerOf);
 *   router.get(path, requireAuth(), async (req, res) => { if (!(await team.enter(req, res, team.whereOf(req), 'read'))) return; … })
 * @version-history
 *   2026-12-26 — A restore keeps a signal stored before SIGNAL_LIMITS (utils/signal-limits.ts).
 *   v1.4.0 -- 2026-12-23 -- The publish takes the draft the caller read (draft_version, draft_at) and answers 409
 *     DRAFT_CHANGED for another (F-7bcc39bd37); what follows a publish and a delete is services/workflow/after-save.ts (C6).
 *   v1.3.0 -- 2026-12-23 -- `personal`: an installed copy is its holder's to use while they read its workspace
 *     (services/workflow/team-holder.ts; security review portion 40, F-37fd79ebfb).
 *   v1.2.1 -- 2026-12-05 -- Moved from routes/workflows-team.ts into routes/workflows/ (check:services-flat).
 *   v1.2.0 -- 2026-12-05 -- `enter` replaces the `target` middleware: the handler reads the workspace and passes it in.
 *   v1.1.0 -- 2026-12-05 -- The target, the consent list and a consent decision are service functions (services/workflow-team/team-ops.ts) the MCP tools call too; the routes for the caller's workspaces, consents and one consent; a read answers who does each step; a draft save refuses expected_version; the two workspace ids are read with teamWhereOf.
 *   v1.0.0 -- 2026-12-05 -- Initial.
 */
import type { Request, Response } from 'express';
import type { AimeatConfig } from '../../config.js';
import type { Storage } from '../../storage/interface.js';
import type { Scheduler } from '../../services/scheduler.js';
import { success, error } from '../../middleware/envelope.js';
import { callerOf as callerContextOf } from '../../middleware/caller.js';
import type { CallerContext } from '../../services/caller-context.js';
import { emitChange } from '../../services/event-bus.js';
import { localAccountName } from '../../utils/gaii.js';
import type { WorkflowCaller } from '../../services/workflow-authority/step-authority.js';
import { teamHooks } from '../../services/workflow/after-save.js';
import { listRuns } from '../../services/workflow/store.js';
import { resolveTeamTarget, listConsentsOf, decideStepConsent, listWorkflowWorkspaces, type TeamTarget } from '../../services/workflow-team/team-ops.js';
import { computeHealth } from '../../services/workflow/health.js';
import { readTeamEntry } from '../../services/workflow/team-registry.js';
import { personalRefusal } from '../../services/workflow/team-holder.js';
import { teamWhereOf, type TeamWhere } from '../../services/workflow/team-rules.js';
import {
  teamStanding, mayWriteWorkspace, saveTeamDraft, publishTeamWorkflow, readTeamWorkflow, listTeamWorkflows,
  deleteTeamWorkflow, stepDoersOf, type TeamRefusal,
} from '../../services/workflow/team-store.js';

const targets = new WeakMap<Request, TeamTarget>();

/** Set by `enter` when the request names a workspace; undefined for a personal workflow. */
export const teamTargetOf = (req: Request): TeamTarget | undefined => targets.get(req);

export function teamWorkflowRoutes(config: AimeatConfig, storage: Storage, scheduler: Scheduler, callerOf: (req: Request) => WorkflowCaller) {
  const deps = { storage, config };
  const whoOf = (req: Request): CallerContext => callerContextOf(req, config.nodeId, storage);
  const refused = (res: Response, r: TeamRefusal): void => { res.status(r.status).json(error(config.nodeId, r.code, r.message, undefined, r.details)); };
  const query = (where: TeamWhere): string => `organism=${encodeURIComponent(where.organism)}&ws=${encodeURIComponent(where.ws)}`;

  /** The workspace a request names: both ids, or neither. */
  const whereOf = (req: Request): TeamWhere | null | 'invalid' => teamWhereOf(req.query.organism ?? req.query.organism_id, req.query.ws);
  const invalidWhere = (res: Response): void => {
    res.status(400).json(error(config.nodeId, 'INVALID_INPUT', 'A workspace workflow is named with both organism and ws, the ids of the organism and of the workspace.'));
  };

  /**
   * A request on the caller's own workflows. The installed copy of a workspace workflow is kept among them, and
   * its holder uses it while they read its workspace (services/workflow/team-holder.ts).
   */
  const personal = async (req: Request, res: Response): Promise<boolean> => {
    const refusal = await personalRefusal(deps, `${req.auth!.owner}@${config.nodeId}`, req.params.id as string);
    if (refusal) refused(res, refusal);
    return !refusal;
  };

  /**
   * For a route on an installed workflow. `read` asks the workspace read rule, `write` also the
   * workspace write rule, `manage` a manager of the workspace. A request that names no workspace is
   * about the caller's own workflow (`personal`).
   */
  const enter = async (req: Request, res: Response, where: TeamWhere | null | 'invalid', mode: 'read' | 'write' | 'manage'): Promise<boolean> => {
    if (where === null) return personal(req, res);
    if (where === 'invalid') { invalidWhere(res); return false; }
    const out = await resolveTeamTarget(deps, whoOf(req), where, req.params.id as string, mode);
    if (!out.ok) { refused(res, out); return false; }
    targets.set(req, out.target);
    return true;
  };

  /** GET /v1/workflows?organism=&ws= */
  const list = async (req: Request, res: Response, where: TeamWhere): Promise<void> => {
    const who = whoOf(req);
    const stood = await teamStanding(deps, who, where);
    if (!stood.ok) { refused(res, stood); return; }
    const workflows = await listTeamWorkflows(deps, where);
    const mayWrite = !(await mayWriteWorkspace(deps, who, where));
    res.json(success(config.nodeId, {
      workflows, count: workflows.length, organism: where.organism, ws: where.ws,
      manager: stood.standing.manager, may_write: mayWrite,
    }));
  };

  /** GET /v1/workflows/:id?organism=&ws= */
  const get = async (req: Request, res: Response, where: TeamWhere): Promise<void> => {
    const id = req.params.id as string;
    const who = whoOf(req);
    const stood = await teamStanding(deps, who, where);
    if (!stood.ok) { refused(res, stood); return; }
    const view = await readTeamWorkflow(deps, where, id);
    if (!view) { res.status(404).json(error(config.nodeId, 'NOT_FOUND', `This workspace has no workflow "${id}".`)); return; }
    const entry = view.installed ? await readTeamEntry(storage, config.nodeId, where.organism, where.ws, id) : null;
    const runs = entry && view.def ? (await listRuns(storage, entry.holderGhii, entry.installedId, { asOwner: false })).slice(0, 20) : [];
    const mayWrite = !(await mayWriteWorkspace(deps, who, where));
    res.json(success(config.nodeId, {
      ...view, organism: where.organism, ws: where.ws, manager: stood.standing.manager, may_write: mayWrite,
      ...(view.def ? { health: computeHealth(view.def, runs), doers: await stepDoersOf(deps, view.def) } : {}),
    }, [
      { description: 'Its runs', method: 'GET', url: `/v1/workflows/${id}/runs?${query(where)}` },
      ...(view.draft && stood.standing.manager ? [{ description: 'Publish the draft', method: 'POST', url: `/v1/workflows/${id}/publish?${query(where)}` }] : []),
    ]));
  };

  /** PUT /v1/workflows/:id?organism=&ws= : a draft. */
  const save = async (req: Request, res: Response, where: TeamWhere): Promise<void> => {
    const id = req.params.id as string;
    // A workspace workflow's save is a draft the workspace versions itself. The version check of a
    // personal save does not apply, and a caller who sent one is told so, never answered as if it held.
    if (req.query.expected_version !== undefined) {
      res.status(400).json(error(config.nodeId, 'INVALID_INPUT', 'expected_version is for a workflow of your own. A workspace workflow is saved as a draft, and a manager of the workspace publishes it.'));
      return;
    }
    const out = await saveTeamDraft(deps, whoOf(req), where, id, req.body);
    if (!out.ok) { refused(res, out); return; }
    emitChange('workflows');
    res.json(success(config.nodeId, {
      ...out.data, organism: where.organism, ws: where.ws,
      note: 'Saved as a draft. It runs nothing until a manager of the workspace publishes it.',
    }, [
      { description: 'Publish it (a manager of the workspace)', method: 'POST', url: `/v1/workflows/${id}/publish?${query(where)}` },
      { description: 'Read it', method: 'GET', url: `/v1/workflows/${id}?${query(where)}` },
    ]));
  };

  /** POST /v1/workflows/:id/publish?organism=&ws= */
  const publish = async (req: Request, res: Response, where: TeamWhere): Promise<void> => {
    const id = req.params.id as string;
    const who = whoOf(req);
    // `draft_version` and `draft_at`: the draft the caller read (GET answers them as draft.version and draft.at); 0 says no draft waited.
    const body = (req.body ?? {}) as { draft_version?: unknown; draft_at?: unknown };
    const badVersion = body.draft_version !== undefined && !(Number.isSafeInteger(body.draft_version) && (body.draft_version as number) >= 0);
    if (badVersion || (body.draft_at !== undefined && typeof body.draft_at !== 'string')) {
      res.status(400).json(error(config.nodeId, 'INVALID_INPUT', 'draft_version is the whole number and draft_at the time that the read of the workflow answered as draft.version and draft.at; draft_version 0 says that no draft waited.'));
      return;
    }
    const out = await publishTeamWorkflow(deps, who, where, id, callerOf(req), teamHooks(deps, who, scheduler),
      { version: body.draft_version as number | undefined, at: body.draft_at as string | undefined });
    if (!out.ok) { refused(res, out); return; }
    const { def, ...rest } = out.data;
    res.json(success(config.nodeId, {
      id: rest.id, version: rest.version, organism: where.organism, ws: where.ws,
      holder: localAccountName(rest.holderGhii),
      ...(rest.movedFrom ? { moved_from: localAccountName(rest.movedFrom) } : {}),
      steps: def.steps.length, consents: rest.consents, ...(rest.warnings ? { warnings: rest.warnings } : {}),
    }, [
      { description: 'Run it', method: 'POST', url: `/v1/workflows/${id}/run?${query(where)}` },
      { description: 'Read it', method: 'GET', url: `/v1/workflows/${id}?${query(where)}` },
    ]));
  };

  /** DELETE /v1/workflows/:id?organism=&ws= */
  const remove = async (req: Request, res: Response, where: TeamWhere): Promise<void> => {
    const id = req.params.id as string;
    const withRuns = req.query.withRuns === 'true' || req.query.with_runs === 'true';
    const who = whoOf(req);
    const out = await deleteTeamWorkflow(deps, who, where, id, { withRuns, beforeRemove: teamHooks(deps, who, scheduler).beforeRemove });
    if (!out.ok) { refused(res, out); return; }
    emitChange('workflows');
    emitChange('organisms');
    res.json(success(config.nodeId, { deleted: id, runsDropped: withRuns, organism: where.organism, ws: where.ws }));
  };

  /** An earlier installed version saved as the workspace's draft and published again. */
  const restore = async (req: Request, res: Response, t: TeamTarget, input: unknown, restoredFrom: number): Promise<void> => {
    const draft = await saveTeamDraft(deps, t.who, t.where, t.id, input, { storedDefinition: true });
    if (!draft.ok) { refused(res, draft); return; }
    // The draft this restore wrote, and no other one saved over it.
    const out = await publishTeamWorkflow(deps, t.who, t.where, t.id, callerOf(req), teamHooks(deps, t.who, scheduler), { version: draft.data.draft_version });
    if (!out.ok) { refused(res, out); return; }
    res.json(success(config.nodeId, {
      id: t.id, version: out.data.version, restored_from: restoredFrom, organism: t.where.organism, ws: t.where.ws,
      ...(out.data.warnings ? { warnings: out.data.warnings } : {}),
    }));
  };

  /** GET /v1/workflows/workspaces : the caller's workspaces that hold a workflow or a draft of one. */
  const workspaces = async (req: Request, res: Response): Promise<void> => {
    const out = await listWorkflowWorkspaces(deps, whoOf(req));
    res.json(success(config.nodeId, { workspaces: out, count: out.length }));
  };

  /** GET /v1/workflows/consents : what the caller's account allowed, was asked, declined or took back. */
  const consents = async (req: Request, res: Response): Promise<void> => {
    const out = await listConsentsOf(deps, whoOf(req));
    res.json(success(config.nodeId, { consents: out, count: out.length }));
  };

  /**
   * POST /v1/workflows/:id/steps/:stepId/consent?organism=&ws= : the member a step names allows it,
   * declines it or takes the consent back (team-ops.ts decideStepConsent).
   */
  const consent = async (req: Request, res: Response, where: TeamWhere): Promise<void> => {
    const out = await decideStepConsent(deps, whoOf(req), where, req.params.id as string, req.params.stepId as string, { decision: req.body?.decision, days: req.body?.days, per_day: req.body?.per_day });
    if (!out.ok) { refused(res, out); return; }
    emitChange('workflows');
    res.json(success(config.nodeId, out.data));
  };

  return { whereOf, invalidWhere, enter, personal, list, get, save, publish, remove, restore, query, consents, consent, workspaces };
}
