/**
 * @file src/services/usage-watch/steps.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What the usage watch does about a finding (E1 to E7, F9). In live mode, with the
 *   watch's part `act` running, a new finding gets the steps the step policy names (steps-policy.ts):
 *   a step in usage_watch.auto_steps holds at once, every other is proposed to the operator. In
 *   shadow mode nothing is taken; the finding lists what would have been (A6).
 *
 *   ONE PATH FOR EVERY STEP (E7). Taking, approving, declining, lifting and the end of a step's time
 *   all go through this file, and each is written to the steps record, the operator's log, the
 *   security export (`finding` with act `step`) and, for a step on a person's account, the person's
 *   own account feed and notifications.
 *
 *   WHAT A STEP NEVER DOES (E3, E5). No step deletes anything or ends an account. `suspend` keeps
 *   reading and exporting open and is never taken by the watch itself. A network block refuses only
 *   requests without a valid sign-in. An operator's account is never the target of a step on an
 *   account. Switching the watch off, or its part `act`, releases every hold at once
 *   (steps-enforce.ts); the record stays.
 *
 *   THE PERSON IS TOLD (E6). A step on an account tells its holder what was done, why in plain words,
 *   until when, and that they can ask for it to be looked at again; the operator may hold the notice
 *   back for at most seven days while a case is open, and the account feed waits with it. The
 *   person's request reaches every operator. A step that ended while its notice was held back is told
 *   when that time comes.
 *
 *   A STEP IS ACTIVE ONLY WHEN IT HOLDS. A stop whose agent could not be stopped waits again with the
 *   reason on it (`problem`), and the caller reads the refusal. A target is written in the form the
 *   checks compare (steps-target.ts), and one that names nobody is refused.
 * @structure configureSteps · plannedSteps · stepsForFinding · takeStep · decideStep · requestReview ·
 *   listSteps · stepsOfPerson · sweepSteps
 * @version-history
 *   v1.1.3 — 2026-12-25 — configureSteps receives setAgentStopped in place of a run-time import (import cycle).
 *   v1.1.2 — 2026-12-25 — The notice of a step opens the Data Wallet; its link named no page.
 *   v1.1.1 — 2026-12-23 — The end of a stop step starts the agent only while the step still holds the stop
 *     (change-prover, security review portion 49).
 *   v1.1.0 — 2026-12-23 — Security review portion 49: a stop that did not stop is not active
 *     (F-d4b464b9bb); a step the full record has no room for is refused with STEPS_FULL
 *     (F-b2fa4dd853); a target is normalised (F-acdeebf3c2); a delay is written only with the approval
 *     it belongs to (F-7a2c4e2440) and a held-back notice goes out also after the step ended
 *     (F-d13099fa5a); an agent starts when no step and no stop of its owner holds it; a finding says why
 *     a step was not taken; a block and a slow step take the network the rule counted by
 *     (F-7950345ec3); the watch's own proposals send at most PROPOSAL_NOTICES_PER_HOUR notices an hour
 *     (F-a3df5233ff).
 *   v1.0.0 — 2026-12-17 — Initial (wish-k-yt-n-valvonta-demonodella-hy-kk-v-n-ja-haitallisen-k-yt-n-, slice 5).
 *   v1.0.1 — 2026-12-17 — The end of a stop_agent starts the agent only when the step's stop still holds it; an actor must belong to the step's account.
 */
import { randomBytes } from 'node:crypto';
import type { AimeatConfig } from '../../config-types.js';
import { usageWatchPartsOn } from '../../config/usage-watch.js';
import type { Storage } from '../../storage/interface.js';
import { ownerGhiiOf } from '../../utils/gaii.js';
import { logger } from '../../utils/logger.js';
import { recordAccountEvent } from '../account/events.js';
import type { setAgentStopped } from '../agent/stop.js';
import { stopIsOwners } from '../agent-record/stop-rules.js';
import { siemEmit } from '../siem/siem-export.js';
import { notify } from '../notify.js';
import { recordOperatorNodeAct } from '../operator-record/access-audit.js';
import { listOperatorGhiis } from '../operators.js';
import { rateBuckets } from '../rate-buckets.js';
import { UNCHANGED } from '../record-cas.js';
import { updateFinding } from './findings-store.js';
import { autoStepsOf, isLoopbackNetwork, stepPolicyOf, stepsFor } from './steps-policy.js';
import { holds, MAX_STEPS, personOf, readSteps, startStepsSync, stopperOf, stopStepOn, writeSteps } from '../usage-watch-record/steps-store.js';
import { normalTarget } from './internal/steps-target.js';
import { NEVER_AUTOMATIC, STEP_KINDS, type StepKind, type StepPolicyItem, type WatchFinding, type WatchStep } from '../usage-watch-record/types.js';

