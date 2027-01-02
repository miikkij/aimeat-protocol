/**
 * @file src/services/federation/work/dispute-refund.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The sending half of a dispute about work between two servers (dispute.ts has the whole
 *   picture and the receiving half): telling the other server of a move, and the two moves that return
 *   morsels on both servers.
 *
 *   A REFUND ON TWO SERVERS. No transaction spans two servers, so the server that asks writes first what it
 *   asks for (`asked`, disputes-record/across-records.ts). Until the other server answers, nothing else ends the
 *   dispute here: when an answer was lost after the other server had taken the morsels back, the
 *   requester could withdraw and never got them. The timeout job asks again with the same shares, and a
 *   server that has made that refund already answers that it is made. A refusal, or a first step that never
 *   left this server, removes the record, and the dispute stays as it was. To a repeated ask only a refusal
 *   of the refund step itself counts: one that comes from before it says nothing about the first ask. Of two
 *   calls that ask at the same time, the end of one never removes the record while the other one may have
 *   reached the other server.
 *
 *   WHO GETS THE MORSELS. The requester is credited at home and the provider is debited on the provider's
 *   server, each on their own server only. A requester who has no account any more is found before the
 *   other server is asked.
 *
 *   THE PROVIDER IS DEBITED FIRST (Core FED-48), whoever begins. For a ruling the provider's server takes the
 *   share back before it answers. For an accepted fault the share leaves the provider in the transaction
 *   that writes `asked`, so the requester's server never credits what the provider no longer has; it goes
 *   back when the refund was not made (disputes-record/taken-share.ts). After 7 days without an answer the
 *   asking stops and the share stays out, because the requester may have it: it goes back when the
 *   requester's server ends the dispute without this refund, or is removed in an emergency.
 *
 *   A refund that took nothing first (asked for by an earlier version) can still find the provider's balance
 *   short. The provider then owes it: the dispute closes here with the same shares as there, a record
 *   (`owed`) says so, the operators are told, a call answers REFUND_STILL_OWED, and the timeout job takes the
 *   morsels when the balance holds them.
 * @structure tellDisputeAcross() · creditRequester() · resolveAcross() · acceptFaultAcross() ·
 *   finishAskedRefund() · takeOwedRefund()
 * @version-history
 *   v1.2.0 — 2027-01-02 — An accepted fault takes the share back before the requester's server is asked; the order was
 *     the other way, and a balance that fell in between left the refund owed (Core 2027-01 FED-48). A call that ends
 *     after the other server was removed does not take the share again (FED-15).
 *   2026-12-25 — takeOwedRefund runs again after a lost deadlock (security review portion 58).
 *   v1.1.0 — 2026-12-23 — An answer is read by send.ts stepOutcome; an unsigned refusal through a hub ends no refund; the
 *     row is locked before a settlement is reopened (security review portion 47).
 *   v1.0.0 — 2026-12-23 — tellDisputeAcross, creditRequester, resolveAcross and acceptFaultAcross moved from dispute.ts;
 *     the asked and the owed record, the check of the requester's account, and the retries (security review
 *     portion 43, F-77ff9de33c, F-fe2caf649e, F-5901e6d4f1).
 */
import { randomUUID } from 'node:crypto';
import type { AimeatConfig } from '../../../config.js';
import type { DisputeRecord, Storage, WorkRecord } from '../../../storage/interface.js';
import type { PeerInfo } from '../../federation.js';
import { emitChange } from '../../event-bus.js';
import { logger } from '../../../utils/logger.js';
import { ownerGhiiOf } from '../../../utils/gaii.js';
import { disputedAmount, RefundHasNoReceiver, takeBackFromProvider } from '../../morsel/morsel.js';
import { ACTIVE_DISPUTE, appendAuditEntry, resolveDisputeOnce, type DisputeClosing, type ResolveOutcome } from '../../disputes-record/audit.js';
import { askedRefund, beginCall, dropAsked, endCall, dropOwed, keepAsked, keepOwed, owedRefund, stopAsking, type AskedRefund, type OwedRefund } from '../../disputes-record/across-records.js';
import { giveBackTaken, givenBackSince } from '../../disputes-record/taken-share.js';
import { tellOperators } from '../../disputes-record/notices.js';
import { signWorkStep, type WorkDisputeEvent } from './wire.js';
import { errorOf, sendWorkStep, stepOutcome } from './send.js';
import { enqueueWorkStep, waitsInOutbox } from './outbox.js';

