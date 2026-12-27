/**
 * @file src/services/workflow/internal/cost-guards.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The guards on a workflow whose loop or fan-out spends the owner's AI (workflow pipelines
 *   plan, landing L4b; decision 2026-12-08 "Maksullisten silmukoiden ja haarojen kulusuojat": a paid loop
 *   must show its price and must not run away and spend the whole budget by accident). A workflow without a
 *   paid loop or fan-out is not touched by any of them.
 *
 *   The save's guards (maxCostUsd required, the confirmed price past 20 runs of a paid step) are cost-save.ts.
 *
 *   AT A RUN'S START (refuseUncappedStart, from engine.ts startRun): a definition with a paid repetition and no
 *   maxCostUsd does not start, whatever stored it. By hand: COST_CAP_REQUIRED. From a trigger: one `refused`
 *   run with the reason and one notice (`workflow_cost_cap_required`), not one per trigger. A check
 *   (signals-only) still runs. The confirmation is not asked here: the price moves with every run.
 *
 *   IN A RUN (from engine.ts tick and onHumanAnswer):
 *   - watchCost: when what the run spent (in a tree, with what the other runs spent, not what they hold), and what
 *     its open calls hold where a past run gave the step its estimate, reaches 80 % of the cap in force, the run's holder is told once per run (notification `workflow_cost_warning`, en/fi/es) and the log says `cost-warning`.
 *   - atCostCap: when the next paid call does not fit and no call is open to give room back. By default
 *     (on_cost_limit 'stop'; decision 2026-12-08 "Kulusuojat eivät pysäytä ajoa odottamaan ihmistä
 *     oletuksena") the run ends `stopped` within its cap, its reason starts `cost-cap-reached`, the log says
 *     `cost-cap-reached`, and the holder is told once (`workflow_cost_cap_reached`). With on_cost_limit 'ask'
 *     the waiting step is put on hold (`waiting-human`, `human.cost`) with a question to the holder, or for a
 *     workspace workflow to its owner (engine-loops.ts limitAskees): `raise` with an amount of US dollars in
 *     `other` (above 0, at most COST_RAISE_MAX_USD) raises this run's cap only, `stop` cancels the run; the
 *     log says `cost-cap-reached`, and `cost-cap-raised` for each raise; the question has no timeout and is
 *     told as `workflow_cost_cap_ask`. A workflow with no paid repetition still ends `stopped` there, as
 *     before. A run of a paid repetition keeps strictly within the cap (run-cost.ts strictCap).
 *   - answerCostCap: checks the answer before it writes anything (BAD_ANSWER).
 * @structure UncappedStart · refuseUncappedStart · refusedRunId · hasPaidRepetition · watchCost · atCostCap · answerCostCap
 * @usage
 *   const capped = await atCostCap(deps, ownerGhii, run, waiting, now);   // 'stopped' | 'paused' | null
 * @version-history
 *   v1.4.1 -- 2026-12-23 -- tellStoppedAtCap is a function of its own: engine-child.ts sends it for a run that another
 *     account's sub-workflow run stopped (coherence review of portion 39, remark 10).
 *   v1.4.0 -- 2026-12-23 -- Security review portion 39: the record of a refused start moved to refused-start.ts, which a
 *     start with a check key that cannot be built uses too; a judge call of a loop's condition names the loop's last
 *     step, so with on_cost_limit 'ask' that step is put on hold (it named no step, and the pass threw). admitJudgeCall
 *     holds the call at the price of the model it goes to (call-model.ts), a token a byte, and a check without a run
 *     sends no notice. The stop at the cost question skips the open steps through join-rule.ts closeOpenSteps.
 *   v1.3.2 -- 2026-12-20 -- refuseUncappedStart writes the refused run once per definition version and newest run:
 *     its id is refusedRunId (owner, workflow, version, the newest run's id) and createRunOnce writes it only when absent, and the log and the notice follow only that write.
 *     Two triggers at once on PostgreSQL both passed the run-list read and wrote two refused runs.
 *   v1.3.1 -- 2026-12-10 -- answerCostCap reads only an own step of the run: a step id of `__proto__` or another
 *     inherited name answers NOT_WAITING and writes nothing (CodeQL js/prototype-polluting-assignment).
 *   v1.3.0 -- 2026-12-09 -- watchCost leaves out what the other runs of a tree hold (treeCost.heldElsewhereUsd): a
 *     child's first call held the room left, and the root's holder was told of 80 % at 20 % spent (found on the
 *     Workflows page, landing L8). The notice's spend says the same figure.
 *   v1.2.0 -- 2026-12-09 -- admitJudgeCall holds a judge call of a run in a tree of sub-workflows against the root's
 *     record of the tree's spend (tree-ledger.ts treeJudgeHold) and answers its key; one that does not fit follows
 *     on_cost_limit (security review of L5).
 *   v1.1.0 -- 2026-12-08 -- At the cap the run stops by default (stopAtCap); the pause and question only with
 *     on_cost_limit 'ask' (decision "Kulusuojat eivät pysäytä ajoa odottamaan ihmistä oletuksena").
 *   v1.0.0 -- 2026-12-08 -- Initial (workflow pipelines plan, landing L4b).
 */
