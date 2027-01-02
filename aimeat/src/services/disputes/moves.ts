/**
 * @file src/services/disputes/moves.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Every move the two parties make in a dispute about work, one implementation for REST and MCP:
 *   open, read, the provider's counter-statement, new delivery, accepted fault and offer of a part, the
 *   requester's answers to them, the withdrawal, and the escalation to the operator. The routes under
 *   /v1/work/:tc (routes/disputes.ts) and the tool aimeat_work_dispute (mcp/work-dispute.ts) call these, so
 *   who may act, the order of the writes and the refusals are written once.
 *
 *   WHO ACTS. The person whose agent is a party acts for that agent, in person or through another agent of
 *   the same account (utils/gaii.ts mayActForPartyAccount, which the caller hands in as `isParty`): the
 *   morsels a dispute moves are the person's. `me` is the one who acted, and the log names them.
 *
 *   MORSELS. Delivery shared out what the requester paced, so a dispute re-divides what delivery paid the
 *   provider and nothing more (morsel.ts disputedAmount). Each move that ends the dispute claims it once
 *   (audit.ts resolveDisputeOnce) and writes its log entry in the same transaction.
 *
 *   BETWEEN TWO SERVERS. A move of the provider reaches the requester's home first; a move of the requester
 *   that moves no morsels is made here and sent, again later when the other server does not answer now
 *   (federation/work/dispute.ts).
 * @structure MoveContext · MoveResult · openDispute · readDispute · counterDispute · redeliver · acceptFault ·
 *   offerPartial · acceptRedelivery · acceptPartial · rejectPartial · withdrawDispute · escalate
 * @usage const out = await counterDispute({ storage, config, me, isParty }, tc, reason);
 *        if (!out.ok) return refuse(out);
 * @version-history
 *   v1.1.3 — 2027-01-02 — readDispute shows no refund in progress when this server has stopped asking (Core 2027-01 FED-48).
 *   v1.1.2 — 2026-12-26 — openDispute runs again after a lost deadlock (security review portion U3).
 *   v1.1.1 — 2026-12-26 — Every move on somebody else's work answers as for a code that names nothing (work/known-to.ts).
 *   v1.1.0 — 2026-12-24 — openDispute refuses a delivery older than the operator's days (window.ts; Jouni, 2026-12-24).
 *   v1.0.0 — 2026-12-23 — Moved from routes/disputes.ts, where each route held its own copy; the parties' own person and
 *     their other agents act too, accepting names the offer, the provider is told (security review portion 43).
 */
import { randomBytes } from 'node:crypto';
import type { AimeatConfig } from '../../config.js';
import type { DisputeRecord, Storage, WorkRecord } from '../../storage/interface.js';
import type { HintAction } from '../../middleware/envelope.js';
import { emitChange } from '../event-bus.js';
import { watchSignal } from '../usage-watch/watch.js';
import { disputedAmount, takeBackFromProvider } from '../morsel/morsel.js';
import { knownWork, workNotFound } from '../work/known-to.js';
import { isWorkPayload, WORK_OUTPUT_NOT_OBJECT } from '../work-record/work-payload.js';
import { acceptFaultAcross, resolveAcross, tellDisputeAcross } from '../federation/work/dispute.js';
import { outcomeRefusal } from '../federation/work/dispute-refund.js';
import { appendAuditEntry, resolveDisputeOnce, type DisputeClosing, type ResolveOutcome } from '../disputes-record/audit.js';
import { askedRefund } from '../disputes-record/across-records.js';
import { tellProvider } from '../disputes-record/notices.js';
import { deliveredAtOf, disputeUntil } from './window.js';
import {
  escalateDispute, openOffer, overEntryLimit, refusalOf, standingOffers, writeCounter, writeOffer, writeRedelivery, writeRejection,
  type OpenOffer, type StatementRefusal, type StatementResult,
} from '../disputes-record/statements.js';

export interface MoveContext {
  storage: Storage;
  config: AimeatConfig;
  /** The one who acts, as the log names them (resolveIdentity). */
  me: string;
  /** Does the caller act for this side of the work item? */
  isParty: (identity: string) => boolean;
}

