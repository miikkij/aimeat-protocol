/**
 * @file src/services/workflow-team/team-ops.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The operations on a workspace workflow that the REST routes and the MCP tools both
 *   run, written once: finding the installed workflow a request is about and what the caller is in
 *   its workspace, the caller's own consent entries, and a member's decision on a step given to
 *   them. A route or a tool passes the caller and answers with what comes back; neither decides
 *   anything of its own.
 * @structure TeamTarget · resolveTeamTarget · listWorkflowWorkspaces · listConsentsOf · decideStepConsent
 * @usage import { resolveTeamTarget, decideStepConsent } from './team-ops.js';
 * @version-history
 *   v1.1.1 -- 2026-12-30 -- `days` that is no whole number from 1 to 3650 is refused on MCP too; it was left
 *     out, so the consent had no end (security review portion 98).
 *   v1.1.0 -- 2026-12-23 -- A consent is compared with the step as its definition has it (team-rules.ts consentFingerprint; security review portion 40, F-a273fb73b7).
 *   v1.0.0 -- 2026-12-05 -- Initial: moved out of routes/workflows/team.ts so the MCP tools call the same code.
 */
import type { AimeatConfig } from '../../config.js';
import type { Storage } from '../../storage/interface.js';
import type { CallerContext } from '../caller-context.js';
import { localAccountName } from '../../utils/gaii.js';
import { LIFETIME_MAX_DAYS } from '../../utils/expiry.js';
import { decidePublishRequest } from '../publish-decisions/decide.js';
import { getWorkflow } from '../workflow/store.js';
import { readTeamEntry, readAllTeamEntries, readTeamDrafts } from '../workflow/team-registry.js';
import { findWorkspaceRegistration } from '../place/meta-read.js';
import { consentFingerprint, consentKindOf, type TeamWhere } from '../workflow/team-rules.js';
import { DAILY_STARTS_MAX, usedToday } from '../workflow/team-daily-limit.js';
import {
  listMyStepConsents, readStepConsents, consentStateOf, coversStep, allowStepDirect, withdrawStepConsent, setConsentExpiry, setDailyLimit,
  stepAllowedNotice, type ConsentState, type StepConsent,
} from '../workflow/team-consent.js';
import { teamStanding, mayWriteWorkspace, type TeamRefusal, type TeamResult } from '../workflow/team-store.js';

type Deps = { storage: Storage; config: AimeatConfig };

const refuse = (status: number, code: string, message: string): TeamRefusal => ({ ok: false, status, code, message });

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

/**
 * Find the installed workflow and check the caller against its workspace. `read` asks the
 * workspace's read rule, `write` also its write rule, `manage` a manager of the workspace.
 */
export async function resolveTeamTarget(
  deps: Deps, who: CallerContext, where: TeamWhere, id: string, mode: 'read' | 'write' | 'manage',
): Promise<{ ok: true; target: TeamTarget } | TeamRefusal> {
  const stood = await teamStanding(deps, who, where);
  if (!stood.ok) return stood;
  if (mode === 'manage' && !stood.standing.manager) {
    return refuse(403, 'MANAGER_REQUIRED', 'A manager of the workspace does this: its creator, or an admin or the creator of the organism.');
  }
  if (mode === 'write') {
    const denied = await mayWriteWorkspace(deps, who, where);
    if (denied) return denied;
  }
  const entry = await readTeamEntry(deps.storage, deps.config.nodeId, where.organism, where.ws, id);
  if (!entry) return refuse(404, 'NOT_FOUND', `This workspace has no published workflow "${id}". A draft runs nothing until a manager publishes it.`);
  return {
    ok: true,
    target: {
      where, id, holderGhii: entry.holderGhii, holderName: localAccountName(entry.holderGhii),
      installedId: entry.installedId, manager: stood.standing.manager, who,
    },
  };
}

export interface WorkflowWorkspace {
  organism: string; organism_name: string; ws: string; ws_name: string;
  /** Published workflows, and drafts that wait for a publish. */
  workflows: number; drafts: number;
  manager: boolean;
}

/**
 * The workspaces of the caller's organisms that hold a workflow or a draft of one, and that the
 * caller reads. Both indexes are one record each, so this costs two reads plus one read decision
 * per workspace that holds something, however many workspaces the caller's organisms have.
 */