import type { AimeatConfig } from '../../../config.js';
import type { Storage } from '../../../storage/interface.js';
import type { Signal, StepState, WorkflowDef, WorkflowHumanQuestion, WorkflowRun, WorkflowRunStep } from '../../../models/workflow-schemas.js';
import { COST_RAISE_MAX_USD, COST_WARN_SHARE } from '../../../models/workflow-cost.js';
import { capUsd, runCapUsd, reservedUsd, usd, noRoomComes, stopWhenNoRoomComes, stopAtCostCap } from '../run-cost.js';
import { spentUsd } from '../../workflow-record/spent.js';
import { closeOpenSteps, LIVE_RUN_STATES } from './join-rule.js';
import { recordRefusedStart, refusedRunId } from './refused-start.js';
import { paidSteps, paidRepetitions } from './cost-paid.js';
import { mostTokensIn, outputLimitOf } from './cost-estimate.js';
import { callModels, boundUsd } from './call-model.js';
import { workflowAiCaller } from './ai-caller.js';
import { limitAskees } from './limit-askees.js';
import { treeJudgeHold, rootOf } from './tree-ledger.js';
import { localAccountName } from '../../../utils/gaii.js';
import { tellAskees } from './team-doer.js';
import { notify } from '../../notify.js';
import { openItemLink } from '../../notifications/links.js';
import { loc } from '../../workflow-authority/engine-util.js';
import { logger } from '../../../utils/logger.js';

type Deps = { storage: Storage; config: AimeatConfig };

/** Above the tokens of the judge's fixed prompt around the question and the content (eval-context.ts judgePrompt, English text). */
const JUDGE_PROMPT_TOKENS = 120;

/** A start refused for a paid loop or fan-out with no cap: by hand an error with its code, from a trigger a refused run. */
export type UncappedStart = { error: string[]; code: 'COST_CAP_REQUIRED' } | { runId: string; skipped: true; refused: string };

/**
 * A run of a definition with a paid loop or fan-out and no maxCostUsd does not start, whatever saved it: a
 * definition stored before the guards, or by a path the save's guard did not see. A start by hand answers
 * COST_CAP_REQUIRED. A trigger's start is recorded as one `refused` run with the reason, and the owner is
 * told once; a later trigger finds that record (same definition version) and adds nothing. Only the cap is
 * asked here: the price moves with every run, so the confirmation is the save's. Null when it may start.
 */
