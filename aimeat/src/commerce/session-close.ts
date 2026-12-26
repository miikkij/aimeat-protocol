/**
 * @file src/commerce/session-close.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The end of a checkout whose lines are delivered: the completion write with the sale's
 *   bookings, and what follows it (the counters, the feed rows of both sides, the income voucher). And
 *   the checkouts whose completion stopped before that end.
 *
 *   WHY. A completion claims the session (`completing`), charges, delivers and then writes. An error in
 *   the last writes, or a stop of the process, left the session `completing` for ever: the buyer had
 *   paid and could neither try again nor remove it, and the seller had no order and no notice (security
 *   review portion 34, F-4abec88323).
 *
 *   DELIVERED AND NOT WRITTEN. The last writes are kept on the claimed session (`closing`) before they
 *   are made. When they fail, they are made once more; when that fails too, or the process stopped, the
 *   hourly sweep makes them, and so does the buyer's next completion request. They are made only while
 *   the session is `completing`, so they are made once.
 *
 *   PAID, AND NOBODY KNOWS WHETHER IT WAS DELIVERED. The process stopped during the delivery. A refund
 *   could take back money for goods the buyer has, so the node decides nothing: the seller, the buyer
 *   and the operator are told, and the payment is kept as an undelivered one for the seller.
 *
 *   STOPPED WHILE CHARGING. No payment is on the session. A card or a stablecoin payment may exist, so
 *   it is kept as a possible payment for the seller (possible-payment.ts), and the session opens again,
 *   which by then means that it reads as expired. A paid card page then completes it when the page
 *   comes back (session-card-page.ts).
 * @structure closeCheckout · finishClosing · sweepStoppedCheckouts · announceSale · bookCheckoutIncome ·
 *   STOPPED_AFTER_MS
 * @usage
 *   const done = await closeCheckout(storage, config, key, session, { completed, order, bookings }, accounts);
 *   await sweepStoppedCheckouts(storage, config);   // hourly, services/app/member-sweep.ts
 * @version-history
 *   2026-12-26 — The seller's income is written in the transaction of the completion, and the sweep's last
 *     writes too are made only while both accounts stand (security review portion U3). A stopped completion that
 *     opens again keeps no idempotency key (portion U4).
 *   2026-12-25 — Imports X402_HANDLER_ID from x402-facilitator.ts, where it moved.
 *   2026-12-25 — closeCheckout writes only while the seller's and the buyer's accounts stand (security review
 *     portion 58).
 *   2026-12-24 — A full refund's ends take the data space kind from the caller; a checkout has none (Jouni, 2026-12-24).
 *   2026-12-23 — A checkout paid with a test payment or on a test network books no income (security review
 *     portion 43, F-52cac75f0b). A refund reported while the completion ran is taken out of its bookings.
 *   2026-12-22 — The income voucher of a checkout is booked by sale-income.ts, once per payment
 *     (security review portion 34, F-6169e0f1d7).
 *   v1.0.1 — 2026-12-22 — A stopped completion keeps every charge that has no answer, not the last one only
 *     (security review portion 34, change-prover).
 *   v1.0.0 — 2026-12-22 — Initial: the end of completeSession, moved, and the stopped completions
 *     (security review portion 34, F-4abec88323).
 */
import type { AimeatConfig } from '../config.js';
import type { Storage } from '../storage/interface.js';
import type { CheckoutSessionRecord, PendingPayment } from './types.js';
import { CommerceError } from './errors.js';
import { putRecord } from './platform-fee.js';
import { settlePurchase, type BookingStep } from './settle-purchase.js';
import { bookSaleIncome, type SaleIncome } from './sale-income.js';
import { takeBackSaleBooks } from './sale-refund-books.js';
import { endWhatWasPaid } from './refund-ends.js';
import { saleMovedNoMoney } from './seller-money-mode.js';
import { SESSION_KEY_PREFIX, sessionRecordTtlHours } from './session-record.js';
import { STRIPE_HANDLER_ID, checkoutChargeKey, sellerAccountMark } from './stripe-handler.js';
import { readPsp } from './psp-record.js';
import { X402_HANDLER_ID } from './x402-facilitator.js';
import { recordPossiblePayment } from './possible-payment.js';
import { tellOperatorOfPayment, quoted } from './payment-record.js';
import { recordUndeliveredPayment, settleUndeliveredPayment } from './undelivered-payment.js';
import { updateMemoryRecord, UNCHANGED } from '../services/record-cas.js';
import { paymentAccounts, type PaymentAccounts } from './payment-accounts.js';
import { AccountGoneError } from '../services/account/late-write.js';
import { recordAccountEvent } from '../services/account/events.js';
import { recordPurchase } from '../services/visibility/visibility-counter.js';
import { emitChange } from '../services/event-bus.js';
import { notify } from '../services/notify.js';
import { localAccountName } from '../utils/gaii.js';
import { logger } from '../utils/logger.js';