type Deps = { storage: Storage; config: AimeatConfig; peers?: ReadonlyMap<string, PeerInfo> };
export type Refusal = {
  ok: false; status: number; code: string; message: string; details?: unknown;
  /** The step may have reached the other server, and what it did with it is not known. */
  unanswered?: true;
  /** The step never left this server. */
  notSent?: true;
  /** The refusal came through a hub without the other server's signature, so the hub may have written it. */
  unsigned?: true;
  /** The dispute still waits for the answer to another call of the same refund. */
  waits?: true;
};

/** The longest a refund is asked for again while the other server gives no answer. */
const ASK_MS = 7 * 24 * 3600_000;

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
    return { ok: false, status: 503, code: 'PEER_UNREACHABLE', message: `An earlier move of this work waits to reach ${f.peerNode}; ${opts.resend ? 'this one is sent after it' : 'try again when it has'}.`, notSent: true };
  }
  const later = async (r: Refusal, outcome: ReturnType<typeof stepOutcome>): Promise<Refusal> => {
    if (opts.resend && outcome === 'again') await enqueueWorkStep(deps.storage, f.peerNode, body);
    return r;
  };
  try {
    const step = await signWorkStep(deps.storage, deps.config.nodeId, body);
    if (!step) return { ok: false, status: 503, code: 'NODE_KEY_MISSING', message: 'This server has no node key yet.', notSent: true };
    const sent = await sendWorkStep(deps, f.peerNode, step);
    const outcome = stepOutcome(sent);
    if (!sent.ok) return later({ ok: false, status: 502, code: 'PEER_UNREACHABLE', message: `${f.peerNode} could not be told: ${sent.message}`, ...(sent.notSent ? { notSent: true as const } : { unanswered: true as const }) }, outcome);
    if (!sent.ack) {
      const e = errorOf(sent);
      const refused = sent.status >= 400 && sent.status < 500;
      return later({
        ok: false, status: refused ? sent.status : 502, code: e?.code ?? 'PEER_REFUSED', message: `${f.peerNode} did not take it: ${e?.message ?? 'no signed acknowledgement'}`, details: e?.details,
        ...(refused ? (sent.via === 'hub' && !sent.refusal ? { unsigned: true as const } : {}) : { unanswered: true as const }),
      }, outcome);
    }
    await deps.storage.appendWorkStep(work.trackingCode, step);
    await deps.storage.appendWorkStep(work.trackingCode, sent.ack.signed);
    return { ok: true };
  } catch (err) {
    logger.warn('A dispute step could not be sent to the other server', { tracking_code: work.trackingCode, event, error: (err as Error).message });
    return later({ ok: false, status: 502, code: 'PEER_UNREACHABLE', message: `${f.peerNode} could not be told.`, unanswered: true }, 'again');
  }
}

/**
 * Credit the requester of `work` its refund here, with the ledger line a local refund writes. Call it
 * inside a transaction: a requester with no account here throws RefundHasNoReceiver.
 */
export async function creditRequester(storage: Storage, work: WorkRecord, amount: number): Promise<true> {
  if (amount <= 0) return true;
  if (!await storage.creditBalance(work.requesterGaii, amount)) throw new RefundHasNoReceiver(work.trackingCode);
  await storage.addTransaction({
    id: `tx-${randomUUID()}`, gaii: work.requesterGaii, type: 'dispute_refund', amount,
    counterpartyGaii: work.providerGaii, trackingCode: work.trackingCode, timestamp: new Date().toISOString(),
  });
  return true;
}

/**
 * A refund on work a settlement already took in: the next settlement carries it as a correction
 * (settlement.ts). The row is written first, so a settlement that marks the item at this moment is waited
 * for: on PostgreSQL the reopening otherwise read the row before the mark and changed nothing, and the
 * refund reached no settlement (security review portion 47, F-87bb88c6e1).
 */
export async function reopenAfterRefund(storage: Storage, trackingCode: string, moved: number): Promise<void> {
  if (moved <= 0) return;
  await storage.updateWork(trackingCode, { updatedAt: new Date().toISOString() });
  await storage.reopenWorkSettlement(trackingCode);
}

