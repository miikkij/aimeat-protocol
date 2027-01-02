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
 *   fault gives the share back there first, and then the home credits the requester and resolves. A
 *   dispute the home ends without that refund returns the share to the provider. Every step is signed and
 *   kept on both rows (wire.ts). The sending half, and what happens when an answer does not come, is
 *   dispute-refund.ts.
 *
 *   THE PROVIDER'S ANSWERS. A counter-statement, a new delivery and a partial offer go to the home first
 *   (contested, redelivered, offer); the requester accepts or rejects there, and an accepted partial
 *   refund moves morsels as a ruling does (resolveAcross). Moves that change nothing waiting for the other
 *   server are sent again later when it does not answer now (outbox.ts).
 *
 *   A REPEATED REFUND. The same refund asked for twice is answered as made, because the first answer may
 *   have been lost. One with other shares is refused, and the refusal says what was made.
 * @structure receiveDisputeStep() · re-exports of dispute-refund.ts
 * @version-history
 *   v1.5.0 — 2027-01-02 — A withdrawal, an accepted new delivery and a ruling give back the share an accepted fault took
 *     here before this server asked (Core 2027-01 FED-48).
 *   v1.4.1 — 2026-12-26 — An opened dispute runs again after a lost deadlock (security review portion U3).
 *   v1.4.0 — 2026-12-23 — A repeated step is answered and stores nothing: no step on the row, no second entry in the log
 *     (security review portion 47, F-bd31e3eb57).
 *   v1.3.0 — 2026-12-23 — The steps write through the services of a dispute on one server (statements.ts, resolveDisputeOnce
 *     with its closing entry): an escalated dispute stays with the operator, a new delivery keeps the one
 *     before; a repeated refund is answered as made; the provider here is told. The sending half moved to
 *     dispute-refund.ts (security review portion 43).
 *   v1.2.0 — 2026-12-15 — A move waits behind an earlier one of the same item still in the outbox; a refund on settled work
 *     reopens its settlement, so the next one carries it as a correction (change-prover run of phase 5.4).
 *   v1.1.0 — 2026-12-15 — The provider's counter-statement, new delivery and partial offer, and the requester's answers to them,
 *     across servers; moves that wait for nothing are sent again later (federation phase 5.4).
 *   v1.0.0 — 2026-12-15 — Initial (federation phase 5.3).
 */
import type { AimeatConfig } from '../../../config.js';
import type { DisputeRecord, Storage, SignedWorkStep } from '../../../storage/interface.js';
import type { PeerInfo } from '../../federation.js';
import { success, error } from '../../../middleware/envelope.js';
import { emitChange } from '../../event-bus.js';
import { watchSignal } from '../../usage-watch/watch.js';
import { disputedAmount, takeBackFromProvider } from '../../morsel/morsel.js';
import { ACTIVE_DISPUTE, appendAuditEntry, canonicalJson, resolveDisputeOnce } from '../../disputes-record/audit.js';
import { escalateDispute, refusalOf, writeCounter, writeOffer, writeRedelivery, writeRejection, type StatementResult } from '../../disputes-record/statements.js';
import { tellProvider } from '../../disputes-record/notices.js';
import { endAskedUnmade } from '../../disputes-record/taken-share.js';
import { creditRequester, outcomeRefusal, refundInProgress, reopenAfterRefund } from './dispute-refund.js';
import { ackFor, type WorkStep } from './wire.js';

export { tellDisputeAcross, resolveAcross, acceptFaultAcross } from './dispute-refund.js';

type Deps = { storage: Storage; config: AimeatConfig; peers?: ReadonlyMap<string, PeerInfo> };
type Answer = { status: number; body: unknown };

/** The longest text a step brings into a dispute's log, as the routes of a dispute on one server take it. */
const TEXT_CHARS = 10_000;
const textOf = (v: unknown): string | undefined => (typeof v === 'string' ? v.slice(0, TEXT_CHARS) : undefined);

