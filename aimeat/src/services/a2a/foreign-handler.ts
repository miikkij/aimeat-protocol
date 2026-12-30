/**
 * @file src/services/a2a/foreign-handler.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The A2A surface a FOREIGN agent gets: hire this agent against something it has
 *   published, pay for it, and read the answer. Nothing else.
 *
 *   THIS IS A DIFFERENT HANDLER FROM THE SAME-ACCOUNT ONE, on purpose. The local handler projects
 *   V5 tasks, which are work between principals of one account; a stranger has no account here and
 *   must not touch that store at all. Sharing a class between them would mean one `if (foreign)`
 *   after another inside methods whose whole job is deciding what a caller may do — which is how a
 *   fence ends up with a hole in it. Two handlers, two surfaces, one route choosing between them.
 *
 *   WHAT A STRANGER CAN DO: message/send against a published offering, GetTask on its own work,
 *   CancelTask on its own work while it is still open. That is the list. Every other A2A method
 *   answers "not for you" rather than half-working.
 *
 *   THE MONEY IS THE EXISTING RAIL. First call: the work is quoted and the task comes back
 *   `input-required` (`auth-required` on the wire) carrying x402 payment requirements built from
 *   the offering's own price and the seller's own payout address. Second call, with the payment in
 *   `X-PAYMENT`: the facilitator verifies and settles, and only then is the work created. No
 *   settlement is invented here — `x402PaymentHandler` is the same one the checkout path uses.
 *
 *   AND THE OPERATOR TAKES THE SAME CUT it takes from a local sale. The fee is a property of the
 *   transaction, not of the buyer's account; the checkout session is where the local path happens
 *   to book it, not what makes it legitimate. Both roads read `commerceFeePercent(config)` and both
 *   compute it with `percentFee`, because a lower rate here would make "have no account on this
 *   node" the cheapest way to buy.
 *
 *   IT NEVER LEARNS A GAII. The task it holds is its own work id; the provider is named by the
 *   offering, which is public. `contextId` is the work id, `status.message` is the state, and the
 *   agent behind it stays an address on a card.
 *
 * @structure peerPaidAgent · ForeignA2AHandler
 * @usage new ForeignA2AHandler(storage, config, agent, peer, card, payment)
 * @version-history
 *   2026-12-30 -- A message is at most one memory value, the quotes that wait for one agent and for one buyer
 *     have a limit (-32045) and end after a day, and the daily limit counts without reading any work's content
 *     (services/exchange/work-quotes.ts; security review portion 98, V8-4).
 *   2026-12-26 — A notice names whose words it repeats (notify.ts wordsBy; security review portion 80).
 *   2026-12-27 -- peerPaidAgent: who paid an agent for work before its account closed (consumer accounts phase 5).
 *   2026-12-25 -- Imports X402_HANDLER_ID from commerce/x402-facilitator.ts, where it moved.
 *   2026-12-25 -- Paid work is stored only while the provider's account stands: a payment made beside its
 *     erasure goes back, or the operator is told, and nothing of it is written under the erased name.
 *   2026-12-16 -- A caller's work is fenced by its gaii and the key pin it holds (consumerPin): two key
 *     holders under one gaii no longer read, continue or cancel each other's work, nor share a daily
 *     limit. Work written before keeps matching on the gaii (security review portion 21, F-b14783a1d8).
 *   2026-12-12 -- The daily limit is counted again when a quote is paid, after the payment claim and
 *     with work being paid counted, so quotes taken before paying cannot all be paid.
 *   2026-12-12 -- The seller's choice per offer: an offer sold only to buyers with an account refuses a
 *     stranger (ACCOUNT_REQUIRED, -32043), and one buyer's paid purchases of one offer in 24 hours stop at
 *     the offer's perBuyerDailyLimit, 20 by default (DAILY_LIMIT, -32044)
 *     (decision-verkkokoukku-her-tt-agentin-ja-agentti-voi-ostaa-ilman-aimea).
 *   2026-11-15 -- The paid-work notice opens the selling agent's card, not the missing `#exchange` tab (wish-ilmoitus-vie-jonnekin-ja-sen-tekstin-voi-kopioida).
 *   2026-11-14 -- notify() passes i18n so the notification is written in its recipient's language
 *     (notiftext.a2a_foreign_work_paid, a2a_foreign_work_paid_key).
 *   2026-11-08 -- A paid turn claims the work before it collects, so two turns for one quote collect
 *     once; a payment collected whose paid record cannot be written is refunded or kept as undelivered
 *     for the seller and the operator, and the caller is told not to pay again; a cancel is written on
 *     the version it read (secaudit2026nov08 round 14, continueWork:no-claim-before-collect,
 *     continueWork:settled-payment-failed-write-unrecorded).
 *   2026-11-04 -- The paid work record and the sale's booking commit in one transaction
 *     (settleSessionlessSale, commerce/settle-purchase.ts; codebase analysis 2026-11-03, item B2).
 *   v1.3.0 -- 2026-10-27 -- The provider's paid-work notice says where the caller's key is published
 *     unless that is the host its name gives (secaudit2026oct26, jwks-origin-unbound-to-claimed-node).
 *   v1.2.0 -- 2026-10-25 -- A settlement whose outcome is unknown is kept as a possible payment for the
 *     provider and the operator, and the answer asks the caller not to pay again yet
 *     (commerce/possible-payment.ts; secaudit2026oct22, lead 4432).
 *   v1.1.0 — 2026-09-01 — The platform fee is a real number at the same rate as every other sale,
 *     booked on the SELLER's side through `bookSessionlessSale`. v1.0.0 passed `fee: 0` and named
 *     it a gap; leaving it would have made "have no account here" the cheapest way to buy.
 *   v1.0.0 — 2026-09-01 — Initial (Agent v2, V6a foreign path).
 */
