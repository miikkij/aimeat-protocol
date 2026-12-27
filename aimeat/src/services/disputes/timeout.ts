/**
 * @file src/services/disputes/timeout.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The `dispute-timeout` job, once an hour. A dispute nobody settled goes to the operator 7 days
 *   after it opened, and 30 days after it opened the requester gets back what delivery paid the provider.
 *   It also finishes the refunds between two servers that are not done: one the other server has not
 *   answered, and one the provider here still owes (federation/work/dispute-refund.ts).
 *
 *   Every move goes through the code the parties and the operator use: escalateDispute, resolveDisputeOnce
 *   and the one writer of the log. The job had a hash rule of its own for its entries, so a log it had
 *   written to did not check; and the other server of the work was not told that a dispute had escalated.
 *
 *   A timeout that cannot return the morsels (the provider's balance is short, the requester's account is
 *   gone, the other server cannot be reached) leaves the dispute with the operator, writes one log entry
 *   and tells every operator once.
 * @structure runDisputeTimeoutJob
 * @usage await runDisputeTimeoutJob(config, storage);
 * @version-history
 *   v1.0.1 — 2026-12-25 — The entry that a timed-out dispute waits runs again after a lost deadlock (security review portion 58).
 *   v1.0.0 — 2026-12-23 — Moved from core-jobs.ts; the one log writer, the active disputes read in pages, the other server
 *     and the provider told of the escalation, and the unfinished refunds between two servers (security
 *     review portion 43, F-5901e6d4f1, F-fe2caf649e).
 */
import type { AimeatConfig } from '../../config.js';
import type { DisputeRecord, Storage, WorkRecord } from '../../storage/interface.js';
import { logger } from '../../utils/logger.js';
import { emitChange } from '../event-bus.js';
import { disputedAmount, takeBackFromProvider } from '../morsel/morsel.js';
import { resolveAcross, tellDisputeAcross } from '../federation/work/dispute.js';
import { finishAskedRefund, takeOwedRefund } from '../federation/work/dispute-refund.js';
import { ACTIVE_DISPUTE, DISPUTED_WORK, appendAuditEntry, resolveDisputeOnce } from '../disputes-record/audit.js';
import { listAcross } from '../disputes-record/across-records.js';
import { escalateDispute } from '../disputes-record/statements.js';
import { tellOperators, tellProvider } from '../disputes-record/notices.js';

const DAY = 24 * 3_600_000;
const ESCALATE_AFTER = 7 * DAY;
const RESOLVE_AFTER = 30 * DAY;
/** How long after the timeout the other server may be out of reach before the operators are told. */
const UNREACHABLE_AFTER = RESOLVE_AFTER + 7 * DAY;
const PAGE = 500;

const needsRuling = (id: string): string => `Dispute ${id} needs your ruling`;

/** Why a timed-out dispute still waits: the log entry's reason, and the notice's key and words. */
const WAITS = {
  short: {
    title: needsRuling,
    reason: 'Timed out after 30 days; the provider balance does not cover the refund', key: 'dispute_timeout_waiting',
    body: (amount: number) => `The dispute timed out after 30 days, but the provider's balance does not cover the refund of ${amount} morsels. Rule it on the Work page, or ask your AI to rule it.`,
  },
  'no-receiver': {
    title: needsRuling,
    reason: 'Timed out after 30 days; the account that asked for the work is not on this node', key: 'dispute_timeout_no_requester',
    body: (amount: number) => `The dispute timed out after 30 days, but the account that asked for the work is gone, so nobody can get the ${amount} morsels back. Rule it on the Work page, or ask your AI to rule it.`,
  },
  unreachable: {
    title: (id: string) => `The morsels of dispute ${id} are not back yet`,
    reason: 'Timed out after 30 days; the other server of the work cannot be reached', key: 'dispute_timeout_unreachable',
    body: (amount: number) => `The dispute timed out after 30 days, but the provider's server cannot be reached, so the ${amount} morsels are not back. This server keeps trying. Look at the dispute on the Work page, or ask your AI to show it.`,
  },
} as const;

/**
 * A timed-out dispute that cannot be resolved stays with the operator. The first round that finds it so
 * writes one log entry and tells every operator, so the dispute does not wait unseen; later rounds see
 * the entry and stay silent.
 */
async function tellTimeoutWaits(config: AimeatConfig, storage: Storage, disputeId: string, amount: number, why: keyof typeof WAITS): Promise<void> {
  const w = WAITS[why];
  const first = await storage.transaction(async () => {
    const current = await storage.lockDispute(disputeId);
    if (!current || !ACTIVE_DISPUTE.includes(current.status)) return false;
    if ((await storage.getDisputeAuditLog(disputeId, { events: ['timeout_waiting_operator'], withoutData: true })).length) return false;
    await appendAuditEntry(storage, disputeId, 'timeout_waiting_operator', 'system', { reason: w.reason, amount });
    return true;
  }, { againOnDeadlock: true });
  if (!first) return;
  logger.warn(`Dispute ${disputeId} timed out and waits for an operator ruling: ${w.reason}`, { amount });
  await tellOperators({ storage, config }, disputeId, {
    type: 'dispute_timeout_waiting', title: w.title(disputeId), body: w.body(amount),
    i18n: { key: w.key, vars: { id: disputeId, amount } },
  });
}

