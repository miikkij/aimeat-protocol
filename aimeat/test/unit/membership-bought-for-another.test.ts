/**
 * @file test/unit/membership-bought-for-another.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A membership bought for an email address by somebody who has no account (security review
 *   portion 34). Anybody can type anybody's address, so the purchase takes nothing from the person there:
 *   - F-eb40a40a3c, F-9400bcda65: the role they hold, an end that is later or none, their subscription and
 *     the card they renew with stay as they were;
 *   - coherence C8: a second purchase for the same address adds its period;
 *   - coherence C7: a purchase that cannot be given is refused before a card page opens;
 *   - F-a5ac4f0b14, F-ac1e8a182c: the mail counts against the owner's allowance, and one that did not leave
 *     is owed, told and sent later.
 *
 *   Real SQLite and the node's own commerce rails; Stripe is test/helpers/fake-stripe.ts.
 * @usage cd aimeat && pnpm exec vitest run test/unit/membership-bought-for-another.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-22 — Initial (security review portion 34).
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { fakeStripe } from '../helpers/fake-stripe.js';
import type { EmailService } from '../../src/services/email.js';

const stripe = fakeStripe();
vi.mock('../../src/utils/url-validator.js', async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  safeFetch: (url: string, init: RequestInit) => stripe.fetch(url, init),
}));

const { membershipShop, eventually, CLUB, PRICES, DAY } = await import('../helpers/membership-shop.js');
const { noticesOf, recordOf, ALICE, BOB, SHOP_NODE } = await import('../helpers/checkout-fixture.js');
const { putMember } = await import('../../src/services/app-members/members.js');
const { listInvites, applyAppInvitesForVerifiedEmail } = await import('../../src/services/app/member-invites.js');
const { openGuestPurchase, completeGuestPurchase } = await import('../../src/commerce/membership-guest.js');
const { inviteEmailHash } = await import('../../src/services/invitations.js');
const { provideNodeService } = await import('../../src/services/node/context.js');
const { sweepLapsedMemberships } = await import('../../src/services/app/member-sweep.js');
type Shop = Awaited<ReturnType<typeof membershipShop>>;

let shop: Shop;
beforeEach(async () => { stripe.reset(); shop = await membershipShop(stripe); });
afterEach(() => { provideNodeService('email', null); });

/** A mail service that keeps what it sent. `works` false: nothing leaves. */
function mailer(works = true) {
  const sent: string[] = [];
  const state = { works };
  provideNodeService('email', { enabled: true, sendRaw: async (to: string) => { if (state.works) sent.push(to); return state.works; } } as unknown as EmailService);
  return { sent, state };
}
const daysTo = (iso: string | null | undefined): number => Math.round((Date.parse(iso ?? '') - Date.now()) / DAY);
const give = (role: string, expiresAt: string | null) => putMember(shop.storage, { appId: CLUB, account: 'bob', role, approvedBy: 'alice', offerings: [], expiresAt } as never);
const codeOf = async (work: Promise<unknown>): Promise<string> => work.then(() => 'done', (e: { code?: string }) => e.code ?? String(e));

describe('a purchase for the address of somebody who is a member', () => {
  it('ATTACK: another role is not taken from them; the bought one waits for their own yes', async () => {
    await give('gold', null);
    await shop.guest('member', 'bob@example.com');
    expect(await shop.row('bob')).toMatchObject({ role: 'gold', expiresAt: null });
    const [waiting] = await listInvites(shop.storage, CLUB);
    expect(waiting).toMatchObject({ role: 'member', emailShown: 'bob@example.com' });
    expect(await noticesOf(shop.storage, BOB)).toEqual(['app_member_paid_invitation']);
    // Verifying the address again is not their yes to another role.
    await applyAppInvitesForVerifiedEmail(shop.storage, SHOP_NODE, inviteEmailHash('bob@example.com'), BOB);
    expect((await shop.row('bob'))?.role).toBe('gold');
    // Their own yes, signed in, is.
    await applyAppInvitesForVerifiedEmail(shop.storage, SHOP_NODE, inviteEmailHash('bob@example.com'), BOB, { appId: CLUB }, { appId: CLUB });
    expect((await shop.row('bob'))?.role).toBe('member');
    expect(await listInvites(shop.storage, CLUB)).toEqual([]);
  });

  it('ATTACK: a membership with no end stays without one, and the money goes back', async () => {
    await give('member', null);
    expect(await codeOf(shop.guest('member', 'bob@example.com'))).toBe('FULFILLMENT_FAILED');
    expect(await shop.row('bob')).toMatchObject({ role: 'member', expiresAt: null });
    expect(stripe.held()).toBe(0);
    expect(await listInvites(shop.storage, CLUB)).toEqual([]);
  });

  it('ATTACK: their subscription goes on with their own card and price, and gains the paid days', async () => {
    await shop.buy('bob', { kind: 'membership', app: CLUB, tool: 'member', input: { auto_renew: true } });
    const own = (await shop.sub('bob', 'member'))!;
    expect(own.kept_payment?.payment_method).toBe('pm_card');
    await shop.sells(['member', 'gold'], { sale: { member: { amount: 7_000_000, currency: 'EUR', renews: true, stripePrices: [] } } });
    const g = await shop.guest('member', 'bob@example.com');
    const after = (await shop.sub('bob', 'member'))!;
    expect(after.kept_payment).toEqual(own.kept_payment);
    expect(after).toMatchObject({ amount: PRICES.member, auto_renew: true });
    expect(daysTo(after.active_until)).toBe(60);
    expect((await shop.row('bob'))?.expiresAt).toBe(after.active_until);
    // Both payments are on the record, so a refund of either finds it.
    expect(after.charges).toEqual([...(own.charges ?? []), stripe.pages.get(g.page)!.intent!.id]);
  });

  it('USE KEPT: a verified address with no membership becomes a member at once and renews', async () => {
    await shop.guest('member', 'bob@example.com');
    expect(await shop.row('bob')).toMatchObject({ role: 'member', paid: { renews: true } });
    expect(daysTo((await shop.row('bob'))?.expiresAt)).toBe(30);
    expect((await shop.sub('bob', 'member'))?.auto_renew).toBe(true);
    expect(stripe.held()).toBe(500);
  });
});

