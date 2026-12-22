/**
 * @file src/services/ai/call-run.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Running one planned AI call with its money held: the step every operation shares
 *   (text, the chat proxy, a picture, a transcription, an embedding, the spoken reply, speech).
 *
 *   It holds what the call may cost (node-key-hold.ts holdCallSpend), runs the candidates
 *   (route-run.ts), records the attempts that failed, and hands back the answer with one `settle`,
 *   which records what the call cost and ends the hold. Text and the proxy had this step and the
 *   other five operations had only parts of it, copied: they held nothing, so calls side by side
 *   passed the node's key, the daily budget and the agent's cap together (security review portion 31,
 *   F-6857f5f329).
 *
 *   ONE HOLD PER ATTEMPT. A call that asks the provider again (an empty answer) holds one attempt at
 *   a time: `mayAskAgain` raises the hold to what the attempts so far cost plus one more, and says no
 *   when that does not fit any longer (F-2602bbefc0, F-ba23965b62). Holding every possible attempt
 *   from the start would refuse a normal call near a limit.
 *
 *   A REQUEST THAT WAS SENT AND NOT ANSWERED, because its caller cancelled it or it timed out, may
 *   have been billed, and the provider tells the node nothing. On a key the operator pays the call's
 *   input price, or the price its attempt learned, is settled, never more than what the call holds,
 *   and the usage row's source says `estimated` (F-67763425b8). On a person's own key nothing is
 *   recorded: an estimate there could stop their next call over money nobody charged. A provider that
 *   answered with an HTTP refusal has answered: nothing is estimated for it, whatever its text says.
 *
 *   AN ACCOUNT ERASED WHILE THE MODEL WORKED receives nothing (account-watch.ts): no usage, no
 *   allowance, no ledger row, no provenance, no answer. Only the node's own total of the day counts
 *   what its key paid.
 * @structure AttemptMoney · HeldCallInput · HeldCall · runHeldCall
 * @usage
 *   const call = await runHeldCall({ storage, config, gaii, plan, source: 'ai-embed', appId }, (c) => gatewayEmbed(…));
 *   const settled = await call.settle({ model, … });
 * @version-history
 *   v1.2.0 — 2026-12-22 — A call that failed after its account was erased throws ACCOUNT_GONE whatever
 *     the provider said, and no other provider is tried for it (security review portion 31).
 *   v1.1.0 — 2026-12-22 — An unanswered call is estimated at what it holds at most, an HTTP refusal at
 *     nothing, and a call whose account is gone stores nothing (security review portion 31).
 *   v1.0.0 — 2026-12-22 — Initial (security review portion 31).
 */
import type { AimeatConfig } from '../../config.js';
import type { Storage } from '../../storage/interface.js';
import { logger } from '../../utils/logger.js';
import { accountGoneError, watchAccount, type AccountWatch } from './account-watch.js';
import { nodeKeyStanding } from './allowance.js';
import type { AiCallOutcome, AiCallSettlement } from './call-outcome.js';
import { planFor, type AiCallPlan } from './call-plan.js';
import { AiCompletionError } from './errors.js';
import { emptyAttemptsCostOf } from './failed-attempts.js';
import type { FailureClass } from './health.js';
import { holdCallSpend, tooCostlyMessage } from './node-key-hold.js';
import type { AiCandidate } from './route-plan.js';
import { neverReached, runRoute, type AiRoute } from './route-run.js';
import { countForGoneAccount, recordFailedAttempts, settleAiCall, type FailedAttempt } from './settlement.js';

/** What one attempt may ask about its money. */
export interface AttemptMoney {
  /** May the provider be asked once more, after this call's attempts cost `spentUsd`? */
  mayAskAgain(spentUsd: number): Promise<boolean>;
  /** The attempt learned its price before it sent anything (a provider's own price list): it is held
   *  from now on, and refused 402 when it does not fit what is left on the node's key. */
  holdPrice(usd: number): Promise<void>;
}

export interface HeldCallInput<T> {
  storage: Storage;
  config: AimeatConfig;
  gaii: string;
  plan: AiCallPlan;
  /** The usage rows' source, and the app they are recorded under. */
  source: string;
  appId?: string;
  signal?: AbortSignal;
  /** The candidates to run when the caller left some of the plan's out. */
  candidates?: AiCandidate[];
  /** The answer's own attempts that came back empty and were paid for. */
  paidBeforeAnswer?: (result: T, c: AiCandidate) => FailedAttempt[];
}

