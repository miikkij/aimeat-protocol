/**
 * @file src/services/federation/work/dispute.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A dispute about work between two servers (federation phase 5.3, decision V9 of
 *   2026-12-14). The dispute lives at the requester's home, which held the escrow: its requester opens
 *   and withdraws it there, and its operator rules there. The provider's server keeps a copy under the
 *   same id, so the provider sees the dispute and answers it from their own server, and it takes the
 *   refund back from the provider, whose balance is there.
 *
 *   THE STEPS. `opened`, `escalated` and `withdrawn` keep the copy in step with the dispute. `refund`
 *   moves morsels, and the provider's server always moves first, because only its debit can fail: from
 *   the home, a ruling (or the 30-day timeout) asks the provider's server to take the refund back, and
 *   credits the requester only after its signed ack; from the provider's server, a provider who accepts
 *   fault is checked for the balance, the home credits the requester and resolves, and then the
 *   provider's server takes it back. Every step is signed and kept on both rows (wire.ts).
 *
 *   THE PROVIDER'S ANSWERS. A counter-statement, a new delivery and a partial offer go to the home first
 *   (contested, redelivered, offer); the requester accepts or rejects there, and an accepted partial
 *   refund moves morsels as a ruling does (resolveAcross). Moves that change nothing waiting for the other
 *   server are sent again later when it does not answer now (outbox.ts).
 * @structure tellDisputeAcross() · resolveAcross() · acceptFaultAcross() · receiveDisputeStep()
 * @version-history
 *   v1.2.0 — 2026-12-15 — A move waits behind an earlier one of the same item still in the outbox; a refund on settled work
 *     reopens its settlement, so the next one carries it as a correction (change-prover run of phase 5.4).
 *   v1.1.0 — 2026-12-15 — The provider's counter-statement, new delivery and partial offer, and the requester's answers to them,
 *     across servers; moves that wait for nothing are sent again later (federation phase 5.4).
 *   v1.0.0 — 2026-12-15 — Initial (federation phase 5.3).
 */
import { randomUUID } from 'node:crypto';
import type { AimeatConfig } from '../../../config.js';
import type { DisputeRecord, Storage, SignedWorkStep, WorkRecord } from '../../../storage/interface.js';
import type { PeerInfo } from '../../federation.js';
import { success, error } from '../../../middleware/envelope.js';
import { emitChange } from '../../event-bus.js';
import { refreshTrustScore } from '../../trust.js';
import { logger } from '../../../utils/logger.js';
import { ownerGhiiOf } from '../../../utils/gaii.js';
import { takeBackFromProvider } from '../../morsel.js';
import { appendAuditEntry, resolveDisputeOnce, ACTIVE_DISPUTE, DISPUTED_WORK } from '../../disputes/audit.js';
import { ackFor, signWorkStep, type WorkDisputeEvent, type WorkStep } from './wire.js';
import { sendWorkStep } from './send.js';
import { enqueueWorkStep, waitsInOutbox } from './outbox.js';

type Deps = { storage: Storage; config: AimeatConfig; peers?: ReadonlyMap<string, PeerInfo> };
type Answer = { status: number; body: unknown };
type Refusal = { ok: false; status: number; code: string; message: string; details?: unknown };


/**
 * Send dispute `event` of `work` to the other server and keep both signed steps. Ok, or why the
 * other server did not take it. Never throws.
 */