export async function refuseUncappedStart(
  deps: Deps, ownerGhii: string, def: WorkflowDef, defVersion: number | undefined, resolved: WorkflowRun['resolved'], byHand: boolean,
  logRun: (holderGhii: string, run: WorkflowRun) => Promise<void>,
): Promise<UncappedStart | null> {
  if (capUsd(def) !== null) return null;
  const reps = paidRepetitions(def, paidSteps(def, resolved));
  if (!reps.length) return null;
  const names = [...new Set(reps.flatMap(r => r.paid_steps))].map(s => `"${s}"`).join(', ');
  const reason = `COST_CAP_REQUIRED: the workflow was not started: step ${names} spends AI inside a loop or a fan-out, and the workflow has no `
    + 'spending limit (maxCostUsd). Save it again with maxCostUsd, the most one run may spend on AI in US dollars.';
  if (byHand) return { error: [reason], code: 'COST_CAP_REQUIRED' };
  return recordRefusedStart(deps, ownerGhii, def, defVersion, {
    code: 'COST_CAP_REQUIRED', reason,
    body: `Step ${names} spends AI inside a loop or a fan-out, and the workflow has no spending limit. Save it again with a spending limit.`,
    i18n: { key: 'workflow_cost_cap_required', vars: { name: loc(def.title) || def.id, steps: names } },
  }, logRun);
}

export { refusedRunId };

/** Has the run's workflow a loop or fan-out that spends AI? Only such a run is paused at its cap and warned at 80 %. */
export function hasPaidRepetition(run: Pick<WorkflowRun, 'defSnapshot' | 'resolved'>): boolean {
  return paidRepetitions(run.defSnapshot, paidSteps(run.defSnapshot, run.resolved ?? [])).length > 0;
}

/**
 * Tell the run's holder, once per run, when what the run spent and holds reaches 80 % of its cap. The
 * notice is kept on the run (`costGuard.warnedAt`), which the engine saves with the pass. Returns whether
 * it changed the run.
 */
export async function watchCost(deps: Deps, holderGhii: string, run: WorkflowRun): Promise<boolean> {
  const cap = runCapUsd(run);
  if (cap === null || run.costGuard?.warnedAt || !LIVE_RUN_STATES.has(run.status) || run.mode === 'signals-only' || !hasPaidRepetition(run)) return false;
  // What is held counts only where a past run gave the step its estimate: a first run's step holds an equal
  // share of the whole cap, which says nothing about what it will spend.
  const held = Object.values(run.steps).reduce((n, s) => n + ((s.estimateUsd ?? 0) > 0 ? (s.openCalls ?? []).reduce((m, c) => m + (c.reservedUsd > 0 ? c.reservedUsd : 0), 0) : 0), 0);
  // In a tree of sub-workflows, spentUsd counts what the other runs hold as well (it is what admission needs). The
  // notice counts what they spent only: their holds are mostly a first call's room, which says nothing of the spend.
  const spent = Math.max(0, spentUsd(run) - Math.max(0, run.treeCost?.heldElsewhereUsd ?? 0));
  // A billionth of a dollar of slack: 0.01 + 0.01 is 80 % of 0.025, though floating point says it falls short.
  if (spent + held + 1e-9 < cap * COST_WARN_SHARE) return false;
  run.costGuard = { ...(run.costGuard ?? {}), warnedAt: new Date().toISOString() };
  const name = loc(run.defSnapshot.title) || run.workflowId;
  const vars = { name, spent: usd(spent), held: usd(held), cap: usd(cap) };
  // What happens at the limit, as this workflow says (security review of L4b, F5).
  const ask = run.defSnapshot.on_cost_limit === 'ask';
  const notice = {
    type: 'workflow_cost_warning', title: `Workflow "${name}" has used 80 % of its cost limit`,
    body: `It has spent ${vars.spent} and holds ${vars.held} for calls under way, of ${vars.cap} per run. `
      + (ask ? 'At the limit the run pauses and asks you whether to raise it or stop.' : 'At the limit the run stops.'),
    link: openItemLink('workflows', run.workflowId), i18n: { key: ask ? 'workflow_cost_warning_ask' : 'workflow_cost_warning', vars },
  };
  try { await notify(deps.storage, holderGhii, notice); } catch (err) { logger.warn('workflow cost: the holder was not told of 80 % of the cap', { error: String(err) }); }
  await tellPaying(deps, holderGhii, run, notice);
  return true;
}

/**
 * The ai steps `waitingIds` wait for room under the cap, and none will come. A workflow with a paid
 * repetition pauses: the first waiting step goes on hold with the question to raise the cap or stop.
 * Any other workflow ends `stopped` as it always has (run-cost.ts). Null while room may still come.
 */