type Closing = NonNullable<CheckoutSessionRecord['closing']>;

/** How long a completion may take before its session counts as stopped. A delivery is a running tool at most. */
export const STOPPED_AFTER_MS = 60 * 60_000;
/** How long the last writes of a delivered checkout may wait before the sweep makes them. */
const CLOSE_AFTER_MS = 5 * 60_000;

/**
 * The completion write and the sale's bookings commit together (commerce/settle-purchase.ts): a
 * completion that cannot be written leaves no fee and no share booked. Written only while the stored
 * session is `completing`, so of two that try, one does it.
 *
 * A refund the payment provider reported while the completion ran is on the stored session (sale-refund-
 * books.ts noteOnRunningCheckout). It leaves the books in the same transaction that writes them. The
 * payment provider reports it once, so a full refund also writes on the completed session that what the
 * lines gave the buyer is still to be ended (`refundEnds`), and the hourly sweep ends what is left.
 * Answers that refund, and whether the seller's income was written; the caller ends the lines
 * (endRefundedLines) and announces the income after the commit.
 */
async function writeClosing(storage: Storage, config: AimeatConfig, key: string, closing: Closing): Promise<{ refund: CheckoutSessionRecord['refundReported']; earned: boolean }> {
  const { completed, order } = closing;
  const income = await checkoutIncome(storage, config, completed);
  return storage.transaction(async () => {
    let noted: CheckoutSessionRecord['refundReported'];
    const { earned } = await settlePurchase(storage, config, {
      from: 'paid',
      deliver: async () => {
        const written = await updateMemoryRecord(storage, completed.buyerGhii, key, rec => {
          const cur = (rec?.value ?? null) as CheckoutSessionRecord | null;
          if (cur?.status !== 'completing') return UNCHANGED;
          noted = cur.refundReported?.payment === completed.receipt?.trackingCode ? cur.refundReported : undefined;
          const value: CheckoutSessionRecord = noted?.whole ? { ...completed, refundEnds: 'waiting' } : completed;
          // A completed session is the buyer's purchase record and is kept (ttlHours null).
          return { value: value as unknown as Record<string, unknown>, visibility: 'owner', tags: ['commerce'], ttlHours: sessionRecordTtlHours(completed) };
        });
        if (!written) throw new CommerceError('SESSION_NOT_OPEN', 409, 'This checkout was completed by another request. Read it again to see how it ended.');
        // The seller's orders-received copy, under THEIR GHII (readable without touching buyer data). It
        // carries the seller's view of each result, never a buyer's one-time token (secrets audit
        // 2026-10-09, S-3).
        await putRecord(storage, completed.sellerGhii, `commerce.order.${completed.id}`, order);
      },
      steps: closing.bookings as BookingStep[], income,
    });
    const back = noted as CheckoutSessionRecord['refundReported'];   // Written in the callback above, which the compiler does not follow.
    if (back) await takeBackSaleBooks(storage, config, { ...back, sellerGhii: completed.sellerGhii });
    return { refund: back, earned };
  });
}

/**
 * End what the lines of a completed checkout gave the buyer, when its payment went back in full while they
 * were delivered: the provider's report ended only what was delivered before it. An end made then is not
 * made again. The session keeps `refundEnds` until every end is made. Never throws: the sale is written.
 * No line of a checkout is a package for a place, the one kind that asks another server, and none is a data
 * space agreement, which is paid without a checkout.
 */