/** The one implementation that stops and starts an agent (../agent/stop.ts). */
export type SetAgentStopped = typeof setAgentStopped;
type Deps = { config: AimeatConfig; storage: Storage; setAgentStopped: SetAgentStopped };
// process-local: every process binds the same config, storage and stop function at boot.
let deps: Deps | null = null;

const MAX_DEFER_HOURS = 24 * 7;
/** The most steps the watch holds by itself; the rest of the record is kept for the operator's own (F-b2fa4dd853). */
const MAX_BY_WATCH = 800;

/**
 * Bind what the steps act with. The stop function is handed in, because an import of ../agent/stop.ts
 * here closes an import cycle through the content risk check; it is required, so a caller that does
 * not hand it in does not compile.
 */
export function configureSteps(config: AimeatConfig, storage: Storage, stopAgent: SetAgentStopped): void {
  deps = { config, storage, setAgentStopped: stopAgent };
  startStepsSync(storage, config.nodeId, steps => { void sweepSteps(steps); });
}

const newStepId = () => `uws-${Date.now().toString(36)}-${randomBytes(4).toString('hex')}`;
const iso = (ms: number) => new Date(ms).toISOString();

// Every write is on the record's version; one after another, the steps of a burst of findings do not use
// up each other's attempts, which lost them.
// process-local: the order of this process's own steps; a second process's writes meet the version.
let taking: Promise<unknown> = Promise.resolve();

/** The steps the policy names for a finding, and whether each is taken by itself. */
export function plannedSteps(config: Pick<AimeatConfig, 'usageWatchStepPolicy' | 'usageWatchAutoSteps'>, f: WatchFinding): Array<{ row: StepPolicyItem; auto: boolean }> {
  const auto = autoStepsOf(config.usageWatchAutoSteps);
  return stepsFor(f, stepPolicyOf(config.usageWatchStepPolicy)).map(row => ({ row, auto: auto.has(row.step) && !NEVER_AUTOMATIC.has(row.step) }));
}

/** What a step of this kind holds, read from the finding. */
function targetOf(kind: StepKind, f: WatchFinding, row: StepPolicyItem): WatchStep['target'] {
  // The network the rule counted by, when it counted by one: for IPv6 that is the caller's /64 network.
  const source = f.group.source || (!f.actor && f.group.who) || f.source;
  switch (kind) {
    case 'block_source': return { source };
    case 'slow': return f.owner ? { account: f.owner } : { source };
    case 'block_action': return { account: f.owner, act: row.act ?? '' };
    case 'stop_agent': return { actor: f.actor, account: f.owner };
    case 'suspend': return { account: f.owner };
    default: return { ...(f.source ? { source: f.source } : {}), ...(f.owner ? { account: f.owner } : {}), ...(f.actor ? { actor: f.actor } : {}) };
  }
}

/**
 * The steps of a new finding: in live mode with the part `act`, each planned step gets an id here and
 * is taken or proposed in the background; otherwise the finding only lists what would be done.
 */
export function stepsForFinding(config: AimeatConfig, f: WatchFinding): WatchFinding['steps'] {
  const planned = plannedSteps(config, f);
  if (!planned.length) return undefined;
  const acting = f.mode === 'live' && config.usageWatchMode === 'live' && usageWatchPartsOn(config).has('act');
  return planned.map(({ row, auto }) => {
    if (!acting) return { kind: row.step, auto, hours: row.hours };
    const id = newStepId();
    taking = taking.then(() => takeStep({
      id, kind: row.step, target: targetOf(row.step, f, row), finding: f.id, rule: f.rule, reason: f.reason,
      hours: row.hours, delay_ms: row.delay_ms, by: 'watch', via: 'policy', hold: auto,
    })).then(r => (r.ok || r.waits ? undefined : sayRefused(f, id, r.message)))
      .catch(err => logger.warn('usage-watch: a step could not be taken', { finding: f.id, step: row.step, error: String(err) }));
    return { kind: row.step, auto, hours: row.hours, step: id };
  });
}