export async function tellDisputeAcross(
  deps: Deps, work: WorkRecord, event: WorkDisputeEvent, extra: { dispute_id: string; reason?: string; to_requester?: number; burned?: number; output?: Record<string, unknown> },
  /** `resend`: a move that changes nothing that waits for the other server is kept for another try when it cannot be told now (outbox.ts). */
  opts: { resend?: boolean } = {},
): Promise<{ ok: true } | Refusal> {
  const f = work.federation;
  if (!f) return { ok: true };
  const body = { step: 'dispute' as const, tracking_code: work.trackingCode, to_node: f.peerNode, event, ...extra };
  // An earlier move of this item waits in the outbox: a move kept for another try goes after it, in
  // order, and one that must be told first is not made until the earlier one is taken (change-prover run
  // of phase 5.4: a withdrawal refused before the queued opening arrived left the copy open).
  if (await waitsInOutbox(deps.storage, work.trackingCode)) {
    if (opts.resend) await enqueueWorkStep(deps.storage, f.peerNode, body);
    return { ok: false, status: 503, code: 'PEER_UNREACHABLE', message: `An earlier move of this work waits to reach ${f.peerNode}; ${opts.resend ? 'this one is sent after it' : 'try again when it has'}.` };
  }
  const later = async (r: Refusal): Promise<Refusal> => {
    if (opts.resend && (r.status >= 500 || r.code === 'PEER_UNREACHABLE')) await enqueueWorkStep(deps.storage, f.peerNode, body);
    return r;
  };
  try {
    const step = await signWorkStep(deps.storage, deps.config.nodeId, body);
    if (!step) return { ok: false, status: 503, code: 'NODE_KEY_MISSING', message: 'This server has no node key yet.' };
    const sent = await sendWorkStep(deps, f.peerNode, step);
    if (!sent.ok) return later({ ok: false, status: 502, code: 'PEER_UNREACHABLE', message: `${f.peerNode} could not be told: ${sent.message}` });
    if (sent.status >= 300 || !sent.ack) {
      const e = (sent.json as { error?: { code?: string; message?: string; details?: unknown } } | null)?.error;
      return later({ ok: false, status: sent.status >= 400 && sent.status < 500 ? sent.status : 502, code: e?.code ?? 'PEER_REFUSED', message: `${f.peerNode} did not take it: ${e?.message ?? 'no signed acknowledgement'}`, details: e?.details });
    }
    await deps.storage.appendWorkStep(work.trackingCode, step);
    await deps.storage.appendWorkStep(work.trackingCode, sent.ack.signed);
    return { ok: true };
  } catch (err) {
    logger.warn('A dispute step could not be sent to the other server', { tracking_code: work.trackingCode, event, error: (err as Error).message });
    return later({ ok: false, status: 502, code: 'PEER_UNREACHABLE', message: `${f.peerNode} could not be told.` });
  }
}

/** Credit the requester of `work` its refund here, with the ledger line a local refund writes. */
async function creditRequester(storage: Storage, work: WorkRecord, amount: number): Promise<boolean> {
  if (amount <= 0) return true;
  if (!await storage.creditBalance(work.requesterGaii, amount)) return false;
  await storage.addTransaction({
    id: `tx-${randomUUID()}`, gaii: work.requesterGaii, type: 'dispute_refund', amount,
    counterpartyGaii: work.providerGaii, trackingCode: work.trackingCode, timestamp: new Date().toISOString(),
  });
  return true;
}

/** A refund on work a settlement already took in: the next settlement carries it as a correction (settlement.ts). */
async function reopenAfterRefund(storage: Storage, trackingCode: string, moved: number): Promise<void> {
  if (moved > 0) await storage.reopenWorkSettlement(trackingCode);
}

/**
 * The requester's home resolves `dispute` of work from another server: the provider's server takes
 * `toRequester` and `burned` back from the provider first, and then the requester is credited and the
 * dispute resolved here, with `ruling` recorded. A refusal of the provider's server changes nothing.
 */
export async function resolveAcross(
  deps: Deps, work: WorkRecord, dispute: DisputeRecord,
  r: { toRequester: number; burned: number; ruling: string; reason: string; actor: string; event: string },
): Promise<{ ok: true } | Refusal> {
  const { storage } = deps;
  const current = await storage.getDispute(dispute.id);
  if (!current || current.status === 'resolved') return { ok: false, status: 409, code: 'DISPUTE_CLOSED', message: 'Dispute already resolved' };
  const told = await tellDisputeAcross(deps, work, 'refund', { dispute_id: dispute.id, to_requester: r.toRequester, burned: r.burned, reason: r.reason });
  if (!told.ok) return told;
  // The provider's server took the toll share back; the requester's share is credited here. A burned
  // share was taken there and is credited to nobody.
  const outcome = await resolveDisputeOnce(storage, dispute.id, work.trackingCode, () => creditRequester(storage, work, r.toRequester));
  if (outcome !== 'resolved') {
    // Resolved here meanwhile by another call: the provider's server took the refund back for it already.
    logger.error('A dispute between two servers resolved twice: the provider\'s server took a refund back for a dispute resolved here meanwhile', { dispute: dispute.id, tracking_code: work.trackingCode });
    return { ok: false, status: 409, code: 'DISPUTE_CLOSED', message: 'Dispute already resolved' };
  }
  await reopenAfterRefund(storage, work.trackingCode, r.toRequester + r.burned);
  const paid = work.cost.toll ?? 0;
  await storage.updateDispute(dispute.id, {
    ruling: { ruling: r.ruling, distribution: { toRequester: r.toRequester, toProvider: paid - r.toRequester - r.burned, burned: r.burned }, reason: r.reason },
    updatedAt: new Date().toISOString(),
  });
  await appendAuditEntry(storage, dispute.id, r.event, r.actor, { to_requester: r.toRequester, burned: r.burned, across: work.federation?.peerNode });
  emitChange('disputes');
  return { ok: true };
}