async function endRefundedLines(storage: Storage, config: AimeatConfig, done: CheckoutSessionRecord): Promise<boolean> {
  const payment = done.receipt?.trackingCode;
  try {
    const failed = payment ? (await endWhatWasPaid({ storage, config, peers: new Map(), endAgreements: async () => 0 }, done.sellerGhii, payment, [payment])).failed : [];
    if (failed.length) throw new Error(failed.join('; '));
    await updateMemoryRecord(storage, done.buyerGhii, `${SESSION_KEY_PREFIX}${done.id}`, rec => {
      const cur = (rec?.value ?? null) as CheckoutSessionRecord | null;
      if (!cur?.refundEnds) return UNCHANGED;
      const rest = { ...cur };
      delete rest.refundEnds;
      return { value: rest as unknown as Record<string, unknown> };
    });
    return true;
  } catch (err) {
    logger.error('[commerce] what a refunded checkout gave the buyer is not all ended; the next hour tries again', { session: done.id, seller: done.sellerGhii, payment, error: String(err) });
    return false;
  }
}

/**
 * Close a checkout whose lines are delivered. Throws the write's own error when it fails twice; the sweep then finishes it.
 * Throws AccountGoneError, with nothing written, when the account of the seller or the buyer in `accounts` was erased.
 */
export async function closeCheckout(
  storage: Storage, config: AimeatConfig, key: string, claimed: CheckoutSessionRecord, closing: Closing, accounts: PaymentAccounts,
): Promise<CheckoutSessionRecord> {
  const whileBothStand = <T>(work: () => Promise<T>): Promise<T> => accounts.write([claimed.sellerGhii, claimed.buyerGhii], work);
  try {
    await whileBothStand(() => updateMemoryRecord(storage, claimed.buyerGhii, key, rec => {
      const cur = (rec?.value ?? null) as CheckoutSessionRecord | null;
      return cur?.status === 'completing' ? { value: { ...cur, closing } as unknown as Record<string, unknown> } : UNCHANGED;
    }));
  } catch (err) {
    if (err instanceof AccountGoneError) throw err;
    logger.error('[commerce] the last writes of a delivered checkout could not be kept beforehand', { session: claimed.id, error: String(err) });
  }
  const close = () => whileBothStand(() => writeClosing(storage, config, key, closing));
  let written: Awaited<ReturnType<typeof writeClosing>>;
  try {
    written = await close();
  } catch (first) {
    if (first instanceof CommerceError || first instanceof AccountGoneError) throw first;
    logger.error('[commerce] a delivered checkout could not be written as completed; trying once more', { session: claimed.id, trackingCode: closing.completed.receipt?.trackingCode, error: String(first) });
    written = await close();
  }
  if (written.refund?.whole) await endRefundedLines(storage, config, closing.completed);
  await announceSale(storage, config, closing.completed, written.earned);
  return closing.completed;
}

/**
 * Make the kept last writes of a delivered checkout. Null when it has none, another request made them, or
 * an account of the sale was erased while this ran: the erasure changes the name in the kept writes, and
 * the next sweep makes them as they are then.
 */
export async function finishClosing(storage: Storage, config: AimeatConfig, session: CheckoutSessionRecord): Promise<CheckoutSessionRecord | null> {
  if (session.status !== 'completing' || !session.closing) return null;
  const key = `${SESSION_KEY_PREFIX}${session.id}`;
  const parties = [session.closing.completed.sellerGhii, session.closing.completed.buyerGhii];
  const accounts = await paymentAccounts(storage, parties);
  // The session as it is after the accounts were read: an erasure before that read has changed its names.
  const closing = ((await storage.getMemory(session.buyerGhii, key))?.value as CheckoutSessionRecord | undefined)?.closing;
  if (!closing) return null;
  let written: Awaited<ReturnType<typeof writeClosing>>;
  try {
    written = await accounts.write(parties, () => writeClosing(storage, config, key, closing));
  } catch (err) {
    if (err instanceof AccountGoneError || (err instanceof CommerceError && err.code === 'SESSION_NOT_OPEN')) return null;
    throw err;
  }
  if (written.refund?.whole) await endRefundedLines(storage, config, closing.completed);
  await announceSale(storage, config, closing.completed, written.earned);
  return closing.completed;
}