export async function listWorkflowWorkspaces(deps: Deps, who: CallerContext): Promise<WorkflowWorkspace[]> {
  const { storage, config } = deps;
  const mine = new Set((await storage.listMembershipsByGhii(who.owner)).filter(m => m.status === 'active').map(m => m.organismId));
  if (mine.size === 0) return [];
  const counts = new Map<string, { organism: string; ws: string; workflows: number; drafts: number }>();
  const add = (ref: string, kind: 'workflows' | 'drafts'): void => {
    const [organism, ws] = ref.split('/');
    if (!organism || !ws || !mine.has(organism)) return;
    const at = counts.get(`${organism}/${ws}`) ?? { organism, ws, workflows: 0, drafts: 0 };
    at[kind] += 1;
    counts.set(`${organism}/${ws}`, at);
  };
  for (const ref of Object.keys(await readAllTeamEntries(storage, config.nodeId))) add(ref, 'workflows');
  for (const ref of Object.keys(await readTeamDrafts(storage, config.nodeId))) add(ref, 'drafts');
  const out: WorkflowWorkspace[] = [];
  for (const c of counts.values()) {
    const stood = await teamStanding(deps, who, c);
    if (!stood.ok) continue;
    const reg = await findWorkspaceRegistration(storage, c.organism, c.ws, { nodeId: config.nodeId });
    out.push({
      organism: c.organism, organism_name: stood.standing.organism.name, ws: c.ws, ws_name: reg?.entry.name || c.ws,
      workflows: c.workflows, drafts: c.drafts, manager: stood.standing.manager,
    });
  }
  return out.sort((a, b) => a.organism_name.localeCompare(b.organism_name) || a.ws_name.localeCompare(b.ws_name));
}

export interface ConsentListItem {
  organism: string; ws: string; workflow: string; step: string; kind: 'agent' | 'ai'; agent?: string;
  state: ConsentState;
  /** False when the installed version no longer has this step, or no longer gives it to this member. */
  current: boolean;
  workflow_title: unknown; step_description: unknown; published_by: string | null;
  allowed_at?: string; expires?: string; request_id?: string; asked_at?: string;
  declined_at?: string; withdrawn_at?: string; requested_by?: string;
  /** The member's daily limit on the step and the starts counted today; absent without a limit. */
  per_day?: number; used_today?: number;
}

const limitView = (c: StepConsent | undefined): { per_day?: number; used_today?: number } =>
  (c?.perDay ? { per_day: c.perDay, used_today: usedToday(c, new Date().toISOString()) } : {});

/** What the caller's account allowed, was asked to allow, declined or took back, across workspaces. */
export async function listConsentsOf(deps: Deps, who: CallerContext): Promise<ConsentListItem[]> {
  const { storage, config } = deps;
  const out: ConsentListItem[] = [];
  for (const c of await listMyStepConsents(storage, who.ownerGhii)) {
    const entry = await readTeamEntry(storage, config.nodeId, c.organism, c.ws, c.workflow);
    const def = entry ? await getWorkflow(storage, entry.holderGhii, entry.installedId) : null;
    const step = def?.steps.find(s => s.id === c.step);
    const current = !!def && !!step && step.by?.owner === who.owner;
    out.push({
      organism: c.organism, ws: c.ws, workflow: c.workflow, step: c.step, kind: c.kind,
      ...(c.agent ? { agent: c.agent } : {}),
      state: current ? consentStateOf(c, consentFingerprint(def, step)) : 'changed',
      current,
      workflow_title: def?.title ?? c.workflow,
      step_description: step?.description ?? c.step,
      published_by: def?.scope ? localAccountName(def.scope.publishedBy) : null,
      ...(c.allowedAt ? { allowed_at: c.allowedAt } : {}), ...(c.expires ? { expires: c.expires } : {}),
      ...(c.waiting ? { request_id: c.waiting.requestId, asked_at: c.waiting.at } : {}),
      ...(c.declinedAt ? { declined_at: c.declinedAt } : {}), ...(c.withdrawnAt ? { withdrawn_at: c.withdrawnAt } : {}),
      ...(c.requestedBy ? { requested_by: c.requestedBy } : {}),
      ...limitView(c),
    });
  }
  return out;
}

/**
 * The member a step names allows it, declines it or takes the consent back. Only that member's
 * account decides: in person, or through one of their agents holding the permission the step
 * spends. A waiting request is answered through the one function that answers requests, so its
 * own rule for who may decide applies and its notification closes with it. An allowed step tells
 * the engine in this process (team-consent.ts stepAllowedNotice), so a run that waited goes on.
 */