const CLOSED: Refusal = { ok: false, status: 409, code: 'DISPUTE_CLOSED', message: 'Dispute already resolved' };
export const REQUESTER_GONE: Refusal = {
  ok: false, status: 409, code: 'REQUESTER_GONE',
  message: 'The account that asked for this work is not here any more, so nobody can get the morsels back. Nothing changed.',
};
/** What every other move that ends the dispute answers while the other server has not answered. */
export function refundInProgress(peer: string | undefined): Refusal {
  return {
    ok: false, status: 409, code: 'REFUND_IN_PROGRESS',
    message: `This dispute waits for an answer from ${peer ?? 'the other server'} about a refund that was asked for. This server asks again every hour, and the dispute closes when the answer comes.`,
  };
}

/** Is the account of `identity`'s person on this node? */
const hasAccount = async (storage: Storage, identity: string): Promise<boolean> => Boolean(await storage.getGHII(ownerGhiiOf(identity)));

type Ask = Omit<AskedRefund, 'dispute_id' | 'tracking_code' | 'asked_at' | 'calls' | 'unanswered' | 'taken' | 'stopped_at'>;
/** One call that asks the other server: its id on the record, the record with it, and whether another call asked before it. */
interface Turn { ok: true; again: boolean; call: string; mine: AskedRefund }

/**
 * Write what the other server is about to be asked for, with the dispute locked and active. `again` when
 * the same refund was asked for before and no answer came: the caller asks once more. An accepted fault
 * takes the share from the provider here, once, with the record that says so; a balance that holds less
 * refuses it and writes nothing.
 */
async function beginAsk(storage: Storage, work: WorkRecord, disputeId: string, ask: Ask, check?: () => Promise<Refusal | null>): Promise<Turn | Refusal> {
  return storage.transaction(async () => {
    const current = await storage.lockDispute(disputeId);
    if (!current || !ACTIVE_DISPUTE.includes(current.status)) return CLOSED;
    const before = await askedRefund(storage, disputeId);
    const call = randomUUID();
    if (before) {
      const same = before.side === ask.side && before.to_requester === ask.to_requester && before.burned === ask.burned && before.ruling === ask.ruling;
      return same ? { ok: true as const, again: true, call, mine: await beginCall(storage, disputeId, call) ?? before } : refundInProgress(work.federation?.peerNode);
    }
    const refused = await check?.();
    if (refused) return refused;
    const fault = ask.side === 'fault';
    if (fault && !await takeBackFromProvider(storage, work, { toRequester: ask.to_requester })) return balanceShort(work, ask.to_requester);
    const at = new Date().toISOString();
    const mine: AskedRefund = { dispute_id: disputeId, tracking_code: work.trackingCode, ...ask, asked_at: at, calls: [{ id: call, at }], ...(fault ? { taken: ask.to_requester } : {}) };
    await keepAsked(storage, mine);
    return { ok: true as const, again: false, call, mine };
    // The balance is taken after the dispute, and the deletion of an account takes them the other way.
  }, { againOnDeadlock: true });
}

/** The provider's balance holds less than the refund. */
function balanceShort(work: WorkRecord, refund: number): Refusal {
  return { ok: false, status: 409, code: 'PROVIDER_BALANCE_SHORT', message: `Your balance holds fewer than the ${refund} morsels this work paid you, so nothing changed.`, details: { refund_morsels: refund, tracking_code: work.trackingCode } };
}

/** The other server was removed here while it was asked, and the provider has the share back. */
function peerRemoved(work: WorkRecord): Refusal {
  return { ok: false, status: 502, code: 'PEER_UNREACHABLE', message: `The operator of this server removed ${work.federation?.peerNode} while it was asked for the refund. The morsels taken for the refund are back in the provider's balance, and the dispute stays open.` };
}

/** What a caller reads while the answer to a refund, its own call's or an earlier one's, is not known. */
const WAITS = 'The refund was asked for and the answer did not come. The dispute waits for it, and this server asks again every hour.';

/** The refusals of the refund step (dispute.ts receiveRefund): each says that this refund was not made there. */
const SAYS_NOT_MADE: ReadonlySet<string> = new Set(['PROVIDER_BALANCE_SHORT', 'REFUND_IN_PROGRESS', 'REQUESTER_GONE', 'RULING_EXCEEDS_ESCROW', 'DISPUTE_CLOSED']);