export interface HeldCall<T> {
  result: T;
  /** The plan as the candidate that answered it. */
  answered: AiCallPlan;
  route: AiRoute;
  /** Was the account removed while the call ran (account-watch.ts)? Asked before an answer is stored
   *  ahead of `settle`. */
  accountGone(): Promise<boolean>;
  /** Record what the call cost and end its hold. The route's last attempt gets the cost. `estimated`:
   *  the provider never said what it charged, and the usage row's source says so. When the account was
   *  removed while the call ran, nothing is stored under it and this throws ACCOUNT_GONE, so no caller
   *  goes on to store the answer. */
  settle(outcome: Omit<AiCallOutcome, 'source' | 'appId'>, how?: { estimated?: boolean }): Promise<AiCallSettlement>;
  /** The provider took the call and its answer never reached the node: on a key the operator pays the
   *  call's input price is recorded as an estimate, on any other nothing is. Ends the hold. */
  lost(why: string): Promise<void>;
  /** End the hold of a call there is nothing to settle for. Harmless after `settle`. */
  release(): void;
}

/** The money of one call while it runs: its holds, the price each candidate's attempt learned, and
 *  whether the account it is for is still there. */
interface RunningMoney {
  held: ReturnType<typeof holdCallSpend<AiCandidate>>;
  learnedUsd: Map<AiCandidate, number>;
  account: AccountWatch;
}

/**
 * What a request that was sent and never answered is recorded at: its input price, or the price the
 * attempt learned, and never more than the candidate still holds beside `knownUsd`, which its answers
 * have cost. The hold is what the account was told the call may cost.
 */
function unansweredUsd({ held, learnedUsd }: RunningMoney, c: AiCandidate, knownUsd: number): number {
  const usd = learnedUsd.get(c) ?? c.nodeKey?.inputUsd ?? 0;
  const holds = held.heldOnNodeKey(c);
  return holds === undefined ? usd : Math.min(usd, Math.max(0, holds - knownUsd));
}

/** Did the provider answer with a refusal? Its status says so whatever its text says. */
function refusedByProvider(e: unknown): boolean {
  const status = (e as { httpStatus?: unknown } | null)?.httpStatus;
  return typeof status === 'number' && status >= 400;
}

/** What a failed attempt cost: its empty answers as the provider priced them, and the estimate of a
 *  request that was sent on the operator's key and got no answer before it was cancelled or timed out. */
function failedCostOf(money: RunningMoney, e: unknown, c: AiCandidate, cls: FailureClass): { costUsd: number; estimated?: boolean } {
  const known = emptyAttemptsCostOf(e);
  const unanswered = !!c.nodeKey && (cls === 'cancelled' || cls === 'timeout') && !refusedByProvider(e)
    && !(e instanceof AiCompletionError) && !(e as { notSent?: boolean } | null)?.notSent && !neverReached(e);
  const estimate = unanswered ? unansweredUsd(money, c, known) : 0;
  return estimate > 0 ? { costUsd: known + estimate, estimated: true } : { costUsd: known };
}

/** The questions one candidate's attempt may ask about its money while the call holds it. */
function moneyOf(input: Pick<HeldCallInput<unknown>, 'storage' | 'config' | 'gaii' | 'plan'>, money: RunningMoney, c: AiCandidate): AttemptMoney {
  const { storage, config, gaii, plan } = input;
  const { held } = money;
  const standing = () => nodeKeyStanding(storage, config, gaii, c.provider.auth.type === 'env' ? 'provider' : 'openrouter');
  const oneMoreUsd = c.nodeKey?.estimateUsd ?? plan.budget?.holdUsd ?? 0;
  return {
    mayAskAgain: async (spentUsd) => {
      // Nobody is left to answer, and asking the standing would write the starter under the freed name.
      if (await money.account.gone()) return false;
      // The owner's limits, by what is really spent: an estimate never stops a call on an own key.
      if (held.budget.reachedWith(spentUsd)) return false;
      if (plan.agentCap && plan.agentCap.spentUsd + spentUsd >= plan.agentCap.capUsd) return false;
      if (c.nodeKey && !c.nodeKey.unlimited && oneMoreUsd + spentUsd > 0) {
        const now = await standing();
        if (!now.mayPay || !held.raiseNodeKey(c, spentUsd + oneMoreUsd, now, spentUsd)) return false;
      }
      held.budget.raise(spentUsd + oneMoreUsd);
      return true;
    },
    holdPrice: async (usd) => {
      if (await money.account.gone()) throw accountGoneError();
      if (c.nodeKey && !c.nodeKey.unlimited && usd > 0) {
        const now = await standing();
        if (!now.mayPay || !held.raiseNodeKey(c, usd, now)) {
          throw new AiCompletionError('QUOTA_EXHAUSTED', 402, now.mayPay ? tooCostlyMessage(usd, now.headroomUsd ?? 0) : now.message ?? tooCostlyMessage(usd, 0));
        }
      }
      held.budget.raise(usd);
      if (c.nodeKey) money.learnedUsd.set(c, usd);
    },
  };
}