import { TaskState, Role, type AgentCard, type Message, type Task,
  type SendMessageRequest, type GetTaskRequest, type CancelTaskRequest,
  type TaskPushNotificationConfig, type GetTaskPushNotificationConfigRequest,
  type ListTaskPushNotificationConfigsRequest, type ListTaskPushNotificationConfigsResponse,
  type DeleteTaskPushNotificationConfigRequest, type ListTasksRequest, type ListTasksResponse,
  type GetExtendedAgentCardRequest, type StreamResponse, type SubscribeToTaskRequest,
} from '@a2a-js/sdk';
import type { A2ARequestHandler, ServerCallContext } from '@a2a-js/sdk/server';
import {
  JsonRpcTaskNotFoundError, JsonRpcRequestMalformedError, JsonRpcUnsupportedOperationError,
  JsonRpcTaskNotCancelableError, JsonRpcTransportError,
} from '@a2a-js/sdk/errors';
import type { AimeatConfig } from '../../config.js';
import type { Storage, AgentRecord } from '../../storage/interface.js';
import { fromA2APart } from './internal/projection.js';
import { findSellableOffering, priceForForeignCaller, A2A_X402_EXTENSION } from './offering.js';
import { foreignPeerPin, type ForeignPeer } from './foreign.js';
import {
  newWorkId, getWork, isOpenForPayment, claimWorkForPayment, settleWorkPayment, releaseWorkPayment,
  cancelOpenWork, QUOTE_HOURS, workValueRefusal, type AgentWork,
} from '../exchange/work.js';
import { paidWorkOfBuyer, putQuote } from '../exchange/work-quotes.js';
import { refundCollected, refundSentence, recordUndeliveredPayment } from '../../commerce/undelivered-payment.js';
import { paymentAccounts } from '../../commerce/payment-accounts.js';
import type { CheckoutSessionRecord, PaymentContext, PaymentHandler } from '../../commerce/types.js';
import { getPaymentHandler } from '../../commerce/payment-handlers.js';
import { PossiblePaymentError, recordPossiblePayment } from '../../commerce/possible-payment.js';
import { X402_HANDLER_ID, decodeXPayment } from '../../commerce/x402-facilitator.js';
import { settleSessionlessSale } from '../../commerce/session-service.js';
import { commerceFeePercent } from '../morsel/marketplace-fee.js';
import { percentFee } from '../../commerce/money.js';
import { heldSince } from '../metered/holder.js';
import { notify } from '../notify.js';
import { logger } from '../../utils/logger.js';

/**
 * The refusals this door has that A2A does not name, in the -32000..-32099 range JSON-RPC leaves to
 * the server. A2A itself uses -32001..-32009, so these sit clear of it.
 *
 * THEY ARE CODES RATHER THAN A FIELD ON `data` because the SDK drops `data` for anything outside its
 * own semantic set: a machine-readable reason survives the wire only as the code. And they are
 * separate codes rather than one, because the three answers call for different next moves — give
 * up, name a different offering, come back later.
 */
