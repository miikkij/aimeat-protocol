/**
 * @file src/services/usage-watch/steps-policy.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Which finding gets which step (E1, E2): the step policy. Its rows are a setting
 *   (usage_watch.step_policy, A3); empty means the built-in rows below. Which steps the watch takes
 *   by itself is a second setting (usage_watch.auto_steps); every other step the policy names is
 *   proposed to the operator, who approves or declines it. `suspend` is never taken by itself (E3).
 *
 *   The built-in rows: mark what is not harmless at medium or more; slow a flood or a scan for an
 *   hour; block for a day a network that attacks at high severity with no account among its acts
 *   (on the demo node the one block it takes by itself, decision 2 of 2026-12-17); refuse mail
 *   sending, on every way the account sends mail out (steps-enforce.ts mailHold), to an account whose
 *   mail does not arrive or goes out in a burst; stop an agent that keeps trying
 *   what it was not given; and propose to limit an account that attacks at high severity to reading
 *   and exporting for three days.
 *
 *   NEVER THE NODE'S OWN LOOPBACK. A network block or a slow on 127.0.0.0/8 or ::1 is never taken or
 *   accepted: behind a proxy the node does not trust, every caller seems to come from there.
 * @structure DEFAULT_STEP_POLICY · validateStepPolicy · stepPolicyOf · autoStepsOf · stepsFor · isLoopbackNetwork
 * @version-history
 *   2026-12-24 — The mail row's two act names cover every way an account sends mail out; the row itself
 *     is unchanged (security review, item 49.4).
 *   v1.0.0 — 2026-12-17 — Initial (wish-k-yt-n-valvonta-demonodella-hy-kk-v-n-ja-haitallisen-k-yt-n-, slice 5).
 */
import { CLASSES, NEVER_AUTOMATIC, SEVERITIES, SEVERITY_RANK, STEP_KINDS, type StepKind, type StepPolicyItem, type WatchFinding } from '../usage-watch-record/types.js';

export const DEFAULT_STEP_POLICY: readonly StepPolicyItem[] = [
  { step: 'mark', when: { class: ['attack', 'malicious', 'suspicious'], severity_gte: 'medium' }, hours: 0 },
  { step: 'slow', when: { rule: ['uw-rate-limit-flood', 'uw-path-scanning', 'uw-id-enumeration', 'uw-ai-budget-burn'] }, hours: 1, delay_ms: 2000 },
  { step: 'block_source', when: { class: ['attack', 'malicious'], severity_gte: 'high', no_account: true }, hours: 24 },
  { step: 'block_action', when: { rule: ['uw-outbound-mail-refused', 'uw-outbound-mail-burst'], no_account: false }, hours: 24, act: 'POST /v1/outbound/send,aimeat_mail_send' },
  { step: 'stop_agent', when: { rule: ['uw-agent-scope-probing', 'uw-agent-burst'], agent: true }, hours: 0 },
  { step: 'suspend', when: { class: ['attack', 'malicious'], severity_gte: 'high', no_account: false, agent: false }, hours: 72 },
];

const MAX_HOURS = 24 * 30;

/** What is wrong with a policy row, or null. */
function rowProblem(r: unknown, i: number): string | null {
  if (!r || typeof r !== 'object') return `row ${i + 1} is not an object`;
  const row = r as Record<string, unknown>;
  if (!STEP_KINDS.includes(row.step as StepKind)) return `row ${i + 1}: step is one of ${STEP_KINDS.join(', ')}`;
  if (typeof row.hours !== 'number' || !Number.isInteger(row.hours) || row.hours < 0 || row.hours > MAX_HOURS) return `row ${i + 1}: hours is a whole number from 0 to ${MAX_HOURS}`;
  if (row.delay_ms !== undefined && (typeof row.delay_ms !== 'number' || row.delay_ms < 100 || row.delay_ms > 30_000)) return `row ${i + 1}: delay_ms is 100 to 30000`;
  if (row.step === 'block_action' && (typeof row.act !== 'string' || !row.act.trim())) return `row ${i + 1}: a block_action names act`;
  const w = row.when as Record<string, unknown> | undefined;
  if (!w || typeof w !== 'object') return `row ${i + 1}: when is an object`;
  if (w.rule !== undefined && (!Array.isArray(w.rule) || w.rule.some(x => typeof x !== 'string'))) return `row ${i + 1}: when.rule is a list of rule ids`;
  if (w.class !== undefined && (!Array.isArray(w.class) || w.class.some(x => !CLASSES.includes(x as never)))) return `row ${i + 1}: when.class lists ${CLASSES.join(', ')}`;
  if (w.severity_gte !== undefined && !SEVERITIES.includes(w.severity_gte as never)) return `row ${i + 1}: when.severity_gte is one of ${SEVERITIES.join(', ')}`;
  if (w.no_account !== undefined && typeof w.no_account !== 'boolean') return `row ${i + 1}: when.no_account is true or false`;
  if (w.agent !== undefined && typeof w.agent !== 'boolean') return `row ${i + 1}: when.agent is true or false`;
  return null;
}