/**
 * Run a planned call and hold its money while it runs. The caller settles the answer; a failure has
 * its attempts recorded and its hold ended here, and is thrown on as route-run.ts throws it.
 */
export async function runHeldCall<T>(
  input: HeldCallInput<T>, attempt: (c: AiCandidate, money: AttemptMoney) => Promise<T>,
): Promise<HeldCall<T>> {
  const { storage, config, gaii, plan, source, appId, signal } = input;
  const call = { ...(appId !== undefined ? { appId } : {}), source };
  const held = holdCallSpend(gaii, input.candidates ? { ...plan, candidates: input.candidates } : plan);
  const account = watchAccount(storage, gaii);
  const money: RunningMoney = { held, learnedUsd: new Map(), account };
  /** The node's key paid for an account that is gone: only the node's own total of the day counts it. */
  const countOnNodeOnly = (costs: Array<{ usd: number; scope: AiCandidate['keyScope'] }>): Promise<void> =>
    countForGoneAccount(storage, config, source, costs.reduce((sum, c) => sum + (c.scope === 'node' ? c.usd : 0), 0));
  const recordFailed = async (failed: FailedAttempt[]): Promise<void> => {
    if (await account.gone()) await countOnNodeOnly(failed.map(f => ({ usd: f.costUsd, scope: f.candidate.keyScope })));
    else await recordFailedAttempts(storage, config, gaii, plan, failed, call);
  };
  let run: Awaited<ReturnType<typeof runRoute<T>>>;
  try {
    run = await runRoute({
      storage, gaii, config, capability: plan.capability, candidates: held.candidates, chosenBy: plan.chosenBy,
      allowFallback: plan.allowFallback, rules: plan.rules, ...(signal ? { signal } : {}),
      ...(plan.noCreditModel ? { noCreditModel: plan.noCreditModel } : {}),
      mayTryNext: async () => !(await account.gone()),
    }, async (c) => {
      // Cancelled before anything was sent: nothing can have been billed.
      if (signal?.aborted) throw Object.assign(new Error('The call was cancelled before it was sent.'), { status: 502, notSent: true });
      return attempt(c, moneyOf(input, money, c));
    }, (e, c, cls) => failedCostOf(money, e, c, cls));
  } catch (e) {
    try {
      const { route, failed } = e as { route?: AiRoute; failed?: FailedAttempt[] };
      if (failed && (route?.fellBack || failed.some(f => f.costUsd > 0))) await recordFailed(failed);
    } finally { held.release(); }
    // Whatever the provider said, the caller learns that nobody is left to tell it to.
    if (await account.gone()) throw Object.assign(accountGoneError(), { cause: e });
    throw e;
  }
  const { result, candidate, route } = run;
  const paid = [...(route.fellBack ? run.failed : run.failed.filter(f => f.costUsd > 0)), ...(input.paidBeforeAnswer?.(result, candidate) ?? [])];
  // The answer is paid for: a failure to record what came before it does not take it away.
  if (paid.length) {
    await recordFailed(paid)
      .catch((err: unknown) => logger.warn('[ai] the attempts before an answer were not recorded', { gaii, source, error: String(err) }));
  }
  const answered = planFor(plan, candidate);
  return {
    result, answered, route,
    accountGone: account.gone,
    settle: async (outcome, how) => {
      try {
        if (await account.gone()) {
          await countOnNodeOnly([{ usd: outcome.costUsd, scope: answered.keyScope }]);
          throw accountGoneError();
        }
        const settled = await settleAiCall(storage, config, gaii, answered, {
          ...outcome, ...call, ...(how?.estimated ? { source: `${source}:estimated` } : {}),
        });
        route.attempts[route.attempts.length - 1].costUsd = outcome.costUsd;
        return settled;
      } finally { held.release(); }
    },
    lost: async (why) => {
      try {
        const known = paid.reduce((sum, f) => sum + (f.candidate === candidate ? f.costUsd : 0), 0);
        const costUsd = candidate.nodeKey ? unansweredUsd(money, candidate, known) : 0;
        if (costUsd > 0) await recordFailed([{ candidate, error: why, costUsd, estimated: true }]);
      } finally { held.release(); }
    },
    release: held.release,
  };
}