export async function atCostCap(deps: Deps, holderGhii: string, run: WorkflowRun, waitingIds: readonly string[], now: string): Promise<'stopped' | 'paused' | null> {
  if (!hasPaidRepetition(run)) return stopWhenNoRoomComes(run, waitingIds, now) ? 'stopped' : null;
  const at = noRoomComes(run, waitingIds);
  if (!at) return null;
  return followCostLimit(deps, holderGhii, run, at, now);
}

type CapPoint = { stepId: string; capUsd: number; spentUsd: number; neededUsd?: number };

/**
 * What a run of a paid repetition does when the next paid call (an ai call, or a judge call) does not fit its
 * cap: by default it ends `stopped` within the cap, says so, and the holder is told; with on_cost_limit 'ask'
 * the step goes on hold with the question to raise the cap or stop.
 */
async function followCostLimit(deps: Deps, holderGhii: string, run: WorkflowRun, at: CapPoint, now: string): Promise<'stopped' | 'paused'> {
  const rs = run.steps[at.stepId];
  // No step waits for this call (a late branch of a step already green): there is nothing to put on hold.
  if (run.defSnapshot.on_cost_limit !== 'ask' || !rs) { await stopAtCap(deps, holderGhii, run, at, now); return 'stopped'; }
  const step = run.defSnapshot.steps.find(s => s.id === at.stepId)!;
  const question: WorkflowHumanQuestion = {
    header: 'Cost limit',
    prompt: `This run has spent ${usd(at.spentUsd)} on AI and its limit is ${usd(at.capUsd)} per run (maxCostUsd), so step "${at.stepId}" `
      + `${at.neededUsd ? `(expected to cost ${usd(at.neededUsd)}) ` : ''}does not start. Raise this run's limit (write the amount of US dollars to add in other, `
      + `up to ${COST_RAISE_MAX_USD}), or stop the run?`,
    options: [{ id: 'raise', label: 'Raise the limit for this run' }, { id: 'stop', label: 'Stop the run' }],
    allowOther: true,
  };
  const hold = { held: rs.state, capUsd: at.capUsd, spentUsd: at.spentUsd, ...(at.neededUsd ? { neededUsd: at.neededUsd } : {}) };
  rs.state = 'waiting-human';
  const scope = run.defSnapshot.scope;
  if (scope) {
    const to = await limitAskees(deps, scope);
    rs.human = { question, askedAt: now, to, cost: hold };
    await tellAskees(deps.storage, deps.config.nodeId, run, step, rs.human, to, 'asked');
    return 'paused';
  }
  rs.human = { question, askedAt: now, cost: hold };
  const name = loc(run.defSnapshot.title) || run.workflowId;
  const vars = { name, step: at.stepId, spent: usd(at.spentUsd), cap: usd(at.capUsd) };
  try {
    await notify(deps.storage, holderGhii, {
      type: 'workflow_input_needed', title: `Workflow "${name}" reached its cost limit`,
      body: `It has spent ${vars.spent} of ${vars.cap} per run, and step ${vars.step} waits. Raise the limit for this run, or stop it.`,
      link: openItemLink('workflows', run.workflowId), i18n: { key: 'workflow_cost_cap_ask', vars },
    });
  } catch (err) { logger.warn('workflow cost: the holder was not told of the cap', { error: String(err) }); }
  return 'paused';
}

/**
 * The default at the cap (on_cost_limit 'stop'): the run ends `stopped` before the step that does not fit, as
 * any run at its cap does (run-cost.ts), its reason starts `cost-cap-reached`, and the holder is told once,
 * unless the workflow's finish notice (notify_on_finish) tells them already.
 */
async function stopAtCap(deps: Deps, holderGhii: string, run: WorkflowRun, at: CapPoint, now: string): Promise<void> {
  stopAtCostCap(run, at.stepId, now, at.capUsd, at.spentUsd, at.neededUsd);
  run.reason = `cost-cap-reached: ${run.reason ?? ''}`;
  await tellStoppedAtCap(deps, holderGhii, run, at);
}

