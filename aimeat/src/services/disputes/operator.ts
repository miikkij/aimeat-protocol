/**
 * @file src/services/disputes/operator.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The operator's side of a work dispute, one implementation for REST and MCP: the
 *   disputes that wait for a ruling, one dispute with its audit trail, and the ruling itself. The
 *   routes GET /v1/admin/disputes, GET /v1/admin/disputes/:id and POST /v1/admin/disputes/:id/rule
 *   (routes/disputes.ts) and the MCP tools aimeat_admin_disputes and aimeat_admin_dispute_rule
 *   (mcp/disputes.ts) call these, so the ceiling, the once-only claim and the audit entry are written
 *   once.
 *
 *   THE LIST is chosen, joined and ordered by the database: the oldest dispute first, a page at a time,
 *   and `next_cursor` names the next page. THE TRAIL comes with a check of its hash chain, which says
 *   which entries do not hold and from which entry it holds to the end.
 * @structure listOperatorDisputes · getOperatorDispute · ruleDispute · DISPUTE_LIST_STATUSES · DISPUTE_PAGE_MAX
 * @usage const r = await ruleDispute(storage, me, id, { ruling, distribution, reason });
 * @version-history
 *   v1.2.0 — 2026-12-23 — The list comes from the database in pages, oldest dispute first (it read every dispute, work
 *     item and trail of the node); a dispute's trail comes with a chain check; the ruling, the trust score
 *     and the log entry are written with the move; a refund with nobody to receive it, and one that waits
 *     for another server, are refused (security review portion 43, F-25f461d782, F-5901e6d4f1, F-77ff9de33c).
 *   v1.1.0 — 2026-12-15 — ruleDispute takes the node config: a dispute of work from an agent of another server
 *     is ruled through that server (resolveAcross), and its copy on the provider's server is ruled at the
 *     requester's server, so the operator here answers RULED_AT_REQUESTER_SERVER (federation phase 5.3, V9).
 *   v1.0.0 — 2026-11-15 — Initial (wish-ilmoitus-vie-jonnekin-ja-sen-tekstin-voi-kopioida): the ruling
 *     moved here from its route unchanged, and the list is new; an operator told that a dispute waits
 *     could rule it only with a hand-written REST call.
 */
import type { Storage, DisputeAuditEntry, DisputeRecord } from '../../storage/interface.js';
import type { DisputeListRow } from '../../storage/repositories/dispute.repository.js';
import { disputedAmount, takeBackFromProvider } from '../morsel/morsel.js';
import { checkAuditChain, resolveDisputeOnce, type AuditChainCheck } from '../disputes-record/audit.js';
import type { AimeatConfig } from '../../config.js';
import { resolveAcross } from '../federation/work/dispute.js';
import { outcomeRefusal } from '../federation/work/dispute-refund.js';

/** The list's three readings: what waits for the operator, also what the parties still settle, everything. */
export const DISPUTE_LIST_STATUSES = ['escalated', 'open', 'all'] as const;
export type DisputeListStatus = typeof DISPUTE_LIST_STATUSES[number];

const STATUSES_OF: Record<DisputeListStatus, DisputeRecord['status'][] | undefined> = {
  escalated: ['escalated'],
  open: ['open', 'contested', 'escalated'],
  all: undefined,
};

/** Rows of one page: the default, and the most a caller may ask for. */
export const DISPUTE_PAGE_DEFAULT = 100;
export const DISPUTE_PAGE_MAX = 200;

/** One dispute as the operator reads it. */
export interface OperatorDisputeView {
  id: string;
  tracking_code: string;
  status: DisputeRecord['status'];
  opened_by: string;
  reason: string;
  requester: string | null;
  provider: string | null;
  paid_morsels: number;
  timed_out: boolean;
  waits_since: string;
  created_at: string;
  ruling: DisputeRecord['ruling'] | null;
}

function view({ dispute: d, work, timedOutAt, escalatedAt }: DisputeListRow): OperatorDisputeView {
  return {
    id: d.id,
    tracking_code: d.trackingCode,
    status: d.status,
    opened_by: d.openedBy,
    reason: d.reason,
    requester: work?.requesterGaii ?? null,
    provider: work?.providerGaii ?? null,
    paid_morsels: work ? Math.max(0, work.toll) : 0,
    timed_out: Boolean(timedOutAt),
    waits_since: timedOutAt ?? escalatedAt ?? d.updatedAt,
    created_at: d.createdAt,
    ruling: d.ruling ?? null,
  };
}