describe('a purchase for an address nobody has here', () => {
  it('a second one adds its period to the open invitation (C8)', async () => {
    await shop.guest('member', 'frank@example.com');
    await shop.guest('member', 'frank@example.com');
    const open = await listInvites(shop.storage, CLUB);
    expect(open).toHaveLength(1);
    expect(daysTo(open[0]!.paid?.until)).toBe(60);
    expect(open[0]!.paid?.charges).toHaveLength(2);
    expect(stripe.held()).toBe(1000);
  });

  it('two at the same moment both count', async () => {
    const a = await shop.openGuest('member', 'frank@example.com');
    const b = await shop.openGuest('member', 'frank@example.com');
    stripe.payPage(a.page); stripe.payPage(b.page);
    await Promise.all([a, b].map(g => completeGuestPurchase(shop.storage, shop.config, g.purchase, g.page)));
    const [open] = await listInvites(shop.storage, CLUB);
    expect(daysTo(open!.paid?.until)).toBe(60);
    expect(open!.paid?.charges).toHaveLength(2);
  });
});

describe('what cannot be given is refused before the card page (C7)', () => {
  const open = (role = 'member') => openGuestPurchase(shop.storage, shop.config, { appRef: CLUB, role, email: 'frank@example.com', returnUrl: 'https://node.test/back' });

  it('ATTACK: a role whose seats are all taken', async () => {
    await shop.sells(['member', 'gold'], { seats: { gold: 1 } });
    await give('gold', null);
    expect(await codeOf(open('gold'))).toBe('SEATS_FULL');
    expect(stripe.pages.size).toBe(0);
    // USE KEPT: the other role has no seat count.
    expect(await codeOf(open('member'))).toBe('done');
  });

  it('a seat somebody paid for and has not taken yet counts too', async () => {
    await shop.sells(['member', 'gold'], { seats: { gold: 1 } });
    await shop.guest('gold', 'frank@example.com');
    expect(await codeOf(open('gold'))).toBe('SEATS_FULL');
  });

  it('ATTACK: a seller whose account is deactivated, and one closed while the page was open is refunded', async () => {
    const g = await shop.openGuest('member', 'frank@example.com');
    await shop.close('alice', true);
    expect(await codeOf(open())).toBe('ACCOUNT_DISABLED');
    stripe.payPage(g.page);
    expect(await codeOf(completeGuestPurchase(shop.storage, shop.config, g.purchase, g.page))).toBe('ACCOUNT_DISABLED');
    expect(stripe.held()).toBe(0);
    expect(await listInvites(shop.storage, CLUB)).toEqual([]);
    await shop.close('alice', false);
    expect(await codeOf(open())).toBe('done');
  });

  it('ATTACK: a server that sends no mail, where the buyer would never get the invitation', async () => {
    provideNodeService('email', { enabled: false } as unknown as EmailService);
    expect(await codeOf(open())).toBe('MAIL_NOT_CONFIGURED');
    expect(stripe.pages.size).toBe(0);
  });
});

describe('the mail of a paid invitation (F-a5ac4f0b14, F-ac1e8a182c)', () => {
  it('ATTACK: a mail that did not leave is said, kept and sent by the hourly job', async () => {
    const mail = mailer(false);
    await shop.guest('member', 'frank@example.com');
    expect((await listInvites(shop.storage, CLUB))[0]!.mailDue).toBe(true);
    expect(await eventually(async () => (await noticesOf(shop.storage, ALICE)).find(t => t === 'membership_mail_waits'))).toBeTruthy();
    expect(mail.sent).toEqual([]);
    mail.state.works = true;
    await sweepLapsedMemberships(shop.storage, shop.config);
    expect(await eventually(async () => mail.sent.length)).toBe(1);
    expect(mail.sent).toEqual(['frank@example.com']);
    expect((await listInvites(shop.storage, CLUB))[0]!.mailDue).toBeUndefined();
    // Nothing is mailed twice.
    await sweepLapsedMemberships(shop.storage, shop.config);
    expect(mail.sent).toHaveLength(1);
  });

  it('nothing is recorded as undelivered for a purchase that was given', async () => {
    mailer(false);
    await shop.guest('member', 'frank@example.com');
    expect(await recordOf(shop.storage, ALICE, 'commerce.undelivered.')).toEqual([]);
  });

  // Last in the file: the allowance (20 in ten minutes) is counted in this process, and this test uses it up.
  it('ATTACK: it counts against the owner\'s emailed-invitation allowance; the purchases stand and the rest are owed', async () => {
    const { sent } = mailer();
    for (let i = 0; i < 25; i++) await shop.guest('member', `guest${i}@example.com`);
    const owed = (await listInvites(shop.storage, CLUB)).filter(i => i.mailDue);
    expect(sent.length).toBeLessThanOrEqual(20);
    expect(sent.length + owed.length).toBe(25);
    expect(stripe.held()).toBe(25 * 500);
  });
});
