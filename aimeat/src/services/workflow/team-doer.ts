/**
 * @file src/services/workflow/team-doer.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Who does a step of a workspace workflow, asked before every dispatch. A personal
 *   workflow's steps are the owner's own and none of this applies to them. A workspace workflow's
 *   step names a member (or, for a question, a role), and the step starts only while that member is
 *   an active member of the organism and, for an agent step or an ai step, has allowed it
 *   (team-consent.ts). Otherwise the step waits in state `waiting-doer`: the run goes on with its
 *   other steps, and the step starts on a later pass once a doer may do it. Also the run's event
 *   lines, which are what the members read of a run, and the people a question is put to.
 * @structure teamScopeOf · doerOwnerOf · doerStanding · holdForDoer · roleHolders · teamLink · tellWaitingDoer · askees · mayAnswer · pushRunEvent
 * @usage import { holdForDoer, askees } from './team-doer.js';
 * @version-history
 *   v1.0.0 -- 2026-12-05 -- Initial.
 */
import type { AimeatConfig } from '../../config.js';
import type { Storage } from '../../storage/interface.js';
import type { WorkflowRun, WorkflowRunEvent, WorkflowRunStep, WorkflowScope, WorkflowStep, StepDoer } from '../../models/workflow-schemas.js';
import { doerNeedsConsent } from './team-rules.js';
import { stepConsentOf } from './team-consent.js';
import { notify } from '../notify.js';
import { localAccountName } from '../../utils/gaii.js';
import { logger } from '../../utils/logger.js';

type Deps = { storage: Storage; config: AimeatConfig };

/** The workspace a run belongs to, or undefined for a personal workflow's run. */
export const teamScopeOf = (run: Pick<WorkflowRun, 'defSnapshot'>): WorkflowScope | undefined => run.defSnapshot.scope;

/** The account name of the member a step of a workspace workflow is given to. */
export const doerOwnerOf = (run: Pick<WorkflowRun, 'defSnapshot'>, step: Pick<WorkflowStep, 'by'>): string | undefined =>
  (run.defSnapshot.scope ? step.by?.owner : undefined);

const RUN_EVENTS_MAX = 200;

/** Add one line to what happened in a workspace workflow's run. A personal run keeps no such lines. */
export function pushRunEvent(run: WorkflowRun, ev: Omit<WorkflowRunEvent, 'at'> & { at?: string }): void {
  if (!run.defSnapshot.scope) return;
  const events = run.events ?? [];
  events.push({ at: ev.at ?? new Date().toISOString(), what: ev.what, ...(ev.step ? { step: ev.step } : {}), ...(ev.who ? { who: ev.who } : {}), ...(ev.note ? { note: ev.note } : {}) });
  run.events = events.length > RUN_EVENTS_MAX ? events.slice(events.length - RUN_EVENTS_MAX) : events;
}

type WaitReason = NonNullable<WorkflowRunStep['waitingDoer']>['reason'];

const activeMember = async (storage: Storage, organism: string, owner: string): Promise<boolean> =>
  (await storage.getMembership(organism, owner))?.status === 'active';

/** Whether the member a step names may do it now, and if not, why. */
export async function doerStanding(deps: Deps, scope: WorkflowScope, step: WorkflowStep): Promise<{ ok: true; owner?: string } | { ok: false; reason: WaitReason; owner?: string }> {
  const owner = step.by?.owner;
  if (!owner) {
    // A question put to a role: somebody has to hold the role.
    if (step.by?.role && (await roleHolders(deps.storage, scope.organism, step.by.role)).length > 0) return { ok: true };
    return { ok: false, reason: 'nobody' };
  }
  if (!(await activeMember(deps.storage, scope.organism, owner))) return { ok: false, reason: 'not-member', owner };
  if (!doerNeedsConsent(step)) return { ok: true, owner };
  const { state } = await stepConsentOf(deps.storage, deps.config.nodeId, scope, step);
  if (state === 'allowed') return { ok: true, owner };
  const reason: WaitReason = state === 'declined' ? 'declined' : state === 'withdrawn' ? 'withdrawn' : state === 'expired' ? 'expired' : state === 'changed' ? 'changed' : 'not-allowed';
  return { ok: false, reason, owner };
}

/**
 * Called when a step's turn comes. Returns null when its doer may do it (the step is then recorded
 * as given to that member), or what changed when the step waits: `first` is true on the pass that
 * put it to waiting, which is when the workspace's manager is told.
 */
export async function holdForDoer(deps: Deps, run: WorkflowRun, step: WorkflowStep, nowIso: string): Promise<null | { first: boolean; reason: WaitReason; owner?: string }> {
  const scope = run.defSnapshot.scope;
  if (!scope) return null;
  const rs = run.steps[step.id];
  const st = await doerStanding(deps, scope, step);
  if (st.ok) {
    if (rs.state === 'waiting-doer') {
      rs.state = 'pending';
      pushRunEvent(run, { at: nowIso, what: 'doer-ready', step: step.id, ...(st.owner ? { who: st.owner } : {}) });
    }
    delete rs.waitingDoer;
    if (st.owner) rs.doer = { owner: st.owner, ...(typeof step.agent === 'string' && !step.action ? { agent: step.agent } : {}) };
    return null;
  }
  const first = rs.state !== 'waiting-doer' || rs.waitingDoer?.reason !== st.reason;
  if (first) {
    rs.state = 'waiting-doer';
    rs.waitingDoer = { reason: st.reason, since: nowIso, ...(st.owner ? { owner: st.owner } : {}) };
    pushRunEvent(run, { at: nowIso, what: 'waiting-doer', step: step.id, note: st.reason, ...(st.owner ? { who: st.owner } : {}) });
  }
  return { first, reason: st.reason, ...(st.owner ? { owner: st.owner } : {}) };
}

