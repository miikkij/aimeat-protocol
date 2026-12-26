/**
 * @file src/services/workflow/team-consent.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A member's consent to do a step of a workspace workflow. An agent step runs the
 *   member's agent in the member's name, and an ai step runs on the member's AI account and is paid
 *   from it, so neither starts until that member has allowed it. The consent is the member's own
 *   record, `workflows.consent.<organism>.<ws>.<workflow>` in the member's keyspace (a prefix no
 *   memory route or agent writes), one entry per step, bound to a fingerprint of the step
 *   (team-rules.ts): a published version that changes what is done in the member's name asks again.
 *   The request is a publish request of kind `workflow-step`, the mechanism every "allow this with
 *   one press" on the node uses, so the member meets it on the Notifications page, in their
 *   "Waiting for you" list and through their own AI. A member withdraws at any time; the engine asks
 *   before every dispatch (team-doer.ts), so a withdrawal holds from the next step on.
 * @structure consentStateOf · readStepConsents · stepConsentOf · completeOldConsents · allowStepDirect · requestStepConsent ·
 *   allowRequestedStep · declineRequestedStep · withdrawStepConsent · dropWorkflowConsents ·
 *   forgetAgentStepConsents · listMyStepConsents · setDailyLimit · countStepStarts
 * @usage import { stepConsentOf, requestStepConsent } from './team-consent.js';
 * @version-history
 *   v1.6.0 -- 2026-12-24 -- A consent request shows the step's instruction, the one it had before when that changed, and
 *     the number of retries (team-consent-details.ts).
 *   v1.5.0 -- 2026-12-23 -- A consent may carry the member's daily limit and the day's count (team-daily-limit.ts). Both
 *     stay when the step is asked about, allowed or declined again, so a new version does not take the limit off.
 *   v1.4.0 -- 2026-12-23 -- A consent also holds for the loops around the step, its feedback records and the workflow
 *     description an agent gets (team-rules.ts consentFingerprint); the request says the rounds. A consent stored before
 *     stays valid, and the next publish completes it (completeOldConsents). Security review portion 40, F-a273fb73b7.
 *   v1.3.1 -- 2026-12-22 -- forgetAgentStepConsents throws when its requests could not be closed, so the next start tries again.
 *   v1.3.0 -- 2026-12-22 -- forgetAgentStepConsents: a removed agent's step consents and waiting requests go with it (security review portion 31).
 *   v1.2.0 -- 2026-12-08 -- consentWords: a fan-out step's consent request says it runs once per item of its list,
 *     at most `max` times per run, under the locale keys approval_workflow_step_*_each (security review of L4, F2).
 *   v1.1.0 -- 2026-12-05 -- dropWorkflowConsents: a deleted workflow, workspace or organism takes the members' consents and their waiting requests with it.
 *   v1.0.0 -- 2026-12-05 -- Initial.
 */
import type { AimeatConfig } from '../../config.js';
import type { Storage } from '../../storage/interface.js';
import type { WorkflowDef, WorkflowScope, WorkflowStep } from '../../models/workflow-schemas.js';
import { updateRecord, UNCHANGED } from '../record-cas.js';
import { fileAsk } from '../publish-requests/ask.js';
import { readPublishRequest, effectiveState, settleRequestsForRemovedAgent, settleRequestsForRemovedTarget, type PublishRequest, type PublishRequester } from '../publish-requests/store.js';
import { localAccountName } from '../../utils/gaii.js';
import { logger } from '../../utils/logger.js';
import { consentFingerprint, consentKindOf, consentRounds, type TeamWhere } from './team-rules.js';
import { consentDetails } from './internal/team-consent-details.js';
import { recipientLocale } from '../notifications/recipient-words.js';
import { createT } from '../../i18n.js';

export const WORKFLOW_STEP_KIND = 'workflow-step';
export const WORKFLOW_CONSENT_PREFIX = 'workflows.consent.';
const CONSENT_TYPE = 'aimeat.workflow-consent/v1';

type Ctx = { storage: Storage; config: AimeatConfig };

export interface StepConsent {
  /** The step as it was when the member was asked or allowed it. */
  fingerprint: string;
  kind: 'agent' | 'ai';
  /** The member's agent the step runs, for an agent step. */
  agent?: string;
  allowedAt?: string;
  /** When the consent ends by itself; absent means until withdrawn. */
  expires?: string;
  waiting?: { requestId: string; at: string };
  declinedAt?: string;
  withdrawnAt?: string;
  /** Who published the version that asked. */
  requestedBy?: string;
  /** The most starts of this step in one UTC day, as the member set it (team-daily-limit.ts); absent means no limit. */
  perDay?: number;
  /** The starts counted on the last day the step started under a limit. */
  used?: { day: string; count: number };
}