/**
 * The amount as a feed row shows it. Money is 6-decimal micros here, and a row that said "24900000"
 * would be worse than no row. A free session says so, with its pacing.
 */
function formatCheckoutAmount(total: number, currency: string, pacing: number): string {
  const paced = pacing > 0 ? ` · pacing ${pacing} morsels` : '';
  if (total <= 0) return `free${paced}`;
  return `${(total / 1_000_000).toFixed(2)} ${currency.toUpperCase()}${paced}`;
}

/** What follows a completed checkout: the counters, a feed row for each side, and the event of the income it wrote (`earned`). */
async function announceSale(storage: Storage, config: AimeatConfig, done: CheckoutSessionRecord, earned: boolean): Promise<void> {
  // A payment this checkout could not return earlier has now paid for the order.
  if (done.receipt && done.total > 0 && !done.undelivered) await settleUndeliveredPayment(storage, done.sellerGhii, done.id, done.receipt.trackingCode);
  // Counted for the seller under the channel it came from. Without an attribution (the buyer opted
  // out, or the door gave nothing to go on) it counts as `none`: in the totals, under no channel.
  recordPurchase(storage, config, {
    sellerGhii: done.sellerGhii, channel: done.attribution?.channel ?? 'none',
    family: done.attribution?.family ?? null, via: done.attribution?.via ?? 'page',
    amount: done.total, currency: done.currency,
  });

  // BOTH sides get a row. Money moved in two directions and each party experienced a different
  // event: one paid, one was paid. A single row on the buyer's feed would leave the seller — the
  // person whose income it is — to find out by looking.
  const what = done.items.map(i => i.title).filter(Boolean).join(', ').slice(0, 120);
  const amount = formatCheckoutAmount(done.total, done.currency, done.receipt?.pacing?.morsels ?? 0);
  void recordAccountEvent(storage, {
    ownerGhii: done.buyerGhii, kind: 'payment_sent', actorGaii: done.buyerGhii,
    subject: done.id, link: `/v1/profile?tab=wallet&checkout=${encodeURIComponent(done.id)}`,
    data: { amount, what, who: localAccountName(done.sellerGhii) },
  }, config);
  void recordAccountEvent(storage, {
    ownerGhii: done.sellerGhii, kind: 'payment_received', actorGaii: done.buyerGhii,
    subject: done.id, link: `/v1/profile?tab=wallet&order=${encodeURIComponent(done.id)}`,
    data: { amount, what, who: done.buyerOwner ?? localAccountName(done.buyerGhii) },
  }, config);
  void recordAccountEvent(storage, {
    ownerGhii: done.buyerGhii, kind: 'checkout_completed', actorGaii: done.buyerGhii,
    subject: done.id, link: `/v1/profile?tab=wallet&checkout=${encodeURIComponent(done.id)}`,
    data: { amount, what },
  }, config);
  if (earned) emitChange('finance', done.sellerGhii);
  // A part that was not delivered: the answer says so, and the buyer may not be the one who read it (an
  // agent completed, or the seller's webhook did).
  if (done.undelivered) {
    const { refund, message, amount: owed } = done.undelivered;
    await notify(storage, done.buyerGhii, {
      type: 'purchase_part_undelivered',
      title: 'A part of your purchase was not delivered',
      body: message,
      i18n: {
        key: refund === 'refunded' ? 'purchase_part_refunded' : refund === 'nothing_captured' ? 'purchase_part_free' : 'purchase_part_held',
        vars: {
          items: done.undelivered.items.map(i => i.title).filter(Boolean).join(', ').slice(0, 200),
          amount: `${(owed / 1_000_000).toFixed(2)} ${done.currency}`, session: done.id,
        },
      },
      link: `/v1/profile?tab=wallet&checkout=${encodeURIComponent(done.id)}`,
    });
  }
  emitChange('agent-tasks');
}

/**
 * Bookkeeping: the income voucher (tosite) a completed MONEY checkout books for the seller, or undefined for
 * a free one. Written with the completion, best-effort — a voucher failure must never fail the checkout (the
 * money already moved); the books can be reconciled from the payable entries. Amounts here are 6-decimal
 * micros, vouchers are cents. No VAT breakdown is known at checkout level: the voucher lands on the
 * accountant's unclassified list (TILIT puutelista) for classification. A test payment books none.
 */