/**
 * The provider's server: the provider accepts fault in a dispute of work from another server. The
 * balance is checked, the requester's home credits the requester and resolves, and the toll is taken
 * back here.
 */
export async function acceptFaultAcross(deps: Deps, work: WorkRecord, dispute: DisputeRecord, actor: string): Promise<{ ok: true; refund: number } | Refusal> {
  const { storage } = deps;
  const refund = Math.max(0, work.cost.toll ?? 0);
  // The balance is the person's, whichever of their agents provided the work (security.md, morsels).
  const owner = await storage.getGHII(ownerGhiiOf(work.providerGaii));
  if ((owner?.morselBalance ?? 0) < refund) {
    return { ok: false, status: 409, code: 'PROVIDER_BALANCE_SHORT', message: `Your balance holds fewer than the ${refund} morsels this work paid you, so nothing changed.`, details: { refund_morsels: refund, tracking_code: work.trackingCode } };
  }
  const told = await tellDisputeAcross(deps, work, 'refund', { dispute_id: dispute.id, to_requester: refund, reason: 'The provider accepted fault.' });
  if (!told.ok) return told;
  const outcome = await resolveDisputeOnce(storage, dispute.id, work.trackingCode, () => takeBackFromProvider(storage, work, { toRequester: refund }));
  if (outcome !== 'resolved') {
    logger.error('The requester\'s home refunded a fault the provider then could not cover here', { dispute: dispute.id, tracking_code: work.trackingCode, outcome });
  } else {
    await reopenAfterRefund(storage, work.trackingCode, refund);
  }
  await storage.updateDispute(dispute.id, {
    ruling: { ruling: 'requester_wins', distribution: { toRequester: refund, toProvider: 0, burned: 0 }, reason: 'The provider accepted fault.' },
    updatedAt: new Date().toISOString(),
  });
  await refreshTrustScore(storage, work.providerGaii);
  await appendAuditEntry(storage, dispute.id, 'accept_fault', actor, { full_refund: true, refund_morsels: refund, across: work.federation?.peerNode });
  emitChange('disputes');
  return { ok: true, refund };
}