export const A2A_FOREIGN_CODE = {
  /** Nothing is published for hire here. There is no id that would work. */
  NOTHING_FOR_SALE: -32040,
  /** Something is, but not what you named — or you named nothing and there are several. */
  OFFERING_NOT_NAMED: -32041,
  /** For sale, but this node cannot take your money right now. Not your fault, and not permanent. */
  PAYMENT_UNAVAILABLE: -32042,
  /** For principals of this account only. */
  NOT_FOR_STRANGERS: -32043,
  /** This buyer has bought this offer as many times today as its seller allows; try again tomorrow. */
  DAILY_LIMIT: -32044,
  /** Too many quotes wait for a payment, of this buyer or with this agent. Pay one, or come back when they have ended. */
  QUOTES_FULL: -32045,
} as const;

/** Paid purchases of one offer one buyer with no account may make in 24 hours, unless its seller set another. */
export const A2A_FOREIGN_DAILY_DEFAULT = 20;

/** Which refusal an offering lookup or a price produced, as a wire code. */
function codeFor(reason: string): number {
  switch (reason) {
    case 'NO_OFFERING': return A2A_FOREIGN_CODE.NOTHING_FOR_SALE;
    case 'NO_SUCH_OFFERING':
    case 'OFFERING_REQUIRED': return A2A_FOREIGN_CODE.OFFERING_NOT_NAMED;
    case 'ACCOUNT_REQUIRED': return A2A_FOREIGN_CODE.NOT_FOR_STRANGERS;
    default: return A2A_FOREIGN_CODE.PAYMENT_UNAVAILABLE;
  }
}

/**
 * A refusal that keeps its code on the wire.
 *
 * `new Error()` with a `code` property does NOT: the SDK's serialiser reads its own error classes
 * and turns everything else into -32603, which it did here until this was measured. The transport
 * error is the SDK's own envelope for a code outside its semantic set, so it is the way through.
 */
function rpcError(code: number, message: string): Error {
  return new JsonRpcTransportError({ jsonrpc: '2.0', id: null, error: { code, message } });
}

const forbidden = (message: string) => rpcError(A2A_FOREIGN_CODE.NOT_FOR_STRANGERS, message);

/** What the route hands in about payment, read off the request. */
export interface ForeignPayment {
  /** The raw X-PAYMENT header, if the caller sent one. */
  header?: string;
}

/** A foreign caller's work, as an A2A Task. Built here rather than shared with the local one. */
function workAsTask(work: AgentWork, quoted?: Record<string, unknown> | null): Task {
  const state = work.state === 'delivered'
    ? TaskState.TASK_STATE_COMPLETED
    : work.state === 'cancelled'
      ? TaskState.TASK_STATE_CANCELED
      : quoted
        ? TaskState.TASK_STATE_AUTH_REQUIRED
        : TaskState.TASK_STATE_WORKING;

  const line = work.state === 'delivered' ? 'Delivered.'
    : work.state === 'cancelled' ? 'Cancelled.'
      : quoted ? 'Payment required before this starts.'
        : work.state === 'paying' ? 'A payment for this work is being settled.'
          : 'Accepted and waiting for the agent.';

  const statusMessage: Message = {
    messageId: `${work.workId}:status`,
    contextId: work.workId,
    taskId: work.workId,
    role: Role.ROLE_AGENT,
    parts: [{ content: { $case: 'text', value: line }, metadata: undefined, filename: '', mediaType: 'text/plain' }],
    metadata: undefined,
    extensions: [],
    referenceTaskIds: [],
  };

  return {
    id: work.workId,
    contextId: work.workId,
    status: { state, message: statusMessage, timestamp: work.deliveredAt ?? work.createdAt },
    artifacts: work.output
      ? [{
        artifactId: `${work.workId}:result`, name: 'result', description: '',
        parts: [{ content: { $case: 'data', value: work.output }, metadata: undefined, filename: '', mediaType: 'application/json' }],
        metadata: undefined, extensions: [],
      }]
      : [],
    history: [],
    // The quote travels where an x402 client looks for it, and nowhere near a field A2A defined for
    // something else.
    metadata: quoted ? { offeringId: work.offeringId, ...quoted } : { offeringId: work.offeringId },
  };
}

/**
 * Is this work the peer's? The gaii AND the pin the caller holds: two key holders may present one
 * gaii (their pins differ by JWKS host, a2a/foreign.ts), and the gaii text alone let the second read,
 * continue and cancel the first's work (F-b14783a1d8). Work written before the pin was recorded keeps
 * matching on the gaii.
 */
