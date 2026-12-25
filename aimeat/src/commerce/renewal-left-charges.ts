/**
 * @file src/commerce/renewal-left-charges.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Settles a renewal charge that no renewal asks about any more. The server stopped, or the
 *   provider did not answer, while a card was being charged; before the next daily run the buyer turned the
 *   renewal off, bought the period by hand or erased the account, the seller stopped selling, or an account
 *   was closed. The charge's note is still there (renewal-notes.ts), and each daily renewal job ends with
 *   this: the provider is asked whether the charge was made, without making one, and a charge that was made
 *   and gave nothing goes back to the buyer, who is told.
 *
 *   WHAT IT ENDS IN. Not made: nothing is owed, and the note goes. Made and its period was given: the note
 *   goes. Made and nothing was given: a refund, and a notice to the buyer. A refund that does not go through:
 *   the seller's and the operator's record of an undelivered payment, and a notice with its reference. The
 *   provider cannot be asked: again each day for LEFT_CHARGE_DAYS, then the seller's and the operator's
 *   record of a possible payment. The seller's account is gone: nobody here can ask or refund, so the buyer
 *   and the operator are told, with the reference.
 *
 *   A STOP IN THE MIDDLE. The note says that a refund was begun before the provider is asked for it, so the
 *   next run knows a charge that is gone was refunded, and tells the buyer.
 *
 *   A NAME WITH A NEW HOLDER. An account's name is free again after its erasure. The buyer and the seller of
 *   a note are the people who held the names when the charge was asked for (services/account/instance.ts).
 * @structure LEFT_CHARGE_DAYS · LeftRenewalHooks · settleLeftRenewals
 * @usage await settleLeftRenewals({ storage, config }, 'subscription', { stillDue, given, closed }, now);
 * @version-history
 *   v1.0.1 — 2026-12-25 — An account erased while the provider is asked gets no record and no notice, and a
 *     seller's record names an erased buyer by a pseudonym (payment-accounts.ts).
 *   v1.0.0 — 2026-12-23 — Initial (security review portion 36).
 */
import type { AimeatConfig } from '../config.js';
import type { Storage } from '../storage/interface.js';
import type { CheckoutSessionRecord, PaymentContext } from './types.js';
import { paymentAccounts } from './payment-accounts.js';
import { releaseAgentPurchase } from './agent-purchase-limit.js';
import { getPaymentHandler } from './payment-handlers.js';
import { recordPossiblePayment, resolvePossiblePayment } from './possible-payment.js';
import { recordUndeliveredPayment, refundCollected } from './undelivered-payment.js';
import { tellOperatorOfPayment, quoted } from './payment-record.js';
import { dropRenewalNote, leftRenewalNotes, markNote, takeLeftNote, type RenewalJob, type RenewalNote } from './renewal-notes.js';
import { formatMoneyMajor } from './money.js';
import { movedNoMoney } from './seller-money-mode.js';
import { heldSince } from '../services/account/instance.js';
import { agentSessionCaller } from '../services/caller-context.js';
import { notify, type NotifyInput } from '../services/notify.js';
import { emitChange } from '../services/event-bus.js';
import { erasedPartyPseudonym } from '../storage/erased-party.js';
import { localAccountName } from '../utils/gaii.js';
import { logger } from '../utils/logger.js';

const DAY_MS = 86_400_000;
/** A charge asked for less than this long ago belongs to the run that asks: the hold of a renewal's claim. */
const ASKING_MS = 60 * 60_000;
/** How many days a provider that cannot be asked is tried, before the seller and the operator get the record. */
export const LEFT_CHARGE_DAYS = 7;

type Ctx = { storage: Storage; config: AimeatConfig };

