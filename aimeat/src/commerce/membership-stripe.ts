/**
 * @file src/commerce/membership-stripe.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A membership sold on the app owner's OWN Stripe (a Payment Link, a pricing table, a
 *   Stripe Checkout of their own), reported by the seller's own signed webhook
 *   (POST /v1/commerce/webhooks/stripe/:owner, routes/commerce-webhooks.ts). The owner names the Stripe
 *   Price ids that sell a role in the carry plan (`sale[role].stripePrices`); this file maps an event to
 *   that role, among the webhook owner's own apps only, so one seller's webhook never reaches another
 *   seller's app.
 *
 *   EVENTS
 *   - `invoice.paid`: a subscription period was paid. The payer (the invoice's customer email) is a
 *     member to the end of the period the invoice line names, and renews while the Stripe
 *     subscription runs. Stripe renews; this node only follows. A subscription that already renews a
 *     membership goes on doing so after the owner took its price off the plan: they paid for the period.
 *   - `checkout.session.completed` in payment mode, paid: a one-time purchase. The lines are read back
 *     from Stripe with the seller's own key (the event does not carry them); the payer is a member for
 *     the role's period. A subscription-mode session is left to its `invoice.paid`. A payment method that
 *     pays later completes the session unpaid, and `checkout.session.async_payment_succeeded` reports the
 *     payment, read the same way.
 *   - `customer.subscription.deleted`, and `customer.subscription.updated` with `cancel_at_period_end`:
 *     the membership no longer renews and ends at the end of the paid period, by the clock.
 *   - `charge.refunded` is commerce/membership-end.ts's, the same for every membership.
 *
 *   The payer is delivered by commerce/membership-deliver.ts: a verified account at once, any other
 *   address an invitation carrying the paid term. A payment that gives nothing (the role held with no end,
 *   every seat taken, no email address on it) is recorded for the seller to return, and the seller and the
 *   operator are told: the money is in the seller's own Stripe, where this node returns nothing by itself.
 *
 *   EACH EVENT ONCE. The event ids this seller's webhook handled are kept (the newest 500, one record under
 *   the seller), written when the event has been acted on, and a redelivery answers `membership_event_seen`.
 *   An event that could not be handled now (Stripe did not answer, the storage failed, another delivery of
 *   the same event is at work) throws, the route answers 500, and Stripe sends it again. A payment that is
 *   delivered twice all the same adds its period once: the membership names its payments. A payment that went
 *   back to the buyer before its event was handled gives nothing (`membership_payment_returned`).
 * @structure STRIPE_EVENTS_KEY · priceRoles · handleMembershipStripeEvent
 * @usage const r = await handleMembershipStripeEvent(storage, config, sellerGhii, event); // null: not a membership event
 * @version-history
 *   2026-12-23 — A sale whose payment was returned before or while its event was handled gives no membership:
 *     an event that had failed once and was sent again gave one (security review portion 43).
 *   2026-12-22 — An event is marked as handled when it has been acted on, not before, and one that cannot be
 *     handled now is sent again by Stripe; a payment that gives nothing is recorded and told; a delayed
 *     payment gives its membership; a subscription whose price is off the plan keeps its members; a
 *     subscription change reads the seller's own apps (security review portion 34, F-1ae1542ef0,
 *     F-f8e3b33083, F-cafa1c129b).
 *   v1.0.0 — 2026-11-27 — Initial (wish-sovelluksen-j-senyyden-voi-myyd-maksu-uusinta-ja-p-ttyminen-).
 */
import type { AimeatConfig } from '../config.js';
import type { Storage } from '../storage/interface.js';
import { listOwnerSalePlans, listOwnerMembers, updateMemberRow, type AppCarryPlan, type AppMemberRecord } from '../services/app-members/members.js';
import { listOwnerPaidInvites, changePaidInvite, type PaidInvite } from '../services/app/member-invites.js';
import { windowCounter } from '../services/ephemeral-claims.js';
import { notify } from '../services/notify.js';
import { localAccountName } from '../utils/gaii.js';
import { updateRecord, UNCHANGED } from '../services/record-cas.js';
import { stripeApi, sellerKey, StripeAnswerError } from './stripe-handler.js';
import { PaymentError } from './payment-handlers.js';
import { stripeMinorToMicros } from './money.js';
import { deliverPaidMembership, recordPaidNotGiven } from './membership-deliver.js';
import { endMembershipsByCharge } from './membership-end.js';
import { wasReturned } from './charge-index.js';
import { logger } from '../utils/logger.js';

