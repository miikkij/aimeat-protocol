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
 *   person's request reaches every operator.
 * @structure configureSteps · plannedSteps · stepsForFinding · takeStep · decideStep · requestReview ·
 *   listSteps · stepsOfPerson · sweepSteps
 * @version-history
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
import { setAgentStopped } from '../agent/stop.js';
import { siemEmit } from '../node-admin/siem-export.js';
import { notify } from '../notify.js';
import { recordOperatorNodeAct } from '../operator/access-audit.js';
import { listOperatorGhiis } from '../operators.js';
import { UNCHANGED } from '../record-cas.js';
import { autoStepsOf, isLoopbackNetwork, stepPolicyOf, stepsFor } from './steps-policy.js';
import { readSteps, startStepsSync, writeSteps } from './steps-store.js';
import { NEVER_AUTOMATIC, STEP_KINDS, type StepKind, type StepPolicyItem, type WatchFinding, type WatchStep } from './types.js';

type Deps = { config: AimeatConfig; storage: Storage };
// process-local: every process binds the same config and storage at boot.
let deps: Deps | null = null;

const MAX_DEFER_HOURS = 24 * 7;

export function configureSteps(config: AimeatConfig, storage: Storage): void {
  deps = { config, storage };
  startStepsSync(storage, config.nodeId, steps => { void sweepSteps(steps); });
}

const newStepId = () => `uws-${Date.now().toString(36)}-${randomBytes(4).toString('hex')}`;
const iso = (ms: number) => new Date(ms).toISOString();

/** The steps the policy names for a finding, and whether each is taken by itself. */
export function plannedSteps(config: Pick<AimeatConfig, 'usageWatchStepPolicy' | 'usageWatchAutoSteps'>, f: WatchFinding): Array<{ row: StepPolicyItem; auto: boolean }> {
  const auto = autoStepsOf(config.usageWatchAutoSteps);
  return stepsFor(f, stepPolicyOf(config.usageWatchStepPolicy)).map(row => ({ row, auto: auto.has(row.step) && !NEVER_AUTOMATIC.has(row.step) }));
}

/** What a step of this kind holds, read from the finding. */
function targetOf(kind: StepKind, f: WatchFinding, row: StepPolicyItem): WatchStep['target'] {
  switch (kind) {
    case 'block_source': return { source: f.source };
    case 'slow': return f.owner ? { account: f.owner } : { source: f.source };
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
    void takeStep({
      id, kind: row.step, target: targetOf(row.step, f, row), finding: f.id, rule: f.rule, reason: f.reason,
      hours: row.hours, delay_ms: row.delay_ms, by: 'watch', via: 'policy', hold: auto,
    }).catch(err => logger.warn('usage-watch: a step could not be taken', { finding: f.id, step: row.step, error: String(err) }));
    return { kind: row.step, auto, hours: row.hours, step: id };
  });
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

export type StepAnswer = { ok: true; step: WatchStep } | { ok: false; status: number; code: string; message: string };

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
  const target = targetFrom(i.target);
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
  await writeSteps(d.storage, d.config.nodeId, cur => [...cur, step]);
  logStep(d, step, 'proposed', i.by);
  if (!i.hold) {
    await tellOperators(d, step, 'proposed');
    return { ok: true, step };
  }
  return activate(d, step.id, i.by);
}

/** Whom an agent's record names as the one who stopped it for a step: the operator, or the watch itself. */
const stopperOf = (d: Deps, by: string) => (by === 'watch' ? `usage-watch@${d.config.nodeId}` : by);

/** Make a proposed step hold: its time starts now. */
async function activate(d: Deps, id: string, by: string): Promise<StepAnswer> {
  const now = Date.now();
  let found: WatchStep | null = null;
  await writeSteps(d.storage, d.config.nodeId, cur => {
    const s = cur.find(x => x.id === id);
    if (!s || s.status !== 'proposed') return UNCHANGED;
    found = { ...s, status: 'active', activated_at: iso(now), activated_by: by, ...(s.hours ? { until: iso(now + s.hours * 3_600_000) } : {}) };
    return cur.map(x => (x.id === id ? found as WatchStep : x));
  });
  const step = found as WatchStep | null;
  if (!step) return refuse(409, 'CONFLICT', 'The step is not waiting for approval.');
  if (step.kind === 'stop_agent' && step.target.actor) {
    const agentOwner = (await d.storage.getAgent(step.target.actor))?.owner;
    if (agentOwner) {
      const out = await setAgentStopped(d, agentOwner, stopperOf(d, by), step.target.actor, true);
      if (!out.ok) logger.warn('usage-watch: the agent could not be stopped', { step: id, code: out.code });
    }
  }
  logStep(d, step, 'activated', by);
  await tellPerson(d, step, 'started');
  return { ok: true, step };
}