/** What a renewal job knows of its own subscriptions. */
export interface LeftRenewalHooks {
  /** Whether the job's own renewal still asks about this charge at `now`. */
  stillDue(note: RenewalNote, now: number): Promise<boolean>;
  /** Whether what this payment paid for was given. */
  given(note: RenewalNote, trackingCode: string): Promise<boolean>;
  /** The charge is settled: what the subscription still says of it goes. */
  closed(note: RenewalNote): Promise<void>;
  /**
   * The charge went back: what the stopped renewal gave elsewhere goes back too. `erased`: the buyer's
   * account is gone. False when it could not be done now; the next run asks again, for LEFT_CHARGE_DAYS days.
   */
  returned?(note: RenewalNote, erased: boolean): Promise<boolean>;
  /** The notice of a charge that was not returned, in the job's own words. */
  notReturned(note: RenewalNote, reference: string): NotifyInput;
  link(note: RenewalNote): string;
}

/** Settle every charge of one job that no renewal asks about any more. Never throws. */
export async function settleLeftRenewals(ctx: Ctx, by: RenewalJob, hooks: LeftRenewalHooks, now = Date.now()): Promise<number> {
  let settled = 0;
  const began = Date.now();
  try {
    for (const listed of await leftRenewalNotes(ctx.storage, by)) {
      // A run can take longer than ASKING_MS, so each note is taken at its own moment: taken at the run's
      // start, it looked old to a second run beside this one, and both asked for the refund.
      const clock = now + Date.now() - began;
      if (clock - Date.parse(listed.asked_at) < ASKING_MS) continue;
      try {
        if (await hooks.stillDue(listed, clock)) continue;
        const note = await takeLeftNote(ctx.storage, listed, clock);
        if (note && await settleOne(ctx, note, hooks, clock)) settled++;
      } catch (err) {
        logger.error('renewals: a charge left behind was not settled, the next run tries again', { reference: listed.reference, error: String(err) });
      }
    }
  } catch (err) {
    logger.error('renewals: the charges left behind could not be read', { by, error: String(err) });
  }
  return settled;
}

