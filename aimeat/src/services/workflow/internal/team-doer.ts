/**
 * @file src/services/workflow/internal/team-doer.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Who does a step of a workspace workflow, asked before every dispatch. A personal
 *   workflow's steps are the owner's own and none of this applies to them. A workspace workflow's
 *   step names a member (or, for a question, a role), and the step starts only while that member is
 *   an active member of the organism and, for an agent step or an ai step, has allowed it
 *   (team-consent.ts). Otherwise the step waits in state `waiting-doer`: the run goes on with its
 *   other steps, and the step starts on a later pass once a doer may do it. Also the run's event
 *   lines, which are what the members read of a run, and the people a question is put to.
 *   A question holds the workspace's records, so it is put only to members who read the workspace; the
 *   same rule (team-groups.ts memberReadsWorkspace) decides whom it goes to, who sees it and who answers.
 * @structure teamScopeOf · doerOwnerOf · doerStanding · holdForDoer · holdForDailyLimit · tellWaitingDoer · tellAskees · askees · notAsked · mayAnswer · pushRunEvent
 * @usage import { holdForDoer, askees } from './team-doer.js';
 * @version-history
 *   2026-12-26 — A notice names whose words it repeats (notify.ts wordsBy; security review portion 80).
 *   v1.4.0 -- 2026-12-23 -- A step waits with the reason daily-limit when the day of its member's consent is full
 *     (holdForDailyLimit, team-daily-limit.ts).
 *   v1.3.0 -- 2026-12-23 -- A member who does not read the workspace gets no question of it and answers none
 *     (F-c0afb3d73c); no step starts while the holder of the installed copy no longer reads the workspace
 *     (F-37fd79ebfb). roleHolders and teamLink moved to team-groups.ts. Security review portion 40.
 *   v1.2.0 -- 2026-12-09 -- holdForDoer holds no sub-workflow step: the workflow it runs names its own doers (L5).
 *   v1.1.1 -- 2026-12-05 -- findGroupNow takes { storage, config }: a group linked to a directory group reads its members there.
 *   v1.1.0 -- 2026-12-05 -- A question may be put to a group: its askees are the group's members who are active
 *     and read the workspace, and a group with none waits for reason `group-empty`. The notice that a step
 *     waits goes to the workflow's named owner. askees takes { storage, config }.
 *   v1.0.0 -- 2026-12-05 -- Initial.
 */
import type { AimeatConfig } from '../../../config.js';
import type { Storage } from '../../../storage/interface.js';
import type { WorkflowDef, WorkflowRun, WorkflowRunEvent, WorkflowRunStep, WorkflowScope, WorkflowStep, StepDoer } from '../../../models/workflow-schemas.js';
import { doerNeedsConsent } from '../team-rules.js';
import { stepConsentOf } from '../team-consent.js';
import { hasRoom, startsNeeded, takeDailyStarts } from '../team-daily-limit.js';
import { groupAskees, memberReadsWorkspace, noticeRecipient, roleHolders, roleMembers, teamLink } from './team-groups.js';
import { holderReads, holderStopped } from '../team-holder.js';
import { readTeamEntry } from '../team-registry.js';
import { findGroupNow, groupMembersNow } from '../../organism-groups/groups.js';
import { notify } from '../../notify.js';
import { localAccountName } from '../../../utils/gaii.js';
import { logger } from '../../../utils/logger.js';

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