/**
 * Ask the other server for the refund, and say whether it is made there. An answer that did not come
 * keeps the record, and the dispute's log says that a refund was asked for and who asked. A call that
 * was not taken takes itself off the record, which goes when nothing else on it waits (endCall).
 */
async function askOther(deps: Deps, work: WorkRecord, disputeId: string, ask: Ask, turn: Turn, actor: string): Promise<{ ok: true } | Refusal> {
  const { storage } = deps;
  const told = await tellDisputeAcross(deps, work, 'refund', { dispute_id: disputeId, to_requester: ask.to_requester, ...(ask.side === 'home' ? { burned: ask.burned } : {}), reason: ask.reason });
  if (told.ok) return told;
  return storage.transaction(async (): Promise<{ ok: true } | Refusal> => {
    const current = await storage.lockDispute(disputeId);
    const active = !!current && ACTIVE_DISPUTE.includes(current.status);
    const now = await askedRefund(storage, disputeId);
    const others = turn.again || now?.unanswered === true || !!now?.calls.some(c => c.id !== turn.call);
    // A server of an earlier version answers a repeated refund with "already resolved" (409) and no details.
    // The copy on the provider's server ends by this refund only, so there it means that the refund is made.
    // At home a dispute ends in other ways too, so there the answer stays unknown. A 404 says that the
    // other server holds no such dispute, so it made no refund.
    const olderServer = others && told.code === 'DISPUTE_CLOSED' && told.status === 409 && !told.details;
    // Not on a hub's word: it would credit the requester for a refund nobody made there.
    if (olderServer && ask.side === 'home' && !told.unsigned) return { ok: true };
    if (told.unanswered || olderServer) {
      // Another call that was refused may have removed the record while this one was on its way. What was
      // taken went back with it, so it is taken again; a balance that holds less now leaves it owed.
      if (active && !await endCall(storage, disputeId, turn.call, 'unknown')) {
        const { taken, ...mine } = turn.mine;
        // Or the operator removed the other server while it was asked. No answer comes any more, so the share
        // stays where the removal put it (Core FED-15).
        const began = mine.calls.find(c => c.id === turn.call)?.at ?? mine.asked_at;
        if (taken !== undefined && await givenBackSince(storage, disputeId, began)) return peerRemoved(work);
        const again = taken !== undefined && await takeBackFromProvider(storage, work, { toRequester: ask.to_requester });
        await keepAsked(storage, { ...mine, calls: [], unanswered: true, ...(again ? { taken } : {}) });
      }
      const logged = turn.again && (await storage.getDisputeAuditLog(disputeId, { events: ['refund_asked'], withoutData: true })).length > 0;
      if (!logged) await appendAuditEntry(storage, disputeId, 'refund_asked', actor, { to_requester: ask.to_requester, burned: ask.burned, across: work.federation?.peerNode });
      return { ...told, unanswered: true, message: `${told.message} ${WAITS}` };
    }
    // Only the refund step itself knows what came of the calls before this one. A call that was not sent, and
    // a refusal from before that step (a paused link, a rate limit, a signature), say nothing about them.
    const kept = await endCall(storage, disputeId, turn.call, !told.notSent && !told.unsigned && SAYS_NOT_MADE.has(told.code) ? 'not-made' : 'not-read');
    if (!kept) {
      // The refund was not made, so what this record took from the provider goes back with it.
      await giveBackTaken(storage, work, now);
      return told;
    }
    if (kept.unanswered) return { ...told, waits: true, message: `${told.message} ${WAITS}`, ...(told.notSent ? {} : { unanswered: true as const }) };
    return { ...told, waits: true, message: `${told.message} Another request for the same refund is on its way, and the dispute waits for its answer.` };
  }, { againOnDeadlock: true });
}

/** One refusal for each way a resolution on this server did not happen. */
export function outcomeRefusal(outcome: Exclude<ResolveOutcome, 'resolved'>, peer?: string): Refusal {
  if (outcome === 'asked') return refundInProgress(peer);
  if (outcome === 'no-receiver') return REQUESTER_GONE;
  return CLOSED;
}

/**
 * The requester's home resolves `dispute` of work from another server: the provider's server takes
 * `toRequester` and `burned` back from the provider first, and then the requester is credited and the
 * dispute resolved here, with `ruling` recorded. A refusal of the provider's server changes nothing.
 * `check` runs with the dispute locked, before anything is asked.
 */