/** A step that was refused is in no record: its finding says why, in place of an id that leads nowhere. */
async function sayRefused(f: WatchFinding, id: string, message: string): Promise<void> {
  const d = deps;
  if (!d) return;
  const without = (steps: WatchFinding['steps']) => steps?.map(s => (s.step === id ? { kind: s.kind, auto: s.auto, hours: s.hours, refused: message.slice(0, 300) } : s));
  // The watch goes on writing the finding it holds in memory, so that one is changed as well as the stored one.
  f.steps?.splice(0, f.steps.length, ...(without(f.steps) ?? []));
  await updateFinding(d.storage, d.config.nodeId, d.config.usageWatchRetentionDays, f.id, x => ({ ...x, steps: without(x.steps) }));
}

/** A target as a caller sent it: only its four text fields are read, each trimmed and bounded. */
function targetFrom(raw: unknown): WatchStep['target'] {
  const t = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  const s = (k: string) => (typeof t[k] === 'string' && (t[k] as string).trim() ? (t[k] as string).trim().slice(0, 300) : undefined);
  const out: WatchStep['target'] = {};
  for (const k of ['source', 'account', 'actor', 'act'] as const) { const v = s(k); if (v) out[k] = v; }
  return out;
}

export interface TakeInput {
  id?: string;
  kind: StepKind;
  target: WatchStep['target'] | Record<string, unknown>;
  finding?: string;
  rule?: string;
  reason: string;
  hours: number;
  delay_ms?: number;
  /** The principal that took or asked for it, or `watch`. */
  by: string;
  via: WatchStep['via'];
  /** true: it holds at once; false: it waits for the operator's approval. */
  hold: boolean;
  /** Hold the person's notice back this many hours (at most seven days). */
  defer_hours?: number;
}

/** `waits`: the step did not come to hold, and is in the record waiting for the operator with the reason. */
export type StepAnswer = { ok: true; step: WatchStep } | { ok: false; status: number; code: string; message: string; waits?: true };

const refuse = (status: number, code: string, message: string): StepAnswer => ({ ok: false, status, code, message });

/** What is wrong with a step's input, or null. */
async function inputProblem(d: Deps, i: TakeInput & { target: WatchStep['target'] }): Promise<string | null> {
  if (!STEP_KINDS.includes(i.kind)) return `kind is one of ${STEP_KINDS.join(', ')}`;
  if (!Number.isInteger(i.hours) || i.hours < 0 || i.hours > 24 * 30) return 'hours is a whole number from 0 to 720';
  if (i.defer_hours !== undefined && (!Number.isInteger(i.defer_hours) || i.defer_hours < 0 || i.defer_hours > MAX_DEFER_HOURS)) return `defer_hours is 0 to ${MAX_DEFER_HOURS}`;
  const t = i.target ?? {};
  if (i.kind === 'block_source' && !t.source) return 'a block_source names target.source, a network such as 198.51.100.0/24';
  if ((i.kind === 'suspend' || i.kind === 'block_action') && !t.account) return `a ${i.kind} names target.account`;
  if (i.kind === 'block_action' && !t.act?.trim()) return 'a block_action names target.act: an MCP tool name or METHOD /path-prefix';
  if (i.kind === 'stop_agent' && !(t.actor && t.actor.includes('#'))) return 'a stop_agent names target.actor, the agent';
  if (i.kind === 'slow' && !t.account && !t.source) return 'a slow names target.account or target.source';
  if ((i.kind === 'block_source' || i.kind === 'slow') && isLoopbackNetwork(t.source)) {
    return 'the network is the node\'s own loopback: behind a proxy the node does not trust, every caller comes from it. Set AIMEAT_TRUST_PROXY so the watch sees the real address';
  }
  // A step holds one account: an agent it names is one of that account's own, so a step written on
  // one person cannot hold another person's agent.
  if (t.account && t.actor && t.actor.includes('#') && ownerGhiiOf(t.actor) !== t.account) {
    return 'target.actor is not an agent of target.account: name the agent\'s own account, or the agent alone';
  }
  // An operator's account is never limited by the watch: the people who could lift a step would be
  // the ones it holds.
  const account = t.account || (t.actor ? ownerGhiiOf(t.actor) : '');
  if (account && i.kind !== 'mark') {
    const operators = await listOperatorGhiis(d.storage, d.config);
    if (operators.includes(account)) return 'the account is an operator\'s: the watch takes no step on an operator account';
  }
  return null;
}