/** Whether the member a step names may do it now, and if not, why. `starts` is how many starts it takes from the member's day. */
export async function doerStanding(deps: Deps, def: WorkflowDef, scope: WorkflowScope, step: WorkflowStep, starts = 0, nowIso = new Date().toISOString()): Promise<{ ok: true; owner?: string } | { ok: false; reason: WaitReason; owner?: string; group?: string }> {
  const owner = step.by?.owner;
  // A question put to a group: somebody in the group has to be an active member who reads the workspace.
  if (step.by?.group) {
    return (await groupAskees(deps, scope, step.by.group)).length > 0 ? { ok: true } : { ok: false, reason: 'group-empty', group: step.by.group };
  }
  if (!owner) {
    // A question put to a role: somebody has to hold the role.
    if (step.by?.role && (await roleHolders(deps, scope, step.by.role)).length > 0) return { ok: true };
    return { ok: false, reason: 'nobody' };
  }
  if (!(await activeMember(deps.storage, scope.organism, owner))) return { ok: false, reason: 'not-member', owner };
  // A question shows the workspace's records to the member it is put to.
  if (!doerNeedsConsent(step)) return (await memberReadsWorkspace(deps, scope, owner)) ? { ok: true, owner } : { ok: false, reason: 'not-reader', owner };
  const { state, consent } = await stepConsentOf(deps.storage, deps.config.nodeId, def, step);
  if (state === 'allowed') return hasRoom(consent, starts, nowIso) ? { ok: true, owner } : { ok: false, reason: 'daily-limit', owner };
  const reason: WaitReason = state === 'declined' ? 'declined' : state === 'withdrawn' ? 'withdrawn' : state === 'expired' ? 'expired' : state === 'changed' ? 'changed' : 'not-allowed';
  return { ok: false, reason, owner };
}

/**
 * Called when a step's turn comes. Returns null when its doer may do it (the step is then recorded
 * as given to that member), or what changed when the step waits: `first` is true on the pass that
 * put it to waiting, which is when the workspace's manager is told.
 */
export async function holdForDoer(deps: Deps, run: WorkflowRun, step: WorkflowStep, nowIso: string): Promise<null | { first: boolean; reason: WaitReason; owner?: string; group?: string }> {
  const scope = run.defSnapshot.scope;
  if (!scope) return null;
  const rs = run.steps[step.id];
  // The run reads and writes in the name of the member who holds the installed copy (team-holder.ts).
  const st = (await holderReads(deps, scope.publishedBy, scope))
    // A sub-workflow step has no doer of its own: the workflow it runs names its doers (engine-child.ts).
    ? (step.action?.kind === 'workflow' ? { ok: true as const } : await doerStanding(deps, run.defSnapshot, scope, step, startsNeeded(rs), nowIso))
    : { ok: false as const, reason: 'holder-left' as const, owner: localAccountName(scope.publishedBy) };
  if (st.ok) {
    // The step is ready again; the run's journal writes its line from the state change (team-run.ts).
    if (rs.state === 'waiting-doer') rs.state = 'pending';
    delete rs.waitingDoer;
    if ('owner' in st && st.owner) rs.doer = { owner: st.owner, ...(typeof step.agent === 'string' && !step.action ? { agent: step.agent } : {}) };
    return null;
  }
  return waitForDoer(rs, { reason: st.reason, ...(st.owner ? { owner: st.owner } : {}), ...('group' in st && st.group ? { group: st.group } : {}) }, nowIso);
}

/** Put the step to waiting for its doer. `first` is true when it did not wait for this reason before. */
function waitForDoer(rs: WorkflowRunStep, why: { reason: WaitReason; owner?: string; group?: string }, nowIso: string): { first: boolean; reason: WaitReason; owner?: string; group?: string } {
  const first = rs.state !== 'waiting-doer' || rs.waitingDoer?.reason !== why.reason;
  if (first) {
    rs.state = 'waiting-doer';
    rs.waitingDoer = { ...why, since: nowIso };
  }
  return { first, ...why };
}

/**
 * Called last before a step is dispatched, when its list is read: take its starts from the member's day.
 * Returns null when they fit or the member set no limit, or what changed when the step waits.
 */
export async function holdForDailyLimit(deps: Deps, run: WorkflowRun, step: WorkflowStep, nowIso: string): Promise<null | { first: boolean; reason: WaitReason; owner?: string; group?: string }> {
  if (await takeDailyStarts(deps, run, step, nowIso)) return null;
  return waitForDoer(run.steps[step.id], { reason: 'daily-limit', ...(step.by?.owner ? { owner: step.by.owner } : {}) }, nowIso);
}