interface ConsentRecord { type: string; organism: string; ws: string; workflow: string; steps: Record<string, StepConsent> }

export type ConsentState = 'allowed' | 'waiting' | 'declined' | 'withdrawn' | 'expired' | 'changed' | 'none';

const consentKey = (where: TeamWhere, workflow: string): string => `${WORKFLOW_CONSENT_PREFIX}${where.organism}.${where.ws}.${workflow}`;
const ghiiOf = (owner: string, nodeId: string): string => `${owner}@${nodeId}`;

const parse = (where: TeamWhere, workflow: string) => (v: unknown): ConsentRecord => {
  const cur = v && typeof v === 'object' ? v as Partial<ConsentRecord> : {};
  return {
    type: CONSENT_TYPE, organism: where.organism, ws: where.ws, workflow,
    steps: cur.steps && typeof cur.steps === 'object' ? { ...cur.steps } : {},
  };
};

/**
 * Whether a stored fingerprint is of this step (team-rules.ts consentFingerprint). One stored before 2026-12-23 has
 * the step's part only and stays valid for the step as it is installed: the next publish completes it from the
 * version that was installed until then (completeOldConsents), so a change after it asks the member again.
 */
export const coversStep = (stored: string, fingerprint: string): boolean =>
  stored === fingerprint || (!stored.includes('.') && fingerprint.startsWith(`${stored}.`));

/** What one entry says now, against the step as the installed definition has it. */
export function consentStateOf(c: StepConsent | undefined, fingerprint: string, now = Date.now()): ConsentState {
  if (!c) return 'none';
  if (!coversStep(c.fingerprint, fingerprint)) return c.waiting ? 'waiting' : 'changed';
  if (c.withdrawnAt) return 'withdrawn';
  if (c.declinedAt) return 'declined';
  if (c.allowedAt) return c.expires && new Date(c.expires).getTime() <= now ? 'expired' : 'allowed';
  return c.waiting ? 'waiting' : 'none';
}

export async function readStepConsents(storage: Storage, nodeId: string, where: TeamWhere, workflow: string, owner: string): Promise<Record<string, StepConsent>> {
  const rec = await storage.getMemory(ghiiOf(owner, nodeId), consentKey(where, workflow));
  return parse(where, workflow)(rec?.value).steps;
}

/** The consent of the member a step names, for the step as this definition has it. */
export async function stepConsentOf(
  storage: Storage, nodeId: string, def: WorkflowDef, step: WorkflowStep, now = Date.now(),
): Promise<{ state: ConsentState; consent?: StepConsent }> {
  const owner = step.by?.owner;
  const scope = def.scope;
  if (!owner || !scope) return { state: 'none' };
  const consent = (await readStepConsents(storage, nodeId, scope, scope.id, owner))[step.id];
  return { state: consentStateOf(consent, consentFingerprint(def, step), now), ...(consent ? { consent } : {}) };
}

const write = (ctx: Ctx, owner: string, where: TeamWhere, workflow: string, mutate: (cur: ConsentRecord) => ConsentRecord | typeof UNCHANGED): Promise<ConsentRecord> =>
  updateRecord(ctx.storage, ghiiOf(owner, ctx.config.nodeId), consentKey(where, workflow), parse(where, workflow), mutate, { tag: 'workflow-consent', visibility: 'private' });

/**
 * Before a publish installs `next`: every consent stored without the part of the definition around the step gets it
 * from `prior`, the version installed until now and so the one the member's consent held for. The new version is then
 * compared with that. With no version installed there is nothing to complete it from, and the member is asked again.
 */