/** Take a step: it holds at once, or waits as a proposal. */
export async function takeStep(i: TakeInput): Promise<StepAnswer> {
  const d = deps;
  if (!d) return refuse(503, 'NOT_READY', 'The usage watch has not started.');
  const target = await normalTarget(d.storage, d.config.nodeId, i.kind, targetFrom(i.target));
  if (typeof target === 'string') return refuse(400, 'INVALID_INPUT', target);
  const problem = await inputProblem(d, { ...i, target });
  if (problem) return refuse(400, 'INVALID_INPUT', problem);
  if (!i.reason.trim()) return refuse(400, 'INVALID_INPUT', 'reason says why, in plain words the person can read');
  const now = Date.now();
  const step: WatchStep = {
    id: i.id ?? newStepId(), kind: i.kind, status: 'proposed', target,
    ...(i.finding ? { finding: i.finding } : {}), ...(i.rule ? { rule: i.rule } : {}),
    reason: i.reason.slice(0, 500), by: i.by, via: i.via, created_at: iso(now), hours: i.hours,
    ...(i.delay_ms ? { delay_ms: i.delay_ms } : {}),
    ...(i.defer_hours ? { notify_after: iso(now + i.defer_hours * 3_600_000) } : {}),
  };
  const own = i.via === 'policy' && i.hold && i.kind !== 'mark';
  const written = await writeSteps(d.storage, d.config.nodeId, cur => (own && cur.filter(s => holds(s, now)).length >= MAX_BY_WATCH ? UNCHANGED : [...cur, step]));
  if (!written.some(s => s.id === step.id)) {
    logger.warn('usage-watch: a step was not taken, the record of steps is full', { kind: step.kind, by: i.by, finding: i.finding });
    return refuse(409, 'STEPS_FULL', own
      ? `${MAX_BY_WATCH} steps hold now, the most the watch takes by itself. An operator can still take this step; lift the steps that are no longer needed.`
      : `The record holds ${MAX_STEPS} steps and all of them hold now, so this step was not taken. Lift a step that is no longer needed, then take this one again.`);
  }
  logStep(d, step, 'proposed', i.by);
  if (!i.hold) {
    await tellOperators(d, step, 'proposed');
    return { ok: true, step };
  }
  return activate(d, step.id, i.by);
}

/**
 * Change one step on the record's version. `change` answers the step's new form, or null to leave it as
 * it is; it is asked again when another process wrote first, and only its last answer counts.
 */
async function changeStep(d: Deps, id: string, change: (s: WatchStep) => WatchStep | null): Promise<{ before: WatchStep; after: WatchStep } | null> {
  let out: { before: WatchStep; after: WatchStep } | null = null;
  await writeSteps(d.storage, d.config.nodeId, cur => {
    out = null;
    const before = cur.find(x => x.id === id);
    const after = before ? change(before) : null;
    if (!before || !after) return UNCHANGED;
    out = { before, after };
    return cur.map(x => (x.id === id ? after : x));
  });
  return out;
}

/** Stop the agent of a stop step. Null when it is stopped, otherwise why it is not. */
async function stopFor(d: Deps, step: WatchStep, by: string): Promise<{ code: string; message: string } | null> {
  if (step.kind !== 'stop_agent' || !step.target.actor) return null;
  const agent = await d.storage.getAgent(step.target.actor);
  if (!agent?.owner) return { code: 'AGENT_NOT_FOUND', message: `No agent on this node has the name ${step.target.actor}.` };
  const out = await d.setAgentStopped(d, agent.owner, stopperOf(d.config.nodeId, by), step.target.actor, true);
  return out.ok ? null : { code: out.code, message: out.message };
}

