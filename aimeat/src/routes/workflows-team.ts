/**
 * @file src/routes/workflows-team.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The workspace half of the workflow routes. A request on /v1/workflows that names a
 *   workspace (`?organism=<id>&ws=<id>`) is about that workspace's workflow. For the routes that
 *   work on an installed workflow (its runs, its history, a run's steps) the `target` middleware
 *   finds the member whose engine keyspace holds it and checks what the caller is in the workspace;
 *   the route then runs its one implementation against that holder. The definition itself has its
 *   own handlers here, because a workspace workflow is drafted and published as a workspace record
 *   (services/workflow/team-store.ts) and a personal one is saved to the owner's memory.
 * @structure teamTargetOf · teamWorkflowRoutes → { whereOf, target, list, get, save, publish, remove, restore }
 * @usage const team = teamWorkflowRoutes(config, storage, scheduler, callerOf); router.get(path, requireAuth(), team.target('read'), handler)
 * @version-history
 *   v1.0.0 -- 2026-12-05 -- Initial.
 */
import type { Request, Response, NextFunction, RequestHandler } from 'express';
import type { AimeatConfig } from '../config.js';
import type { Storage } from '../storage/interface.js';
import type { Scheduler } from '../services/scheduler.js';
import { success, error } from '../middleware/envelope.js';
import { callerOf as callerContextOf } from '../middleware/caller.js';
import type { CallerContext } from '../services/caller-context.js';
import { emitChange } from '../services/event-bus.js';
import { localAccountName } from '../utils/gaii.js';
import type { WorkflowCaller } from '../services/workflow/step-authority.js';
import { clearRefusal } from '../services/workflow/trigger-authority.js';
import { syncWorkflowTriggers, removeWorkflowTriggers } from '../services/workflow/lifecycle.js';
import { listRuns, getWorkflow } from '../services/workflow/store.js';
import { consentKindOf, stepFingerprint } from '../services/workflow/team-rules.js';
import {
  listMyStepConsents, readStepConsents, consentStateOf, allowStepDirect, withdrawStepConsent, setConsentExpiry,
} from '../services/workflow/team-consent.js';
import { decidePublishRequest } from '../services/publish-requests/decide.js';
import { computeHealth } from '../services/workflow/health.js';
import { readTeamEntry } from '../services/workflow/team-registry.js';
import type { TeamWhere } from '../services/workflow/team-rules.js';
import type { WorkflowDef } from '../models/workflow-schemas.js';
import {
  teamStanding, mayWriteWorkspace, saveTeamDraft, publishTeamWorkflow, readTeamWorkflow, listTeamWorkflows,
  deleteTeamWorkflow, stepDoersOf, type TeamRefusal,
} from '../services/workflow/team-store.js';

/** The installed workspace workflow a request is about, and what the caller is in its workspace. */
export interface TeamTarget {
  where: TeamWhere;
  /** The workflow's id in its workspace, which is what the request names. */
  id: string;
  holderGhii: string;
  holderName: string;
  /** The id the engine knows it by. */
  installedId: string;
  manager: boolean;
  who: CallerContext;
}

const targets = new WeakMap<Request, TeamTarget>();

/** Set by `target` when the request names a workspace; undefined for a personal workflow. */
export const teamTargetOf = (req: Request): TeamTarget | undefined => targets.get(req);

const ID_PART = /^[A-Za-z0-9][A-Za-z0-9_-]{0,119}$/;