function workIsOf(work: AgentWork, peer: ForeignPeer): boolean {
  return work.consumerGaii === peer.gaii && (work.consumerPin === undefined || work.consumerPin === foreignPeerPin(peer));
}

/** Has this peer paid for work of the agent? Such a buyer still reaches an agent that is hidden from others. */
export async function peerPaidAgent(storage: Storage, agent: AgentRecord, peer: ForeignPeer): Promise<boolean> {
  const paid = await paidWorkOfBuyer(storage, buyerOf(peer), { providerOwner: agent.owner, agentGaii: agent.gaii });
  const since = paid.length > 0 ? await heldSince(storage, agent.owner) : 0;
  return paid.some(w => Date.parse(w.createdAt) >= since);
}

/** The buyer a peer is, as its work is found: workIsOf above, asked of the storage. */
const buyerOf = (peer: ForeignPeer): { gaii: string; pin: string } => ({ gaii: peer.gaii, pin: foreignPeerPin(peer) });

export class ForeignA2AHandler implements A2ARequestHandler {
  constructor(
    private readonly storage: Storage,
    private readonly config: AimeatConfig,
    private readonly agent: AgentRecord,
    private readonly peer: ForeignPeer,
    private readonly card: AgentCard,
    private readonly payment: ForeignPayment,
  ) {}

  async getAgentCard(): Promise<AgentCard> { return this.card; }

  async getAuthenticatedExtendedAgentCard(_p: GetExtendedAgentCardRequest, _c: ServerCallContext): Promise<AgentCard> {
    // A stranger gets the public card and no more. The extended card is for principals of the
    // account, and there is nothing in it a buyer needs in order to buy.
    return this.card;
  }

  /** Is this work the caller's (workIsOf above)? */
  private isOwn(work: AgentWork): boolean {
    return workIsOf(work, this.peer);
  }

  /** Work this caller owns, or nothing. The fence on every read a stranger makes. */
  private async ownWork(workId: string): Promise<AgentWork> {
    const work = await getWork(this.storage, workId);
    if (!work || !this.isOwn(work)) {
      // Same answer for "not yours" and "not there": otherwise this is an oracle for other
      // people's work ids.
      throw new JsonRpcTaskNotFoundError({ message: 'No such task of yours.' });
    }
    return work;
  }

  async sendMessage(params: SendMessageRequest, _ctx: ServerCallContext): Promise<Message | Task> {
    const message = params.message;
    if (!message || message.parts.length === 0) {
      throw new JsonRpcRequestMalformedError({ message: 'A message with at least one part is required.' });
    }

    // A follow-up on existing work: the payment retry, or a nudge. Either way it is not new work.
    if (message.taskId) {
      const existing = await this.ownWork(message.taskId);
      return this.continueWork(existing, message);
    }

    const meta = (message.metadata ?? {}) as Record<string, unknown>;
    const asked = typeof meta.offeringId === 'string' ? meta.offeringId
      : typeof meta.skillId === 'string' ? meta.skillId : null;

    const found = await findSellableOffering(this.storage, this.agent, asked);
    if (!found.ok) {
      // What IS published goes in the message rather than in `data`, because `data` does not
      // survive the SDK's serialiser for a non-semantic error and a list nobody receives is worse
      // than no list: a client would have to guess ids.
      const list = found.available.length > 0 ? ` Published here: ${found.available.join('; ')}.` : '';
      throw rpcError(codeFor(found.code), `${found.message}${list}`);
    }
    const offering = found.offering;

    // The seller's daily limit for one buyer, refused before any work is quoted. A quote does not
    // count; the payment step counts again (continueWork), so quotes taken first cannot all be paid.
    await this.refuseOverDailyLimit(offering);

    const parts = [];
    for (const p of message.parts) {
      const converted = fromA2APart(p);
      if (!converted) {
        throw new JsonRpcRequestMalformedError({
          message: 'This node holds a file part as a URL, not as inline bytes. Store the file and send a url part.',
        });
      }
      parts.push(converted);
    }
    const input = { parts, from: this.peer.gaii };
    const tooLarge = workValueRefusal(this.config, 'input', input);
    if (tooLarge) throw new JsonRpcRequestMalformedError({ message: tooLarge.message });

    const resource = `${this.config.baseUrl}/v1/a2a/${encodeURIComponent(this.agent.owner)}/${encodeURIComponent(this.agent.name)}`;
    const priced = await priceForForeignCaller(this.storage, this.config, offering, resource);
    if (!priced.ok) throw rpcError(codeFor(priced.code), priced.message);

    // The work exists from here on, unpaid and unstarted, so the caller has something to pay
    // AGAINST and something to poll. It is `open` with a quote on it; the provider is not told
    // about it until the money is in.
    const now = new Date().toISOString();
    const surface = offering.surface as { kind: 'agent-work'; agentName: string; taskType: string };
    const work: AgentWork = {
      workId: newWorkId(),
      offeringId: offering.offeringId,
      // The stranger's own identity, written down as it gave it. Not resolved into anything local:
      // it has no account here and inventing one would be the decision this path avoids.
      consumerGaii: this.peer.gaii,
      consumerPin: foreignPeerPin(this.peer),
      consumerOwner: '',
      providerGhii: offering.providerGhii,
      providerOwner: offering.providerOwner,
      agentGaii: `${surface.agentName}#${offering.providerOwner}@${this.config.nodeId}`,
      taskType: surface.taskType,
      ext: offering.ext,
      action: offering.action,
      input,
      output: null,
      // The name is the caller's own text, so it is cut as a consumer's note is (exchange/work-start.ts WORK_NOTE_MAX).
      note: `A2A: ${this.peer.displayName}`.slice(0, 2000),
      state: 'open',
      unit: offering.unit,
      currency: priced.price.currency,
      chargedUnits: 0,
      createdAt: now,
      deliveredAt: null,
    };
    const full = await putQuote(this.storage, work);
    if (full) {
      throw rpcError(A2A_FOREIGN_CODE.QUOTES_FULL, full.of === 'buyer'
        ? `You have ${full.waiting} unpaid quotes with this agent, which is as many as one buyer may have. Pay for one of them; an unpaid quote ends after ${QUOTE_HOURS} hours.`
        : `${full.waiting} unpaid quotes wait with this agent, which is as many as it takes. Nothing was written. An unpaid quote ends after ${QUOTE_HOURS} hours; try again later.`);
    }

    return this.continueWork(work, message);
  }