/** End a step that holds: lifted by a person, or its time ran out. */
async function end(d: Deps, id: string, by: string, status: 'lifted' | 'expired' | 'declined'): Promise<StepAnswer> {
  const now = iso(Date.now());
  let before: WatchStep | null = null;
  let after: WatchStep | null = null;
  await writeSteps(d.storage, d.config.nodeId, cur => {
    const s = cur.find(x => x.id === id);
    if (!s) return UNCHANGED;
    if (status === 'declined' ? s.status !== 'proposed' : s.status !== 'active') return UNCHANGED;
    before = s;
    after = { ...s, status, ended_at: now, ended_by: by };
    return cur.map(x => (x.id === id ? after as WatchStep : x));
  });
  const was = before as WatchStep | null;
  const step = after as WatchStep | null;
  if (!was || !step) return refuse(409, 'CONFLICT', status === 'declined' ? 'The step is not waiting for approval.' : 'The step does not hold now.');
  // The step starts the agent again only when the step's own stop still holds it. An agent its owner
  // stopped, before the step or during it, stays stopped: starting it again is the person's own press
  // (services/agent/stop-all.ts), and an agent the owner's stop-all holds is refused here too.
  if (was.status === 'active' && step.kind === 'stop_agent' && step.target.actor) {
    const agent = await d.storage.getAgent(step.target.actor);
    if (agent?.owner && agent.stoppedBy === stopperOf(d, was.activated_by ?? '')) {
      const out = await setAgentStopped(d, agent.owner, stopperOf(d, by), step.target.actor, false);
      if (!out.ok) logger.warn('usage-watch: the agent could not be started again', { step: id, code: out.code });
    }
  }
  logStep(d, step, status, by);
  if (was.status === 'active') await tellPerson(d, step, 'ended');
  return { ok: true, step };
}