/** What is wrong with a whole usage_watch.step_policy value, or null. */
export function validateStepPolicy(v: unknown): string | null {
  if (!Array.isArray(v)) return 'the step policy is a JSON list of rows';
  for (let i = 0; i < v.length; i++) {
    const p = rowProblem(v[i], i);
    if (p) return p;
  }
  return null;
}

/** What is wrong with usage_watch.auto_steps, or null. */
export function validateAutoSteps(v: unknown): string | null {
  if (typeof v !== 'string') return 'a comma-separated list of steps';
  for (const w of v.split(',').map(s => s.trim()).filter(Boolean)) {
    if (!STEP_KINDS.includes(w as StepKind)) return `"${w}" is no step: ${STEP_KINDS.join(', ')}`;
    if (NEVER_AUTOMATIC.has(w as StepKind)) return `"${w}" is never taken by the watch itself: a person decides it`;
  }
  return null;
}

/** The rows in force: the operator's, or the built-in ones when the setting is empty. */
export function stepPolicyOf(setting: unknown): readonly StepPolicyItem[] {
  return Array.isArray(setting) && setting.length && validateStepPolicy(setting) === null ? setting as StepPolicyItem[] : DEFAULT_STEP_POLICY;
}

/** The steps the watch takes by itself. */
export function autoStepsOf(setting: string | undefined): Set<StepKind> {
  return new Set((setting ?? '').split(',').map(s => s.trim()).filter((s): s is StepKind => STEP_KINDS.includes(s as StepKind) && !NEVER_AUTOMATIC.has(s as StepKind)));
}

/**
 * Whether a network is the node's own loopback. Behind a reverse proxy the node does not trust
 * (AIMEAT_TRUST_PROXY unset), every request seems to come from here, so a block or a slow on it would
 * hold every caller of the node. No step holds it; the finding still says it.
 */
export function isLoopbackNetwork(source: string | undefined): boolean {
  const s = (source ?? '').toLowerCase();
  return s.startsWith('127.') || s === '::1' || s.startsWith('::1/') || s.startsWith('::ffff:127.') || s === '::/48' || s.startsWith('0:0:0:0:0:0:0:1');
}

/** Whether a finding's acts came from an account: a caller with an account, not just a network. */
export function findingHasAccount(f: Pick<WatchFinding, 'actor' | 'owner'>): boolean {
  return !!(f.owner || f.actor);
}

/** The policy rows a finding meets, one per step kind (the first row of a kind wins). */
export function stepsFor(f: WatchFinding, policy: readonly StepPolicyItem[]): StepPolicyItem[] {
  const out: StepPolicyItem[] = [];
  const seen = new Set<StepKind>();
  if (f.class === 'harmless' || f.own_automation) return out;
  for (const row of policy) {
    if (seen.has(row.step)) continue;
    const w = row.when;
    if (w.rule && !w.rule.includes(f.rule)) continue;
    if (w.class && !w.class.includes(f.class)) continue;
    if (w.severity_gte && SEVERITY_RANK[f.severity] < SEVERITY_RANK[w.severity_gte]) continue;
    if (w.no_account === true && findingHasAccount(f)) continue;
    if (w.no_account === false && !findingHasAccount(f)) continue;
    if (w.agent === true && f.actor_kind !== 'agent') continue;
    if (w.agent === false && f.actor_kind === 'agent') continue;
    // A step needs something to hold: a network for a source step, an account or agent for the rest.
    if (row.step === 'block_source' && (!f.source || isLoopbackNetwork(f.source))) continue;
    if (row.step === 'slow' && !f.owner && isLoopbackNetwork(f.source)) continue;
    if ((row.step === 'stop_agent') && f.actor_kind !== 'agent') continue;
    if ((row.step === 'suspend' || row.step === 'block_action') && !f.owner) continue;
    if (row.step === 'slow' && !f.source && !f.owner) continue;
    seen.add(row.step);
    out.push(row);
  }
  return out;
}