export async function completeOldConsents(ctx: Ctx, where: TeamWhere, workflow: string, prior: WorkflowDef | null, next: Pick<WorkflowDef, 'steps'>): Promise<void> {
  const owners = new Set([...(prior?.steps ?? []), ...next.steps].map(s => s.by?.owner).filter((o): o is string => !!o));
  const complete = (id: string, c: StepConsent): StepConsent => {
    if (c.fingerprint.includes('.')) return c;
    const step = prior?.steps.find(s => s.id === id);
    const was = prior && step ? consentFingerprint(prior, step) : '';
    return { ...c, fingerprint: was.startsWith(`${c.fingerprint}.`) ? was : `${c.fingerprint}.unknown` };
  };
  for (const owner of owners) {
    const steps = await readStepConsents(ctx.storage, ctx.config.nodeId, where, workflow, owner);
    if (!Object.values(steps).some(c => !c.fingerprint.includes('.'))) continue;
    await write(ctx, owner, where, workflow, cur => ({ ...cur, steps: Object.fromEntries(Object.entries(cur.steps).map(([id, c]) => [id, complete(id, c)])) }));
  }
}

const entryFor = (def: WorkflowDef, step: WorkflowStep): Pick<StepConsent, 'fingerprint' | 'kind' | 'agent'> => ({
  fingerprint: consentFingerprint(def, step),
  kind: consentKindOf(step) ?? 'agent',
  ...(typeof step.agent === 'string' && consentKindOf(step) === 'agent' ? { agent: step.agent } : {}),
});

/** What the member chose that outlives one answer: the daily limit, with the day's count. */
const limitOf = (c: StepConsent | undefined): Pick<StepConsent, 'perDay' | 'used'> =>
  (c?.perDay ? { perDay: c.perDay, ...(c.used ? { used: c.used } : {}) } : {});

const expiryOf = (days: number | undefined): { expires?: string } =>
  (days && days > 0 ? { expires: new Date(Date.now() + days * 86_400_000).toISOString() } : {});

/**
 * The member allows a step without a request: the member who publishes the workflow allows their
 * own steps by publishing, and a member may allow again a step they declined or withdrew.
 */
export async function allowStepDirect(ctx: Ctx, owner: string, def: WorkflowDef, scope: WorkflowScope, step: WorkflowStep, opts: { days?: number } = {}): Promise<void> {
  const now = new Date().toISOString();
  await write(ctx, owner, scope, scope.id, cur => ({
    ...cur, steps: { ...cur.steps, [step.id]: { ...entryFor(def, step), ...limitOf(cur.steps[step.id]), allowedAt: now, ...expiryOf(opts.days) } },
  }));
}

const words = (def: WorkflowDef, step: WorkflowStep): { title: string; step: string } => {
  const loc = (v: unknown): string => (typeof v === 'string' ? v : v && typeof v === 'object' ? String(Object.values(v as Record<string, unknown>).find(x => typeof x === 'string' && x) ?? '') : '');
  return { title: loc(def.title) || (def.scope?.id ?? def.id), step: loc(step.description) || step.id };
};

/**
 * What the consent request says: what the member allows, why they are asked, and the locale key with its
 * variables. A fan-out step (for_each) says that it runs once per item of its list, at most `max` times
 * per run, in its own keys (`approval_workflow_step_*_each`), since one consent covers every branch. A step inside
 * a loop says the most rounds of one run (`_rounds`); a fan-out inside a loop counts them into its `max`.
 */
export function consentWords(def: WorkflowDef, step: WorkflowStep, kind: 'agent' | 'ai', who: string): {
  asks: string; why: string; i18n: { key: string; vars: Record<string, string> };
} {
  const { title, step: stepName } = words(def, step);
  const agent = typeof step.agent === 'string' ? step.agent : '';
  const fe = step.for_each;
  const list = fe ? (fe.from_key ?? `{${fe.from_var ?? ''}}`) : '';
  const rounds = consentRounds(def, step);
  const most = String((fe?.max ?? 1) * rounds);
  const each = fe ? `, once per item of ${list}${rounds > 1 ? ' in each round of its loop' : ''}, at most ${most} times per run`
    : rounds > 1 ? `, again in each round of its loop, at most ${most} times per run` : '';
  const asks = kind === 'agent'
    ? `let your agent ${agent} do the step "${stepName}" of the workspace workflow "${title}" in your name${each}`
    : `let the step "${stepName}" of the workspace workflow "${title}" run on your AI account, at your cost${each}`;
  const runs = each ? ` The step runs${each.slice(1)}, and this one consent covers every ${fe ? 'item' : 'round'}.` : '';
  const why = kind === 'agent'
    ? `${who} published this workflow and named your agent ${agent} for the step.${runs} The agent works with its own permissions and in your name, and its model use is yours. If you do not allow it, the step waits for a doer and the workflow's other steps go on.`
    : `${who} published this workflow and named you for this step.${runs} The model call runs with your AI settings and is paid from your AI allowance or your key. If you do not allow it, the step waits for a doer and nothing is spent.`;
  const key = `${kind === 'ai' ? 'approval_workflow_step_ai' : 'approval_workflow_step_agent'}${fe ? '_each' : rounds > 1 ? '_rounds' : ''}`;
  return { asks, why, i18n: { key, vars: { publisher: who, workflow: title, step: stepName, agent, ...(fe ? { list } : {}), ...(each ? { max: most } : {}) } } };
}