async function checkoutIncome(storage: Storage, config: AimeatConfig, done: CheckoutSessionRecord): Promise<SaleIncome | undefined> {
  if (done.total <= 0 || !done.receipt) return undefined;
  return {
    sellerGhii: done.sellerGhii, payment: done.receipt.trackingCode, amount: done.total, currency: done.currency,
    what: `Checkout ${done.id}: ${done.items.map((i) => i.title).filter(Boolean).join(', ').slice(0, 200) || 'sale'}`,
    counterparty: done.buyerOwner ?? null, ref: `checkout:${done.id}`,
    // The receipt says it. A completion written before 2026-12-23 has no mark, so its payment is read instead.
    test: done.receipt.test === true || await saleMovedNoMoney(storage, config, { sellerGhii: done.sellerGhii, handler: done.receipt.handler }),
  };
}

/** The income of a checkout that is stored already, on its own. */
export async function bookCheckoutIncome(storage: Storage, config: AimeatConfig, done: CheckoutSessionRecord): Promise<void> {
  const income = await checkoutIncome(storage, config, done);
  if (income) await bookSaleIncome(storage, income);
}

/** Tell everybody about a checkout that stopped after its payment and before its delivery was written. */
async function tellStopped(storage: Storage, config: AimeatConfig, s: CheckoutSessionRecord): Promise<void> {
  await recordUndeliveredPayment({ config, storage }, {
    session: s, trackingCode: s.collectedTrackingCode!, rail: s.charging?.handler ?? 'unknown', stopped: true,
    refund: { outcome: 'failed', detail: 'Not tried: the server stopped during the delivery, so it does not know whether the buyer received the order.' },
    reason: 'The server stopped while it completed this checkout.',
  });
  await notify(storage, s.buyerGhii, {
    type: 'payment_unfinished',
    title: 'A purchase you paid for did not finish',
    body: `The server stopped while it completed your purchase, after your payment. The seller was told, and they deliver the order or return the payment. Checkout reference: ${s.id}.`,
    i18n: { key: 'payment_unfinished_buyer', vars: { session: s.id } },
    link: `/v1/profile?tab=wallet&checkout=${encodeURIComponent(s.id)}`,
  });
}

/**
 * The card charge a stopped completion may have made, as the next completion asks about it
 * (commerce/collect-payment.ts). `accountNow` is the seller's payment account today, for a completion
 * that did not keep the one it charged.
 */
function stoppedCharge(s: CheckoutSessionRecord, accountNow: string | null = null): PendingPayment | null {
  const by = s.charging;
  if (s.total <= 0 || by?.handler !== STRIPE_HANDLER_ID || !by.instrument) return null;
  return {
    handler: by.handler, instrument: by.instrument, amount: s.total, currency: s.currency, at: s.updatedAt,
    seller: { ghii: s.sellerGhii, owner: s.sellerOwner, account: by.account ?? accountNow ?? '' },
    chargeKey: checkoutChargeKey(s.id, by.instrument, by.attempt, s.chargeTerms ? { amount: s.total, currency: s.currency, saveForLater: by.saveForLater } : null),
    ...(by.attempt ? { attempt: by.attempt } : {}), ...(by.saveForLater ? { saveForLater: true } : {}),
  };
}

/**
 * Every charge of a stopped completion that has no answer: the ones it was asking about when it stopped,
 * and the one it may have made after them. A charge leaves the list only with an answer.
 */
function chargesToAsk(s: CheckoutSessionRecord, accountNow: string | null): PendingPayment[] | undefined {
  const last = stoppedCharge(s, accountNow);
  const before = (s.pendingPayments ?? []).filter(p => p.chargeKey !== last?.chargeKey || p.seller.ghii !== last.seller.ghii);
  const all = last ? [...before, last] : before;
  return all.length ? all : undefined;
}

