/**
 * @file src/commerce/membership-end.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A payment that went back ends the membership it paid for. The seller refunds in their own
 *   Stripe dashboard, or loses a chargeback, and Stripe reports it to the seller's own webhook
 *   (routes/commerce-webhooks.ts, commerce/refund-ends.ts), which calls endMembershipsByCharge with the
 *   payment references the event names. Every membership one of them paid for, and only among this seller's sales, ends now:
 *
 *   - a membership bought on this node's checkout (commerce/membership-sale.ts): its subscription
 *     stops renewing and ends today, marked `refunded_at`, and the member row goes with its grants;
 *   - a membership sold on the seller's own Stripe (commerce/membership-stripe.ts): the member row
 *     whose paid term names the payment goes with its grants;
 *   - a membership bought without an account that does not renew (commerce/membership-guest.ts): the
 *     member row whose paid term names the payment goes with its grants;
 *   - an invitation that carries a paid term the payment bought, which nobody accepted yet: it is deleted;
 *   - an extension plan's subscription bought on this node's checkout (commerce/subscriptions.ts): its
 *     period ends today and it stops renewing, marked `refunded_at`;
 *   - pacing capacity the operator sold (commerce/pacing-pack.ts): its morsels leave the buyer's balance,
 *     as far as they are still there.
 *
 *   ONLY WHAT THAT PAYMENT BOUGHT. A payment that added its time to a membership somebody else gave or paid
 *   for takes those days back and nothing else (services/app/member-invites.ts withoutPayment). A member who
 *   has another role now paid for that one with another payment, so the refund of the old role ends the old
 *   subscription record and leaves the member as they are.
 *
 *   WHERE IT LOOKS. The seller's own notes of the payments (commerce/charge-index.ts), and the rosters and
 *   invitations of the seller's own apps, whatever they sell now. A payment found in none of them makes the
 *   notes be built again, at most once in ten minutes on the node, and is looked for once more.
 *
 *   The member is told the membership ended because the payment was refunded, and the app's audit log
 *   gets the removal. The seller who refunded is the one webhook that can reach this, so a seller's
 *   refund never touches another seller's members. A record that says the seller still owes the payment back
 *   (undelivered-payment.ts) is closed by the same refund.
 * @structure endMembershipsByCharge
 * @usage const ended = await endMembershipsByCharge(storage, config, sellerGhii, ['pi_…', 'ch_…']);
 * @version-history
 *   2026-12-25 — appDeepLink is imported from services/app-record/deep-link.ts, where it moved; no change in behaviour.
 *   2026-12-23 — A lost chargeback ends it too, and the app's audit log says which of the two it was
 *     (wish-a-lost-chargeback-ends-the-right-the-payment-bought).
 *   2026-12-23 — The payment is noted as returned before anything is looked for, so a sale that is reported
 *     after its refund gives no membership (security review portion 43).
 *   2026-12-23 — The paid invitations are ended before the subscriptions and the members, so one that is accepted
 *     while the refund runs ends too (endPaidInvites; security review portion 43).
 *   2026-12-22 — A refund reads the seller's own records and not the node's, ends a membership of a role that
 *     is no longer sold, leaves a newer role alone, and takes back only the days its payment added; the
 *     seller's record of an undelivered payment is closed (security review portion 34, F-a095120cdf,
 *     F-cafa1c129b, C2, C8).
 *   2026-12-17 — A full refund ends an extension plan's subscription bought on the checkout too (its period
 *     ends today and stops renewing), and the member row of a membership bought without an account that does
 *     not renew, whose paid term names the payment on the checkout rail (secaudit portion 28, coherence C2, Q3).
 *   v1.0.1 — 2026-12-17 — removePaidMember ends the membership through services/app/member-end.ts
 *     endMembership, the one end the removal and the term-end sweep call too (security review portion
 *     24, coherence C3); what it does is unchanged.
 *   v1.0.0 — 2026-11-27 — Initial (wish-sovelluksen-j-senyyden-voi-myyd-maksu-uusinta-ja-p-ttyminen-).
 */
import type { AimeatConfig } from '../config.js';
import type { Storage } from '../storage/interface.js';
import { SUBSCRIPTION_PREFIX, readSubscription, updateSubscription, type SubscriptionRecord } from './subscriptions.js';
import { MEMBERSHIP_EXT_PREFIX, holdMembership } from './membership-sale.js';
import { notedCharges, noteReturnedPayments, buildChargeIndexOnce, rereadChargeIndex } from './charge-index.js';
import { PACING_PACK_KIND, reversePacingPack } from './pacing-pack.js';
import { UNDELIVERED_PREFIX, settleUndeliveredPayment } from './undelivered-payment.js';
import { listOwnerMembers, updateMemberRow, getMemberRow, accountOf, memberKey, type AppMemberRecord } from '../services/app-members/members.js';
import { listOwnerPaidInvites, changePaidInvite, withoutPayment } from '../services/app/member-invites.js';
import { endMembership, type EndedMembership } from '../services/app/member-end.js';
import { sendMemberNotice } from '../services/app/member-notices.js';
import { appDeepLink } from '../services/app-record/deep-link.js';
import { appStem } from '../services/app/member-approve.js';
import { recordAppAudit } from '../services/app-audit/audit.js';
import { localAccountName } from '../utils/gaii.js';
import { emitChange } from '../services/event-bus.js';
import { UNCHANGED } from '../services/record-cas.js';
import { logger } from '../utils/logger.js';

