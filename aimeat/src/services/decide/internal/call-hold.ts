/**
 * @file src/services/decide/internal/call-hold.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What one decision holds while it runs: its price against the agent's daily cap, the owner's
 *   daily budget, the app's cap and, on the node's key, what is left of the allowance.
 *
 *   The holds are the ones a text call takes (ai/node-key-hold.ts holdCallSpend), so a decision and a
 *   completion in flight see each other. A decision held only the agent's cap: a run asks four at a time,
 *   and a loop as many as it likes, and all of them read the same spend before any was recorded (security
 *   review portion 42, F-6e2205ec53).
 *
 *   THE PRICE IS A GUESS (an estimate of the tokens of what is sent), so it is held and never refuses a
 *   decision by itself: one decision alone runs while anything is left, as before.
 *
 *   A REFUSAL THAT ONLY THE CALLS IN FLIGHT CAUSE ENDS WHEN THEY DO. A person, an agent or an app that asks
 *   one decision gets it at once and can ask again. An item of a run waits (its run would stop at the
 *   refusal). A wait holds nothing, not even a slot of the minute, and ends with its work (ai/budget-hold.ts
 *   inBudgetTurn). The node's own work (the classifier, a refinery batch) takes items in turn in one loop, so
 *   it is planned beside the owner's calls in flight and waits shortly for the others of its kind alone, as
 *   its text calls do (inBesideTurn).
 * @structure DecisionMoney · readDecisionMoney · DecisionCall · holdDecision
 * @usage
 *   const { money, release } = await holdDecision({ storage, config }, call, money); try { … } finally { release(); }
 * @version-history
 *   v1.0.0 — 2026-12-23 — Initial (security review portion 42, F-6e2205ec53).
 */
import type { AimeatConfig } from '../../../config.js';
import type { Storage } from '../../../storage/interface.js';
import { agentCapStanding, type AgentCapStanding } from '../../ai/agent-keys.js';
import { nodeKeyStanding, type NodeKeyStanding, type OperatorKey } from '../../ai/allowance.js';
import { BudgetHeldError, budgetStandingOf, inBesideTurn, inBudgetTurn, mustGoOn, type UnattendedWork } from '../../ai/budget-hold.js';
import { AiCompletionError, getTodayUsage } from '../../ai/completion.js';
import { holdCallSpend, nodeKeyRoomUsd } from '../../ai/node-key-hold.js';
import { hasSpendMoved, markSpend, MAX_SPEND_READS, type SpendMark } from '../../ai/spend-mark.js';
import type { UsageRecord } from '../../ai/usage-record.js';
import { DecideError } from '../../decide-record/errors.js';

type Deps = { storage: Storage; config: AimeatConfig };

/** What is spent and what is left, and the mark taken before both were read. */
export interface DecisionMoney {
  mark: SpendMark;
  usage: UsageRecord;
  agentCap?: AgentCapStanding;
  /** Where the allowance stands, when a key the operator pays is used. */
  node?: { which: OperatorKey; standing: NodeKeyStanding };
}

/** One decision that is ready to be sent. */
export interface DecisionCall {
  gaii: string;
  agent: string | null;
  appId?: string;
  prefs: Record<string, unknown>;
  dailyBudgetUsd: number;
  estimateUsd: number;
  /** The work that waits: a run for the calls in flight, or the node's own work (`beside`) for the others of
   *  its kind. Absent: the refusal comes at once. */
  wait?: { work: UnattendedWork; beside?: true };
}

/** How long an item of a run waits for the calls in flight, as every unattended call does. */
const RUN_WAIT_MS = 10 * 60_000;
/** How long the node's own work waits for the allowance or the agent's cap that calls in flight hold. */
const NODE_WORK_WAIT_MS = 15_000;
/** How often a wait that no ended hold wakes (the agent's cap, the allowance) looks again. */
const LOOK_AGAIN_MS = 500;

/** The day's usage and the agent's cap. The allowance is read when the key is chosen. */
export async function readDecisionMoney(
  { storage }: Pick<Deps, 'storage'>, gaii: string, agent: string | null, estimateUsd: number,
): Promise<{ money: DecisionMoney; refusal: string | null }> {
  const mark = markSpend(gaii);
  const usage = await getTodayUsage(storage, gaii);
  const cap = await agentCapStanding(storage, gaii, agent, estimateUsd);
  return { money: { mark, usage, ...(cap.standing ? { agentCap: cap.standing } : {}) }, refusal: cap.refusal };
}