async function escalateAfterWeek(config: AimeatConfig, storage: Storage, work: WorkRecord, dispute: DisputeRecord): Promise<void> {
  // Moved on its status, so a dispute resolved since the read is never escalated again (secaudit2026oct22).
  if (await escalateDispute(storage, dispute, 'system', { reason: 'Auto-escalated after 7 days without resolution' }) !== 'escalated') return;
  logger.info(`Dispute ${dispute.id} auto-escalated after 7 days`);
  const deps = { storage, config };
  if (work.federation) await tellDisputeAcross(deps, work, 'escalated', { dispute_id: dispute.id }, { resend: true });
  await tellProvider(deps, work, dispute, 'dispute_escalated', 'system');
  emitChange('disputes');
}

/**
 * Return what delivery paid the provider to the requester, as every interactive resolution does
 * (moves.ts, QA audit S8-02), 30 days after the dispute opened. The dispute is claimed from `escalated`
 * only, so an operator ruling or a party's move at the same moment moves the refund once.
 */
async function resolveAfterMonth(config: AimeatConfig, storage: Storage, work: WorkRecord, dispute: DisputeRecord, age: number): Promise<void> {
  const toRequester = disputedAmount(work);
  const reason = 'Auto-resolved: dispute timed out after 30 days';
  if (work.federation) {
    // Work from an agent of another server: that server takes the toll back first. A refund it never
    // answered about is the operator's to look into, and is not asked for again.
    if ((await storage.getDisputeAuditLog(dispute.id, { events: ['refund_unanswered'], withoutData: true })).length) return;
    const across = await resolveAcross({ storage, config }, work, dispute, { toRequester, burned: 0, ruling: 'timeout', reason, actor: 'system', event: 'timeout_resolved' });
    if (across.ok) return;
    if (across.code === 'PROVIDER_BALANCE_SHORT') await tellTimeoutWaits(config, storage, dispute.id, toRequester, 'short');
    else if (across.code === 'REQUESTER_GONE') await tellTimeoutWaits(config, storage, dispute.id, toRequester, 'no-receiver');
    else {
      logger.warn(`Dispute ${dispute.id} timed out, but the provider's server did not take the refund back: ${across.code}`);
      if (age > UNREACHABLE_AFTER && across.code !== 'REFUND_IN_PROGRESS' && !across.unanswered) await tellTimeoutWaits(config, storage, dispute.id, toRequester, 'unreachable');
    }
    return;
  }
  const outcome = await resolveDisputeOnce(storage, dispute.id, work.trackingCode, () => takeBackFromProvider(storage, work, { toRequester }), {
    event: 'timeout_resolved', actor: 'system', from: ['escalated'], providerGaii: work.providerGaii,
    data: { reason: 'Auto-resolved after 30 days without operator ruling' },
    ruling: { ruling: 'timeout', distribution: { toRequester, toProvider: 0, burned: 0 }, reason },
  });
  if (outcome === 'short' || outcome === 'no-receiver') { await tellTimeoutWaits(config, storage, dispute.id, toRequester, outcome); return; }
  if (outcome !== 'resolved') return;
  logger.info(`Dispute ${dispute.id} auto-resolved (timeout after 30 days)`);
  emitChange('disputes');
}

/** Run `step`; one that fails is logged and the round goes on with the next dispute. */
async function guarded(disputeId: string, step: () => Promise<void>): Promise<void> {
  try {
    await step();
  } catch (err) {
    logger.error('dispute-timeout: a dispute could not be moved, and the next round tries again', { dispute: disputeId, error: (err as Error).message });
  }
}

/** One round of the job. */
export async function runDisputeTimeoutJob(config: AimeatConfig, storage: Storage): Promise<void> {
  const deps = { storage, config };
  const { asked, owed } = await listAcross(storage);
  for (const a of asked) await guarded(a.dispute_id, () => finishAskedRefund(deps, a));
  for (const o of owed) await guarded(o.dispute_id, () => takeOwedRefund(deps, o));

  const now = Date.now();
  let after: { createdAt: string; id: string } | undefined;
  for (;;) {
    const page = await storage.listDisputesPage({ statuses: ACTIVE_DISPUTE, limit: PAGE, ...(after ? { after } : {}) });
    for (const { dispute } of page) {
      const age = now - new Date(dispute.createdAt).getTime();
      // The oldest come first, so nothing after this one is due either.
      if (age <= ESCALATE_AFTER) return;
      await guarded(dispute.id, async () => {
        const work = await storage.getWork(dispute.trackingCode);
        // A copy of a dispute another server holds: that server's clock and operator decide (federation phase 5.3, V9).
        if (!work || !DISPUTED_WORK.includes(work.status) || work.federation?.side === 'provider') return;
        if (dispute.status !== 'escalated') await escalateAfterWeek(config, storage, work, dispute);
        else if (age > RESOLVE_AFTER) await resolveAfterMonth(config, storage, work, dispute, age);
      });
    }
    const last = page.at(-1);
    if (!last || page.length < PAGE) return;
    after = { createdAt: last.dispute.createdAt, id: last.dispute.id };
  }
}