/**
 * Start the agent of a stop step that ended, when nothing else holds it: an agent its owner stopped,
 * before the step or during it, stays stopped (starting it is the person's own press), and so does one
 * another stop step holds.
 */
async function startAfter(d: Deps, step: WatchStep, by: string): Promise<void> {
  if (step.kind !== 'stop_agent' || !step.target.actor) return;
  const gaii = step.target.actor;
  const agent = await d.storage.getAgent(gaii);
  if (!agent?.owner || !agent.stoppedAt || stopIsOwners(agent) || await stopStepOn(d.storage, d.config.nodeId, gaii)) return;
  const out = await d.setAgentStopped(d, agent.owner, stopperOf(d.config.nodeId, by), gaii, false, { ifStoppedBy: agent.stoppedBy ?? undefined });
  if (!out.ok) { logger.warn('usage-watch: the agent could not be started again', { step: step.id, code: out.code }); return; }
  // A step taken on the same agent between the read and the start found it stopped and wrote nothing.
  const other = await stopStepOn(d.storage, d.config.nodeId, gaii);
  if (other) await stopFor(d, other, other.activated_by ?? 'watch');
}

/** Make a proposed step hold: its time starts now, and so does the delay an approval gives its notice. */
async function activate(d: Deps, id: string, by: string, deferHours = 0): Promise<StepAnswer> {
  const now = Date.now();
  const made = await changeStep(d, id, s => (s.status !== 'proposed' ? null : {
    ...s, problem: undefined, status: 'active', activated_at: iso(now), activated_by: by,
    ...(s.hours ? { until: iso(now + s.hours * 3_600_000) } : {}),
    ...(deferHours ? { notify_after: iso(now + deferHours * 3_600_000) } : {}),
  }));
  if (!made) return refuse(409, 'CONFLICT', 'The step is not waiting for approval.');
  const step = made.after;
  const problem = await stopFor(d, step, by);
  if (problem) {
    // It holds nothing, so it is not active: it waits as before, with the reason on it (F-d4b464b9bb).
    const back = await changeStep(d, id, s => (s.status === 'active' && s.activated_at === step.activated_at ? { ...made.before, problem: { ...problem, at: iso(Date.now()) } } : null));
    logStep(d, back?.after ?? step, 'not_stopped', by);
    logger.warn('usage-watch: the agent could not be stopped; the step waits again', { step: id, code: problem.code });
    if (by === 'watch' && back) await tellOperators(d, back.after, 'proposed');
    return { ok: false, status: 409, code: problem.code, message: `The step does not hold: ${problem.message} It waits for a decision again.`, waits: true };
  }
  logStep(d, step, 'activated', by);
  await tellPerson(d, step, 'started');
  return { ok: true, step };
}

/** End a step that holds: lifted by a person, or its time ran out. */
async function end(d: Deps, id: string, by: string, status: 'lifted' | 'expired' | 'declined'): Promise<StepAnswer> {
  const now = iso(Date.now());
  const done = await changeStep(d, id, s => (s.status !== (status === 'declined' ? 'proposed' : 'active') ? null : { ...s, status, ended_at: now, ended_by: by }));
  if (!done) return refuse(409, 'CONFLICT', status === 'declined' ? 'The step is not waiting for approval.' : 'The step does not hold now.');
  const step = done.after;
  const held = done.before.status === 'active';
  if (held) await startAfter(d, step, by);
  logStep(d, step, status, by);
  if (held) await tellPerson(d, step, 'ended');
  return { ok: true, step };
}

/** An operator's decision on a step: approve or decline a proposal, lift one that holds. */
export async function decideStep(id: string, decision: unknown, by: string, opts: { defer_hours?: number } = {}): Promise<StepAnswer> {
  const d = deps;
  if (!d) return refuse(503, 'NOT_READY', 'The usage watch has not started.');
  if (decision === 'approve') {
    const defer = opts.defer_hours ?? 0;
    if (!Number.isInteger(defer) || defer < 0 || defer > MAX_DEFER_HOURS) return refuse(400, 'INVALID_INPUT', `defer_hours is 0 to ${MAX_DEFER_HOURS}`);
    return activate(d, id, by, defer);
  }
  if (decision === 'decline') return end(d, id, by, 'declined');
  if (decision === 'lift') return end(d, id, by, 'lifted');
  return refuse(400, 'INVALID_INPUT', 'decision is approve, decline or lift');
}