/** The active members who hold a role: `admin` is the organism's admins and its creator. */
export async function roleHolders(storage: Storage, organism: string, role: 'admin' | 'member'): Promise<string[]> {
  const members = await storage.listMembers(organism, { status: 'active' });
  return members
    .filter(m => (role === 'member' ? true : m.role === 'admin' || m.role === 'creator'))
    .map(m => localAccountName(m.ghii))
    .filter(name => !!name);
}

/** Where a member opens a workspace workflow, or one run of it, on the Workflows page. */
export function teamLink(scope: WorkflowScope, runId?: string): string {
  return `/v1/profile?tab=workflows&organism=${encodeURIComponent(scope.organism)}&ws=${encodeURIComponent(scope.ws)}&id=${encodeURIComponent(scope.id)}`
    + (runId ? `&run=${encodeURIComponent(runId)}` : '');
}

const locOf = (v: unknown): string => (typeof v === 'string' ? v
  : v && typeof v === 'object' ? String(Object.values(v as Record<string, unknown>).find(x => typeof x === 'string' && x) ?? '') : '');

/**
 * Tell the member who published the workflow that a step waits for a doer, once per reason. The
 * step is theirs to give to someone else, or the named member's to allow.
 */
export async function tellWaitingDoer(storage: Storage, holderGhii: string, run: WorkflowRun, step: WorkflowStep, held: { reason: WaitReason; owner?: string }): Promise<void> {
  const scope = run.defSnapshot.scope;
  if (!scope) return;
  const name = locOf(run.defSnapshot.title) || scope.id;
  const stepName = locOf(step.description) || step.id;
  const who = held.owner ?? '';
  try {
    await notify(storage, holderGhii, {
      type: 'workflow_waiting_doer',
      title: `Workflow "${name}": a step waits for a doer`,
      body: `${stepName}: ${who ? `${who} ` : ''}${held.reason}`,
      link: teamLink(scope, run.runId),
      i18n: { key: `workflow_waiting_doer_${held.reason.replace(/-/g, '_')}`, vars: { name, step: stepName, who } },
    });
  } catch (err) {
    logger.warn('workspace workflow: the notice of a step waiting for a doer was not sent', { error: String(err) });
  }
}

/**
 * Tell the members a question is put to, each in their own notifications: when it is first asked
 * (`asked`) and when it moves on to more people (`escalated`).
 */
export async function tellAskees(
  storage: Storage, nodeId: string, run: WorkflowRun, step: WorkflowStep,
  human: NonNullable<WorkflowRunStep['human']>, names: readonly string[], why: 'asked' | 'escalated',
): Promise<void> {
  const scope = run.defSnapshot.scope;
  if (!scope) return;
  const name = locOf(run.defSnapshot.title) || scope.id;
  const options = human.question.options.map(o => o.label).join(' / ');
  pushRunEvent(run, { what: why, step: step.id, who: names.join(', ') });
  for (const owner of names) {
    try {
      await notify(storage, `${owner}@${nodeId}`, {
        type: 'workflow_input_needed',
        title: `Workflow "${name}" asks you`,
        body: `${human.question.prompt} [${options}]`,
        link: teamLink(scope, run.runId),
        i18n: { key: why === 'asked' ? 'workflow_question_for_you' : 'workflow_question_moved', vars: { name, step: locOf(step.description) || step.id, question: human.question.prompt, options, from: (human.escalatedFrom ?? []).join(', ') } },
      });
    } catch (err) {
      logger.warn('workspace workflow: a member was not told of a question', { owner, error: String(err) });
    }
  }
}

/** The account names a doer stands for now: the one member, or the holders of the role. */
export async function askees(storage: Storage, scope: WorkflowScope, doer: StepDoer | undefined): Promise<string[]> {
  if (!doer) return [];
  if (doer.owner) return (await activeMember(storage, scope.organism, doer.owner)) ? [doer.owner] : [];
  return doer.role ? roleHolders(storage, scope.organism, doer.role) : [];
}

/**
 * Whether this account may answer a waiting question of a workspace workflow. The names were fixed
 * when the question was put (and again when it moved on), so an answer is judged against who was
 * asked, and a person who has since left the organism does not answer.
 */
export async function mayAnswer(storage: Storage, scope: WorkflowScope, human: NonNullable<WorkflowRunStep['human']>, owner: string): Promise<boolean> {
  if (!(human.to ?? []).includes(owner)) return false;
  return activeMember(storage, scope.organism, owner);
}