/** The event ids this seller's webhook handled for memberships, newest last. Service-owned. */
export const STRIPE_EVENTS_KEY = 'commerce.membership.stripe-events';
const KEEP_EVENTS = 500;
const DAY_MS = 86_400_000;
/** How long one delivery of an event holds it, when the process that took it stopped. */
const EVENT_HOLD_MS = 60_000;
const eventsAtWork = windowCounter('membership-stripe-event');
const unreadTold = windowCounter('membership-stripe-unread');

type Obj = Record<string, unknown>;
const obj = (v: unknown): Obj => (v && typeof v === 'object' && !Array.isArray(v) ? v as Obj : {});
const str = (v: unknown): string | null => (typeof v === 'string' && v ? v : null);
const isoOfUnix = (v: unknown): string | null => (typeof v === 'number' && Number.isFinite(v) && v > 0 ? new Date(v * 1000).toISOString() : null);
/** What was paid, for the record of a payment that gave nothing. */
const paidAmount = (minor: unknown, currency: unknown): Pick<PaidInvite, 'amount' | 'currency'> => ({
  ...(typeof minor === 'number' && Number.isInteger(minor) ? { amount: stripeMinorToMicros(minor) } : {}),
  ...(typeof currency === 'string' && currency ? { currency: currency.toUpperCase() } : {}),
});

/** The role each Stripe Price id of this seller sells: price id → { appId, role, days }. */
export async function priceRoles(storage: Storage, sellerOwner: string): Promise<Map<string, { appId: string; role: string; days: number | null }>> {
  const out = new Map<string, { appId: string; role: string; days: number | null }>();
  for (const plan of await listOwnerSalePlans(storage, sellerOwner)) {
    for (const [role, s] of Object.entries(plan.sale)) {
      for (const price of s.stripePrices) {
        if (!out.has(price)) out.set(price, { appId: plan.appId, role, days: termDays(plan, role) });
      }
    }
  }
  return out;
}

function termDays(plan: AppCarryPlan, role: string): number | null {
  const d = plan.terms?.[role]?.days;
  return typeof d === 'number' && d > 0 ? d : null;
}

/** The Price id of an invoice line, in the shape of the API version the seller's endpoint uses. */
function linePrice(line: Obj): string | null {
  return str(obj(line.price).id) ?? str(obj(obj(line.pricing).price_details).price) ?? str(obj(line.plan).id) ?? str(line.price);
}

/** The Stripe subscription an invoice belongs to, in either API version's shape. */
function invoiceSubscription(invoice: Obj): string | null {
  return str(invoice.subscription) ?? str(obj(invoice.subscription).id)
    ?? str(obj(obj(invoice.parent).subscription_details).subscription);
}

const eventIds = (v: unknown): { ids: string[] } | null => (v && Array.isArray((v as { ids?: unknown }).ids) ? v as { ids: string[] } : null);

/**
 * Act on one event once. Handled already: `membership_event_seen`. The mark is written after `act`, so an
 * event whose work failed is handled when Stripe sends it again. Two deliveries of it at the same moment:
 * the second throws, and comes again after the first is done.
 */
async function onceFor(
  storage: Storage, sellerGhii: string, eventId: string, act: () => Promise<{ action: string; detail?: string }>,
): Promise<{ action: string; detail?: string }> {
  const seen = async () => !!eventIds((await storage.getMemory(sellerGhii, STRIPE_EVENTS_KEY))?.value)?.ids.includes(eventId);
  if (await seen()) return { action: 'membership_event_seen' };
  const key = `${sellerGhii}\n${eventId}`;
  if ((await eventsAtWork.bump(key, { windowMs: EVENT_HOLD_MS })).count !== 1) {
    await eventsAtWork.release(key);
    throw new Error(`The membership event ${eventId} is being handled by another delivery of it; Stripe sends it again.`);
  }
  try {
    // The delivery that held it before may have finished between the two reads.
    if (await seen()) return { action: 'membership_event_seen' };
    const done = await act();
    await updateRecord<{ ids: string[] } | null>(storage, sellerGhii, STRIPE_EVENTS_KEY, eventIds,
      cur => (cur?.ids.includes(eventId) ? UNCHANGED : { ids: [...(cur?.ids ?? []), eventId].slice(-KEEP_EVENTS) }), { tag: 'commerce' });
    return done;
  } finally {
    await eventsAtWork.release(key);
  }
}