/** The steps on the operator's page: the newest first, filtered by status. */
export async function listSteps(storage: Storage, nodeId: string, status?: string): Promise<WatchStep[]> {
  const all = await readSteps(storage, nodeId);
  const now = Date.now();
  return all
    .map(s => (s.status === 'active' && s.until && Date.parse(s.until) <= now ? { ...s, status: 'expired' as const } : s))
    .filter(s => !status || s.status === status)
    .sort((a, b) => b.created_at.localeCompare(a.created_at));
}

/** Whether a step concerns this person's account or one of their agents. */
const isPersons = (s: WatchStep, ghii: string) => s.target.account === ghii || (!!s.target.actor && ownerGhiiOf(s.target.actor) === ghii);
/** Whether the person has been told of a step (a held-back notice is not told yet). */
const told = (s: WatchStep, now: number) => !!s.activated_at && s.status !== 'proposed' && s.status !== 'declined' && (!s.notify_after || Date.parse(s.notify_after) <= now);

/** The steps a person has been told of: what holds them now and what held them, newest first (E6, G6). */
export async function stepsOfPerson(storage: Storage, nodeId: string, ghii: string): Promise<Array<Pick<WatchStep, 'id' | 'kind' | 'status' | 'reason' | 'created_at' | 'activated_at' | 'until' | 'ended_at' | 'review'> & { act?: string }>> {
  const now = Date.now();
  return (await listSteps(storage, nodeId))
    .filter(s => isPersons(s, ghii) && told(s, now))
    .map(s => ({
      id: s.id, kind: s.kind, status: s.status, reason: s.reason, created_at: s.created_at,
      ...(s.activated_at ? { activated_at: s.activated_at } : {}), ...(s.until ? { until: s.until } : {}),
      ...(s.ended_at ? { ended_at: s.ended_at } : {}), ...(s.review ? { review: s.review } : {}),
      ...(s.target.act ? { act: s.target.act } : {}),
    }));
}

/** The person asks for a step on their account to be looked at again; every operator hears of it. */
export async function requestReview(ghii: string, id: string, note: unknown): Promise<StepAnswer> {
  const d = deps;
  if (!d) return refuse(503, 'NOT_READY', 'The usage watch has not started.');
  if (typeof note !== 'string' || !note.trim()) return refuse(400, 'INVALID_INPUT', 'note says in your words why the step should be looked at again');
  const now = Date.now();
  let waiting = false;
  const done = await changeStep(d, id, s => {
    waiting = false;
    // A step that is not this person's, or not told yet, answers as one that does not exist.
    if (!isPersons(s, ghii) || !told(s, now)) return null;
    waiting = !!s.review && !s.review.answered_at;
    return waiting ? null : { ...s, review: { at: iso(now), by: ghii, note: note.trim().slice(0, 1000) } };
  });
  if (!done) {
    return waiting ? refuse(409, 'ALREADY_REQUESTED', 'You asked for this step to be looked at again; the operator has not answered yet.')
      : refuse(404, 'NOT_FOUND', 'No step on your account has this id.');
  }
  const step = done.after;
  logStep(d, step, 'review_requested', ghii);
  await tellOperators(d, step, 'review');
  return { ok: true, step };
}

/** The operator's answer to a person's review request: written on the step, and the person is told. */
export async function answerReview(id: string, answer: unknown, by: string): Promise<StepAnswer> {
  const d = deps;
  if (!d) return refuse(503, 'NOT_READY', 'The usage watch has not started.');
  if (typeof answer !== 'string' || !answer.trim()) return refuse(400, 'INVALID_INPUT', 'answer says what was decided, in plain words');
  const done = await changeStep(d, id, s => (!s.review || s.review.answered_at ? null
    : { ...s, review: { ...s.review, answered_at: iso(Date.now()), answer: answer.trim().slice(0, 1000) } }));
  if (!done) return refuse(409, 'CONFLICT', 'No open review request on this step.');
  const step = done.after;
  logStep(d, step, 'review_answered', by);
  await tellPerson(d, step, 'answered');
  return { ok: true, step };
}