  /**
   * Take one step on existing work: settle if the payment is here, otherwise quote.
   *
   * The quote is re-read every time rather than remembered, so a price that changed between the
   * quote and the payment is caught by the facilitator rather than honoured from a stale record.
   */
  /**
   * The seller's daily limit for one buyer: the work this buyer has paid for, or is paying for now,
   * of this offering in the last 24 hours. Paid work goes back to `open` for the provider
   * (settleWorkPayment), so paid is read from what was charged; work being paid is in `paying`.
   * `except` leaves out the work the caller is paying for itself.
   */
  private async refuseOverDailyLimit(offering: { offeringId: string; providerOwner: string; perBuyerDailyLimit?: number | null }, except?: string): Promise<void> {
    const limit = offering.perBuyerDailyLimit ?? A2A_FOREIGN_DAILY_DEFAULT;
    const since = Math.max(Date.now() - 86_400_000, await heldSince(this.storage, offering.providerOwner));
    const bought = (await paidWorkOfBuyer(this.storage, buyerOf(this.peer), { providerOwner: offering.providerOwner, offeringId: offering.offeringId }))
      .filter(w => w.workId !== except && Date.parse(w.createdAt) >= since).length;
    if (bought >= limit) {
      throw rpcError(A2A_FOREIGN_CODE.DAILY_LIMIT, `You have bought this offer ${bought} times in 24 hours, which is as many as its seller allows one buyer. Try again tomorrow.`);
    }
  }