/**
 * Ask the member a step names to allow it, unless they already allowed this very step or are
 * already asked about it. Returns the state the step is left in. `before` is the version installed until
 * now, so that the request shows an instruction that changed beside the earlier one.
 */
export async function requestStepConsent(
  ctx: Ctx, def: WorkflowDef, step: WorkflowStep, requester: PublishRequester, publisher: string, before?: WorkflowDef | null,
): Promise<{ state: ConsentState; requestId?: string }> {
  const scope = def.scope;
  const owner = step.by?.owner;
  const kind = consentKindOf(step);
  if (!scope || !owner || !kind) return { state: 'none' };
  const fingerprint = consentFingerprint(def, step);
  const current = (await readStepConsents(ctx.storage, ctx.config.nodeId, scope, scope.id, owner))[step.id];
  const state = consentStateOf(current, fingerprint);
  if (state === 'allowed') return { state };
  if (current?.waiting && current.fingerprint === fingerprint) {
    const request = await readPublishRequest(ctx.storage, ghiiOf(owner, ctx.config.nodeId), current.waiting.requestId);
    if (request && effectiveState(request) === 'awaiting_owner') return { state: 'waiting', requestId: request.id };
  }
  const { title, step: stepName } = words(def, step);
  const who = publisher;
  const agent = typeof step.agent === 'string' ? step.agent : '';
  const { asks, why, i18n } = consentWords(def, step, kind, who);
  const member = ghiiOf(owner, ctx.config.nodeId);
  // The English sentences go to the member's AI with `why`; the notice has them in the member's language.
  const details = consentDetails(createT(await recipientLocale(ctx.storage, member)), def, step, before);
  const filed = await fileAsk(ctx, owner, requester, {
    kind: WORKFLOW_STEP_KIND,
    target: { organism: scope.organism, ws: scope.ws, workflow: scope.id, step: step.id, fingerprint, kind, ...(agent ? { agent } : {}) },
    title: `the step "${stepName}" of the workspace workflow "${title}"`,
    name: stepName,
    change: { field: 'workflow.step.doer', from: null, to: 'allowed' },
    approval: {
      approver: 'owner', asks, why: `${why} ${consentDetails(createT('en'), def, step, before)}`.trim(),
      approve_scope: kind === 'ai' ? 'ai:use' : 'work:request',
      i18n: { key: i18n.key, vars: { ...i18n.vars, details } },
    },
  });
  if (!filed.ok) {
    logger.warn(`workspace workflow "${scope.id}": ${owner} could not be asked to allow step "${step.id}"`, { code: filed.code, message: filed.message });
    return { state };
  }
  const requestId = filed.request.id;
  await write(ctx, owner, scope, scope.id, cur => ({
    ...cur, steps: { ...cur.steps, [step.id]: { ...entryFor(def, step), ...limitOf(cur.steps[step.id]), waiting: { requestId, at: new Date().toISOString() }, requestedBy: who } },
  }));
  return { state: 'waiting', requestId };
}

interface StepTarget { organism: string; ws: string; workflow: string; step: string; fingerprint: string }

const targetOf = (request: PublishRequest): StepTarget | null => {
  const t = request.target;
  const s = (k: string): string => (typeof t[k] === 'string' ? t[k] as string : '');
  const out = { organism: s('organism'), ws: s('ws'), workflow: s('workflow'), step: s('step'), fingerprint: s('fingerprint') };
  return Object.values(out).every(Boolean) ? out : null;
};