export async function decideStepConsent(
  deps: Deps, who: CallerContext, where: TeamWhere, id: string, stepId: string, input: { decision?: unknown; days?: unknown; per_day?: unknown },
): Promise<TeamResult<{ step: string; state: ConsentState; expires?: string; changed?: boolean; per_day?: number; used_today?: number }>> {
  const { storage, config } = deps;
  const stood = await teamStanding(deps, who, where);
  if (!stood.ok) return stood;
  const entry = await readTeamEntry(storage, config.nodeId, where.organism, where.ws, id);
  const def = entry ? await getWorkflow(storage, entry.holderGhii, entry.installedId) : null;
  const step = def?.steps.find(s => s.id === stepId);
  if (!entry || !def?.scope || !step) return refuse(404, 'NOT_FOUND', `The published workflow "${id}" has no step "${stepId}".`);
  const kind = consentKindOf(step);
  if (!kind) return refuse(400, 'INVALID_INPUT', 'A question needs no consent: it is put to a person, who answers or does not.');
  if (step.by?.owner !== who.owner) return refuse(403, 'NOT_YOURS', `This step is given to ${step.by?.owner ?? 'nobody'}, and only that member allows it.`);
  const decision = input.decision;
  if (decision !== 'allow' && decision !== 'decline' && decision !== 'withdraw') return refuse(400, 'INVALID_INPUT', 'decision is "allow", "decline" or "withdraw".');
  const perDay = input.per_day;
  if (perDay !== undefined) {
    if (decision !== 'allow') return refuse(400, 'INVALID_INPUT', 'per_day goes with decision "allow".');
    if (typeof perDay !== 'number' || !Number.isInteger(perDay) || perDay < 0 || perDay > DAILY_STARTS_MAX) {
      return refuse(400, 'INVALID_INPUT', `per_day is a whole number from 1 to ${DAILY_STARTS_MAX}, or 0 to take the limit off.`);
    }
  }
  const days = typeof input.days === 'number' && Number.isInteger(input.days) && input.days > 0 && input.days <= LIFETIME_MAX_DAYS ? input.days : undefined;
  if (decision === 'allow' && input.days !== undefined && input.days !== null && days === undefined) {
    return refuse(400, 'INVALID_INPUT', `days is a whole number from 1 to ${LIFETIME_MAX_DAYS} (ten years). Leave it out for a consent without an end.`);
  }
  const spends = kind === 'ai' ? 'ai:use' : 'work:request';
  const mayDecide = who.inPerson || who.has(spends);
  const fingerprint = consentFingerprint(def, step);
  const current = (await readStepConsents(storage, config.nodeId, where, id, who.owner))[stepId];
  const asked = current?.waiting && coversStep(current.fingerprint, fingerprint) ? current.waiting.requestId : null;

  if (decision === 'withdraw' || (decision === 'decline' && !asked)) {
    if (!mayDecide) return refuse(403, 'SCOPE_DENIED', `Taking back a consent to this step needs ${spends}, or the account holder in person.`);
    const changed = await withdrawStepConsent(deps, who.owner, where, id, stepId);
    return { ok: true, data: { step: stepId, state: changed ? 'withdrawn' : consentStateOf(current, fingerprint), changed } };
  }
  // The limit is set before the consent, so no start slips in between the two; a caller who may not decide sets none.
  const limit = async (): Promise<void> => { if (typeof perDay === 'number') await setDailyLimit(deps, who.owner, where, id, stepId, perDay); };
  if (asked) {
    if (perDay !== undefined && !mayDecide) return refuse(403, 'SCOPE_DENIED', `Allowing this step needs ${spends}, or the account holder in person.`);
    await limit();
    const out = await decidePublishRequest(deps, { caller: who }, asked, decision === 'allow' ? 'approve' : 'decline');
    if (!out.ok) return refuse(out.status, out.code, out.message);
  } else {
    if (!mayDecide) return refuse(403, 'SCOPE_DENIED', `Allowing this step needs ${spends}, or the account holder in person.`);
    // A new limit on a step that is allowed changes the limit alone: the consent keeps its date and its end.
    const limitOnly = perDay !== undefined && !days && consentStateOf(current, fingerprint) === 'allowed';
    await limit();
    if (!limitOnly) {
      await allowStepDirect(deps, who.owner, def, def.scope, step);
      if (!current) await limit();
    }
  }
  if (decision === 'allow') {
    if (days) await setConsentExpiry(deps, who.owner, where, id, stepId, days);
    stepAllowedNotice({ ...where, workflow: id });
  }
  const now = (await readStepConsents(storage, config.nodeId, where, id, who.owner))[stepId];
  return { ok: true, data: { step: stepId, state: consentStateOf(now, fingerprint), ...(now?.expires ? { expires: now.expires } : {}), ...limitView(now) } };
}