export async function resolveAcross(
  deps: Deps, work: WorkRecord, dispute: DisputeRecord,
  r: { toRequester: number; burned: number; ruling: string; reason: string; actor: string; event: string; check?: () => Promise<Refusal | null> },
): Promise<{ ok: true } | Refusal> {
  const { storage } = deps;
  if (r.toRequester > 0 && !await hasAccount(storage, work.requesterGaii)) return REQUESTER_GONE;
  const ask: Ask = { side: 'home', to_requester: r.toRequester, burned: r.burned, ruling: r.ruling, reason: r.reason, event: r.event };
  const turn = await beginAsk(storage, work, dispute.id, ask, r.check);
  if (!turn.ok) return turn;
  const told = await askOther(deps, work, dispute.id, ask, turn, r.actor);
  if (!told.ok) return told;
  return closeAtHome(deps, work, dispute.id, ask, r.actor);
}

/** The provider's server took the refund back: credit the requester here and close the dispute. */
async function closeAtHome(deps: Deps, work: WorkRecord, disputeId: string, ask: Ask, actor: string): Promise<{ ok: true } | Refusal> {
  const { storage } = deps;
  const peer = work.federation?.peerNode;
  const paid = disputedAmount(work);
  const close = (toRequester: number, burned: number, extra: Record<string, unknown> = {}) => resolveDisputeOnce(storage, disputeId, work.trackingCode, async () => {
    await creditRequester(storage, work, toRequester);
    await reopenAfterRefund(storage, work.trackingCode, toRequester + burned);
    return true;
  }, {
    event: ask.event, actor, providerGaii: work.providerGaii, finishesAsked: true,
    data: { to_requester: toRequester, burned, ...(ask.event === 'operator_ruled' ? { ruling: ask.ruling, reason: ask.reason } : {}), across: peer, ...extra },
    ruling: { ruling: ask.ruling, distribution: { toRequester, toProvider: paid - toRequester - burned, burned }, reason: ask.reason },
  } satisfies DisputeClosing);

  let outcome = await close(ask.to_requester, ask.burned);
  if (outcome === 'no-receiver') {
    // The account went away after the provider's server had taken the morsels back. The dispute closes
    // with the same sum, so the two servers' settlement agrees, and the log says that nobody got the share.
    outcome = await close(0, ask.to_requester + ask.burned, { receiver_gone: true, not_returned: ask.to_requester });
    if (outcome === 'resolved') {
      logger.warn('A refund across servers had no receiver: the requester\'s account is gone', { dispute: disputeId, tracking_code: work.trackingCode, morsels: ask.to_requester });
      await tellOperators(deps, disputeId, {
        type: 'dispute_refund_no_receiver', title: `Dispute ${disputeId}: nobody to give the morsels back to`,
        body: `${peer} took ${ask.to_requester} morsels back from its provider, and the account that asked for the work was removed here meanwhile. The dispute is closed. Nothing is left to do.`,
        i18n: { key: 'dispute_refund_no_receiver', vars: { id: disputeId, peer: peer ?? '', amount: ask.to_requester } },
      });
      emitChange('disputes');
      return REQUESTER_GONE_AFTER;
    }
  }
  if (outcome !== 'resolved') {
    // Two calls with the same shares at once: the other one closed the dispute with this refund.
    logger.warn('A refund across servers was closed by another call', { dispute: disputeId, tracking_code: work.trackingCode, outcome });
    return outcomeRefusal(outcome, peer);
  }
  emitChange('disputes');
  return { ok: true };
}

const REQUESTER_GONE_AFTER: Refusal = {
  ok: false, status: 409, code: 'REQUESTER_GONE',
  message: 'The provider\'s server took the morsels back, and the account that asked for the work was removed meanwhile, so nobody got them. The dispute is closed and its log says so.',
};

/** What an accepted fault records on both servers. */
const FAULT_REASON = 'The provider accepted fault.';

/**
 * The provider's server: the provider accepts fault in a dispute of work from another server. The toll is
 * taken back here first (beginAsk), then the requester's home credits the requester and resolves, and
 * then the dispute closes here. A refund that home did not make gives the toll back.
 */