/** The member approved the request: the step is allowed as it was asked, when it still waits for this answer. */
export async function allowRequestedStep(ctx: Ctx, ownerGhii: string, request: PublishRequest): Promise<boolean> {
  const t = targetOf(request);
  if (!t) return false;
  let changed = false;
  await write(ctx, localAccountName(ownerGhii), t, t.workflow, cur => {
    const c = cur.steps[t.step];
    if (!c || !coversStep(t.fingerprint, c.fingerprint) || c.waiting?.requestId !== request.id) return UNCHANGED;
    changed = true;
    const next: StepConsent = { fingerprint: c.fingerprint, kind: c.kind, ...(c.agent ? { agent: c.agent } : {}), ...(c.requestedBy ? { requestedBy: c.requestedBy } : {}), ...limitOf(c), allowedAt: new Date().toISOString() };
    return { ...cur, steps: { ...cur.steps, [t.step]: next } };
  });
  return changed;
}

type AllowedListener = (where: TeamWhere, workflow: string) => void;
// process-local: a consent allowed on another process does not wake this engine; the step starts on its next pass.
const allowedListeners = new Set<AllowedListener>();

/** The engine listens here, to start a step that waited for this consent without waiting for its next pass. */
export function onStepAllowed(fn: AllowedListener): () => void {
  allowedListeners.add(fn);
  return () => { allowedListeners.delete(fn); };
}

/** Tell the listeners in this process that a step of this workflow was allowed. */
export function stepAllowedNotice(at: PublishRequest | (TeamWhere & { workflow: string })): void {
  const t = 'target' in at ? targetOf(at) : at;
  if (!t) return;
  for (const fn of allowedListeners) {
    try { fn({ organism: t.organism, ws: t.ws }, t.workflow); }
    catch (err) { logger.warn('workflow consent: a listener of an allowed step failed', { error: String(err) }); }
  }
}

/** The member declined the request: the step stays without a doer, and the entry says so. */
export async function declineRequestedStep(ctx: Ctx, ownerGhii: string, request: PublishRequest): Promise<void> {
  const t = targetOf(request);
  if (!t) return;
  await write(ctx, localAccountName(ownerGhii), t, t.workflow, cur => {
    const c = cur.steps[t.step];
    if (!c || c.waiting?.requestId !== request.id) return UNCHANGED;
    const next: StepConsent = { fingerprint: c.fingerprint, kind: c.kind, ...(c.agent ? { agent: c.agent } : {}), ...(c.requestedBy ? { requestedBy: c.requestedBy } : {}), ...limitOf(c), declinedAt: new Date().toISOString() };
    return { ...cur, steps: { ...cur.steps, [t.step]: next } };
  });
}

/** The member takes a consent back. Returns false when there was none in force. */
export async function withdrawStepConsent(ctx: Ctx, owner: string, where: TeamWhere, workflow: string, stepId: string): Promise<boolean> {
  let changed = false;
  await write(ctx, owner, where, workflow, cur => {
    const c = cur.steps[stepId];
    if (!c || !c.allowedAt || c.withdrawnAt) return UNCHANGED;
    changed = true;
    return { ...cur, steps: { ...cur.steps, [stepId]: { ...c, withdrawnAt: new Date().toISOString() } } };
  });
  return changed;
}

/** Give an allowed consent an end date, as the member chose when allowing. */
export async function setConsentExpiry(ctx: Ctx, owner: string, where: TeamWhere, workflow: string, stepId: string, days: number): Promise<void> {
  await write(ctx, owner, where, workflow, cur => {
    const c = cur.steps[stepId];
    if (!c?.allowedAt) return UNCHANGED;
    return { ...cur, steps: { ...cur.steps, [stepId]: { ...c, ...expiryOf(days) } } };
  });
}

/** Set the member's daily limit on a step they were asked about or allowed; 0 takes it off. The day's count stays. */
export async function setDailyLimit(ctx: Ctx, owner: string, where: TeamWhere, workflow: string, stepId: string, perDay: number): Promise<void> {
  await write(ctx, owner, where, workflow, cur => {
    const c = cur.steps[stepId];
    if (!c) return UNCHANGED;
    const next: StepConsent = { ...c };
    if (perDay > 0) next.perDay = perDay;
    else { delete next.perDay; delete next.used; }
    return { ...cur, steps: { ...cur.steps, [stepId]: next } };
  });
}

/**
 * Count starts of a step on the member's consent, on the record's version. `next` answers the day's new
 * count, `full` when the day has no room, or null when there is no limit; only a count writes.
 */