export type MoveRefusal = { ok: false; status: number; code: string; message: string; details?: unknown };
export type MoveResult = { ok: true; status: number; data: Record<string, unknown>; hints?: HintAction[] } | MoveRefusal;

const no = (status: number, code: string, message: string, details?: unknown): MoveRefusal => ({ ok: false, status, code, message, ...(details !== undefined ? { details } : {}) });
const done = (data: Record<string, unknown>, hints?: HintAction[], status = 200): MoveResult => {
  emitChange('disputes');
  return { ok: true, status, data, ...(hints ? { hints } : {}) };
};
const post = (description: string, tc: string, path: string): HintAction => ({ description, method: 'POST', url: `/v1/work/${tc}/${path}` });
const NO_ACTIVE = (): MoveRefusal => refusalOf('closed');

/** The work item and its active dispute, for a caller who acts for `side`; or why the move is refused. */
async function forSide(ctx: MoveContext, tc: string, side: 'provider' | 'requester' | 'either', refusal: string): Promise<{ ok: true; work: WorkRecord; dispute: DisputeRecord } | MoveRefusal> {
  const work = await knownWork(ctx.storage, tc, { principal: ctx.me });
  if (!work) return no(404, 'NOT_FOUND', workNotFound(tc));
  const mayAct = (side !== 'requester' && ctx.isParty(work.providerGaii)) || (side !== 'provider' && ctx.isParty(work.requesterGaii));
  if (!mayAct) return no(403, 'ACCESS_DENIED', refusal);
  const dispute = await ctx.storage.getDisputeByTrackingCode(tc);
  if (!dispute || dispute.status === 'resolved') return NO_ACTIVE();
  return { ok: true, work, dispute };
}

/** The requester opens a dispute about delivered work. */
export async function openDispute(ctx: MoveContext, tc: string, reason: string): Promise<MoveResult> {
  const { storage, me } = ctx;
  const work = await knownWork(storage, tc, { principal: me });
  if (!work) return no(404, 'NOT_FOUND', workNotFound(tc));
  if (!ctx.isParty(work.requesterGaii)) return no(403, 'ACCESS_DENIED', 'Only the requester can open a dispute');
  if (work.status !== 'delivered' && work.status !== 'rated') return no(409, 'CONFLICT', `Cannot dispute work in status "${work.status}"`);
  const existing = await storage.getDisputeByTrackingCode(tc);
  if (existing && existing.status !== 'resolved') return no(409, 'CONFLICT', 'A dispute is already open for this work item');
  // The operator's days from the delivery (window.ts); a dispute that is open above is not asked.
  const until = disputeUntil(ctx.config, work);
  if (until !== null && Date.now() > Date.parse(until)) {
    const days = ctx.config.disputeOpenDays;
    return no(409, 'DISPUTE_WINDOW_CLOSED',
      `This work was delivered on ${deliveredAtOf(work).slice(0, 10)}, and on this server a dispute is opened within ${days} ${days === 1 ? 'day' : 'days'} of the delivery. Nothing was changed. You can still write to the provider about it.`,
      { open_days: days, delivered_at: deliveredAtOf(work), dispute_until: until });
  }

  const id = `dispute-${randomBytes(8).toString('hex')}`;
  // The work moves to disputed on its status (delivered or rated → disputed) before the dispute
  // is written, so two concurrent openings make one dispute; two disputes on one delivery could
  // each be resolved, and each resolution moves a refund (secaudit2026oct22).
  const dispute = await storage.transaction(async () => {
    const now = new Date().toISOString();
    if (!await storage.transitionWorkStatus(tc, ['delivered', 'rated'], 'disputed', now)) return null;
    const made = await storage.createDispute({ id, trackingCode: tc, status: 'open', openedBy: me, reason, createdAt: now, updatedAt: now });
    await appendAuditEntry(storage, id, 'dispute_opened', me, { reason });
    return made;
    // A lost deadlock changed nothing, so the opening runs again and the person never sees it.
  }, { againOnDeadlock: true });
  if (!dispute) return no(409, 'CONFLICT', 'A dispute is already open for this work item');

  // A dispute opened is an act the usage watch counts per person (kind 9): no reason text goes to it.
  watchSignal({ name: 'dispute_opened', actor: me, target: id, entry: 'work', code: 'dispute_opened' });
  // Work from an agent of another server: its server keeps a copy, so the provider sees the dispute and is told there.
  const told = work.federation ? await tellDisputeAcross(ctx, work, 'opened', { dispute_id: id, reason }, { resend: true }) : null;
  await tellProvider(ctx, work, dispute, 'dispute_opened', me);

  return done({
    dispute_id: dispute.id,
    tracking_code: tc,
    status: dispute.status,
    reason: dispute.reason,
    created_at: dispute.createdAt,
    ...(told ? { provider_server_told: told.ok } : {}),
  }, [
    { description: 'View dispute thread', method: 'GET', url: `/v1/work/${tc}/dispute` },
    post('Provider can counter-dispute', tc, 'counter-dispute'),
    post('Provider can re-deliver', tc, 'redeliver'),
    post('Provider can accept fault', tc, 'accept-fault'),
    post('Withdraw dispute', tc, 'withdraw-dispute'),
  ], 201);
}