/** An operator's decision on a step: approve or decline a proposal, lift one that holds. */
export async function decideStep(id: string, decision: unknown, by: string, opts: { defer_hours?: number } = {}): Promise<StepAnswer> {
  const d = deps;
  if (!d) return refuse(503, 'NOT_READY', 'The usage watch has not started.');
  if (decision === 'approve') {
    if (opts.defer_hours) {
      if (!Number.isInteger(opts.defer_hours) || opts.defer_hours < 0 || opts.defer_hours > MAX_DEFER_HOURS) return refuse(400, 'INVALID_INPUT', `defer_hours is 0 to ${MAX_DEFER_HOURS}`);
      await writeSteps(d.storage, d.config.nodeId, cur => cur.map(x => (x.id === id ? { ...x, notify_after: iso(Date.now() + (opts.defer_hours as number) * 3_600_000) } : x)));
    }
    return activate(d, id, by);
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
const told = (s: WatchStep, now: number) => s.status !== 'proposed' && s.status !== 'declined' && (!s.notify_after || Date.parse(s.notify_after) <= now);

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
  let out: WatchStep | null = null;
  let problem: StepAnswer | null = null;
  await writeSteps(d.storage, d.config.nodeId, cur => {
    const s = cur.find(x => x.id === id);
    // A step that is not this person's, or not told yet, answers as one that does not exist.
    if (!s || !isPersons(s, ghii) || !told(s, now)) { problem = refuse(404, 'NOT_FOUND', 'No step on your account has this id.'); return UNCHANGED; }
    if (s.review && !s.review.answered_at) { problem = refuse(409, 'ALREADY_REQUESTED', 'You asked for this step to be looked at again; the operator has not answered yet.'); return UNCHANGED; }
    out = { ...s, review: { at: iso(now), by: ghii, note: note.trim().slice(0, 1000) } };
    return cur.map(x => (x.id === id ? out as WatchStep : x));
  });
  if (problem) return problem;
  const step = out as WatchStep | null;
  if (!step) return refuse(404, 'NOT_FOUND', 'No step on your account has this id.');
  logStep(d, step, 'review_requested', ghii);
  await tellOperators(d, step, 'review');
  return { ok: true, step };
}

/** The operator's answer to a person's review request: written on the step, and the person is told. */
export async function answerReview(id: string, answer: unknown, by: string): Promise<StepAnswer> {
  const d = deps;
  if (!d) return refuse(503, 'NOT_READY', 'The usage watch has not started.');
  if (typeof answer !== 'string' || !answer.trim()) return refuse(400, 'INVALID_INPUT', 'answer says what was decided, in plain words');
  let out: WatchStep | null = null;
  await writeSteps(d.storage, d.config.nodeId, cur => {
    const s = cur.find(x => x.id === id);
    if (!s?.review || s.review.answered_at) return UNCHANGED;
    out = { ...s, review: { ...s.review, answered_at: iso(Date.now()), answer: answer.trim().slice(0, 1000) } };
    return cur.map(x => (x.id === id ? out as WatchStep : x));
  });
  const step = out as WatchStep | null;
  if (!step) return refuse(409, 'CONFLICT', 'No open review request on this step.');
  logStep(d, step, 'review_answered', by);
  await tellPerson(d, step, 'answered');
  return { ok: true, step };
}

/**
 * After every read of the record: a step whose time ran out ends (an agent it stopped starts again),
 * and a notice that was held back goes out once its time comes. Each is written on the record's
 * version first, so two processes do not both act on it.
 */
export async function sweepSteps(steps: readonly WatchStep[]): Promise<void> {
  const d = deps;
  if (!d) return;
  const now = Date.now();
  for (const s of steps) {
    try {
      if (s.status === 'active' && s.until && Date.parse(s.until) <= now) await end(d, s.id, 'watch', 'expired');
      else if (s.status === 'active' && !s.notified_at && s.notify_after && Date.parse(s.notify_after) <= now) await tellPerson(d, s, 'started');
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

async function tellOperators(d: Deps, s: WatchStep, what: 'proposed' | 'review'): Promise<void> {
  try {
    const operators = await listOperatorGhiis(d.storage, d.config);
    const title = what === 'proposed' ? `The usage watch proposes a step: ${s.kind}` : `A person asks for a step to be looked at again: ${s.kind}`;
    const body = what === 'proposed' ? s.reason : `${s.review?.note ?? ''}`;
    await Promise.all(operators.map(ghii => notify(d.storage, ghii, {
      type: what === 'proposed' ? 'usage_watch_step_proposed' : 'usage_watch_review_requested',
      title, body: body.slice(0, 300), link: '/v1/admin?tab=security',
      i18n: { key: what === 'proposed' ? 'usage_watch_step_proposed' : 'usage_watch_review_requested', vars: { kind: s.kind } },
    })));
  } catch (err) {
    logger.warn('usage-watch: the operators could not be told of a step', { step: s.id, error: String(err) });
  }
}

/** Tell the person whose account a step holds: at once, or when the operator's hold-back ends. */
async function tellPerson(d: Deps, s: WatchStep, what: 'started' | 'ended' | 'answered'): Promise<void> {
  if (s.kind === 'mark' || s.kind === 'block_source' && !s.target.account) return;
  const ghii = s.target.account || (s.target.actor ? ownerGhiiOf(s.target.actor) : '');
  if (!ghii) return;
  const now = Date.now();
  if (what === 'started' && s.notify_after && Date.parse(s.notify_after) > now) return;
  if (what === 'ended' && !s.notified_at) return;
  try {
    if (what === 'started') {
      let first = false;
      await writeSteps(d.storage, d.config.nodeId, cur => {
        const x = cur.find(y => y.id === s.id);
        if (!x || x.notified_at) return UNCHANGED;
        first = true;
        return cur.map(y => (y.id === s.id ? { ...y, notified_at: iso(now) } : y));
      });
      if (!first) return;
    }
    const until = s.until ? s.until.slice(0, 16).replace('T', ' ') + ' UTC' : '';
    const title = what === 'started' ? `Your account was ${STEP_WORDS[s.kind]}`
      : what === 'ended' ? `A limit on your account ended: ${s.kind}` : 'The operator answered your request';
    const body = what === 'answered' ? (s.review?.answer ?? '')
      : `${s.reason}${until && what === 'started' ? ` It holds until ${until}.` : ''} You can still read and export your own data, and you can ask for this to be looked at again.`;
    await notify(d.storage, ghii, {
      type: `usage_watch_step_${what}`, title, body: body.slice(0, 500), link: '/v1/profile?tab=data-wallet',
      // The started notice says what holds in words of its own per step; the rest are one each.
      i18n: { key: what === 'started' ? `usage_watch_step_started_${s.kind}` : `usage_watch_step_${what}`, vars: { kind: s.kind, until: until || '-', reason: s.reason, answer: s.review?.answer ?? '' } },
      ...(what === 'started' ? { actions: [{ id: 'review', label: 'Ask for review', kind: 'api', method: 'POST', endpoint: `/v1/usage-watch/mine/${encodeURIComponent(s.id)}/review`, body: { note: 'Please look at this again.' }, confirm: true }] } : {}),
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