export async function countStepStarts(
  ctx: Ctx, owner: string, scope: WorkflowScope, stepId: string, next: (c: StepConsent) => NonNullable<StepConsent['used']> | 'full' | null,
): Promise<'counted' | 'full' | 'no-limit'> {
  let out: 'counted' | 'full' | 'no-limit' = 'no-limit';
  await write(ctx, owner, scope, scope.id, cur => {
    const c = cur.steps[stepId];
    const used = c ? next(c) : null;
    if (!c || !used || used === 'full') { out = used === 'full' ? 'full' : 'no-limit'; return UNCHANGED; }
    out = 'counted';
    return { ...cur, steps: { ...cur.steps, [stepId]: { ...c, used } } };
  });
  return out;
}

/**
 * A workspace workflow is gone (deleted, or its workspace or organism deleted): every member's consent
 * record for it goes, and every request to allow one of its steps that still waits is settled
 * `outdated`, so the member's lists name no workflow that does not exist. `ws` null is every workspace
 * of the organism; `workflow` null is every workflow of the workspace. The records live in each
 * member's own keyspace and are found through the organism's members, whatever their status now, as a
 * member who left may still hold one. Best-effort per member: one failure is logged and the rest go on.
 */
export async function dropWorkflowConsents(ctx: Ctx, organism: string, ws: string | null, workflow: string | null): Promise<void> {
  const { storage } = ctx;
  // A key is an exact family only with the workflow named: a prefix would also take a sibling id that
  // starts with the same letters (`tiliointi` and `tiliointi-maksaja`). Without it the prefix ends at a dot.
  if (!ws || !workflow) await storage.deleteMemoryByPrefix(`${WORKFLOW_CONSENT_PREFIX}${organism}.${ws ? `${ws}.` : ''}`);
  const where: Record<string, string> = { organism, ...(ws ? { ws } : {}), ...(workflow ? { workflow } : {}) };
  for (const m of await storage.listMembers(organism)) {
    // A membership names the account, and the consent lives in the account's keyspace, `<name>@<node>`.
    const member = ghiiOf(localAccountName(m.ghii), ctx.config.nodeId);
    try {
      // The record's family (the key and its `.version.N` copies), never a sibling workflow's key.
      if (ws && workflow) await storage.deleteMemorySubtree(member, consentKey({ organism, ws }, workflow));
      await settleRequestsForRemovedTarget(ctx, member, WORKFLOW_STEP_KIND, where, workflow ? `The workflow ${workflow}` : 'The workflow');
    } catch (err) {
      logger.warn(`workspace workflow ${organism}/${ws ?? '*'}/${workflow ?? '*'}: a member's consent was not removed`, { member, error: String(err) });
    }
  }
}

/**
 * The member removed their agent `agent`: every consent for a step that agent does goes, in every
 * workspace workflow, with the requests that still wait (services/agent/internal/forget-agent-grants.ts). A new
 * agent of the same name does the step after the member allows it, as for any other agent.
 */
export async function forgetAgentStepConsents(ctx: Ctx, memberGhii: string, agent: { name: string; gaii: string }): Promise<void> {
  const theirs = (c: StepConsent) => c.kind === 'agent' && c.agent === agent.name;
  for (const c of await listMyStepConsents(ctx.storage, memberGhii)) {
    if (!theirs(c)) continue;
    await write(ctx, localAccountName(memberGhii), { organism: c.organism, ws: c.ws }, c.workflow, cur => {
      const steps = Object.fromEntries(Object.entries(cur.steps).filter(([, s]) => !theirs(s)));
      return Object.keys(steps).length === Object.keys(cur.steps).length ? UNCHANGED : { ...cur, steps };
    });
  }
  await settleRequestsForRemovedAgent(ctx, memberGhii, WORKFLOW_STEP_KIND, { kind: 'agent', agent: agent.name }, `The agent ${agent.name}`, agent.gaii);
}

export interface MyStepConsent extends StepConsent { organism: string; ws: string; workflow: string; step: string }

/** Every consent entry the member holds, across workspaces: what they allowed, were asked, declined or withdrew. */
export async function listMyStepConsents(storage: Storage, ownerGhii: string): Promise<MyStepConsent[]> {
  const recs = await storage.listMemory(ownerGhii, { prefix: WORKFLOW_CONSENT_PREFIX });
  const out: MyStepConsent[] = [];
  for (const r of recs) {
    const v = r.value as Partial<ConsentRecord> | null;
    if (!v || typeof v.organism !== 'string' || typeof v.ws !== 'string' || typeof v.workflow !== 'string') continue;
    for (const [step, c] of Object.entries(v.steps ?? {})) out.push({ ...c, organism: v.organism, ws: v.ws, workflow: v.workflow, step });
  }
  return out;
}