/** Read a dispute and its thread. `mayArbitrate` says whether a caller who is no party is the operator. */
export async function readDispute(ctx: MoveContext, tc: string, mayArbitrate: () => Promise<boolean>): Promise<MoveResult> {
  const { storage } = ctx;
  const work = await knownWork(storage, tc, { principal: ctx.me });
  if (!work) return no(404, 'NOT_FOUND', workNotFound(tc));
  if (!ctx.isParty(work.providerGaii) && !ctx.isParty(work.requesterGaii) && !await mayArbitrate()) {
    return no(403, 'ACCESS_DENIED', 'You are not a party to this dispute');
  }
  const dispute = await storage.getDisputeByTrackingCode(tc);
  if (!dispute) return no(404, 'NOT_FOUND', 'No dispute found for this work item');
  const log = await storage.getDisputeAuditLog(dispute.id);
  const active = dispute.status !== 'resolved';
  const offer: OpenOffer | undefined = active ? standingOffers(log).at(-1) : undefined;
  const asked = active && work.federation ? await askedRefund(storage, dispute.id) : null;
  return {
    ok: true, status: 200,
    data: {
      dispute_id: dispute.id,
      tracking_code: dispute.trackingCode,
      status: dispute.status,
      opened_by: dispute.openedBy,
      reason: dispute.reason,
      ruling: dispute.ruling,
      messages: log.map(e => ({ sequence: e.sequence, event: e.event, actor: e.actor, timestamp: e.timestamp, data: e.data })),
      ...(offer ? { open_offer: offer } : {}),
      ...(asked && !asked.stopped_at ? { refund_in_progress: true } : {}),
      created_at: dispute.createdAt,
      updated_at: dispute.updatedAt,
    },
  };
}

/** A provider's statement reaches the requester's home first, signed, and a refusal there changes nothing here. */
async function tellHomeFirst(ctx: MoveContext, work: WorkRecord, dispute: DisputeRecord, event: 'counter_dispute' | 're_delivery' | 'partial_offer', extra: { reason?: string; to_requester?: number; output?: Record<string, unknown> }): Promise<MoveRefusal | null> {
  if (await overEntryLimit(ctx.storage, dispute.id, event)) return refusalOf('limit');
  if (!work.federation) return null;
  const step = event === 'counter_dispute' ? 'contested' : event === 're_delivery' ? 'redelivered' : 'offer';
  const told = await tellDisputeAcross(ctx, work, step, { dispute_id: dispute.id, ...extra });
  return told.ok ? null : no(told.status, told.code, told.message, told.details);
}

/** The provider answers the dispute with a statement. */
export async function counterDispute(ctx: MoveContext, tc: string, reason: string): Promise<MoveResult> {
  const at = await forSide(ctx, tc, 'provider', 'Only the provider can counter-dispute');
  if (!at.ok) return at;
  const refused = await tellHomeFirst(ctx, at.work, at.dispute, 'counter_dispute', { reason });
  if (refused) return refused;
  const out = await writeCounter(ctx.storage, at.dispute, ctx.me, { reason });
  if (out.kind !== 'written') return refusalOf(out.kind);
  return done({ dispute_id: at.dispute.id, status: out.status }, [
    ...(out.status === 'escalated' ? [] : [post('Escalate to operator', tc, 'escalate')]),
    post('Offer partial refund', tc, 'offer-partial'),
  ]);
}