/** Keep the payment a stopped completion may have made, for a rail that charges inside the completion. */
async function keepPossibleCharge(storage: Storage, config: AimeatConfig, s: CheckoutSessionRecord): Promise<void> {
  const by = s.charging;
  const card = stoppedCharge(s);
  if (s.total <= 0 || !by || (!card && by.handler !== X402_HANDLER_ID)) return;
  const reason = 'The server stopped while it was charging.';
  await recordPossiblePayment({ config, storage }, {
    reference: s.id, sellerGhii: s.sellerGhii, buyer: s.buyerGhii, amount: s.total, currency: s.currency, rail: by.handler,
    possible: card
      ? { chargeKey: card.chargeKey, description: `AIMEAT checkout ${s.id}`, amountMicros: s.total, currency: s.currency, reason }
      : { nonce: by.nonce ?? '', payer: by.payer ?? '', payTo: '', amountMicros: s.total, asset: 'stablecoin', network: config.x402Network, reason },
  });
}

/**
 * End the completions that stopped: finish the delivered ones, tell people about the paid ones whose
 * delivery nobody knows, and open the ones that never collected. Then end what is left of the refunded
 * ones (`refundEnds`). Runs every hour. Answers what it did with the stopped ones.
 */
export async function sweepStoppedCheckouts(storage: Storage, config: AimeatConfig, now = Date.now()): Promise<{ closed: number; told: number; reopened: number }> {
  const out = { closed: 0, told: 0, reopened: 0 };
  // Every session in `completing`, on the whole node: only the ones being completed now, and stopped ones.
  const rows = await storage.listAllMemoryByKeyShape(SESSION_KEY_PREFIX, '', { valueEquals: { field: 'status', value: 'completing' } });
  for (const row of rows) {
    const s = row.value as unknown as CheckoutSessionRecord;
    const age = now - Date.parse(s?.updatedAt ?? '');
    if (!s?.id || s.stoppedAt || !(age > CLOSE_AFTER_MS)) continue;
    try {
      if (s.closing) {
        if (await finishClosing(storage, config, s)) out.closed++;
        continue;
      }
      if (age <= STOPPED_AFTER_MS) continue;
      const paid = !!s.collectedTrackingCode && s.total > 0;
      const accountNow = sellerAccountMark(config, await readPsp(storage, s.sellerGhii));
      // Claimed on the record as it is now: a completion that ended meanwhile is left alone, and people
      // are told once.
      let mine = false;
      await updateMemoryRecord(storage, row.ownerGaii, row.key, rec => {
        const cur = (rec?.value ?? null) as CheckoutSessionRecord | null;
        mine = !!cur && cur.status === 'completing' && !cur.closing && !cur.stoppedAt && cur.updatedAt === s.updatedAt;
        if (!mine) return UNCHANGED;
        const next: CheckoutSessionRecord = paid
          ? { ...cur!, stoppedAt: new Date(now).toISOString() }
          : { ...cur!, status: 'open', charging: undefined, completion: undefined, pendingPayments: chargesToAsk(cur!, accountNow), updatedAt: new Date(now).toISOString() };
        return { value: next as unknown as Record<string, unknown>, ttlHours: sessionRecordTtlHours(next) };
      });
      if (!mine) continue;
      logger.error('[commerce] a checkout stopped while it was being completed', { session: s.id, seller: s.sellerGhii, buyer: s.buyerGhii, trackingCode: s.collectedTrackingCode, charging: s.charging?.handler });
      if (paid) { await tellStopped(storage, config, s); out.told++; }
      else { await keepPossibleCharge(storage, config, s); out.reopened++; }
    } catch (err) {
      logger.error('[commerce] a stopped checkout could not be ended; the next hour tries again', { session: s.id, error: String(err) });
      if (s.closing) {
        await tellOperatorOfPayment({ config, storage }, {
          sellerGhii: s.sellerGhii, reference: s.id,
          subject: `A delivered checkout cannot be written: ${s.id}`,
          body: [
            `The buyer paid checkout ${quoted(s.id, 200)} and received the order, and the server cannot write the completed sale. The seller, ${s.sellerGhii}, does not see the order yet.`,
            '', `- What the server answered: ${quoted(String(err))}`, '', 'It tries again every hour.',
          ],
        });
      }
    }
  }
  for (const row of await storage.listAllMemoryByKeyShape(SESSION_KEY_PREFIX, '', { valueEquals: { field: 'refundEnds', value: 'waiting' } })) {
    await endRefundedLines(storage, config, row.value as unknown as CheckoutSessionRecord);
  }
  return out;
}