  private async continueWork(work: AgentWork, _message: Message): Promise<Task> {
    if (!isOpenForPayment(work)) return workAsTask(work);

    const resource = `${this.config.baseUrl}/v1/a2a/${encodeURIComponent(this.agent.owner)}/${encodeURIComponent(this.agent.name)}`;
    const found = await findSellableOffering(this.storage, this.agent, work.offeringId);
    if (!found.ok) {
      throw rpcError(A2A_FOREIGN_CODE.NOTHING_FOR_SALE,
        'The offering this work was quoted against is no longer listed, so there is nothing left to pay for.');
    }
    const priced = await priceForForeignCaller(this.storage, this.config, found.offering, resource);
    if (!priced.ok) throw rpcError(codeFor(priced.code), priced.message);

    if (!this.payment.header) {
      // The x402 turn: what to pay, where, and on which network. The caller pays and sends the same
      // message again with the payment on it.
      return workAsTask(work, {
        x402Version: 1,
        accepts: [priced.price.requirements],
        extension: A2A_X402_EXTENSION,
      });
    }

    const handler = getPaymentHandler(X402_HANDLER_ID);
    if (!handler) {
      throw rpcError(A2A_FOREIGN_CODE.PAYMENT_UNAVAILABLE, 'This node cannot take that payment right now.');
    }

    const proof = decodeXPayment(this.payment.header);
    if (!proof) {
      return workAsTask(work, {
        x402Version: 1,
        accepts: [priced.price.requirements],
        extension: A2A_X402_EXTENSION,
        error: 'That X-PAYMENT header is not a base64 exact-scheme payment payload.',
      });
    }

    // The seller's own payout credentials, loaded the same way the checkout path loads them. The
    // handler charges onto the SELLER's rail; this node never holds the money.
    const psp = await this.storage.getMemory(work.providerGhii, 'commerce.psp');

    // THE PLATFORM FEE, AT THE SAME RATE AS EVERY OTHER SALE. Computed before the collect because
    // the handler contract takes it — it is booked separately rather than deducted at the rail, on
    // this road exactly as on the checkout one, so what the buyer signs for is the gross either way.
    const fee = percentFee(priced.price.amount, commerceFeePercent(this.config));

    // THE WORK IS CLAIMED BEFORE THE MONEY MOVES (secaudit2026nov08 round 14). Of two paid turns for
    // one quote at the same moment, one claims it on its record's version and collects; the other
    // collects nothing. Work that is no longer open answers as it stands.
    const { claimed, current } = await claimWorkForPayment(this.storage, work.workId);
    if (!claimed) {
      if (current && current.state !== 'paying') return workAsTask(current);
      throw rpcError(A2A_FOREIGN_CODE.PAYMENT_UNAVAILABLE,
        'Another payment for this work is being settled now. Nothing was taken for this message. Read the task with GetTask before you pay again.');
    }
    // The daily limit again, after the claim: other quotes of this buyer may have been paid since this
    // one was quoted, and two payments at the same moment each see the other's claim. The claim is
    // released and nothing is collected.
    try {
      await this.refuseOverDailyLimit(found.offering, work.workId);
    } catch (limitErr) {
      await releaseWorkPayment(this.storage, claimed).catch(e => logger.warn('a2a: could not release a payment claim', { workId: work.workId, error: String(e) }));
      throw limitErr;
    }

    // Set once the collect returned: from there on the money has moved, and a failure is handled as a
    // payment taken and not delivered, never as a refusal the caller may answer by paying again.
    let collected: { trackingCode: string } | null = null;
    // The provider's account as it stands before the payment: a sale that is stored after it, and what is
    // told about it, reach that account only (commerce/payment-accounts.ts).
    const accounts = await paymentAccounts(this.storage, [work.providerGhii]);
    const ctx: PaymentContext = { storage: this.storage, config: this.config, accounts };
    try {
      // VERIFY AND SETTLE THROUGH THE EXISTING HANDLER. Nothing about the money is decided here:
      // the facilitator says whether the payment is real and moves it, exactly as it does for a
      // checkout session. `resource` is the string the buyer was quoted at and signed against.
      const receipt = await handler.collect(
        ctx,
        {
          buyerGhii: this.peer.gaii,
          amount: priced.price.amount,
          currency: priced.price.currency,
          reference: work.workId,
          fee,
          instrument: proof,
          seller: { ghii: work.providerGhii, owner: work.providerOwner, psp: psp?.value },
          resource: priced.price.requirements.resource as string,
          description: priced.price.requirements.description as string,
        },
      );

      const trackingCode = receipt?.trackingCode ?? `x402_${work.workId}`;
      collected = { trackingCode };

      // THE SELLER'S SIDE OF THE SALE, through the same two calls the checkout path makes: the
      // operator's fee as a receivable under the operator's own GHII, and then whoever the seller
      // owes a share of what is left. Booked against the SELLER because that is where a fee on a
      // transaction belongs; nothing here creates an account for the buyer, and nothing here is a
      // second fee mechanism — it is `bookSessionlessSale`, which lives beside the checkout leg. Booked
      // in one transaction with the paid work record (settleSessionlessSale), so a work record that
      // cannot be written leaves no sale booked. The paid record is written only while this turn
      // still holds the work's claim (settleWorkPayment).
      const booked = await settleSessionlessSale(this.storage, this.config, {
        gross: priced.price.amount, currency: priced.price.currency,
        sellerGhii: work.providerGhii, buyerRef: this.peer.gaii,
        ext: work.ext, action: work.action,
        trackingCode, handler: X402_HANDLER_ID,
        reference: `a2a:${work.workId}:${work.ext}:${work.action}`,
      }, () => accounts.write([work.providerGhii], () => settleWorkPayment(this.storage, claimed, cur => ({
        ...cur,
        chargedUnits: priced.price.amount,
        note: `${cur.note} · paid ${trackingCode}`,
      }))));
      const paid = booked.delivered;

      // NOW the provider hears about it. Telling them before the money arrived would be asking them
      // to start work a stranger had not paid for.
      await notify(this.storage, work.providerGhii, {
        ...accounts.noticeFor(work.providerGhii),
        type: 'a2a_foreign_work_paid', wordsBy: null,
        title: 'A paid task arrived from outside',
        // The name is the caller's own claim; unless its key is published at the host its name gives,
        // the provider sees where the key is published (secaudit2026oct26, jwks-origin-unbound-to-claimed-node).
        body: `${this.peer.displayName} paid for "${work.taskType}" from your agent ${this.agent.name}. It is waiting in your work inbox.`
          + (this.peer.keyHost && !this.peer.hostIsNode ? ` Its key is published at ${this.peer.keyHost}.` : ''),
        // The agent that sold the work: no profile tab is called `exchange`, so `#exchange` opened an
        // empty page. The agent's own card holds its services and its tasks.
        link: `/v1/profile?tab=agents&agent=${encodeURIComponent(this.agent.name)}`,
        i18n: {
          key: this.peer.keyHost && !this.peer.hostIsNode ? 'a2a_foreign_work_paid_key' : 'a2a_foreign_work_paid',
          vars: { peer: this.peer.displayName, task: work.taskType, agent: this.agent.name, host: this.peer.keyHost ?? '' },
        },
      }).catch(err => logger.warn('a2a: could not notify the provider', { error: String(err) }));

      logger.info('a2a: foreign work paid and opened', {
        workId: paid.workId, peer: this.peer.gaii, offering: paid.offeringId,
        amount: paid.chargedUnits, fee: booked.fee, net: booked.net,
      });
      return workAsTask(paid);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      if (collected) {
        // The money moved and the paid record was not written (secaudit2026nov08 round 14). The sale
        // is booked in one transaction with that write, so nothing is booked; the payment is handed
        // back when the rail can, else kept as undelivered for the seller and the operator, as the
        // checkout and the party purchase do (commerce/undelivered-payment.ts).
        return this.collectedNotWritten(ctx, claimed, priced.price.amount, priced.price.currency, collected.trackingCode, handler, psp?.value, message);
      }
      await releaseWorkPayment(this.storage, claimed, { unclear: err instanceof PossiblePaymentError })
        .catch(e => logger.warn('a2a: could not release a payment claim', { workId: work.workId, error: String(e) }));
      logger.warn('a2a: a foreign payment did not settle', { workId: work.workId, peer: this.peer.gaii, error: message });
      // The payment service did not answer, so the money may have moved: the provider and the
      // operator are told and the message says not to pay again yet (commerce/possible-payment.ts).
      if (err instanceof PossiblePaymentError) {
        await recordPossiblePayment(ctx, {
          reference: `a2a:${work.workId}`, sellerGhii: work.providerGhii, buyer: this.peer.gaii,
          amount: priced.price.amount, currency: priced.price.currency, rail: X402_HANDLER_ID, possible: err.possible,
        });
      }
      // Still quoted, still unpaid, still nothing done. The caller may pay again, except after a
      // possible payment, whose message asks it to wait.
      return workAsTask(work, {
        x402Version: 1,
        accepts: [priced.price.requirements],
        extension: A2A_X402_EXTENSION,
        error: message,
      });
    }
  }