/** The provider delivers again. The output it replaces stays in the dispute's log. */
export async function redeliver(ctx: MoveContext, tc: string, output: unknown): Promise<MoveResult> {
  const at = await forSide(ctx, tc, 'provider', 'Only the provider can re-deliver');
  if (!at.ok) return at;
  if (output === undefined) return no(400, 'INVALID_INPUT', 'output is required');
  if (!isWorkPayload(output)) return no(400, 'INVALID_INPUT', WORK_OUTPUT_NOT_OBJECT);
  const refused = await tellHomeFirst(ctx, at.work, at.dispute, 're_delivery', { output });
  if (refused) return refused;
  const out = await writeRedelivery(ctx.storage, at.dispute, ctx.me, output);
  if (out.kind !== 'written') return refusalOf(out.kind);
  return done({ tracking_code: tc, redelivered: true }, [post('Requester can accept re-delivery', tc, 'accept-redelivery')]);
}

/** A resolution on this server that did not happen, as the parties read it. */
function notResolved(outcome: Exclude<ResolveOutcome, 'resolved' | 'short'>, work: WorkRecord): MoveRefusal {
  if (outcome === 'closed') return NO_ACTIVE();
  const { status, code, message } = outcomeRefusal(outcome, work.federation?.peerNode);
  return no(status, code, message);
}

/** The provider accepts fault: the requester gets back what delivery paid the provider. */
export async function acceptFault(ctx: MoveContext, tc: string): Promise<MoveResult> {
  const at = await forSide(ctx, tc, 'provider', 'Only the provider can accept fault');
  if (!at.ok) return at;
  const { work, dispute } = at;
  // Work another server asked for: the toll is taken back here, then its home credits the requester and resolves.
  if (work.federation) {
    const across = await acceptFaultAcross(ctx, work, dispute, ctx.me);
    if (!across.ok) return no(across.status, across.code, across.message, across.details);
    return done({ dispute_id: dispute.id, status: 'resolved', outcome: 'requester_refunded', refund_morsels: across.refund });
  }
  // The requester gets back what delivery paid the provider, taken from the provider. It
  // returned the whole escrow while the provider kept the toll, which created the toll out of
  // nothing on every accepted fault (QA audit S8-02). The network fee was burned or split at
  // delivery and is not the provider's to return.
  const refund = disputedAmount(work);
  const outcome = await resolveDisputeOnce(ctx.storage, dispute.id, tc, () => takeBackFromProvider(ctx.storage, work, { toRequester: refund }), {
    event: 'accept_fault', actor: ctx.me, data: { full_refund: true, refund_morsels: refund }, providerGaii: work.providerGaii,
    // Recorded as the verdict it is, so the trust score reads it as a dispute the provider lost.
    ruling: { ruling: 'requester_wins', distribution: { toRequester: refund, toProvider: 0, burned: 0 }, reason: 'The provider accepted fault.' },
  });
  if (outcome === 'short') {
    return no(409, 'PROVIDER_BALANCE_SHORT',
      `Your balance holds fewer than the ${refund} morsels this work paid you, so nothing changed. Offer a smaller partial refund instead.`,
      { refund_morsels: refund, tracking_code: tc });
  }
  if (outcome !== 'resolved') return notResolved(outcome, work);
  return done({ dispute_id: dispute.id, status: 'resolved', outcome: 'requester_refunded', refund_morsels: refund });
}

