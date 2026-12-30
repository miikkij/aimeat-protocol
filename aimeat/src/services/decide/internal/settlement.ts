/**
 * @file src/services/decide/internal/settlement.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The money of one call to a decision provider: may a key the operator pays be used for
 *   this account, and what is recorded when the provider has answered. A decision (service.ts) and the
 *   test of a decision key (key-test.ts) are the same paid call, so both come here. The key test had a
 *   copy of the recording without the debit, and did not ask the allowance (security review portion 31).
 * @structure assertNodeMayPay · DecideCost · settleDecideCall
 * @usage
 *   await assertNodeMayPay(storage, config, gaii, 'decide');            // before the call, on the node's key
 *   await settleDecideCall(storage, config, account, gaii, { … });      // after it, before anything else is stored
 * @version-history
 *   v1.1.0 — 2026-12-22 — The debit is written before the usage row, and a key test on a node that gives
 *     no allowance debits nobody (security review portion 31).
 *   v1.0.0 — 2026-12-22 — Initial: moved from decide/service.ts, for the key test too (security review
 *     portion 31).
 */
import type { AimeatConfig } from '../../../config.js';
import type { AiDecisionKeyScope, Storage } from '../../../storage/interface.js';
import { logger } from '../../../utils/logger.js';
import { accountGoneError, type AccountWatch } from '../../ai/account-watch.js';
import { countOnNodeDay, debitAllowance, nodeKeyStanding, type NodeKeyStanding, type OperatorKey } from '../../ai/allowance.js';
import { recordAiUsage } from '../../ai/completion.js';
import { countForGoneAccount } from '../../ai/settlement.js';
import { DecideError } from '../../decide-record/errors.js';

/** Refuse 402 when a key the operator pays may not pay one more decision for this account. The key is
 *  another vendor's than OpenRouter's, whose balance therefore says nothing about it. */
export async function assertNodeMayPay(storage: Storage, config: AimeatConfig, gaii: string, which: OperatorKey): Promise<NodeKeyStanding> {
  const standing = await nodeKeyStanding(storage, config, gaii, which);
  if (standing.mayPay) return standing;
  throw new DecideError('QUOTA_EXHAUSTED', 402,
    standing.message ?? 'Your allowance on this node is used up. Add more, or set your own TypeSafe key in AI settings.');
}

type UsageCall = Parameters<typeof recordAiUsage>[3];

/** One answered call: the usage row's fields, and whose key paid. */
export interface DecideCost extends Omit<UsageCall, 'apiKeyScope' | 'source'> {
  source: string;
  /** `none`: no key was used, or the provider is local. Such a call costs nothing and has no usage row. */
  scope: AiDecisionKeyScope;
  usageToday: Parameters<typeof recordAiUsage>[2];
  /** The node's key paid and no allowance applied (NodeKeyStanding.unlimited): nothing to debit. */
  noAllowance?: boolean;
}

/**
 * Record an answered call: the debit from the allowance when the node's key paid, then its usage row.
 * The debit is first, as in ai/settlement.ts: a process that stops between the two has lost a
 * statistic, and not the money.
 * When the account was erased while the provider worked nothing is stored in its name: only the node's
 * own total of the day counts the call, and this throws ACCOUNT_GONE so that the caller stores nothing.
 */
export async function settleDecideCall(
  storage: Storage, config: AimeatConfig, account: AccountWatch, gaii: string, { scope, usageToday, noAllowance, ...call }: DecideCost,
): Promise<void> {
  if (await account.gone()) {
    await countForGoneAccount(storage, config, call.source, scope === 'node' ? call.costUsd : 0);
    throw accountGoneError();
  }
  if (scope === 'none') return;
  if (scope === 'node') {
    if (noAllowance) await countOnNodeDay(storage, config, call.costUsd);
    // The decision key is another vendor's than OpenRouter's (assertNodeMayPay).
    else await debitAllowance(storage, config, gaii, call.costUsd, call.provider ?? 'decide');
  }
  try {
    await recordAiUsage(storage, gaii, usageToday, { ...call, apiKeyScope: scope }, config);
  } catch (err) {
    logger.warn('[decide] usage record failed; the call was made and paid for', { gaii, source: call.source, error: String(err) });
  }
}