/** How the money went back: the seller refunded it, or the bank decided a chargeback for the buyer. */
export type WentBackBy = 'refund' | 'chargeback';

/** Remove a member whose payment came back: the row and the grants it carried. `onlyIf` is asked about the row as it is stored. */
const removePaidMember = (
  storage: Storage, config: AimeatConfig, appId: string, principal: string, via: WentBackBy, onlyIf: (row: AppMemberRecord) => boolean,
): Promise<EndedMembership | null> =>
  // The one end of a membership (services/app/member-end.ts): the row and every grant under the app.
  endMembership(storage, config.nodeId, appId, principal, {
    note: via === 'chargeback' ? 'membership payment lost in a chargeback' : 'membership payment refunded', onlyIf,
  });

/** Tell the member that the membership ended, and write it in the app's audit log. After the transaction that removed the row. */
async function tellRemoved(
  storage: Storage, config: AimeatConfig, appId: string, principal: string, ended: EndedMembership, why: { by: string; reference: string; via: WentBackBy },
): Promise<void> {
  const [owner = '', filename = ''] = appId.split('/');
  await sendMemberNotice(storage, ended.address, 'refunded', { app: appStem(filename), role: ended.gone.role }, { link: appDeepLink(appId) });
  await recordAppAudit(storage, {
    ownerGhii: `${owner}@${config.nodeId}`, filename, by: why.by, action: 'member.removed',
    detail: { account: accountOf(principal), from: ended.gone.role || null, to: null, via: why.via, reference: why.reference },
  });
}

/** What a payment that went back leaves of a member's row, and whether that payment had paid for the term itself. */
interface Shorter { until: string; ownPayment: boolean }

/**
 * Take a payment off one member's row: the days it added (`shorter`), or the membership it paid for
 * (`gone`). Null when the row does not name the payment. The row names the payment no more afterwards, so the
 * caller makes the writes that go with it in the same transaction: a second try finds all undone or all done.
 */
async function takeOffMember(
  storage: Storage, config: AimeatConfig, appId: string, principal: string, refs: ReadonlySet<string>, via: WentBackBy,
): Promise<{ shorter: Shorter } | { gone: EndedMembership } | null> {
  const names = (m: AppMemberRecord | null) => !!m?.paid?.charges?.some(c => refs.has(c));
  let shorter: Shorter | null = null;
  let whole = false;
  await updateMemberRow(storage, appId, principal, cur => {
    shorter = null;
    whole = false;
    if (!cur?.paid || !names(cur)) return UNCHANGED;
    const rest = cur.expiresAt ? withoutPayment({ expiresAt: cur.expiresAt, paid: cur.paid }, refs) : null;
    if (!rest) { whole = true; return UNCHANGED; }
    shorter = { until: rest.expiresAt, ownPayment: rest.ownPayment };
    const next: AppMemberRecord = { ...cur, expiresAt: rest.expiresAt, paid: rest.paid, updatedAt: new Date().toISOString() };
    // Nobody pays for what is left: the term is the owner's own again.
    if (!rest.paid.charges?.length && !rest.paid.renews) delete next.paid;
    return next;
  });
  if (shorter) return { shorter };
  const gone = whole ? await removePaidMember(storage, config, appId, principal, via, names) : null;
  return gone && { gone };
}

/**
 * One subscription a refunded payment is noted for: ended, or shortened by the days the payment had added.
 * The member's row and the subscription are written in one transaction, and both are decided on the records
 * as they are stored then. A subscription that names the payment no more was dealt with by another report of
 * the same refund, and it and its member stay as that report left them. Answers whether anything changed.
 */