/** The provider offers a part of what delivery paid. The answer names the offer by its number. */
export async function offerPartial(ctx: MoveContext, tc: string, refundMorsels: number, message?: string): Promise<MoveResult> {
  const at = await forSide(ctx, tc, 'provider', 'Only the provider can offer partial refund');
  if (!at.ok) return at;
  // SECURITY (C-3): an accepted offer moves this amount, so it is bounded here and again when it is
  // accepted. What delivery paid the provider is the ceiling: cost.inEscrow still read the whole
  // escrow after delivery had shared it out (QA audit S8-02).
  const paid = disputedAmount(at.work);
  if (refundMorsels > paid) {
    return no(400, 'REFUND_EXCEEDS_ESCROW', `You can refund at most ${paid} morsels, which is what this work paid you. Choose a smaller amount.`, { max_refund_morsels: paid });
  }
  const refused = await tellHomeFirst(ctx, at.work, at.dispute, 'partial_offer', { to_requester: refundMorsels, ...(message !== undefined ? { reason: message } : {}) });
  if (refused) return refused;
  const out = await writeOffer(ctx.storage, at.dispute, ctx.me, { refund_morsels: refundMorsels, ...(message !== undefined ? { message } : {}) });
  if (out.kind !== 'written') return refusalOf(out.kind);
  return done({ dispute_id: at.dispute.id, offer: { number: out.entry.sequence, refund_morsels: refundMorsels, message } }, [
    post('Requester accepts partial', tc, 'accept-partial'),
    post('Requester rejects partial', tc, 'reject-partial'),
  ]);
}

/** The requester ends the dispute without a refund. No morsels move: delivery already paid the provider (QA audit S8-02). */
async function endWithoutRefund(ctx: MoveContext, at: { work: WorkRecord; dispute: DisputeRecord }, event: 'accept_redelivery' | 'withdraw_dispute', outcomeWord: string): Promise<MoveResult> {
  const { work, dispute } = at;
  const closing: DisputeClosing = { event, actor: ctx.me, data: {}, providerGaii: work.providerGaii };
  const outcome = await resolveDisputeOnce(ctx.storage, dispute.id, work.trackingCode, () => Promise.resolve(true), closing);
  if (outcome !== 'resolved') return notResolved(outcome === 'short' ? 'closed' : outcome, work);
  // Work between two servers: the provider's copy closes too; sent again later when that server does not answer now.
  const told = work.federation
    ? await tellDisputeAcross(ctx, work, event === 'withdraw_dispute' ? 'withdrawn' : 'redelivery_accepted', { dispute_id: dispute.id }, { resend: true })
    : null;
  return done({ dispute_id: dispute.id, status: 'resolved', outcome: outcomeWord, ...(told ? { other_server_told: told.ok } : {}) });
}

/** The requester accepts the new delivery, which ends the dispute. */
export async function acceptRedelivery(ctx: MoveContext, tc: string): Promise<MoveResult> {
  const at = await forSide(ctx, tc, 'requester', 'Only the requester can accept re-delivery');
  return at.ok ? endWithoutRefund(ctx, at, 'accept_redelivery', 'redelivery_accepted') : at;
}

/** The requester withdraws the dispute, and delivery stands. */
export async function withdrawDispute(ctx: MoveContext, tc: string): Promise<MoveResult> {
  const at = await forSide(ctx, tc, 'requester', 'Only the requester can withdraw a dispute');
  return at.ok ? endWithoutRefund(ctx, at, 'withdraw_dispute', 'withdrawn') : at;
}

/** Thrown inside the write of an answer, so an offer that changed at that moment leaves the dispute as it was. */
class OfferMoved extends Error {
  constructor(readonly refusal: StatementRefusal) { super(refusal.code); }
}

