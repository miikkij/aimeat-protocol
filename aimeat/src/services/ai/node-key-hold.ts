/**
 * @file src/services/ai/node-key-hold.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What one call on the node's shared AI key may cost, decided before it runs.
 *
 *   The node's key (AIMEAT_OPENROUTER_INSTANCE_KEY) pays for people who have no key of their own, up
 *   to each person's allowance (services/ai/allowance.ts). The allowance was a yes or no on whether any
 *   of it was left, and the cost was debited after the provider answered, while the caller named the
 *   model and the answer's length. So an account with a few cents left could start many calls side by
 *   side to an expensive model with a long answer, and the node's key paid all of them
 *   (secaudit2026oct22, node-key-allowance-precheck-unbounded-call-cost). Now:
 *   - the answer's length on the node's key is at most ai.node_key_max_output_tokens (default 32000;
 *     0 is no limit): a call that names none or more gets that many, and its answer says when it was
 *     cut short (`truncated`, finish reason `length`);
 *   - the planner prices the call from the prompt's size and that length with the model catalogue,
 *     and a call that costs more than what is left for this account (less what its calls in flight
 *     hold) is treated as a spent allowance: a text call that named no model gets the free model, any
 *     other is refused with the price, what is left, and the ways forward;
 *   - while the call runs, its estimate is held against the account (and in 'limits' mode against the
 *     node's daily limit too), so calls side by side cannot together pass what is left; the hold ends
 *     when the call is settled or fails.
 *   Calls on a person's or an agent's own key are not touched by any of this. The owner's daily budget
 *   and an app's cap are held for every key, by holdCallSpend (budget-hold.ts).
 *
 *   PER PROCESS, like every limiter here: a node runs one process.
 * @structure nodeKeyOutputCap · outputCapOf · nodeKeyRoomUsd · tooCostlyMessage · holdCallSpend · holdNodeKeyCandidates
 * @usage
 *   Every operation goes through services/ai/call-run.ts runHeldCall, which takes and ends the holds.
 * @version-history
 *   2026-12-22 -- The end of a call's holds moves the spend mark (spend-mark.ts; round 13 of portion 31).
 *   2026-12-22 -- A hold says what it holds now, which bounds what a cancelled call is debited
 *     (security review portion 31).
 *   2026-12-22 -- holdCallSpend also holds the owner's daily budget and the app's cap; a hold can be
 *     raised before another attempt (security review portion 31, F-f82774d1d0, F-2602bbefc0).
 *   2026-12-16 -- holdCallSpend: the asking agent's daily cap is held with the node-key estimates, so a
 *     capped agent's calls side by side no longer all pass the cap (security review portion 19, F-a30c7e0db6).
 *   v1.0.1 -- 2026-10-27 -- A text model the catalogue does not price is held too (route-plan.ts; secaudit2026oct26).
 *   v1.0.0 — 2026-10-25 — Initial (secaudit2026oct22, node-key-allowance-precheck-unbounded-call-cost).
 */
import type { AimeatConfig } from '../../config.js';
import { AiCompletionError } from '../ai-record/errors.js';
import { holdAgentCap, type AgentCapStanding } from './agent-keys.js';
import { holdBudget, type BudgetHold, type BudgetStanding } from './budget-hold.js';
import { noteCallEnded } from './spend-mark.js';

/** What may still be spent on the node's key, as nodeKeyStanding answered it at plan time. */
export interface NodeKeyRoom {
  headroomUsd?: number;
  nodeHeadroomUsd?: number;
}