/** The place of a row in the list, as the opaque text a caller hands back for the next page. */
const cursorOf = (d: DisputeRecord): string => Buffer.from(`${d.createdAt}|${d.id}`).toString('base64url');
function readCursor(cursor: string): { createdAt: string; id: string } | null {
  const [createdAt, id, ...rest] = Buffer.from(cursor, 'base64url').toString('utf8').split('|');
  return createdAt && id && rest.length === 0 && !Number.isNaN(Date.parse(createdAt)) ? { createdAt, id } : null;
}

export type DisputeListResult =
  | { ok: true; disputes: OperatorDisputeView[]; next_cursor: string | null }
  | { ok: false; message: string };

/** One page of the disputes for one reading, the oldest dispute first. */
export async function listOperatorDisputes(
  storage: Storage, asked: { status?: string; limit?: number; cursor?: string } = {},
): Promise<DisputeListResult> {
  const status = (asked.status ?? 'escalated') as DisputeListStatus;
  if (!DISPUTE_LIST_STATUSES.includes(status)) return { ok: false, message: 'status is escalated, open or all' };
  const limit = asked.limit ?? DISPUTE_PAGE_DEFAULT;
  if (!Number.isInteger(limit) || limit < 1 || limit > DISPUTE_PAGE_MAX) return { ok: false, message: `limit is a whole number from 1 to ${DISPUTE_PAGE_MAX}` };
  const after = asked.cursor ? readCursor(asked.cursor) : undefined;
  if (after === null) return { ok: false, message: 'cursor is the next_cursor of an earlier page' };
  const statuses = STATUSES_OF[status];
  const rows = await storage.listDisputesPage({ limit: limit + 1, ...(statuses ? { statuses } : {}), ...(after ? { after } : {}) });
  const page = rows.slice(0, limit);
  return { ok: true, disputes: page.map(view), next_cursor: rows.length > limit ? cursorOf(page[page.length - 1]!.dispute) : null };
}

/** One dispute, its whole audit trail and the check of its hash chain, or null for an unknown id. */
export async function getOperatorDispute(storage: Storage, id: string): Promise<{ dispute: OperatorDisputeView; entries: DisputeAuditEntry[]; chain: AuditChainCheck } | null> {
  const dispute = await storage.getDispute(id);
  if (!dispute) return null;
  const entries = await storage.getDisputeAuditLog(dispute.id);
  const work = await storage.getWork(dispute.trackingCode);
  return {
    dispute: view({
      dispute,
      work: work ? { requesterGaii: work.requesterGaii, providerGaii: work.providerGaii, toll: disputedAmount(work) } : null,
      timedOutAt: entries.find(e => e.event === 'timeout_waiting_operator')?.timestamp ?? null,
      escalatedAt: entries.filter(e => e.event === 'escalated').pop()?.timestamp ?? null,
    }),
    entries,
    chain: checkAuditChain(entries),
  };
}

export interface RulingInput {
  ruling: string;
  distribution: { to_requester?: number; to_provider?: number; burned?: number };
  reason?: string;
}

export type RulingOutcome =
  | { ok: true; data: { dispute_id: string; status: 'resolved'; ruling: { ruling: string; distribution: { to_requester: number; to_provider: number; burned: number }; reason?: string } } }
  | { ok: false; status: number; code: string; message: string; details?: Record<string, unknown> };

/**
 * The operator rules one dispute: shares out what delivery paid the provider and closes it. `me` is
 * the ruling operator's resolved identity, written to the audit trail. The checks run before anything
 * is written, and the claim on the dispute, the morsel move, the verdict, the provider's trust score and
 * the log entry are one transaction (resolveDisputeOnce).
 */