/** Would the refusal end with the calls in flight, the money spent leaving room? */
function onlyHeld(e: unknown, gaii: string, m: DecisionMoney): boolean {
  if (!(e instanceof AiCompletionError)) return false;
  if (e.code === 'AGENT_QUOTA_EXHAUSTED') return !!m.agentCap && m.agentCap.spentUsd < m.agentCap.capUsd;
  const room = m.node?.standing;
  return e.code === 'QUOTA_EXHAUSTED' && !!room?.mayPay && (room.headroomUsd ?? 0) > 0 && nodeKeyRoomUsd(gaii, room) <= 0;
}

/** The refusal in the words of a decision: a decision has no answer length and no model to shorten. */
function worded(e: unknown, gaii: string, m: DecisionMoney): unknown {
  if (e instanceof BudgetHeldError || !onlyHeld(e, gaii, m) || (e as AiCompletionError).code !== 'QUOTA_EXHAUSTED') return e;
  return new DecideError('QUOTA_EXHAUSTED', 402,
    'Your calls that are still running hold the rest of your allowance on this node\'s key. Wait for them to finish and ask again, or set your own key in your AI settings.');
}

/**
 * Hold one decision's price on what is spent and left now. Throws the refusal, or gives the figures it was
 * held on and the one release that ends every hold; call it when the decision is metered or has failed.
 */
export async function holdDecision(deps: Deps, call: DecisionCall, planned: DecisionMoney): Promise<{ money: DecisionMoney; release: () => void }> {
  const { gaii } = call;
  let m = planned;
  const readAgain = async (): Promise<void> => {
    const which = m.node?.which;
    const next = (await readDecisionMoney(deps, gaii, call.agent, call.estimateUsd)).money;
    m = which ? { ...next, node: { which, standing: await nodeKeyStanding(deps.storage, deps.config, gaii, which, { readOnly: true }) } } : next;
  };
  const take = async (beside?: true | 'ahead') => {
    for (let reads = 0; reads < MAX_SPEND_READS && hasSpendMoved(m.mark, m.node?.standing.nodeHeadroomUsd !== undefined); reads++) await readAgain();
    if (m.node && !m.node.standing.mayPay) {
      throw new DecideError('QUOTA_EXHAUSTED', 402, m.node.standing.message ?? 'Your allowance on this node is used up. Add more, or set your own key in your AI settings.');
    }
    // Nothing is awaited between the last read and the hold.
    const standing = m.node?.standing;
    const held = holdCallSpend(gaii, {
      candidates: [standing ? { nodeKey: { estimateUsd: call.estimateUsd, room: standing, guessed: true, ...(standing.unlimited ? { unlimited: true } : {}) } } : {}],
      agentCap: m.agentCap,
      budget: budgetStandingOf(gaii, m.usage, call.prefs, call.dailyBudgetUsd, call.appId, call.estimateUsd, beside),
    });
    return { money: m, release: held.release };
  };
  const wait = call.wait;
  if (!wait) return take().catch((e: unknown) => { throw worded(e, gaii, m); });
  const until = Date.now() + (wait.beside ? NODE_WORK_WAIT_MS : RUN_WAIT_MS);
  const takeWhenFree = async (beside?: true | 'ahead', passTurn?: () => void) => {
    for (;;) {
      try { return await take(beside); } catch (e) {
        // The budget's own refusal is waited for in budget-hold.ts, which the end of a hold wakes.
        if (e instanceof BudgetHeldError || !onlyHeld(e, gaii, m) || Date.now() >= until) throw worded(e, gaii, m);
      }
      passTurn?.();
      await new Promise(r => { setTimeout(r, LOOK_AGAIN_MS); });
      await mustGoOn(wait.work);
    }
  };
  if (wait.beside) return inBesideTurn(wait.work, how => takeWhenFree(how));
  return inBudgetTurn(wait.work, passTurn => takeWhenFree(undefined, passTurn));
}