/** A dispute step from the other server of work this node holds a row of. */
export async function receiveDisputeStep(deps: Deps, fromNode: string, step: WorkStep, signed: SignedWorkStep): Promise<Answer> {
  const { storage, config } = deps;
  const refuse = (status: number, code: string, message: string, details?: unknown): Answer => ({ status, body: error(config.nodeId, code, message, undefined, details) });
  const work = await storage.getWork(step.tracking_code);
  const f = work?.federation;
  if (!work || !f || f.peerNode !== fromNode) return refuse(404, 'NOT_FOUND', `This server holds no work ${step.tracking_code} with ${fromNode}.`);
  const id = typeof step.dispute_id === 'string' && /^dispute-[0-9a-f]{16}$/.test(step.dispute_id) ? step.dispute_id : '';
  if (!id) return refuse(400, 'VALIDATION_ERROR', 'A dispute step names its dispute id.');
  const now = new Date().toISOString();
  const answer = async (status: string): Promise<Answer> => {
    await storage.appendWorkStep(work.trackingCode, signed);
    const ack = await ackFor(storage, config.nodeId, step, status);
    if (ack) await storage.appendWorkStep(work.trackingCode, ack);
    emitChange('disputes');
    emitChange('work');
    return { status: 200, body: success(config.nodeId, { tracking_code: work.trackingCode, dispute_id: id, ack }) };
  };
  const existing = await storage.getDisputeByTrackingCode(work.trackingCode);
  const actor = f.side === 'provider' ? work.requesterGaii : work.providerGaii;

  if (step.event === 'opened') {
    // Only the home opens one; the provider's server keeps the copy.
    if (f.side !== 'provider') return refuse(403, 'ACCESS_DENIED', 'Only the requester\'s server opens a dispute of this work.');
    if (existing && existing.status !== 'resolved') return existing.id === id ? answer('disputed') : refuse(409, 'CONFLICT', 'A dispute is already open for this work item');
    const made = await storage.transaction(async () => {
      if (!await storage.transitionWorkStatus(work.trackingCode, ['delivered', 'rated'], 'disputed', now)) return null;
      return storage.createDispute({ id, trackingCode: work.trackingCode, status: 'open', openedBy: work.requesterGaii, reason: String(step.reason ?? '').slice(0, 2000), createdAt: now, updatedAt: now });
    });
    if (!made) return refuse(409, 'CONFLICT', `Cannot dispute work in status "${(await storage.getWork(work.trackingCode))?.status ?? 'unknown'}"`);
    await appendAuditEntry(storage, id, 'dispute_opened', actor, { reason: step.reason, across: fromNode });
    return answer('disputed');
  }
  if (!existing || existing.id !== id) return refuse(404, 'DISPUTE_CLOSED', 'No such dispute of this work here.');
  if (step.event === 'escalated') {
    if (existing.status === 'escalated') return answer('escalated');
    if (!await storage.transitionDisputeStatus(id, ACTIVE_DISPUTE, 'escalated', now)) return refuse(404, 'DISPUTE_CLOSED', 'No active dispute');
    await storage.transitionWorkStatus(work.trackingCode, DISPUTED_WORK, 'escalated', now);
    await appendAuditEntry(storage, id, 'escalated', actor, { across: fromNode });
    return answer('escalated');
  }
  if (step.event === 'withdrawn' || step.event === 'redelivery_accepted') {
    // The requester ends it at home without money: withdrawn, or the new delivery accepted.
    if (f.side !== 'provider') return refuse(403, 'ACCESS_DENIED', 'Only the requester\'s server ends a dispute of this work.');
    if (existing.status === 'resolved') return answer('settled');
    if (await resolveDisputeOnce(storage, id, work.trackingCode, async () => true) === 'closed') return refuse(404, 'DISPUTE_CLOSED', 'No active dispute');
    await refreshTrustScore(storage, work.providerGaii);
    await appendAuditEntry(storage, id, step.event === 'withdrawn' ? 'withdraw_dispute' : 'accept_redelivery', actor, { across: fromNode });
    return answer('settled');
  }
  if (step.event === 'offer_rejected') {
    if (f.side !== 'provider') return refuse(403, 'ACCESS_DENIED', 'Only the requester\'s server rejects an offer of this work.');
    if (existing.status === 'resolved') return refuse(404, 'DISPUTE_CLOSED', 'No active dispute');
    await appendAuditEntry(storage, id, 'partial_rejected', actor, { across: fromNode });
    return answer(existing.status);
  }
  // The provider's moves reach the home, where the dispute is decided (V9).
  if (step.event === 'contested' || step.event === 'redelivered' || step.event === 'offer') {
    if (f.side !== 'requester') return refuse(403, 'ACCESS_DENIED', 'Only the provider\'s server sends the provider\'s answer to a dispute.');
    if (existing.status === 'resolved') return refuse(404, 'DISPUTE_CLOSED', 'No active dispute');
    if (step.event === 'contested') {
      if (existing.status !== 'contested') {
        if (!await storage.transitionDisputeStatus(id, ACTIVE_DISPUTE, 'contested', now)) return refuse(404, 'DISPUTE_CLOSED', 'No active dispute');
        await storage.transitionWorkStatus(work.trackingCode, DISPUTED_WORK, 'contested', now);
      }
      await appendAuditEntry(storage, id, 'counter_dispute', actor, { reason: typeof step.reason === 'string' ? step.reason.slice(0, 2000) : undefined, across: fromNode });
      return answer('contested');
    }
    if (step.event === 'redelivered') {
      const output = step.output;
      if (!output || typeof output !== 'object' || Array.isArray(output)) return refuse(400, 'VALIDATION_ERROR', 'A new delivery is a JSON object.');
      await storage.updateWork(work.trackingCode, { output, updatedAt: now });
      await appendAuditEntry(storage, id, 're_delivery', actor, { output_provided: true, across: fromNode });
      return answer(existing.status);
    }
    const offered = typeof step.to_requester === 'number' && Number.isInteger(step.to_requester) ? step.to_requester : -1;
    const paid = Math.max(0, work.cost.toll ?? 0);
    if (offered < 0 || offered > paid) return refuse(400, 'REFUND_EXCEEDS_ESCROW', `A partial refund is at most the ${paid} morsels this work paid its provider.`, { max_refund_morsels: paid });
    await appendAuditEntry(storage, id, 'partial_offer', actor, { refund_morsels: offered, message: typeof step.reason === 'string' ? step.reason.slice(0, 2000) : undefined, across: fromNode });
    return answer(existing.status);
  }
  if (step.event === 'refund') {
    const amount = typeof step.to_requester === 'number' && Number.isInteger(step.to_requester) ? step.to_requester : -1;
    const burned = step.burned === undefined ? 0 : typeof step.burned === 'number' && Number.isInteger(step.burned) ? step.burned : -1;
    const paid = Math.max(0, work.cost.toll ?? 0);
    if (amount < 0 || burned < 0 || amount + burned > paid) return refuse(400, 'RULING_EXCEEDS_ESCROW', `A refund shares out the ${paid} morsels this work paid its provider.`, { paid_morsels: paid });
    // Only the home rules a burned share; a provider's accepted fault burns nothing.
    if (f.side !== 'provider' && burned > 0) return refuse(400, 'VALIDATION_ERROR', 'A provider\'s accepted fault burns nothing.');
    if (existing.status === 'resolved') return refuse(409, 'DISPUTE_CLOSED', 'Dispute already resolved');
    if (f.side === 'provider') {
      // The home's ruling: the provider's share comes back here first; the home credits the requester after this ack.
      const outcome = await resolveDisputeOnce(storage, id, work.trackingCode, () => takeBackFromProvider(storage, work, { toRequester: amount, burned }));
      if (outcome === 'closed') return refuse(409, 'DISPUTE_CLOSED', 'Dispute already resolved');
      if (outcome === 'short') {
        return refuse(409, 'PROVIDER_BALANCE_SHORT', `The provider's balance holds less than the ${amount + burned} morsels this refund takes back, so nothing was written. Rule a smaller share instead.`, { take_back_morsels: amount + burned, dispute_id: id });
      }
      await reopenAfterRefund(storage, work.trackingCode, amount + burned);
      await storage.updateDispute(id, {
        ruling: { ruling: 'ruled_at_requester_home', distribution: { toRequester: amount, toProvider: paid - amount - burned, burned }, reason: String(step.reason ?? '').slice(0, 2000) },
        updatedAt: now,
      });
      await refreshTrustScore(storage, work.providerGaii);
      await appendAuditEntry(storage, id, 'ruled_across', actor, { to_requester: amount, burned, across: fromNode });
      return answer('settled');
    }
    // The provider accepted fault on its server: the requester is credited here and the dispute resolved.
    const outcome = await resolveDisputeOnce(storage, id, work.trackingCode, () => creditRequester(storage, work, amount));
    if (outcome !== 'resolved') return refuse(409, 'DISPUTE_CLOSED', 'Dispute already resolved');
    await reopenAfterRefund(storage, work.trackingCode, amount);
    await storage.updateDispute(id, {
      ruling: { ruling: 'requester_wins', distribution: { toRequester: amount, toProvider: paid - amount, burned: 0 }, reason: 'The provider accepted fault.' },
      updatedAt: now,
    });
    await appendAuditEntry(storage, id, 'accept_fault', actor, { full_refund: amount === paid, refund_morsels: amount, across: fromNode });
    return answer('settled');
  }
  return refuse(400, 'VALIDATION_ERROR', 'A dispute step is opened, escalated, withdrawn, contested, redelivered, offer, offer_rejected, redelivery_accepted or refund.');
}