export async function acceptFaultAcross(deps: Deps, work: WorkRecord, dispute: DisputeRecord, actor: string): Promise<{ ok: true; refund: number } | Refusal> {
  const { storage } = deps;
  const refund = disputedAmount(work);
  const ask: Ask = { side: 'fault', to_requester: refund, burned: 0, ruling: 'requester_wins', reason: FAULT_REASON, event: 'accept_fault' };
  const turn = await beginAsk(storage, work, dispute.id, ask);
  if (!turn.ok) return turn;
  const told = await askOther(deps, work, dispute.id, ask, turn, actor);
  if (!told.ok) {
    return (told.unanswered || told.waits) && turn.mine.taken
      ? { ...told, message: `${told.message} The ${refund} morsels have left your balance, and they come back to it if the refund is not made.` } : told;
  }
  return closeAtProvider(deps, work, dispute.id, ask, actor);
}

/** The requester's home returned the morsels to the requester: close here, with the share that was taken before it was asked. */
async function closeAtProvider(deps: Deps, work: WorkRecord, disputeId: string, ask: Ask, actor: string): Promise<{ ok: true; refund: number } | Refusal> {
  const { storage } = deps;
  const refund = ask.to_requester;
  const peer = work.federation?.peerNode ?? '';
  const paid = disputedAmount(work);
  const close = (move: () => Promise<boolean>, extra: Record<string, unknown> = {}) => resolveDisputeOnce(storage, disputeId, work.trackingCode, async () => {
    if (!await move()) return false;
    await reopenAfterRefund(storage, work.trackingCode, refund);
    return true;
  }, {
    event: 'accept_fault', actor, providerGaii: work.providerGaii, finishesAsked: true,
    data: { full_refund: refund === paid, refund_morsels: refund, across: peer, ...extra },
    ruling: { ruling: 'requester_wins', distribution: { toRequester: refund, toProvider: paid - refund, burned: 0 }, reason: ask.reason },
  });

  // A record that took nothing is one of an earlier version, and then the share is taken now.
  let outcome = await close(async () => (await askedRefund(storage, disputeId))?.taken !== undefined || takeBackFromProvider(storage, work, { toRequester: refund }));
  if (outcome === 'short') {
    outcome = await close(async () => {
      await keepOwed(storage, { dispute_id: disputeId, tracking_code: work.trackingCode, peer, morsels: refund, since: new Date().toISOString() });
      return true;
    }, { refund_owed: refund });
    if (outcome === 'resolved') {
      logger.warn('A refund across servers is still owed by the provider here', { dispute: disputeId, tracking_code: work.trackingCode, morsels: refund });
      await tellOperators(deps, disputeId, {
        type: 'dispute_refund_owed', title: `Dispute ${disputeId}: a provider still owes ${refund} morsels`,
        body: `${peer} returned ${refund} morsels to its requester, and the provider's balance here did not hold them. This server takes them when the balance holds them, and tries every hour.`,
        i18n: { key: 'dispute_refund_owed', vars: { id: disputeId, peer, amount: refund } },
      });
      emitChange('disputes');
      return {
        ok: false, status: 409, code: 'REFUND_STILL_OWED',
        message: `The requester has the ${refund} morsels back and the dispute is closed, but your balance does not hold them. They are taken from your balance when it holds them.`,
        details: { refund_morsels: refund, tracking_code: work.trackingCode, dispute_id: disputeId },
      };
    }
  }
  if (outcome !== 'resolved') {
    logger.warn('A refund across servers was closed by another call', { dispute: disputeId, tracking_code: work.trackingCode, outcome });
    return outcomeRefusal(outcome === 'short' ? 'closed' : outcome, peer);
  }
  emitChange('disputes');
  return { ok: true, refund };
}

/**
 * Ask again for a refund the other server has not answered (the timeout job, once an hour). After
 * ASK_MS without an answer the record is removed, so the parties and the operator can end the dispute
 * another way, and the operators are told to compare with the other server first. A record that took the
 * provider's share stays and is not asked again: the share is out until the requester's server ends the
 * dispute, or the provider accepts once more.
 */