/** A dispute step from the other server of work this node holds a row of. */
export async function receiveDisputeStep(deps: Deps, fromNode: string, step: WorkStep, signed: SignedWorkStep): Promise<Answer> {
  const { storage, config } = deps;
  const refuse = (status: number, code: string, message: string, details?: unknown): Answer => ({ status, body: error(config.nodeId, code, message, undefined, details) });
  const work = await storage.getWork(step.tracking_code);
  const f = work?.federation;
  if (!work || !f || f.peerNode !== fromNode) return refuse(404, 'NOT_FOUND', `This server holds no work ${step.tracking_code} with ${fromNode}.`);
  const id = typeof step.dispute_id === 'string' && /^dispute-[0-9a-f]{16}$/.test(step.dispute_id) ? step.dispute_id : '';
  if (!id) return refuse(400, 'VALIDATION_ERROR', 'A dispute step names its dispute id.');
  // A step that changed nothing, because it arrived before, is answered and not stored ('again'): the row is
  // read with every step it keeps, and the other server may repeat one as often as it likes.
  const answer = async (status: string, how: 'made' | 'again' = 'made'): Promise<Answer> => {
    const ack = await ackFor(storage, config.nodeId, step, status);
    if (how === 'made') {
      await storage.appendWorkStep(work.trackingCode, signed);
      if (ack) await storage.appendWorkStep(work.trackingCode, ack);
      emitChange('disputes');
      emitChange('work');
    }
    return { status: 200, body: success(config.nodeId, { tracking_code: work.trackingCode, dispute_id: id, ack }) };
  };
  /** Is the last entry of the dispute's log this same statement? Then its first answer was lost, and nothing is written again. */
  const saidLast = async (event: string, same: (data: Record<string, unknown>) => boolean): Promise<boolean> => {
    if (!existing || !ACTIVE_DISPUTE.includes(existing.status)) return false;
    const last = (await storage.getDisputeAuditLog(id)).at(-1);
    return last?.event === event && last.data.across === fromNode && same(last.data);
  };
  const existing = await storage.getDisputeByTrackingCode(work.trackingCode);
  const actor = f.side === 'provider' ? work.requesterGaii : work.providerGaii;

  if (step.event === 'opened') {
    // Only the home opens one; the provider's server keeps the copy.
    if (f.side !== 'provider') return refuse(403, 'ACCESS_DENIED', 'Only the requester\'s server opens a dispute of this work.');
    if (existing && existing.status !== 'resolved') return existing.id === id ? answer('disputed', 'again') : refuse(409, 'CONFLICT', 'A dispute is already open for this work item');
    const reason = textOf(step.reason) ?? '';
    const made = await storage.transaction(async () => {
      const now = new Date().toISOString();
      if (!await storage.transitionWorkStatus(work.trackingCode, ['delivered', 'rated'], 'disputed', now)) return null;
      const dispute = await storage.createDispute({ id, trackingCode: work.trackingCode, status: 'open', openedBy: work.requesterGaii, reason, createdAt: now, updatedAt: now });
      await appendAuditEntry(storage, id, 'dispute_opened', actor, { reason, across: fromNode });
      return dispute;
    }, { againOnDeadlock: true });
    if (!made) return refuse(409, 'CONFLICT', `Cannot dispute work in status "${(await storage.getWork(work.trackingCode))?.status ?? 'unknown'}"`);
    watchSignal({ name: 'dispute_opened', actor, target: id, entry: 'work', code: 'dispute_opened' });
    await tellProvider(deps, work, made, 'dispute_opened', actor);
    return answer('disputed');
  }
  if (!existing || existing.id !== id) return refuse(404, 'DISPUTE_CLOSED', 'No such dispute of this work here.');
  if (step.event === 'escalated') {
    const out = await escalateDispute(storage, existing, actor, { across: fromNode });
    if (out === 'closed') return refuse(404, 'DISPUTE_CLOSED', 'No active dispute');
    if (out === 'escalated') await tellProvider(deps, work, existing, 'dispute_escalated', actor);
    return answer('escalated', out === 'already' ? 'again' : 'made');
  }
  if (step.event === 'withdrawn' || step.event === 'redelivery_accepted') {
    // The requester ends it at home without money: withdrawn, or the new delivery accepted. Home did not
    // return the morsels then, so a fault accepted here whose answer is not known had no effect there, and
    // what it took from the provider goes back.
    if (f.side !== 'provider') return refuse(403, 'ACCESS_DENIED', 'Only the requester\'s server ends a dispute of this work.');
    if (existing.status === 'resolved') return answer('settled', 'again');
    const out = await resolveDisputeOnce(storage, id, work.trackingCode, async () => { await endAskedUnmade(storage, work, id); return true; }, {
      event: step.event === 'withdrawn' ? 'withdraw_dispute' : 'accept_redelivery', actor, data: { across: fromNode }, providerGaii: work.providerGaii, finishesAsked: true,
    });
    return out === 'resolved' ? answer('settled') : refuse(404, 'DISPUTE_CLOSED', 'No active dispute');
  }
  const written = async (out: StatementResult): Promise<Answer> => {
    if (out.kind === 'written') return answer(out.status);
    const no = refusalOf(out.kind);
    return refuse(no.status, no.code, no.message, no.details);
  };
  if (step.event === 'offer_rejected') {
    if (f.side !== 'provider') return refuse(403, 'ACCESS_DENIED', 'Only the requester\'s server rejects an offer of this work.');
    if (await saidLast('partial_rejected', () => true)) return answer(existing.status, 'again');
    return written(await writeRejection(storage, existing, actor, { across: fromNode }));
  }
  // The provider's moves reach the home, where the dispute is decided (V9).
  if (step.event === 'contested' || step.event === 'redelivered' || step.event === 'offer') {
    if (f.side !== 'requester') return refuse(403, 'ACCESS_DENIED', 'Only the provider\'s server sends the provider\'s answer to a dispute.');
    if (step.event === 'contested' && await saidLast('counter_dispute', d => d.reason === textOf(step.reason))) return answer(existing.status, 'again');
    if (step.event === 'contested') return written(await writeCounter(storage, existing, actor, { reason: textOf(step.reason), across: fromNode }));
    if (step.event === 'redelivered') {
      const output = step.output;
      if (!output || typeof output !== 'object' || Array.isArray(output)) return refuse(400, 'VALIDATION_ERROR', 'A new delivery is a JSON object.');
      if (await saidLast('re_delivery', () => canonicalJson(work.output ?? null) === canonicalJson(output))) return answer(existing.status, 'again');
      return written(await writeRedelivery(storage, existing, actor, output, { across: fromNode }));
    }
    const offered = typeof step.to_requester === 'number' && Number.isInteger(step.to_requester) ? step.to_requester : -1;
    const paid = disputedAmount(work);
    if (offered < 0 || offered > paid) return refuse(400, 'REFUND_EXCEEDS_ESCROW', `A partial refund is at most the ${paid} morsels this work paid its provider.`, { max_refund_morsels: paid });
    if (await saidLast('partial_offer', d => d.refund_morsels === offered && d.message === textOf(step.reason))) return answer(existing.status, 'again');
    return written(await writeOffer(storage, existing, actor, { refund_morsels: offered, message: textOf(step.reason), across: fromNode }));
  }
  if (step.event === 'refund') return receiveRefund();
  return refuse(400, 'VALIDATION_ERROR', 'A dispute step is opened, escalated, withdrawn, contested, redelivered, offer, offer_rejected, redelivery_accepted or refund.');

  /** The other server asks for the half of a refund that moves here. */
  async function receiveRefund(): Promise<Answer> {
    const dispute = existing as DisputeRecord;
    const { trackingCode } = work!;
    const amount = typeof step.to_requester === 'number' && Number.isInteger(step.to_requester) ? step.to_requester : -1;
    const burned = step.burned === undefined ? 0 : typeof step.burned === 'number' && Number.isInteger(step.burned) ? step.burned : -1;
    const paid = disputedAmount(work!);
    if (amount < 0 || burned < 0 || amount + burned > paid) return refuse(400, 'RULING_EXCEEDS_ESCROW', `A refund shares out the ${paid} morsels this work paid its provider.`, { paid_morsels: paid });
    if (f!.side === 'provider') {
      // The home's ruling: the provider's share comes back here first; the home credits the requester after
      // this ack. Home asks only while its dispute is active, so it credited no accepted fault, and a fault
      // accepted here whose answer is not known ends with this ruling: what it took goes back first, so the
      // ruling can take its own share from it.
      if (dispute.status === 'resolved') return ruledBefore(dispute);
      const outcome = await resolveDisputeOnce(storage, id, trackingCode, async () => {
        await endAskedUnmade(storage, work!, id);
        if (!await takeBackFromProvider(storage, work!, { toRequester: amount, burned })) return false;
        await reopenAfterRefund(storage, trackingCode, amount + burned);
        return true;
      }, {
        event: 'ruled_across', actor, data: { to_requester: amount, burned, across: fromNode }, providerGaii: work!.providerGaii, finishesAsked: true,
        ruling: { ruling: 'ruled_at_requester_home', distribution: { toRequester: amount, toProvider: paid - amount - burned, burned }, reason: textOf(step.reason) ?? '' },
      });
      if (outcome === 'resolved') return answer('settled');
      if (outcome === 'short') {
        return refuse(409, 'PROVIDER_BALANCE_SHORT', `The provider's balance holds less than the ${amount + burned} morsels this refund takes back, so nothing was written. Rule a smaller share instead.`, { take_back_morsels: amount + burned, dispute_id: id });
      }
      return ruledBefore(await storage.getDispute(id) ?? dispute);
    }
    // Only the home rules a burned share; a provider's accepted fault burns nothing.
    if (burned > 0) return refuse(400, 'VALIDATION_ERROR', 'A provider\'s accepted fault burns nothing.');
    if (dispute.status === 'resolved') return faultBefore();
    // The provider accepted fault on its server: the requester is credited here and the dispute resolved.
    const outcome = await resolveDisputeOnce(storage, id, trackingCode, async () => {
      await creditRequester(storage, work!, amount);
      await reopenAfterRefund(storage, trackingCode, amount);
      return true;
    }, {
      event: 'accept_fault', actor, data: { full_refund: amount === paid, refund_morsels: amount, across: fromNode }, providerGaii: work!.providerGaii,
      ruling: { ruling: 'requester_wins', distribution: { toRequester: amount, toProvider: paid - amount, burned: 0 }, reason: 'The provider accepted fault.' },
    });
    if (outcome === 'resolved') return answer('settled');
    if (outcome === 'asked') { const no = refundInProgress(fromNode); return refuse(no.status, no.code, no.message); }
    if (outcome === 'no-receiver') { const no = outcomeRefusal(outcome); return refuse(no.status, no.code, no.message, { ended: null }); }
    return faultBefore();

    /** The refund was made here before: the same one is answered as made, another one is refused. */
    async function ruledBefore(d: DisputeRecord): Promise<Answer> {
      const made = d.ruling?.ruling === 'ruled_at_requester_home' ? d.ruling.distribution : null;
      if (made && made.toRequester === amount && made.burned === burned) return answer('settled', 'again');
      return made
        ? refuse(409, 'DISPUTE_CLOSED', `Dispute already resolved. This server took ${made.toRequester} morsels back for the requester and ${made.burned} to burn; a ruling with exactly these shares closes it.`, { taken: { to_requester: made.toRequester, burned: made.burned } })
        : refuse(409, 'DISPUTE_CLOSED', 'Dispute already resolved', { taken: null });
    }
    async function faultBefore(): Promise<Answer> {
      const fault = (await storage.getDisputeAuditLog(id, { events: ['accept_fault'] })).at(-1);
      if (fault && Number(fault.data.refund_morsels) === amount) return answer('settled', 'again');
      return refuse(409, 'DISPUTE_CLOSED', 'Dispute already resolved', { ended: true });
    }
  }
}