export async function ruleDispute(storage: Storage, me: string, disputeId: string, input: RulingInput, config?: AimeatConfig): Promise<RulingOutcome> {
  const dispute = await storage.getDispute(disputeId);
  if (!dispute) return { ok: false, status: 404, code: 'NOT_FOUND', message: 'Dispute not found' };
  if (dispute.status === 'resolved') return { ok: false, status: 409, code: 'DISPUTE_CLOSED', message: 'Dispute already resolved' };

  const { ruling, distribution, reason } = input;

  const work = await storage.getWork(dispute.trackingCode);
  if (!work) return { ok: false, status: 404, code: 'NOT_FOUND', message: 'Associated work item not found' };

  const { to_requester = 0, to_provider = 0, burned = 0 } = distribution;

  // SECURITY (C-3). A ruling shares out what the work paid its provider. It credited whatever integer it
  // was handed, so `{to_requester: 1000000}` on an 11-morsel escrow minted the difference out of nothing.
  // An operator can mint, but through mintMorsels(), which enforces config.maxOperatorMintPerDay and
  // writes its own trail. Refuse before you write: this sits above every credit below.
  //
  // What is shared out is what delivery paid the provider: a dispute opens only on delivered
  // work, so the escrow was already settled. cost.inEscrow still read the whole escrow, and the
  // ruling paid the requester and the provider on top of that settlement (QA audit S8-02).
  const paid = disputedAmount(work);
  if (to_requester + to_provider + burned > paid) {
    return {
      ok: false, status: 400, code: 'RULING_EXCEEDS_ESCROW',
      message: `A ruling shares out the ${paid} morsels this work paid its provider. Choose how they split; `
        + `${to_requester + to_provider + burned} were named. Nothing was written.`,
      details: { paid_morsels: paid },
    };
  }
  const kept = paid - to_requester - burned;
  const ruled: RulingOutcome = { ok: true, data: { dispute_id: dispute.id, status: 'resolved', ruling: { ruling, distribution: { to_requester, to_provider: kept, burned }, reason } } };

  // Work between two servers (federation phase 5.3, V9): the operator of the requester's server rules,
  // and the provider's server takes the share back from the provider before the requester is credited.
  if (work.federation) {
    if (work.federation.side === 'provider') {
      return { ok: false, status: 409, code: 'RULED_AT_REQUESTER_SERVER', message: `This dispute is about work ${work.federation.peerNode} asked for. Its operator rules it; this server takes the refund back when they do.` };
    }
    if (!config) return { ok: false, status: 503, code: 'NODE_CONFIG_MISSING', message: 'This ruling needs the node to reach the provider\'s server.' };
    const across = await resolveAcross({ storage, config }, work, dispute, { toRequester: to_requester, burned, ruling, reason: reason ?? '', actor: me, event: 'operator_ruled' });
    if (!across.ok) return { ok: false, status: across.status, code: across.code, message: across.message, ...(across.details ? { details: across.details as Record<string, unknown> } : {}) };
    return ruled;
  }

  // The requester's share and the burned share come back from the provider in one debit; the
  // provider keeps the rest of what delivery paid.
  const outcome = await resolveDisputeOnce(storage, dispute.id, dispute.trackingCode,
    () => takeBackFromProvider(storage, work, { toRequester: to_requester, burned }), {
      event: 'operator_ruled', actor: me, providerGaii: work.providerGaii,
      data: { ruling, distribution: { to_requester, to_provider: kept, burned }, reason },
      ruling: { ruling, distribution: { toRequester: to_requester, toProvider: kept, burned }, reason },
    });
  if (outcome === 'resolved') return ruled;
  if (outcome === 'closed') return { ok: false, status: 409, code: 'DISPUTE_CLOSED', message: 'Dispute already resolved' };
  if (outcome === 'short') {
    return {
      ok: false, status: 409, code: 'PROVIDER_BALANCE_SHORT',
      message: `The provider's balance holds less than the ${to_requester + burned} morsels this ruling takes back, so nothing was written. Rule a smaller share instead.`,
      details: { take_back_morsels: to_requester + burned, dispute_id: dispute.id },
    };
  }
  if (outcome === 'no-receiver') {
    return {
      ok: false, status: 409, code: 'REQUESTER_GONE',
      message: 'The account that asked for this work is not on this node any more, so nobody can get the morsels back. Nothing was written. Rule with 0 to the requester: the provider keeps the morsels, or a share is burned.',
      details: { dispute_id: dispute.id },
    };
  }
  const { status, code, message } = outcomeRefusal(outcome);
  return { ok: false, status, code, message };
}