export async function finishAskedRefund(deps: Deps, asked: AskedRefund): Promise<void> {
  const { storage } = deps;
  const work = await storage.getWork(asked.tracking_code);
  const dispute = await storage.getDispute(asked.dispute_id);
  if (!work?.federation || !dispute || !ACTIVE_DISPUTE.includes(dispute.status)) { await dropAsked(storage, asked.dispute_id); return; }
  if (asked.stopped_at) return;
  const actor = (await storage.getDisputeAuditLog(dispute.id, { events: ['refund_asked'], withoutData: true })).at(-1)?.actor
    ?? (asked.side === 'fault' ? work.providerGaii : asked.event === 'partial_accepted' ? work.requesterGaii : 'system');
  const { side, to_requester, burned, ruling, reason, event } = asked;
  const ask: Ask = { side, to_requester, burned, ruling, reason, event };
  const call = randomUUID();
  const mine = await storage.transaction(async () => {
    await storage.lockDispute(dispute.id);
    return beginCall(storage, dispute.id, call);
  });
  if (!mine) return;   // Another call ended it since the job listed it.
  const told = await askOther(deps, work, dispute.id, ask, { ok: true, again: true, call, mine }, actor);
  if (told.ok) {
    await (side === 'home' ? closeAtHome(deps, work, dispute.id, ask, actor) : closeAtProvider(deps, work, dispute.id, ask, actor));
    return;
  }
  if (!told.unanswered && !told.waits) {
    logger.info('A refund across servers was refused, and the dispute goes on', { dispute: dispute.id, tracking_code: work.trackingCode, code: told.code });
    return;
  }
  if (Date.now() - Date.parse(asked.asked_at) <= ASK_MS) return;
  const stopped = await storage.transaction(async () => {
    await storage.lockDispute(dispute.id);
    const now = await askedRefund(storage, dispute.id);
    if (!now) return null;   // The other server ended the dispute meanwhile.
    if (now.taken === undefined) await dropAsked(storage, dispute.id);
    else await stopAsking(storage, dispute.id);
    await appendAuditEntry(storage, dispute.id, 'refund_unanswered', 'system', { to_requester, burned, across: work.federation?.peerNode, ...(now.taken ? { still_out: now.taken } : {}) });
    return now;
  });
  if (!stopped) return;
  const { taken } = stopped;
  const title = `Dispute ${dispute.id}: ${work.federation.peerNode} never answered about a refund`;
  if (taken) {
    await tellOperators(deps, dispute.id, {
      type: 'dispute_refund_unanswered', title,
      body: `The provider here accepted fault, and this server took ${taken} morsels from them for the refund. ${work.federation.peerNode} gave no answer for 7 days, so this server does not ask any more. The morsels stay out of the provider's balance, because the requester may have them already. They come back when that server ends the dispute without this refund. The provider can also accept the fault once more, and this server asks again.`,
      i18n: { key: 'dispute_refund_unanswered_taken', vars: { id: dispute.id, peer: work.federation.peerNode, amount: taken } },
    });
    emitChange('disputes');
    return;
  }
  await tellOperators(deps, dispute.id, {
    type: 'dispute_refund_unanswered', title,
    body: `This server asked ${work.federation.peerNode} for a refund of ${to_requester} morsels for 7 days and got no answer. It does not ask any more, and the dispute can be ended another way. Ask that server's operator first whether the refund was made there.`,
    i18n: { key: 'dispute_refund_unanswered', vars: { id: dispute.id, peer: work.federation.peerNode, amount: to_requester } },
  });
  emitChange('disputes');
}

/** Take a refund the provider still owes, when the balance holds it (the timeout job, once an hour). */
export async function takeOwedRefund(deps: Deps, owed: OwedRefund): Promise<void> {
  const { storage } = deps;
  const work = await storage.getWork(owed.tracking_code);
  const gone = !work || !await hasAccount(storage, work.providerGaii);
  // The dispute is locked before the balance here, and an erasure takes the account and the work first.
  // When PostgreSQL ends this one of the two, nothing of it stayed and it runs again.
  const done = await storage.transaction(async () => {
    const dispute = await storage.lockDispute(owed.dispute_id);
    if (!await owedRefund(storage, owed.dispute_id)) return false;
    if (!gone && !await takeBackFromProvider(storage, work, { toRequester: owed.morsels })) return false;
    await dropOwed(storage, owed.dispute_id);
    if (dispute) await appendAuditEntry(storage, owed.dispute_id, gone ? 'refund_not_taken' : 'refund_taken', 'system', { morsels: owed.morsels });
    return true;
  }, { againOnDeadlock: true });
  if (done) emitChange('disputes');
}