const locOf = (v: unknown): string => (typeof v === 'string' ? v
  : v && typeof v === 'object' ? String(Object.values(v as Record<string, unknown>).find(x => typeof x === 'string' && x) ?? '') : '');

/**
 * Tell the workflow's owner that a step waits for a doer, once per reason: the member the
 * workflow names its owner, or the member who published it when it names none or its owner has left
 * (team-groups.ts noticeRecipient). The step is theirs to give to someone else, or the named
 * member's to allow. A group that nobody qualifies for is named by its name. When the holder of the
 * installed copy is gone, every step waits for the same thing, so the workspace's managers are told
 * once for the workflow instead (team-holder.ts holderStopped).
 */
export async function tellWaitingDoer(deps: Deps, holderGhii: string, run: WorkflowRun, step: WorkflowStep, held: { reason: WaitReason; owner?: string; group?: string }): Promise<void> {
  const scope = run.defSnapshot.scope;
  if (!scope) return;
  const name = locOf(run.defSnapshot.title) || scope.id;
  const stepName = locOf(step.description) || step.id;
  try {
    if (held.reason === 'holder-left') {
      await holderStopped(deps, holderGhii, scope, run.defSnapshot.title, await readTeamEntry(deps.storage, deps.config.nodeId, scope.organism, scope.ws, scope.id));
      return;
    }
    const group = held.group ? ((await findGroupNow(deps, scope.organism, held.group))?.name ?? held.group) : '';
    const who = held.owner ?? group;
    await notify(deps.storage, await noticeRecipient(deps, scope, holderGhii), {
      type: 'workflow_waiting_doer',
      title: `Workflow "${name}": a step waits for a doer`,
      body: `${stepName}: ${who ? `${who} ` : ''}${held.reason}`,
      link: teamLink(scope, run.runId),
      i18n: { key: `workflow_waiting_doer_${held.reason.replace(/-/g, '_')}`, vars: { name, step: stepName, who, ...(group ? { group } : {}) } },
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
  for (const owner of names) {
    try {
      await notify(storage, `${owner}@${nodeId}`, {
        type: 'workflow_input_needed', wordsBy: null, // the question of whoever wrote the workflow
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

/**
 * The account names a doer stands for now: the one member, the holders of the role, or the members
 * of the group, each only while they are an active member who reads the workspace.
 */
export async function askees(deps: Deps, scope: WorkflowScope, doer: StepDoer | undefined): Promise<string[]> {
  if (!doer) return [];
  if (doer.owner) return (await memberReadsWorkspace(deps, scope, doer.owner)) ? [doer.owner] : [];
  if (doer.group) return groupAskees(deps, scope, doer.group);
  return doer.role ? roleHolders(deps, scope, doer.role) : [];
}

/** How many names a step keeps of the members it could not be put to. */
const NOT_ASKED_MAX = 50;

/** Those a doer names who are not asked, because they do not read the workspace (or left the organism). */
export async function notAsked(deps: Deps, scope: WorkflowScope, doer: StepDoer | undefined, asked: readonly string[]): Promise<string[]> {
  const named = !doer ? [] : doer.owner ? [doer.owner]
    : doer.group ? await groupMembersNow(deps, scope.organism, doer.group)
      : doer.role ? await roleMembers(deps.storage, scope.organism, doer.role) : [];
  return named.filter(name => !asked.includes(name)).slice(0, NOT_ASKED_MAX);
}

/**
 * Whether this account may see and answer a waiting question of a workspace workflow. The names were
 * fixed when the question was put (and again when it moved on), so an answer is judged against who was
 * asked, and a person who has since left the organism or lost the workspace does not answer.
 */
export async function mayAnswer(deps: Deps, scope: WorkflowScope, human: NonNullable<WorkflowRunStep['human']>, owner: string): Promise<boolean> {
  return (human.to ?? []).includes(owner) && memberReadsWorkspace(deps, scope, owner);
}
