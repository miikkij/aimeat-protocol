/**
 * @file gate-expiry.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Durable-pause expiry for gate PendingApprovals. A pending approval may carry a
 *   `deadline`; once it passes, the default escalation is **abort** (fail-closed): the approval is
 *   marked `rejected` with note "expired" so nothing auto-proceeds on a stale, undecided gate
 *   (research #3 "deadline → null/abort"). Applied two ways: lazily on read (so the behavior is
 *   observable without waiting for a timer) and via the scheduled job core:gate-expiry
 *   (services/core-jobs.ts, every 10 minutes).
 * @structure
 *   - isOverdue() — pure predicate (pending + past deadline)
 *   - endApproval() — the node ends one approval that waits, with the reason
 *   - expireApproval() — mark one overdue approval rejected
 *   - expireOverdueApprovals() — sweep all overdue (used by the scheduled job + lazily by the list route)
 * @usage
 *   import { expireOverdueApprovals } from '../services/gate-expiry.js';
 * @version-history
 *   2026-12-26 — endApproval, split out of expireApproval: the approvals of a former member's agent end the
 *     same way (services/team/departed-approvals.ts; security review portion 62).
 *   2026-12-25 — An approval that somebody decides while the sweep runs keeps that decision: the expiry is
 *     written only on one that still waits (security review portion 59, F-dda0ed8bcd).
 *   2026-10-15 — The sweep runs as the scheduled job core:gate-expiry. startGateExpiryJob(), a
 *     setInterval nothing ever started, is removed: a proposal expired only when somebody opened
 *     the list or the decision (feature-list audit #59).
 *   v1.0.0 -- 2026-06-07 -- Phase 4: durable pause — abort-on-deadline.
 *   v1.1.0 -- 2026-09-25 -- The sweep tells the member whose suggested workspace change expired
 *     (services/workspace-suggestion-notices.ts): a suggestion is an approval that somebody is
 *     waiting on, and an expiry nobody hears of reads as an admin who never answered.
 */
import type { Storage, PendingApprovalRecord } from '../storage/interface.js';
import type { PendingApprovalUpdate } from '../storage/types/approvals.js';
import { isMemberChangeAction, noticeRequester } from './workspace/operations/suggestion-notices.js';

export function isOverdue(a: PendingApprovalRecord, nowIso: string): boolean {
  return a.status === 'pending' && !!a.deadline && a.deadline < nowIso;
}

/**
 * End one approval that still waits: nobody decided it, and the node says why in `reason`. `also` is what
 * else is written with it. False when somebody decided it first: that decision stays.
 */
export async function endApproval(
  storage: Storage, approvalId: string, nowIso: string, reason: string, also: Pick<PendingApprovalUpdate, 'prompt' | 'arguments'> = {},
): Promise<boolean> {
  const ended = await storage.updatePendingApproval(approvalId, {
    ...also,
    status: 'rejected',
    decidedBy: 'system',
    decidedAt: nowIso,
    resolutionNote: reason,
    updatedAt: nowIso,
  }, { status: 'pending' });
  return ended !== null;
}

/** Mark one overdue approval rejected. False when somebody decided it first: that decision stays. */
export async function expireApproval(storage: Storage, approvalId: string, nowIso: string): Promise<boolean> {
  return endApproval(storage, approvalId, nowIso, 'expired: deadline passed');
}

/** Sweep every overdue pending approval to rejected. Returns how many were expired. */
export async function expireOverdueApprovals(storage: Storage, nowIso: string): Promise<number> {
  let expired = 0;
  for (const a of await storage.listOverduePendingApprovals(nowIso)) {
    if (!await expireApproval(storage, a.id, nowIso)) continue;
    expired += 1;
    if (isMemberChangeAction(a.action)) await noticeRequester(storage, a, 'expired');
  }
  return expired;
}