/** True when the note is settled and gone. */
async function settleOne(given: Ctx, note: RenewalNote, hooks: LeftRenewalHooks, now: number): Promise<boolean> {
  const { storage, config } = given;
  // The provider answers in its own time: an account that is erased meanwhile gets no record and no notice.
  const accounts = await paymentAccounts(storage, [note.seller_ghii, note.buyer_ghii]);
  const ctx: PaymentContext = { ...given, accounts };
  const end = async (): Promise<true> => {
    await hooks.closed(note);
    await dropRenewalNote(storage, note.by, note.reference);
    return true;
  };
  // An erased buyer is named in nobody's books and is told nothing, and neither is a later holder of the
  // name. A place has no account here either.
  const erased = !note.place && !(await heldSince(storage, note.buyer_ghii, note.at));
  const buyer = erased ? erasedPartyPseudonym() : note.buyer_ghii;
  const reference = erased ? note.reference.replace(note.buyer_in_reference, buyer) : note.reference;
  const money = `${formatMoneyMajor(note.amount)} ${note.currency}`;
  const tellBuyer = async (n: NotifyInput): Promise<void> => {
    if (erased || note.place) return;
    await notify(storage, note.buyer_ghii, { ...n, ...accounts.noticeFor(note.buyer_ghii) });
    emitChange('notifications', note.buyer_ghii);
  };
  /** The buyer and the reference as the seller's books name them now: the reference spells the buyer's name. */
  const inBooks = async (): Promise<{ buyer: string; reference: string }> => {
    const name = erased ? buyer : await accounts.nameOf(note.buyer_ghii);
    return { buyer: name, reference: name === note.buyer_ghii ? reference : note.reference.replace(note.buyer_in_reference, name) };
  };
  /** What the stopped renewal gave elsewhere goes back, and with it the note. */
  const giveBack = async (): Promise<boolean> => {
    if (await hooks.returned?.(note, erased) === false) {
      if (now - Date.parse(note.left_since ?? note.asked_at) < LEFT_CHARGE_DAYS * DAY_MS) return false;
      logger.error('renewals: what a renewal gave was not taken back, though its charge was refunded', { reference });
    }
    return end();
  };
  if (note.told) return giveBack();
  if (!(await heldSince(storage, note.seller_ghii, note.at))) {
    logger.error('renewals: a charge left behind cannot be asked about, because its seller has no account here any more', { reference, handler: note.handler, refunding: note.refunding });
    // Nothing here holds the seller's key any more, so only the card statement and the provider can say.
    if (movedNoMoney(config, { handler: note.handler, psp: undefined }) || await hooks.given(note, '')) return end();
    await tellOperatorOfPayment(ctx, {
      sellerGhii: erasedPartyPseudonym(), reference,
      subject: note.refunding ? `Refund not confirmed, and its seller is deleted: ${reference}` : `Possible payment to a deleted seller: ${reference}`,
      body: [
        note.refunding
          ? `The server charged **${money}** for a renewal that was not made, asked for the refund and stopped before the answer. The seller's account has been deleted since, so this server cannot ask whether the refund was made.`
          : `The server asked for a card charge of **${money}** for a renewal and stopped before the answer. The seller's account has been deleted since, so this server cannot ask whether the charge was made, and cannot refund it.`,
        '',
        `- Reference: ${quoted(reference, 200)}`,
        ...(note.refunding ? [`- Payment reference: ${quoted(note.refunding, 200)}`] : []),
        `- Buyer: ${quoted(buyer)}`,
        `- What was renewed: ${quoted(note.title)}`,
        `- The charge was asked for: ${note.at}, through ${note.handler}`,
        `- The charge's description at the provider: ${quoted(`AIMEAT renewal ${reference}`)}`,
        '',
        erased || note.place ? 'The buyer has no account here and was not told.' : `The buyer was asked to look at the card statement, and to contact you if the ${note.refunding ? 'refund is not' : 'charge is'} there.`,
      ],
    });
    if (note.refunding) {
      await tellBuyer({
        type: 'renewal_refund_unconfirmed',
        title: `Check that ${money} came back to your card`,
        body: `Your card was charged ${money} to renew ${note.title}. The renewal was not made, so the server asked for the refund, and stopped before the answer. The seller's account has been deleted since, so the server cannot see whether the refund was made. Look at your card statement in a few days. If the money is not back, contact the people who run this server and give them the reference ${reference}.`,
        i18n: { key: 'renewal_refund_unconfirmed', vars: { name: note.title, amount: money, reference } },
        link: hooks.link(note),
      });
      await markNote(storage, note, { told: true });
      return giveBack();
    }
    await tellBuyer({
      type: 'renewal_charge_seller_gone',
      title: `Check whether your card was charged ${money}`,
      body: `The server asked for ${money} from your card to renew ${note.title}, and stopped before the answer. The seller's account has been deleted since, so the server cannot see whether the charge was made, or refund it. ${note.title} was not renewed. Look at your card statement. If the charge is there, contact the people who run this server and give them the reference ${reference}.`,
      i18n: { key: 'renewal_charge_seller_gone', vars: { name: note.title, amount: money, reference } },
      link: hooks.link(note),
    });
    return end();
  }
  const owner = localAccountName(note.seller_ghii);
  const seller = { ghii: note.seller_ghii, owner, psp: (await storage.getMemory(note.seller_ghii, 'commerce.psp'))?.value ?? undefined };
  const handler = getPaymentHandler(note.handler);

  const possible = async (reason: string): Promise<void> => recordPossiblePayment(ctx, {
    ...await inBooks(), sellerGhii: note.seller_ghii, amount: note.amount, currency: note.currency, rail: note.handler,
    // The description is what the charge carries at the provider, so the seller finds it there.
    possible: {
      chargeKey: note.charge_key || `renewal:${reference}`, description: `AIMEAT renewal ${note.reference}`, amountMicros: note.amount, currency: note.currency, reason,
    },
  });
  if (!handler?.findSaved) {
    // Test money moves nothing, so a charge of it is owed to nobody.
    if (!movedNoMoney(config, { handler: note.handler, psp: seller.psp })) await possible('This payment method cannot be asked whether the charge was made.');
    return end();
  }
  let made: string | null;
  try {
    made = (await handler.findSaved(ctx, { amount: note.amount, currency: note.currency, reference: note.reference, seller }))?.trackingCode ?? null;
  } catch (err) {
    if (now - Date.parse(note.left_since ?? note.asked_at) < LEFT_CHARGE_DAYS * DAY_MS) {
      logger.warn('renewals: the provider could not be asked about a charge left behind, the next run asks again', { reference: note.reference, error: String(err) });
      return false;
    }
    await possible(err instanceof Error ? err.message : String(err));
    return end();
  }
  const answered = (status: 'charged' | 'returned' | 'not_charged', trackingCode?: string) => (note.charge_key
    ? resolvePossiblePayment(storage, note.seller_ghii, note.reference, note.charge_key, { status, ...(trackingCode ? { trackingCode } : {}) })
    : Promise.resolve());
  /** The agent's daily limit counts the amount on the day the charge was first made, and only then. */
  const giveCountBack = async (): Promise<void> => {
    if (erased || !note.agent || note.at.slice(0, 10) !== new Date().toISOString().slice(0, 10)) return;
    await releaseAgentPurchase(storage, { buyerGhii: note.buyer_ghii, currency: note.currency, total: note.amount }, agentSessionCaller(note.agent, '', [], config.nodeId, storage).auth)
      .catch(err => logger.warn('renewals: an agent\'s purchase count was not given back', { reference: note.reference, error: String(err) }));
  };
  /** The money is back with the buyer: everything that follows from that. */
  const wentBack = async (trackingCode: string): Promise<boolean> => {
    await giveCountBack();
    await answered('returned', trackingCode);
    await tellBuyer({
      type: 'renewal_charge_returned',
      title: `A charge of ${money} was refunded to you`,
      body: `Your card was charged ${money} for the renewal of ${note.title}, but the server stopped before the renewal was saved, and it was not renewed after that. So the charge was refunded. You do not need to do anything.`,
      i18n: { key: 'renewal_charge_returned', vars: { name: note.title, amount: money } },
      link: hooks.link(note),
    });
    if (hooks.returned) await markNote(storage, note, { told: true });
    return giveBack();
  };
  // An earlier run began the refund of a charge that is not there any more, so the refund was made.
  if (!made && note.refunding) return wentBack(note.refunding);
  if (!made) {
    await answered('not_charged');
    await giveCountBack();
    return end();
  }
  if (await hooks.given(note, made)) {
    await answered('charged', made);
    return end();
  }
  await markNote(storage, note, { refunding: made });
  const refund = await refundCollected(ctx, handler, { buyerGhii: note.buyer_ghii, amount: note.amount, trackingCode: made, seller });
  logger.warn('renewals: a charge left behind by a stopped renewal was settled', { reference: note.reference, trackingCode: made, refund: refund.outcome });
  if (refund.outcome === 'refunded' || refund.outcome === 'nothing_captured') return wentBack(made);
  const books = await inBooks();
  await recordUndeliveredPayment(ctx, {
    session: {
      id: books.reference, buyerGhii: books.buyer, sellerGhii: note.seller_ghii, total: note.amount, currency: note.currency, items: [{ title: `Renewal of ${note.title}` }],
    } as unknown as CheckoutSessionRecord,
    trackingCode: made, rail: handler.id, refund, reason: 'The server stopped while this renewal was being charged, and the renewal ended before it was made.',
  });
  await answered('charged', made);
  await tellBuyer(hooks.notReturned(note, reference));
  return end();
}