/** What a node-key candidate carries from the planner to the call. */
export interface NodeKeyHold {
  /** The call's price by the catalogue, at most. A text model it does not price: the settlement's
   *  fallback rates, at most what was left (route-plan.ts). */
  estimateUsd: number;
  /** The answer's length the call is sent with, when the node's limit applies. */
  maxTokens?: number;
  /** What was left at plan time. */
  room: NodeKeyRoom;
  /** The estimate is a guess and not a price (call-estimate.ts): it is held, and never refuses. */
  guessed?: boolean;
  /** What the call's input alone costs, settled when a sent call is cancelled or times out. */
  inputUsd?: number;
  /** The operator's own provider key (`auth.env`): the length limit shortens a length the call names,
   *  and is not sent when it names none, because such a server may refuse a length it cannot give. */
  namedLengthOnly?: boolean;
  /** No allowance applies to this key for this account (allowance.ts nodeKeyStanding): nothing is held. */
  unlimited?: boolean;
}

/** The answer's length one candidate is asked for: the call's own, under the node's limit on its key. */
export function outputCapOf(
  config: Pick<AimeatConfig, 'aiNodeKeyMaxOutputTokens'>, c: { nodeKey?: NodeKeyHold }, maxTokens?: number,
): number | undefined {
  if (!c.nodeKey || (c.nodeKey.namedLengthOnly && !maxTokens)) return maxTokens;
  return nodeKeyOutputCap(config, maxTokens);
}

/** The answer's length on the node's key: the caller's, at most the operator's limit; the limit when the caller named none. */
export function nodeKeyOutputCap(config: Pick<AimeatConfig, 'aiNodeKeyMaxOutputTokens'>, maxTokens?: number): number | undefined {
  const cap = config.aiNodeKeyMaxOutputTokens;
  if (!(Number.isInteger(cap) && cap > 0)) return maxTokens;
  return typeof maxTokens === 'number' && maxTokens > 0 ? Math.min(maxTokens, cap) : cap;
}

const heldByAccount = new Map<string, number>();
let heldOnNode = 0;

/** What may still be spent for this account now: what was left, less what its calls in flight hold. */
export function nodeKeyRoomUsd(gaii: string, room: NodeKeyRoom): number {
  const mine = (room.headroomUsd ?? 0) - (heldByAccount.get(gaii) ?? 0);
  return room.nodeHeadroomUsd === undefined ? mine : Math.min(mine, room.nodeHeadroomUsd - heldOnNode);
}

/** The refusal when a call would cost more than is left. */
export function tooCostlyMessage(estimateUsd: number, roomUsd: number): string {
  return `This call could cost up to about $${estimateUsd.toFixed(4)} on this node's shared AI key, and $${Math.max(0, roomUsd).toFixed(4)} is left for you `
    + 'now, counting your calls still running. Ask for a shorter answer (max_tokens), choose a cheaper model, or set your own key in your AI settings.';
}

/** One candidate's hold: `raise` sets it to another amount, and answers false and changes nothing when
 *  that no longer fits what is left beside the account's other calls. */
interface TakenHold {
  release(): void;
  raise(usd: number, room: NodeKeyRoom, spentUsd?: number): boolean;
  /** What it holds now; undefined when nothing is held for this key at all (`unlimited`). */
  heldUsd(): number | undefined;
}

/** Take the hold for one call, or null when it no longer fits (calls that started since the plan took the room). */
function take(gaii: string, hold: NodeKeyHold): TakenHold | null {
  let usd = hold.unlimited ? 0 : hold.estimateUsd;
  if (usd > 0) {
    const room = nodeKeyRoomUsd(gaii, hold.room);
    // A guess holds at most what is left now; with nothing left the call waits, as a priced one does.
    if (hold.guessed && room > 0) usd = Math.min(usd, room);
    if (usd > room) return null;
  }
  const onNode = hold.room.nodeHeadroomUsd !== undefined;
  let mine = 0;
  const set = (next: number): void => {
    const left = (heldByAccount.get(gaii) ?? 0) + next - mine;
    if (left > 1e-12) heldByAccount.set(gaii, left); else heldByAccount.delete(gaii);
    if (onNode) heldOnNode = Math.max(0, heldOnNode + next - mine);
    mine = next;
  };
  if (usd > 0) set(usd);
  let done = false;
  return {
    release: () => { if (!done) { done = true; set(0); } },
    heldUsd: () => (hold.unlimited ? undefined : mine),
    raise: (next, room, spentUsd = 0) => {
      if (done || hold.unlimited) return true;
      // What is left for this call: what the others leave, its own hold not counted against it.
      const left = nodeKeyRoomUsd(gaii, room) + mine;
      // A guess takes at most what is left, as `take` does, while the call has not spent all of it.
      if (hold.guessed && left > spentUsd) next = Math.min(next, left);
      if (next > left) return false;
      set(next);
      return true;
    },
  };
}