/**
 * The notice of a run that ended at its cap: to the members whose AI pays a step, and to the holder unless the
 * finish notice tells them. Also for a run that stopped because another account's sub-workflow run of it did
 * (engine-child.ts settleChildren): that run's own notice went to the other account.
 */
export async function tellStoppedAtCap(deps: Deps, holderGhii: string, run: WorkflowRun, at: CapPoint): Promise<void> {
  const name = loc(run.defSnapshot.title) || run.workflowId;
  const vars = { name, step: at.stepId, spent: usd(at.spentUsd), cap: usd(at.capUsd) };
  const notice = {
    type: 'workflow_stopped', title: `Workflow "${name}" stopped at its spending limit`,
    body: `This run spent ${vars.spent} on AI, and the limit is ${vars.cap} per run. It stopped before step ${vars.step}.`,
    link: openItemLink('workflows', run.workflowId), i18n: { key: 'workflow_cost_cap_reached', vars },
  };
  // The members whose AI pays a step are told in any case; the holder unless the finish notice tells them already.
  await tellPaying(deps, holderGhii, run, notice);
  if (run.defSnapshot.notify_on_finish) return;
  try { await notify(deps.storage, holderGhii, notice); } catch (err) { logger.warn('workflow cost: the holder was not told of the stop at the cap', { error: String(err) }); }
}

/**
 * The members whose AI account pays a step of a workspace workflow's run: the doer of each paid step (the
 * member it was given to, else the member its `by` names), the holder left out. Empty for a personal workflow.
 */
export function payingMembers(run: Pick<WorkflowRun, 'defSnapshot' | 'resolved' | 'steps'>, holderGhii: string): string[] {
  if (!run.defSnapshot.scope) return [];
  const holder = localAccountName(holderGhii);
  const names = paidSteps(run.defSnapshot, run.resolved ?? []).map(p => run.steps[p.id]?.doer?.owner ?? run.defSnapshot.steps.find(s => s.id === p.id)?.by?.owner);
  return [...new Set(names.filter((n): n is string => !!n && n !== holder))];
}

/** Send a cost notice to the members whose AI pays a step of the run (payingMembers), beside its other recipients. */
export async function tellPaying(deps: Deps, holderGhii: string, run: Pick<WorkflowRun, 'defSnapshot' | 'resolved' | 'steps'>, notice: Parameters<typeof notify>[2]): Promise<void> {
  for (const member of payingMembers(run, holderGhii)) {
    try { await notify(deps.storage, `${member}@${deps.config.nodeId}`, notice); } catch (err) { logger.warn('workflow cost: a paying member was not told', { member, error: String(err) }); }
  }
}

/** Tell the members who pay a step that the holder raised this run's cap (engine.ts, after answerCostCap). */
export async function tellRaised(deps: Deps, holderGhii: string, run: WorkflowRun): Promise<void> {
  const last = run.costGuard?.raises?.at(-1);
  const cap = runCapUsd(run);
  if (!last || cap === null) return;
  const name = loc(run.defSnapshot.title) || run.workflowId;
  const vars = { name, added: usd(last.usd), cap: usd(cap), by: last.by };
  await tellPaying(deps, holderGhii, run, {
    type: 'workflow_cost_cap_raised', title: `Workflow "${name}": the spending limit of this run was raised`,
    body: `${vars.by} added ${vars.added} to this run's spending limit, which is now ${vars.cap}.`,
    link: openItemLink('workflows', run.workflowId), i18n: { key: 'workflow_cost_cap_raised', vars },
  });
}

/** Has a judge call (or the cap) taken this step, or the whole run, out of the caller's hands? The caller then applies no verdict. */
export function judgeHeld(run: Pick<WorkflowRun, 'status'>, rs: WorkflowRunStep | undefined): boolean {
  return !LIVE_RUN_STATES.has(run.status) || (!!rs && rs.state === 'waiting-human' && !!rs.human?.cost);
}

/** The asks of a signal's llm leaves. */
function llmAsks(signal: Signal | 'none' | undefined, out: string[] = []): string[] {
  if (!signal || signal === 'none') return out;
  if ('all' in signal) signal.all.forEach(s => llmAsks(s, out));
  else if ('any' in signal) signal.any.forEach(s => llmAsks(s, out));
  else if ('when' in signal) { llmAsks(signal.when, out); llmAsks(signal.then, out); }
  else if ('kind' in signal && signal.kind === 'llm') out.push(signal.ask);
  return out;
}