async function endNoted(
  storage: Storage, config: AimeatConfig, sellerGhii: string, sub: SubscriptionRecord, refs: ReadonlySet<string>, reference: string, via: WentBackBy,
): Promise<boolean> {
  const app = sub.kind === 'membership' ? sub.app! : null;
  const done = await storage.transaction(async () => {
    // Both held first, in the order a renewal and a purchase write them.
    if (app) await holdMembership(storage, config.nodeId, { appId: app, role: sub.plan, account: accountOf(sub.buyer_ghii) });
    const row = app ? await getMemberRow(storage, app, sub.buyer_ghii) : null;
    // A member who has another role now holds it by another payment, so only a row of this role is this one's.
    const theirs = !!row && row.role === sub.role;
    const off = theirs ? await takeOffMember(storage, config, app!, sub.buyer_ghii, refs, via) : null;
    const shorter = off && 'shorter' in off ? off.shorter : null;
    const at = new Date().toISOString();
    let wrote = false;
    await updateSubscription(storage, sub.buyer_ghii, sub.ext, sub.plan, cur => {
      wrote = !!cur && !cur.refunded_at && !!cur.charges?.some(c => refs.has(c));
      if (!wrote) return UNCHANGED;
      if (shorter && !shorter.ownPayment) {
        // The payment had only added its days: the subscription goes on, and renews from the earlier end.
        return { ...cur!, active_until: shorter.until, charges: cur!.charges!.filter(c => !refs.has(c)), updated_at: at };
      }
      return { ...cur!, auto_renew: false, active_until: at, refunded_at: at, updated_at: at };
    });
    if (off) return { gone: 'gone' in off ? off.gone : null };
    if (!wrote || !theirs) return wrote ? { gone: null } : null;
    // A row from before its paid term named its payments: the record names this one, so the membership is its.
    if (!row.paid?.charges?.length) return { gone: await removePaidMember(storage, config, app!, sub.buyer_ghii, via, cur => cur.role === sub.role && !!cur.paid && !cur.paid.charges?.length) };
    // A row that names other payments only: this one never reached it (a purchase the server stopped half-way).
    // Those payments still pay for the membership to its end, and nothing renews it any more.
    await updateMemberRow(storage, app!, sub.buyer_ghii, cur => (cur?.paid?.renews && cur.role === sub.role && !cur.paid.stripeSubscription
      ? { ...cur, paid: { ...cur.paid, renews: false }, updatedAt: at } : UNCHANGED));
    return { gone: null };
  });
  if (!done) return false;
  if (done.gone) await tellRemoved(storage, config, app!, sub.buyer_ghii, done.gone, { by: sellerGhii, reference, via });
  emitChange('commerce', sub.buyer_ghii);
  return true;
}

/**
 * End every membership one of `refs` paid for, among the sales of `sellerGhii`. Answers how many
 * ended. One that cannot be ended is logged and does not stop the others; when all were tried, it throws,
 * so that the caller tries again (refund-ends.ts). What ended already is not ended twice.
 */
export async function endMembershipsByCharge(
  storage: Storage, config: AimeatConfig, sellerGhii: string, refs: string[], via: WentBackBy = 'refund',
): Promise<number> {
  const wanted = new Set(refs.filter(r => typeof r === 'string' && r));
  if (!wanted.size) return 0;
  const failed: Failures = { said: [], members: new Set() };
  // Before the first look: a sale of this payment that is given at this moment reads the note after it wrote
  // the membership, or its membership is there for the look below (membership-stripe.ts give).
  await noteReturnedPayments(storage, sellerGhii, wanted);
  await buildChargeIndexOnce(storage, SUBSCRIPTION_PREFIX);
  // The invitations first: one that becomes a membership at this moment is a member's row and subscription by the
  // time the next two read them, because the two are written in the transaction that ends the invitation.
  let ended = await endPaidInvites(storage, sellerGhii, wanted, failed);
  ended += await endNotedCharges(storage, config, sellerGhii, wanted, failed, via);
  ended += await endOutsideSales(storage, config, sellerGhii, wanted, failed, via);
  if (!ended && !failed.said.length && await rereadChargeIndex(storage, SUBSCRIPTION_PREFIX)) {
    ended = await endNotedCharges(storage, config, sellerGhii, wanted, failed, via);
  }
  await settleReturned(storage, sellerGhii, wanted);
  if (failed.said.length) throw new Error(`${failed.said.length} of what the refunded payment bought could not be ended: ${failed.said.join('; ').slice(0, 500)}`);
  return ended;
}

/** What could not be ended, in words, and the members among them: their row waits for the next try with their subscription. */
interface Failures { said: string[]; members: Set<string> }

const namedIn = (wanted: ReadonlySet<string>) => (charges: string[] | undefined) => (charges ?? []).find(c => wanted.has(c));

/**
 * What was bought on this node's checkout: the seller's note says which buyer's subscription the payment
 * paid for (commerce/charge-index.ts), and the record itself must name the same seller and the same
 * payment. A membership and an extension's plan alike (secaudit portion 28, coherence Q3: a plan's refund
 * ended nothing).
 */