/** Mark the memberships and open invitations a Stripe subscription renews as no longer renewing (or renewing again). */
async function setRenews(storage: Storage, sellerOwner: string, stripeSubscription: string, renews: boolean): Promise<number> {
  let n = 0;
  for (const m of await listOwnerMembers(storage, sellerOwner)) {
    if (m.paid?.stripeSubscription !== stripeSubscription || m.paid.renews === renews) continue;
    await updateMemberRow(storage, m.appId, m.owner, cur => (cur?.paid?.stripeSubscription === stripeSubscription
      ? { ...cur, paid: { ...cur.paid, renews }, updatedAt: new Date().toISOString() } : UNCHANGED));
    n++;
  }
  for (const inv of await listOwnerPaidInvites(storage, sellerOwner)) {
    if (inv.paid?.stripeSubscription !== stripeSubscription || inv.paid.renews === renews) continue;
    if (await changePaidInvite(storage, inv, paid => (paid.stripeSubscription === stripeSubscription ? { ...paid, renews } : UNCHANGED))) n++;
  }
  return n;
}

/** Whether Stripe's answer says nothing about the request, so the same one may succeed later. */
const askAgain = (err: unknown): boolean => (err instanceof StripeAnswerError
  ? err.httpStatus === 0 || err.httpStatus === 409 || err.httpStatus === 429 || err.httpStatus >= 500 : !(err instanceof PaymentError));

/**
 * Stripe refuses to show the lines of a paid checkout with the seller's key, so this node cannot say
 * whether it sold a membership. The seller is told once a day and looks at the sale in Stripe.
 */
async function tellUnread(storage: Storage, sellerGhii: string, session: string): Promise<void> {
  if ((await unreadTold.bump(sellerGhii, { windowMs: DAY_MS })).count !== 1) return;
  await notify(storage, sellerGhii, {
    type: 'membership_sale_unread',
    title: 'A paid sale on your Stripe could not be read',
    body: `If the sale ${session} was a membership of your app, the buyer is not a member yet: this server could not read what was sold with your Stripe key. Check the key in the wallet, look at the sale in Stripe, and add the buyer to the members of the app yourself or return the payment.`,
    i18n: { key: 'membership_sale_unread', vars: { session } },
    link: '/v1/profile?tab=wallet',
  });
}

/** Give the paid term, or record for the seller that the payment gave nothing. */
async function give(
  storage: Storage, config: AimeatConfig, sellerGhii: string,
  a: { appId: string; role: string; email: string | null; paid: PaidInvite; holder?: AppMemberRecord },
): Promise<{ action: string; detail?: string }> {
  const refs = a.paid.charges ?? [];
  // A refund notes its payment and then ends what it finds; a sale is written and then reads the note. So
  // whichever comes second sees the other. The end is asked for also when the note was there first: a try
  // of this event that stopped after it wrote the membership is sent again, and ends it then.
  const returned = async () => {
    if (!await wasReturned(storage, sellerGhii, refs)) return null;
    await endMembershipsByCharge(storage, config, sellerGhii, refs);
    return { action: 'membership_payment_returned' };
  };
  return await returned() ?? await (async () => {
    const given = await giveOrRecord(storage, config, a);
    return await returned() ?? given;
  })();
}

/** give without the question whether the payment went back. */
async function giveOrRecord(
  storage: Storage, config: AimeatConfig, a: { appId: string; role: string; email: string | null; paid: PaidInvite; holder?: AppMemberRecord },
): Promise<{ action: string; detail?: string }> {
  const { appId, role, paid } = a;
  const buyer = a.email ?? a.holder?.owner ?? '';
  if (!a.email && !a.holder) {
    await recordPaidNotGiven(storage, config, { appId, role, paid, buyer, code: 'NO_EMAIL' });
    return { action: 'membership_no_email' };
  }
  const out = await deliverPaidMembership(storage, config, { appId, role, email: a.email ?? '', paid, ...(a.holder ? { account: a.holder.owner } : {}) });
  if (out.outcome === 'refused' || out.outcome === 'owner') {
    await recordPaidNotGiven(storage, config, { appId, role, paid, buyer, code: out.outcome === 'owner' ? 'OWNER' : out.detail ?? 'REFUSED' });
  }
  return { action: `membership_${out.outcome}`, ...(out.detail ? { detail: out.detail } : {}) };
}

/**
 * Act on one verified Stripe event of `sellerGhii` when it concerns a membership the seller sells.
 * Answers the action taken, or null when the event names no role of this seller (the caller goes on
 * with its other handling). Throws when the event cannot be handled now, so that Stripe sends it again.
 */