/** The requester accepts the provider's offer, by its number or, when one offer was made and it did not change, without. */
export async function acceptPartial(ctx: MoveContext, tc: string, named?: number): Promise<MoveResult> {
  const at = await forSide(ctx, tc, 'requester', 'Only the requester can accept partial');
  if (!at.ok) return at;
  const { storage } = ctx;
  const { work, dispute } = at;
  const open = await openOffer(storage, dispute.id, named);
  if (!open.ok) return open;
  const { number } = open.offer;
  // SECURITY (C-3): clamped again on the way out of the log, not only on the way in: a row written
  // before the offer was bounded is read here too, and this is the amount that moves.
  const offered = open.offer.refund_morsels;
  const refund = Number.isFinite(offered) ? Math.max(0, Math.min(offered, disputedAmount(work))) : 0;
  const stillOpen = async (): Promise<StatementRefusal | null> => {
    const again = await openOffer(storage, dispute.id, number);
    return again.ok ? null : again;
  };

  // Work between two servers: the provider's server takes the refund back first, then the requester is credited here.
  if (work.federation) {
    const across = await resolveAcross(ctx, work, dispute, {
      toRequester: refund, burned: 0, ruling: 'partial_accepted', reason: 'The requester accepted the partial refund.', actor: ctx.me, event: 'partial_accepted', check: stillOpen,
    });
    if (!across.ok) return no(across.status, across.code, across.message, across.details);
    return done({ dispute_id: dispute.id, status: 'resolved', refund_morsels: refund });
  }

  // The refund comes out of what delivery paid the provider, who keeps the rest. It returned
  // the refund from nowhere and paid the provider the remainder again (QA audit S8-02).
  let outcome: ResolveOutcome;
  try {
    outcome = await resolveDisputeOnce(storage, dispute.id, tc, async () => {
      const moved = await stillOpen();
      if (moved) throw new OfferMoved(moved);
      return takeBackFromProvider(storage, work, { toRequester: refund });
    }, { event: 'partial_accepted', actor: ctx.me, data: { refund_morsels: refund, offer: number }, providerGaii: work.providerGaii });
  } catch (err) {
    if (err instanceof OfferMoved) return err.refusal;
    throw err;
  }
  if (outcome === 'short') {
    return no(409, 'PROVIDER_BALANCE_SHORT',
      `The provider's balance holds less than the ${refund} morsels offered, so nothing changed. Try again later, or escalate the dispute.`,
      { refund_morsels: refund, tracking_code: tc });
  }
  if (outcome !== 'resolved') return notResolved(outcome, work);
  return done({ dispute_id: dispute.id, status: 'resolved', refund_morsels: refund });
}

/** The requester rejects the offer. With a number, only when that offer is still the open one. */
export async function rejectPartial(ctx: MoveContext, tc: string, named?: number): Promise<MoveResult> {
  const at = await forSide(ctx, tc, 'requester', 'Only the requester can reject partial');
  if (!at.ok) return at;
  let out: StatementResult;
  try {
    out = await writeRejection(ctx.storage, at.dispute, ctx.me, {}, named === undefined ? undefined : async () => {
      const open = await openOffer(ctx.storage, at.dispute.id, named);
      if (!open.ok) throw new OfferMoved(open);
    });
  } catch (err) {
    if (err instanceof OfferMoved) return err.refusal;
    throw err;
  }
  if (out.kind !== 'written') return refusalOf(out.kind);
  // Work between two servers: the provider's copy hears it; sent again later when that server does not answer now.
  if (at.work.federation) await tellDisputeAcross(ctx, at.work, 'offer_rejected', { dispute_id: at.dispute.id }, { resend: true });
  return done({ dispute_id: at.dispute.id, status: out.status, partial_rejected: true }, out.status === 'escalated' ? [] : [post('Escalate to operator', tc, 'escalate')]);
}

/** Either party hands the dispute to the operator. A dispute that waits there already answers so and changes nothing. */
export async function escalate(ctx: MoveContext, tc: string): Promise<MoveResult> {
  const at = await forSide(ctx, tc, 'either', 'You are not a party to this work item');
  if (!at.ok) return at;
  const { work, dispute } = at;
  const out = await escalateDispute(ctx.storage, dispute, ctx.me, {});
  if (out === 'closed') return NO_ACTIVE();
  const hints: HintAction[] = [{ description: 'View dispute thread', method: 'GET', url: `/v1/work/${tc}/dispute` }];
  if (out === 'already') return done({ dispute_id: dispute.id, status: 'escalated', already_escalated: true }, hints);
  // Work between two servers: the operator of the requester's server rules, so the other server hears it too.
  const told = work.federation ? await tellDisputeAcross(ctx, work, 'escalated', { dispute_id: dispute.id }, { resend: true }) : null;
  await tellProvider(ctx, work, dispute, 'dispute_escalated', ctx.me);
  return done({ dispute_id: dispute.id, status: 'escalated', ...(told ? { other_server_told: told.ok } : {}) }, hints);
}