/** The open step whose checks ask this judge question, in the definition's order; for a loop's condition, the loop's last step. */
export function judgedStep(run: WorkflowRun, ask: string): string | undefined {
  const step = run.defSnapshot.steps.find(s => {
    const rs = run.steps[s.id];
    if (!rs || (rs.state !== 'pending' && rs.state !== 'dispatched')) return false;
    const r = (run.resolved ?? []).find(x => x.stepId === s.id);
    return [s.success_signal, s.required_to_function, s.when, r?.success_signal, r?.required_to_function, r?.when].some(sig => llmAsks(sig).includes(ask));
  })?.id;
  return step ?? (run.defSnapshot.loops ?? []).find(l => l.kind !== 'for' && llmAsks(l.while).includes(ask) && !!run.steps[l.last])?.last;
}

/**
 * May the node's judge be asked one `llm` leaf now? Outside a paid repetition, yes, as before (the judge
 * itself stops asking once the cap is spent). In a run of a paid repetition the call is held against the cap
 * like an ai call (security review of L4b, F2): it is expected to cost the dearest judge call of this run, else
 * the most this question and content can cost on the model the judge's call goes to, and goes when that fits beside
 * what is spent and held; with no price at all it goes as a probe while the run is under its cap. When it does not
 * fit, the run follows on_cost_limit on the step whose check this is (stop by default, the question with 'ask'), and
 * the caller applies no verdict (judgeHeld). A check without a run (a preflight, a signals-only run) only answers
 * that the call does not fit: nothing stops or waits there, so nobody is told that it did.
 */
export async function admitJudgeCall(deps: Deps, holderGhii: string, run: WorkflowRun, ask: string, text: string): Promise<{ go: true; treeKey?: string; maxTokens?: number } | { go: false; reason: string }> {
  const cap = runCapUsd(run);
  const paid = cap !== null && hasPaidRepetition(run);
  // The judge's model and its catalogue output limit, which the call is sent with where it is held at its bound.
  const models = paid || (cap !== null && rootOf(holderGhii, run))
    ? await callModels(deps, holderGhii, await workflowAiCaller(deps.storage, run), { appId: `workflow:${run.workflowId}` }) : [];
  const limit = outputLimitOf(models[0]);
  const expectedOf = async (): Promise<number> => {
    let expected = run.costGuard?.judgeMaxUsd ?? 0;
    if (!(expected > 0)) {
      // The upper bound of the call: its whole prompt and the model's own output limit (call-bound.ts). No price, or no
      // output limit: no bound, and the call goes alone as before.
      expected = (models.length && limit !== undefined ? boundUsd(models, undefined, JUDGE_PROMPT_TOKENS + mostTokensIn(ask) + mostTokensIn(text), limit) : null) ?? 0;
    }
    return expected;
  };
  const limitReached = async (l: Parameters<typeof followCostLimit>[3]): Promise<void> => {
    if (run.mode !== 'signals-only') await followCostLimit(deps, holderGhii, run, l, new Date().toISOString());
  };
  if (cap !== null && paid) {
    const spent = spentUsd(run); const held = reservedUsd(run);
    const expected = await expectedOf();
    const fits = expected > 0 ? spent + held + expected <= cap + 1e-9 : spent + held < cap;
    if (!fits) {
      await limitReached({ stepId: judgedStep(run, ask) ?? 'check', capUsd: cap, spentUsd: spent, ...(expected > 0 ? { neededUsd: expected } : {}) });
      return { go: false, reason: `the judge call would pass this run's spending limit (${usd(cap)})` };
    }
  }
  // In a tree of sub-workflows the judge call is held against the root's record of the tree's spend as an ai call
  // is (tree-ledger.ts), whatever this run's own cap; one that does not fit follows on_cost_limit (security review of L5).
  const bounded = paid ? limit : undefined;
  const tree = await treeJudgeHold(deps.storage, holderGhii, run, await expectedOf());
  if (!tree) return { go: true, ...(bounded ? { maxTokens: bounded } : {}) };
  if ('key' in tree) return { go: true, treeKey: tree.key, ...(limit ? { maxTokens: limit } : {}) };
  const l = tree.refused;
  await limitReached({ stepId: judgedStep(run, ask) ?? 'check', capUsd: l.capUsd ?? 0, spentUsd: l.spentUsd });
  return { go: false, reason: `the judge call would pass the spending limit of this run and its sub-workflows (${usd(l.capUsd ?? 0)})` };
}