/**
 * After every read of the record: a step whose time ran out ends (an agent it stopped starts again),
 * and a notice that was held back goes out once its time comes, also for a step that ended meanwhile.
 * A mark and a proposal nobody decided end with the findings they came from, after the retention time.
 * Each is written on the record's version first, so two processes do not both act on it.
 */
export async function sweepSteps(steps: readonly WatchStep[]): Promise<void> {
  const d = deps;
  if (!d) return;
  const now = Date.now();
  const oldest = now - d.config.usageWatchRetentionDays * 86_400_000;
  const stale = (s: WatchStep) => (s.status === 'proposed' || (s.kind === 'mark' && s.status === 'active' && !s.until)) && Date.parse(s.created_at) < oldest;
  if (steps.some(stale)) {
    try {
      // One write for all of them; `ended_by` on each step is the record of it, so the operator's log gets no line per mark.
      await writeSteps(d.storage, d.config.nodeId, cur => (cur.some(stale) ? cur.map(s => (stale(s) ? { ...s, status: 'expired', ended_at: iso(now), ended_by: 'watch' } : s)) : UNCHANGED));
    } catch (err) {
      logger.warn('usage-watch: old marks and proposals could not be ended', { error: String(err) });
    }
  }
  for (const s of steps) {
    const due = !s.notified_at && !!s.notify_after && Date.parse(s.notify_after) <= now;
    try {
      if (s.status === 'active' && s.until && Date.parse(s.until) <= now) await end(d, s.id, 'watch', 'expired');
      else if (s.status === 'active' && due) await tellPerson(d, s, 'started');
      else if (due && s.activated_at && s.ended_at) await tellPerson(d, s, 'past');
    } catch (err) {
      logger.warn('usage-watch: a step could not be swept', { step: s.id, error: String(err) });
    }
  }
}

// ── The record of what was done (E7) and who hears of it (E6) ──

function logStep(d: Deps, s: WatchStep, act: string, by: string): void {
  const operator = by.includes('@') && !by.includes('#') ? by : by.includes('#') ? ownerGhiiOf(by) : `usage-watch@${d.config.nodeId}`;
  recordOperatorNodeAct({
    operatorGhii: operator, actorGaii: by, area: 'usage_watch', action: `step.${act}`,
    meta: { step: s.id, kind: s.kind, ...(s.target.source ? { source: s.target.source } : {}), ...(s.target.account ? { account: s.target.account } : {}), ...(s.target.actor ? { actor: s.target.actor } : {}), ...(s.finding ? { finding: s.finding } : {}) },
  });
  siemEmit('finding', {
    act: 'step', step_act: act, step: s.id, step_kind: s.kind, status: s.status, by, via: s.via,
    ...(s.finding ? { id: s.finding } : {}), ...(s.rule ? { rule: s.rule } : {}),
    ...(s.target.source ? { source: s.target.source } : {}), ...(s.target.account ? { account: s.target.account } : {}),
    ...(s.target.actor ? { actor: s.target.actor } : {}), ...(s.target.act ? { target_act: s.target.act } : {}),
    ...(s.until ? { until: s.until } : {}),
  });
}

const STEP_WORDS: Record<StepKind, string> = {
  mark: 'marked for the operator to look at',
  slow: 'slowed down: each request waits a moment',
  block_action: 'not allowed to do one thing',
  block_source: 'blocked for requests without a sign-in',
  stop_agent: 'one of your agents was stopped',
  suspend: 'limited to reading and exporting your own data',
};

/**
 * The notices of the watch's own proposals one process sends in an hour; the next one says that more
 * wait in the list, and then none until the hour is over (F-a3df5233ff). A step a person or an agent
 * proposed, and a person's request to look again, always send their notice.
 */
export const PROPOSAL_NOTICES_PER_HOUR = 10;
const takeNotice = rateBuckets(3_600_000);