async function endNotedCharges(storage: Storage, config: AimeatConfig, sellerGhii: string, wanted: ReadonlySet<string>, failed: Failures, via: WentBackBy): Promise<number> {
  const named = namedIn(wanted);
  let ended = 0;
  const seen = new Set<string>();
  for (const hit of await notedCharges(storage, sellerGhii, [...wanted])) {
    const id = `${hit.buyer}\n${hit.ext}\n${hit.plan}`;
    if (seen.has(id)) continue;
    seen.add(id);
    if (hit.ext === PACING_PACK_KIND) {
      // Pacing capacity the operator sold: its morsels leave the buyer's balance.
      await reversePacingPack(storage, sellerGhii, { buyer: hit.buyer, session: hit.plan })
        .then(done => { if (done) { ended++; emitChange('wallet', hit.buyer); } })
        .catch(err => {
          failed.said.push(`pacing pack ${hit.plan}: ${String(err)}`);
          logger.error('membership-end: a refunded pacing pack could not be taken back', { buyer: hit.buyer, checkout: hit.plan, error: String(err) });
        });
      continue;
    }
    const sub = await readSubscription(storage, hit.buyer, hit.ext, hit.plan);
    const ref = named(sub?.charges);
    if (!sub || !ref || sub.seller_ghii !== sellerGhii || sub.buyer_ghii !== hit.buyer || sub.refunded_at) continue;
    if (hit.ext.startsWith(MEMBERSHIP_EXT_PREFIX) ? sub.kind !== 'membership' || !sub.app : sub.kind !== undefined) continue;
    try {
      if (await endNoted(storage, config, sellerGhii, sub, wanted, ref, via)) ended++;
    } catch (err) {
      failed.said.push(`subscription ${sub.ext}/${sub.plan}: ${String(err)}`);
      if (sub.app) failed.members.add(memberKey(sub.app, sub.buyer_ghii));
      logger.error('membership-end: a refunded subscription could not be ended', { app: sub.app, ext: sub.ext, buyer: sub.buyer_ghii, error: String(err) });
    }
  }

  return ended;
}

/**
 * What was sold on the seller's own Stripe, or bought without an account on a role that does not renew (no
 * subscription names that payment): the member row's paid term names the payment. Every app of the seller is
 * read, whatever it sells now: a role taken off sale still has members who paid for it (F-cafa1c129b). A row
 * endNotedCharges took the payment off does not name it any more.
 */
async function endOutsideSales(storage: Storage, config: AimeatConfig, sellerGhii: string, wanted: ReadonlySet<string>, failed: Failures, via: WentBackBy): Promise<number> {
  const named = namedIn(wanted);
  let ended = 0;
  const owner = localAccountName(sellerGhii);
  for (const m of await listOwnerMembers(storage, owner)) {
    if (!named(m.paid?.charges) || failed.members.has(memberKey(m.appId, m.owner))) continue;
    try {
      const off = await storage.transaction(() => takeOffMember(storage, config, m.appId, m.owner, wanted, via));
      if (!off) continue;
      ended++;
      if ('gone' in off) await tellRemoved(storage, config, m.appId, m.owner, off.gone, { by: sellerGhii, reference: named(m.paid?.charges)!, via });
    } catch (err) {
      failed.said.push(`member of ${m.appId}: ${String(err)}`);
      logger.error('membership-end: a refunded outside sale could not be ended', { app: m.appId, member: m.owner, error: String(err) });
    }
  }
  return ended;
}

/** The invitations that carry a paid term one of the payments bought, which nobody accepted yet. */
async function endPaidInvites(storage: Storage, sellerGhii: string, wanted: ReadonlySet<string>, failed: Failures): Promise<number> {
  const named = namedIn(wanted);
  let ended = 0;
  for (const inv of await listOwnerPaidInvites(storage, localAccountName(sellerGhii))) {
    if (!named(inv.paid!.charges)) continue;
    try {
      if (await changePaidInvite(storage, inv, paid => (named(paid.charges)
        ? withoutPayment({ expiresAt: paid.until, paid }, wanted)?.paid ?? null : UNCHANGED))) ended++;
    } catch (err) {
      failed.said.push(`invitation to ${inv.appId}: ${String(err)}`);
      logger.error('membership-end: a refunded invitation could not be ended', { app: inv.appId, error: String(err) });
    }
  }
  return ended;
}

/** The seller's records that say one of these payments was not delivered: the money is back with the buyer now. */
async function settleReturned(storage: Storage, sellerGhii: string, refs: ReadonlySet<string>): Promise<void> {
  for (const row of await storage.listMemory(sellerGhii, { prefix: UNDELIVERED_PREFIX })) {
    const r = row.value as { status?: unknown; sessionId?: unknown; trackingCode?: unknown } | null;
    if (r?.status !== 'open' || typeof r.sessionId !== 'string' || typeof r.trackingCode !== 'string' || !refs.has(r.trackingCode)) continue;
    await settleUndeliveredPayment(storage, sellerGhii, r.sessionId, r.trackingCode, 'returned');
  }
}