/** Keep the dearest judge call of a paid repetition's run; the next judge call is held at that price. */
export function noteJudgeCost(run: WorkflowRun, costUsd: unknown): void {
  if (typeof costUsd !== 'number' || !(costUsd > 0) || !hasPaidRepetition(run)) return;
  run.costGuard = { ...(run.costGuard ?? {}), judgeMaxUsd: Math.max(run.costGuard?.judgeMaxUsd ?? 0, costUsd) };
}

export type CostAnswerResult = { ok: true; stopped: boolean } | { ok: false; code: 'NOT_WAITING' | 'BAD_ANSWER'; error: string };

/**
 * The answer to the cost question on step `stepId` (engine.ts onHumanAnswer, after the answer was checked
 * against the pinned question and against who was asked). `raise` adds the amount in `other` to this run's
 * cap and puts the step back as it was; `stop` cancels the run, and the caller saves it without a pass.
 */
export function answerCostCap(run: WorkflowRun, stepId: string, answer: { picks: string[]; other?: string; by: string; byIsHuman?: boolean }): CostAnswerResult {
  // The step id comes with the answer. Only a step of this run is written to: `__proto__` or any
  // inherited name would make the writes below land on Object.prototype (CodeQL prototype-polluting-assignment).
  const own = stepId !== '__proto__' && stepId !== 'constructor' && stepId !== 'prototype' && Object.hasOwn(run.steps, stepId);
  const rs = own ? run.steps[stepId] : undefined;
  if (!rs?.human?.cost || rs.state !== 'waiting-human') return { ok: false, code: 'NOT_WAITING', error: `step "${stepId}" is not waiting for an answer about the cost limit` };
  // Exactly one of the two, and a raise with its amount, before anything is written.
  const pick = answer.picks.length === 1 ? answer.picks[0]! : '';
  if (pick !== 'raise' && pick !== 'stop') return { ok: false, code: 'BAD_ANSWER', error: 'pick exactly one of raise (with the US dollars to add in other) or stop' };
  const add = Number(String(answer.other ?? '').trim());
  if (pick === 'raise' && (!(String(answer.other ?? '').trim()) || !Number.isFinite(add) || add <= 0 || add > COST_RAISE_MAX_USD)) {
    return { ok: false, code: 'BAD_ANSWER', error: `raise: write in "other" the US dollars to add to this run's limit, a number above 0 and at most ${COST_RAISE_MAX_USD}` };
  }
  const now = new Date().toISOString();
  rs.human = {
    ...rs.human, answeredAt: now,
    answer: { picks: answer.picks, pick, ...(answer.other !== undefined ? { other: answer.other } : {}), by: answer.by, ...(answer.byIsHuman ? { byIsHuman: true } : {}) } as NonNullable<NonNullable<WorkflowRunStep['human']>['answer']>,
  };
  if (pick === 'raise') {
    const guard = run.costGuard ?? {};
    run.costGuard = { ...guard, raisedUsd: Math.round(((guard.raisedUsd ?? 0) + add) * 1e6) / 1e6, raises: [...(guard.raises ?? []), { usd: add, by: answer.by, at: now }] };
    rs.state = rs.human.cost!.held as StepState;
    return { ok: true, stopped: false };
  }
  closeOpenSteps(run, now);
  run.status = 'cancelled'; run.endedAt = now;
  run.reason = `Stopped at the cost limit (${usd(rs.human.cost!.capUsd)} per run) by ${answer.by}.`;
  return { ok: true, stopped: true };
}