async function tellOperators(d: Deps, s: WatchStep, what: 'proposed' | 'review'): Promise<void> {
  try {
    const left = s.via === 'policy' && what === 'proposed' ? takeNotice(d.config.nodeId, PROPOSAL_NOTICES_PER_HOUR + 1) : null;
    if (left && !left.ok) return;
    const operators = await listOperatorGhiis(d.storage, d.config);
    if (left?.remaining === 0) {
      await Promise.all(operators.map(ghii => notify(d.storage, ghii, {
        type: 'usage_watch_steps_many', title: 'The usage watch proposes many steps',
        body: `The watch has sent ${PROPOSAL_NOTICES_PER_HOUR} notices of proposed steps within an hour. The next steps of this hour send no notice of their own. All of them wait for you in the usage watch on the Security page.`,
        link: '/v1/admin?tab=security', i18n: { key: 'usage_watch_steps_many', vars: { limit: String(PROPOSAL_NOTICES_PER_HOUR) } },
      })));
      return;
    }
    const title = what === 'proposed' ? `The usage watch proposes a step: ${s.kind}` : `A person asks for a step to be looked at again: ${s.kind}`;
    const body = what === 'proposed' ? s.reason : `${s.review?.note ?? ''}`;
    await Promise.all(operators.map(ghii => notify(d.storage, ghii, {
      type: what === 'proposed' ? 'usage_watch_step_proposed' : 'usage_watch_review_requested',
      title, body: body.slice(0, 300), link: '/v1/admin?tab=security',
      i18n: { key: what === 'proposed' ? 'usage_watch_step_proposed' : 'usage_watch_review_requested', vars: { kind: s.kind, reason: s.reason } },
    })));
  } catch (err) {
    logger.warn('usage-watch: the operators could not be told of a step', { step: s.id, error: String(err) });
  }
}

/** Tell the person whose account a step holds: at once, or when the operator's hold-back ends. */
async function tellPerson(d: Deps, s: WatchStep, what: 'started' | 'ended' | 'past' | 'answered'): Promise<void> {
  const ghii = personOf(s);
  if (!ghii) return;
  const now = Date.now();
  if (what === 'started' && s.notify_after && Date.parse(s.notify_after) > now) return;
  if (what === 'ended' && !s.notified_at) return;
  try {
    const first = what === 'started' || what === 'past';
    // The one process that writes notified_at sends the notice, and only while the step is as the notice says.
    if (first && !await changeStep(d, s.id, x => (x.notified_at || (what === 'started') !== (x.status === 'active') ? null : { ...x, notified_at: iso(now) }))) return;
    const stamp = (at?: string) => (at ? `${at.slice(0, 16).replace('T', ' ')} UTC` : '');
    const until = stamp(s.until);
    const [from, to] = [stamp(s.activated_at), stamp(s.ended_at)];
    const title = what === 'started' ? `Your account was ${STEP_WORDS[s.kind]}`
      : what === 'ended' ? `A limit on your account ended: ${s.kind}`
      : what === 'past' ? `A limit held your account and has ended: ${s.kind}` : 'The operator answered your request';
    const body = what === 'answered' ? (s.review?.answer ?? '')
      : `${s.reason}${until && what === 'started' ? ` It holds until ${until}.` : ''}${what === 'past' ? ` It held from ${from} to ${to}. The operator held this notice back until now.` : ''} You can still read and export your own data, and you can ask for this to be looked at again.`;
    await notify(d.storage, ghii, {
      type: `usage_watch_step_${what}`, title, body: body.slice(0, 500), link: '/v1/profile?tab=dataWallet',
      // The started notice says what holds in words of its own per step; the rest are one each.
      i18n: { key: what === 'started' ? `usage_watch_step_started_${s.kind}` : `usage_watch_step_${what}`, vars: { kind: s.kind, until: until || '-', reason: s.reason, answer: s.review?.answer ?? '', ...(what === 'past' ? { from, to } : {}) } },
      ...(first ? { actions: [{ id: 'review', label: 'Ask for review', kind: 'api', method: 'POST', endpoint: `/v1/usage-watch/mine/${encodeURIComponent(s.id)}/review`, body: { note: 'Please look at this again.' }, confirm: true }] } : {}),
    });
    await recordAccountEvent(d.storage, {
      ownerGhii: ghii, kind: 'operator_acted', actorGaii: s.activated_by ?? s.by,
      data: { area: 'usage_watch', action: `step.${what}`, step: s.id, kind: s.kind, ...(s.until ? { until: s.until } : {}) },
      subject: `usage_watch.step.${what}`,
    }, d.config);
  } catch (err) {
    logger.warn('usage-watch: the person could not be told of a step', { step: s.id, error: String(err) });
  }
}