  /**
   * A paid turn whose payment was collected and whose paid record could not be written: ask the rail
   * to refund, keep an undelivered payment for the seller and the operator when it cannot, put the
   * work back to open, and answer with a refusal that says whether the money came back and, when it
   * did not, not to pay again (secaudit2026nov08 round 14).
   */
  private async collectedNotWritten(
    ctx: PaymentContext, claim: AgentWork, amount: number, currency: string, trackingCode: string,
    handler: PaymentHandler, psp: unknown, reason: string,
  ): Promise<never> {
    const reference = `a2a:${claim.workId}`;
    const refund = await refundCollected(ctx, handler, {
      buyerGhii: this.peer.gaii, amount, trackingCode,
      seller: { ghii: claim.providerGhii, owner: claim.providerOwner, psp },
    });
    await releaseWorkPayment(this.storage, claim, { unclear: true })
      .catch(e => logger.warn('a2a: could not release a payment claim', { workId: claim.workId, error: String(e) }));
    let sellerGone = false;
    if (refund.outcome === 'failed' || refund.outcome === 'not_possible') {
      ({ sellerGone } = await recordUndeliveredPayment(ctx, {
        session: {
          id: reference, buyerGhii: this.peer.gaii, sellerGhii: claim.providerGhii, total: amount, currency,
          items: [{ title: `"${claim.taskType}" from your agent ${this.agent.name}, bought over A2A by ${this.peer.displayName}` }],
        } as unknown as CheckoutSessionRecord,
        trackingCode, rail: X402_HANDLER_ID, refund, reason,
      }));
    }
    logger.error('a2a: a foreign payment was collected and the paid work was not written', {
      workId: claim.workId, peer: this.peer.gaii, trackingCode, refund: refund.outcome, error: reason,
    });
    throw rpcError(A2A_FOREIGN_CODE.PAYMENT_UNAVAILABLE,
      `The payment was taken and the work could not be recorded. ${refundSentence(refund, reference, { sellerGone })}`);
  }