export async function handleMembershipStripeEvent(
  storage: Storage, config: AimeatConfig, sellerGhii: string, event: { id: string; type: string; data?: { object?: Obj } },
): Promise<{ action: string; detail?: string } | null> {
  const sellerOwner = localAccountName(sellerGhii);
  const o = obj(event.data?.object);
  const type = event.type;
  const oneTime = type === 'checkout.session.completed' || type === 'checkout.session.async_payment_succeeded';
  if (type !== 'invoice.paid' && !oneTime
    && type !== 'customer.subscription.deleted' && type !== 'customer.subscription.updated') return null;
  const roles = await priceRoles(storage, sellerOwner);

  if (type === 'customer.subscription.deleted' || type === 'customer.subscription.updated') {
    const id = str(o.id);
    if (!id) return null;
    // A price that is off the plan still has the members who bought it.
    const holds = roles.size > 0 || (await listOwnerMembers(storage, sellerOwner)).some(m => m.paid?.stripeSubscription === id)
      || (await listOwnerPaidInvites(storage, sellerOwner)).some(i => i.paid?.stripeSubscription === id);
    if (!holds) return null;
    const renews = type === 'customer.subscription.updated' && o.cancel_at_period_end !== true && o.status !== 'canceled';
    return onceFor(storage, sellerGhii, event.id, async () => {
      const n = await setRenews(storage, sellerOwner, id, renews);
      return n ? { action: renews ? 'membership_renews' : 'membership_ends_at_period_end', detail: String(n) } : { action: 'membership_unchanged' };
    });
  }

  if (type === 'invoice.paid') {
    const lines = Array.isArray(obj(o.lines).data) ? (obj(o.lines).data as unknown[]).map(obj) : [];
    const hit = lines.map(l => ({ line: l, role: roles.get(linePrice(l) ?? '') })).find(x => x.role);
    const subscription = invoiceSubscription(o);
    const holder = subscription ? (await listOwnerMembers(storage, sellerOwner)).find(m => m.role && m.paid?.stripeSubscription === subscription) : undefined;
    const sold = hit?.role ?? (holder ? { appId: holder.appId, role: holder.role, days: null } : null);
    if (!sold) return null;
    return onceFor(storage, sellerGhii, event.id, async () => {
      const line = hit?.line ?? lines[lines.length - 1] ?? {};
      const until = isoOfUnix(obj(line.period).end) ?? new Date(Date.now() + (sold.days ?? 30) * DAY_MS).toISOString();
      // What a refund of this payment names: the PaymentIntent and the Charge (older API versions carry
      // them on the invoice, newer ones in its `payments` list), and the invoice itself.
      const paymentsList = Array.isArray(obj(o.payments).data) ? (obj(o.payments).data as unknown[]).map(p => obj(obj(p).payment)) : [];
      const charges = [
        str(o.payment_intent), str(o.charge), ...paymentsList.flatMap(p => [str(p.payment_intent), str(p.charge)]), str(o.id),
      ].filter((c): c is string => !!c);
      return give(storage, config, sellerGhii, {
        appId: sold.appId, role: sold.role, email: str(o.customer_email), ...(holder && holder.appId === sold.appId ? { holder } : {}),
        paid: {
          via: 'stripe', until, renews: !!subscription, charges: [...new Set(charges)], ...paidAmount(o.amount_paid, o.currency),
          ...(subscription ? { stripeSubscription: subscription } : {}),
        },
      });
    });
  }

  // A one-time payment. A subscription-mode session is paid by its invoice, and an unpaid one is reported again.
  if (!roles.size || o.mode !== 'payment' || o.payment_status !== 'paid') return null;
  const id = str(o.id);
  if (!id) return null;
  const psp = (await storage.getMemory(sellerGhii, 'commerce.psp'))?.value ?? undefined;
  let items: Obj[];
  try {
    const page = await stripeApi(sellerKey(config, { psp }), 'GET', `checkout/sessions/${encodeURIComponent(id)}/line_items?limit=20`);
    items = Array.isArray(page.data) ? (page.data as unknown[]).map(obj) : [];
  } catch (err) {
    logger.warn('membership-stripe: the lines of a paid checkout could not be read from Stripe; no membership was granted', { seller: sellerGhii, session: id, error: String(err) });
    if (askAgain(err)) throw err;
    await tellUnread(storage, sellerGhii, id);
    return null;
  }
  const role = items.map(l => roles.get(str(obj(l.price).id) ?? '')).find(Boolean);
  if (!role) return null;
  return onceFor(storage, sellerGhii, event.id, () => give(storage, config, sellerGhii, {
    appId: role.appId, role: role.role, email: str(obj(o.customer_details).email) ?? str(o.customer_email),
    paid: {
      via: 'stripe', until: new Date(Date.now() + (role.days ?? 30) * DAY_MS).toISOString(), renews: false,
      charges: [str(o.payment_intent), id].filter((c): c is string => !!c), ...paidAmount(o.amount_total, o.currency),
    },
  }));
}
