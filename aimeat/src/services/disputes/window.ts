/**
 * @file src/services/disputes/window.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Until when a delivery can be disputed: the operator's number of days
 *   (`work.dispute_open_days`, 30 by default, 0 for no limit) from the delivery (Jouni, 2026-12-24).
 *   The one rule the refusal (moves.ts openDispute) and the date a requester reads
 *   (`dispute_until` on GET /v1/work/:tc) share.
 *
 *   A rating does not move the time. Work delivered before deliveries had a time of their own
 *   (migration 0181) counts from its last change, which is never earlier than its delivery, so nobody
 *   loses days to the change. A dispute that is open is never asked: the rule is about opening one, and
 *   work whose dispute ended is settled and cannot be disputed again.
 * @structure deliveredAtOf · disputeUntil · disputeWindowFields
 * @usage const until = disputeUntil(config, work);
 *        if (until !== null && Date.now() > Date.parse(until)) refuse();
 * @version-history
 *   v1.0.0 — 2026-12-24 — Initial.
 */
import type { AimeatConfig } from '../../config.js';
import type { WorkRecord } from '../../storage/interface.js';

const DAY_MS = 86_400_000;

/** When the work was delivered, or the last change of work stored without that time. */
export function deliveredAtOf(work: Pick<WorkRecord, 'deliveredAt' | 'updatedAt'>): string {
  return work.deliveredAt ?? work.updatedAt;
}

/** The last moment a dispute about this delivery may be opened, or null when the operator sets no limit. */
export function disputeUntil(config: Pick<AimeatConfig, 'disputeOpenDays'>, work: Pick<WorkRecord, 'deliveredAt' | 'updatedAt'>): string | null {
  if (!(config.disputeOpenDays > 0)) return null;
  return new Date(Date.parse(deliveredAtOf(work)) + config.disputeOpenDays * DAY_MS).toISOString();
}

/**
 * What a party reads about it beside a delivered work item: when it was delivered, and until when it can
 * be disputed. The requester's server holds the dispute, so a provider whose requester is on another
 * server reads no date here.
 */
export function disputeWindowFields(config: Pick<AimeatConfig, 'disputeOpenDays'>, work: WorkRecord): { delivered_at?: string; dispute_until?: string } {
  if (work.status !== 'delivered' && work.status !== 'rated') return {};
  const until = work.federation?.side === 'provider' ? null : disputeUntil(config, work);
  return { ...(work.deliveredAt ? { delivered_at: work.deliveredAt } : {}), ...(until ? { dispute_until: until } : {}) };
}