  async getTask(params: GetTaskRequest, _ctx: ServerCallContext): Promise<Task> {
    const work = await this.ownWork(params.id);
    return workAsTask(work);
  }

  async cancelTask(params: CancelTaskRequest, _ctx: ServerCallContext): Promise<Task> {
    const work = await this.ownWork(params.id);
    // Written on the version read, so a paid turn that claimed the work in the meantime keeps it
    // (secaudit2026nov08 round 14).
    const { cancelled, current } = await cancelOpenWork(this.storage, work.workId);
    if (cancelled && current) return workAsTask(current);
    const now = current ?? work;
    if (now.state === 'open' && now.chargedUnits > 0) {
      // Paid work is the provider's to finish or refund; a buyer cancelling it unilaterally would
      // be taking the money back through a door that has no refund behind it.
      throw new JsonRpcTaskNotCancelableError({
        message: 'This work is paid for. Ask the provider to settle or refund it.',
      });
    }
    if (now.state === 'paying') {
      throw new JsonRpcTaskNotCancelableError({ message: 'A payment for this work is being settled now. Read it again in a moment.' });
    }
    throw new JsonRpcTaskNotCancelableError({ message: `This work is ${now.state} and does not change now.` });
  }

  async listTasks(_p: ListTasksRequest, _c: ServerCallContext): Promise<ListTasksResponse> {
    // Deliberately empty rather than refused: a client that lists is not doing anything wrong, and
    // a stranger has no roster here — it holds the ids of the work it created.
    return { tasks: [], nextPageToken: '', pageSize: 0, totalSize: 0 };
  }

  // eslint-disable-next-line require-yield
  async *sendMessageStream(_p: SendMessageRequest, _c: ServerCallContext): AsyncGenerator<StreamResponse, void, undefined> {
    throw new JsonRpcUnsupportedOperationError({ message: 'This agent does not stream. Poll GetTask.' });
  }

  // eslint-disable-next-line require-yield
  async *resubscribe(_p: SubscribeToTaskRequest, _c: ServerCallContext): AsyncGenerator<StreamResponse, void, undefined> {
    throw new JsonRpcUnsupportedOperationError({ message: 'This agent does not stream. Poll GetTask.' });
  }

  async createTaskPushNotificationConfig(_p: TaskPushNotificationConfig, _c: ServerCallContext): Promise<TaskPushNotificationConfig> {
    // A delivery target is a URL this node would call on somebody's behalf, and setting one up for
    // a party with no account here is a decision nobody has made.
    throw forbidden('Push notification targets are for principals of this account. Poll GetTask.');
  }

  async getTaskPushNotificationConfig(_p: GetTaskPushNotificationConfigRequest, _c: ServerCallContext): Promise<TaskPushNotificationConfig> {
    throw forbidden('Push notification targets are for principals of this account.');
  }

  async listTaskPushNotificationConfigs(_p: ListTaskPushNotificationConfigsRequest, _c: ServerCallContext): Promise<ListTaskPushNotificationConfigsResponse> {
    return { configs: [], nextPageToken: '' };
  }

  async deleteTaskPushNotificationConfig(_p: DeleteTaskPushNotificationConfigRequest, _c: ServerCallContext): Promise<void> {
    throw forbidden('Push notification targets are for principals of this account.');
  }
}