/** What a call holds while it runs (holdCallSpend). */
export interface CallHold<C> {
  candidates: C[];
  release: () => void;
  /** Hold `usd` for this candidate on the node's key from now on, `spentUsd` of it already spent:
   *  false when it does not fit. A candidate on another key always fits. */
  raiseNodeKey: (c: C, usd: number, room: NodeKeyRoom, spentUsd?: number) => boolean;
  /** What this candidate holds on the node's key now; undefined when nothing is held for it. */
  heldOnNodeKey: (c: C) => number | undefined;
  budget: BudgetHold;
}

/**
 * Hold what one planned call may spend while it runs: its estimate against the asking agent's daily
 * cap (ai/agent-keys.ts holdAgentCap, refused 402 AGENT_QUOTA_EXHAUSTED when the agent's spend and
 * its calls in flight already reach the cap), against the owner's daily budget and the app's cap
 * (budget-hold.ts), then the node-key candidates' estimates. One release ends every hold; call it once
 * the call is settled or failed.
 */
export function holdCallSpend<C extends { nodeKey?: NodeKeyHold }>(
  gaii: string, plan: { candidates: C[]; agentCap?: AgentCapStanding; budget?: BudgetStanding },
): CallHold<C> {
  const cap = holdAgentCap(plan.agentCap);
  if ('refusal' in cap) throw new AiCompletionError('AGENT_QUOTA_EXHAUSTED', 402, cap.refusal);
  let budget: BudgetHold | undefined;
  try {
    budget = holdBudget(plan.budget);
    const spend = budget;
    const held = holdNodeKeyCandidates(gaii, plan.candidates);
    let done = false;
    return {
      candidates: held.candidates, raiseNodeKey: held.raise, heldOnNodeKey: held.heldUsd, budget: spend,
      release: () => {
        if (done) return;
        done = true;
        held.release(); spend.release(); cap.release();
        noteCallEnded(gaii);
      },
    };
  } catch (e) {
    budget?.release();
    cap.release();
    throw e;
  }
}

/**
 * Hold the estimate of every node-key candidate before the route runs. A candidate whose hold no
 * longer fits is left out; when that leaves none, the call is refused with the price. The release
 * ends every hold; call it once the call is settled or failed.
 */
export function holdNodeKeyCandidates<C extends { nodeKey?: NodeKeyHold }>(
  gaii: string, candidates: C[],
): {
  candidates: C[]; release: () => void; heldUsd: (c: C) => number | undefined;
  raise: (c: C, usd: number, room: NodeKeyRoom, spentUsd?: number) => boolean;
} {
  const taken = new Map<C, TakenHold>();
  const kept: C[] = [];
  let refused: NodeKeyHold | null = null;
  for (const c of candidates) {
    if (!c.nodeKey) { kept.push(c); continue; }
    const hold = take(gaii, c.nodeKey);
    if (hold) { taken.set(c, hold); kept.push(c); } else refused ??= c.nodeKey;
  }
  if (kept.length === 0 && refused) {
    throw new AiCompletionError('QUOTA_EXHAUSTED', 402, tooCostlyMessage(refused.estimateUsd, nodeKeyRoomUsd(gaii, refused.room)));
  }
  return {
    candidates: kept,
    release: () => { for (const h of taken.values()) h.release(); },
    heldUsd: (c) => taken.get(c)?.heldUsd(),
    raise: (c, usd, room, spentUsd) => taken.get(c)?.raise(usd, room, spentUsd) ?? true,
  };
}