export function teamWorkflowRoutes(config: AimeatConfig, storage: Storage, scheduler: Scheduler, callerOf: (req: Request) => WorkflowCaller) {
  const deps = { storage, config };
  const whoOf = (req: Request): CallerContext => callerContextOf(req, config.nodeId, storage);
  const refused = (res: Response, r: TeamRefusal): void => { res.status(r.status).json(error(config.nodeId, r.code, r.message, undefined, r.details)); };
  const query = (where: TeamWhere): string => `organism=${encodeURIComponent(where.organism)}&ws=${encodeURIComponent(where.ws)}`;

  /** The workspace a request names: both ids, or neither. */
  const whereOf = (req: Request): TeamWhere | null | 'invalid' => {
    const organism = req.query.organism ?? req.query.organism_id;
    const ws = req.query.ws;
    if (organism === undefined && ws === undefined) return null;
    if (typeof organism !== 'string' || typeof ws !== 'string' || !ID_PART.test(organism) || !ID_PART.test(ws)) return 'invalid';
    return { organism, ws };
  };
  const invalidWhere = (res: Response): void => {
    res.status(400).json(error(config.nodeId, 'INVALID_INPUT', 'A workspace workflow is named with both organism and ws, the ids of the organism and of the workspace.'));
  };

  /**
   * For a route on an installed workflow. `read` asks the workspace read rule, `write` also the
   * workspace write rule, `manage` a manager of the workspace. A request that names no workspace
   * passes untouched and stays a personal workflow's.
   */
  const target = (mode: 'read' | 'write' | 'manage'): RequestHandler => async (req: Request, res: Response, next: NextFunction) => {
    const where = whereOf(req);
    if (where === null) { next(); return; }
    if (where === 'invalid') { invalidWhere(res); return; }
    const who = whoOf(req);
    const stood = await teamStanding(deps, who, where);
    if (!stood.ok) { refused(res, stood); return; }
    if (mode === 'manage' && !stood.standing.manager) {
      res.status(403).json(error(config.nodeId, 'MANAGER_REQUIRED', 'A manager of the workspace does this: its creator, or an admin or the creator of the organism.'));
      return;
    }
    if (mode === 'write') {
      const denied = await mayWriteWorkspace(deps, who, where);
      if (denied) { refused(res, denied); return; }
    }
    const id = req.params.id as string;
    const entry = await readTeamEntry(storage, config.nodeId, where.organism, where.ws, id);
    if (!entry) {
      res.status(404).json(error(config.nodeId, 'NOT_FOUND', `This workspace has no published workflow "${id}". A draft runs nothing until a manager publishes it.`));
      return;
    }
    targets.set(req, {
      where, id, holderGhii: entry.holderGhii, holderName: localAccountName(entry.holderGhii),
      installedId: entry.installedId, manager: stood.standing.manager, who,
    });
    next();
  };

  const afterInstall = (by: string) => async (def: WorkflowDef, holderGhii: string): Promise<void> => {
    await syncWorkflowTriggers(storage, scheduler, config.nodeId, def, holderGhii, by);
    await clearRefusal(storage, config.nodeId, holderGhii, def.id);
    emitChange('workflows');
    emitChange('organisms');
  };
  const dropTriggers = async (installedId: string, holderGhii: string): Promise<void> => {
    await removeWorkflowTriggers(storage, scheduler, config.nodeId, installedId, holderGhii);
    await clearRefusal(storage, config.nodeId, holderGhii, installedId);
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
    const out = await publishTeamWorkflow(deps, who, where, id, callerOf(req), {
      afterInstall: afterInstall(who.principal),
      beforeMove: dropTriggers,
    });
    if (!out.ok) { refused(res, out); return; }
    const { def, ...rest } = out.data;
    res.json(success(config.nodeId, {
      id: rest.id, version: rest.version, organism: where.organism, ws: where.ws,
      holder: localAccountName(rest.holderGhii),
      ...(rest.movedFrom ? { moved_from: localAccountName(rest.movedFrom) } : {}),
      steps: def.steps.length, consents: rest.consents,
    }, [
      { description: 'Run it', method: 'POST', url: `/v1/workflows/${id}/run?${query(where)}` },
      { description: 'Read it', method: 'GET', url: `/v1/workflows/${id}?${query(where)}` },
    ]));
  };

  /** DELETE /v1/workflows/:id?organism=&ws= */
  const remove = async (req: Request, res: Response, where: TeamWhere): Promise<void> => {
    const id = req.params.id as string;
    const withRuns = req.query.withRuns === 'true' || req.query.with_runs === 'true';
    const out = await deleteTeamWorkflow(deps, whoOf(req), where, id, { withRuns, beforeRemove: dropTriggers });
    if (!out.ok) { refused(res, out); return; }
    emitChange('workflows');
    emitChange('organisms');
    res.json(success(config.nodeId, { deleted: id, runsDropped: withRuns, organism: where.organism, ws: where.ws }));
  };

  /** An earlier installed version saved as the workspace's draft and published again. */
  const restore = async (req: Request, res: Response, t: TeamTarget, input: unknown, restoredFrom: number): Promise<void> => {
    const draft = await saveTeamDraft(deps, t.who, t.where, t.id, input);
    if (!draft.ok) { refused(res, draft); return; }
    const out = await publishTeamWorkflow(deps, t.who, t.where, t.id, callerOf(req), { afterInstall: afterInstall(t.who.principal), beforeMove: dropTriggers });
    if (!out.ok) { refused(res, out); return; }
    res.json(success(config.nodeId, { id: t.id, version: out.data.version, restored_from: restoredFrom, organism: t.where.organism, ws: t.where.ws }));
  };

  /** GET /v1/workflows/consents : what the caller's account allowed, was asked, declined or took back. */
  const consents = async (req: Request, res: Response): Promise<void> => {
    const who = whoOf(req);
    const mine = await listMyStepConsents(storage, who.ownerGhii);
    const out = [];
    for (const c of mine) {
      const entry = await readTeamEntry(storage, config.nodeId, c.organism, c.ws, c.workflow);
      const def = entry ? await getWorkflow(storage, entry.holderGhii, entry.installedId) : null;
      const step = def?.steps.find(s => s.id === c.step);
      // A consent to a step the installed version no longer has, or no longer gives to this member, is history.
      const current = !!step && step.by?.owner === who.owner;
      out.push({
        organism: c.organism, ws: c.ws, workflow: c.workflow, step: c.step, kind: c.kind,
        ...(c.agent ? { agent: c.agent } : {}),
        state: current ? consentStateOf(c, stepFingerprint(step)) : 'changed',
        current,
        workflow_title: def?.title ?? c.workflow,
        step_description: step?.description ?? c.step,
        published_by: def?.scope ? localAccountName(def.scope.publishedBy) : null,
        ...(c.allowedAt ? { allowed_at: c.allowedAt } : {}), ...(c.expires ? { expires: c.expires } : {}),
        ...(c.waiting ? { request_id: c.waiting.requestId, asked_at: c.waiting.at } : {}),
        ...(c.declinedAt ? { declined_at: c.declinedAt } : {}), ...(c.withdrawnAt ? { withdrawn_at: c.withdrawnAt } : {}),
        ...(c.requestedBy ? { requested_by: c.requestedBy } : {}),
      });
    }
    res.json(success(config.nodeId, { consents: out, count: out.length }));
  };

  /**
   * POST /v1/workflows/:id/steps/:stepId/consent?organism=&ws= : the member a step names allows it,
   * declines it or takes the consent back. Only that member's account decides: in person, or
   * through their agent when it holds the permission the step spends.
   */
  const consent = async (req: Request, res: Response, where: TeamWhere, onAllowed: (holderGhii: string, installedId: string) => void): Promise<void> => {
    const id = req.params.id as string;
    const stepId = req.params.stepId as string;
    const who = whoOf(req);
    const stood = await teamStanding(deps, who, where);
    if (!stood.ok) { refused(res, stood); return; }
    const entry = await readTeamEntry(storage, config.nodeId, where.organism, where.ws, id);
    const def = entry ? await getWorkflow(storage, entry.holderGhii, entry.installedId) : null;
    const step = def?.steps.find(s => s.id === stepId);
    if (!entry || !def?.scope || !step) { res.status(404).json(error(config.nodeId, 'NOT_FOUND', `The published workflow "${id}" has no step "${stepId}".`)); return; }
    const kind = consentKindOf(step);
    if (!kind) { res.status(400).json(error(config.nodeId, 'INVALID_INPUT', 'A question needs no consent: it is put to a person, who answers or does not.')); return; }
    if (step.by?.owner !== who.owner) {
      res.status(403).json(error(config.nodeId, 'NOT_YOURS', `This step is given to ${step.by?.owner ?? 'nobody'}, and only that member allows it.`));
      return;
    }
    const decision = req.body?.decision;
    if (decision !== 'allow' && decision !== 'decline' && decision !== 'withdraw') {
      res.status(400).json(error(config.nodeId, 'INVALID_INPUT', 'decision is "allow", "decline" or "withdraw".'));
      return;
    }
    const days = Number.isInteger(req.body?.days) && req.body.days > 0 && req.body.days <= 3650 ? req.body.days as number : undefined;
    const spends = kind === 'ai' ? 'ai:use' : 'work:request';
    const mayDecide = who.inPerson || who.has(spends);
    const current = (await readStepConsents(storage, config.nodeId, where, id, who.owner))[stepId];
    const asked = current?.waiting && current.fingerprint === stepFingerprint(step) ? current.waiting.requestId : null;
    if (decision === 'withdraw' || (decision === 'decline' && !asked)) {
      if (!mayDecide) { res.status(403).json(error(config.nodeId, 'SCOPE_DENIED', `Taking back a consent to this step needs ${spends}, or the account holder in person.`)); return; }
      const changed = await withdrawStepConsent(deps, who.owner, where, id, stepId);
      emitChange('workflows');
      res.json(success(config.nodeId, { step: stepId, state: changed ? 'withdrawn' : consentStateOf(current, stepFingerprint(step)), changed }));
      return;
    }
    if (asked) {
      // The request the publish filed is answered through the one function that answers requests,
      // so its own rule for who may decide applies and the notification closes with it.
      const out = await decidePublishRequest(deps, { caller: who }, asked, decision === 'allow' ? 'approve' : 'decline');
      if (!out.ok) { res.status(out.status).json(error(config.nodeId, out.code, out.message)); return; }
    } else {
      if (!mayDecide) { res.status(403).json(error(config.nodeId, 'SCOPE_DENIED', `Allowing this step needs ${spends}, or the account holder in person.`)); return; }
      await allowStepDirect(deps, who.owner, def.scope, step);
    }
    if (decision === 'allow') {
      if (days) await setConsentExpiry(deps, who.owner, where, id, stepId, days);
      onAllowed(entry.holderGhii, entry.installedId);
    }
    emitChange('workflows');
    const now = (await readStepConsents(storage, config.nodeId, where, id, who.owner))[stepId];
    res.json(success(config.nodeId, { step: stepId, state: consentStateOf(now, stepFingerprint(step)), ...(now?.expires ? { expires: now.expires } : {}) }));
  };

  return { whereOf, invalidWhere, target, list, get, save, publish, remove, restore, query, consents, consent };
}
