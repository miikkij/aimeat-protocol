/**
 * @file test/unit/renewal-waits-for-owner-only-app.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The owner of an app that sells memberships sets open_to to "owner". A renewal of a membership,
 *   and of the plan of the extension that serves the app, waits then: the kept card is not charged, the paid
 *   period runs to its own date, and the renewal is made when the app opens again (Jouni, 2026-12-28). The
 *   buyer's list says what the renewal waits for, and the owner is told how many memberships wait.
 *   Use kept: an app that opens for people signed in renews, and one the operator hid renews as before.
 *
 *   Real SQLite and the node's own commerce rails; Stripe is test/helpers/fake-stripe.ts.
 * @usage cd aimeat && pnpm exec vitest run test/unit/renewal-waits-for-owner-only-app.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-28 — Initial (security review portion 87).
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { fakeStripe } from '../helpers/fake-stripe.js';

const stripe = fakeStripe();
vi.mock('../../src/utils/url-validator.js', async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  safeFetch: (url: string, init: RequestInit) => stripe.fetch(url, init),
}));

const { membershipShop, CLUB, STUDIO, MONTHLY, DAY } = await import('../helpers/membership-shop.js');
const { ALICE, BOB } = await import('../helpers/checkout-fixture.js');
const { runSubscriptionRenewals, activeSubscriptions, listSubscriptions, cancelSubscription } = await import('../../src/commerce/subscriptions.js');
const { sweepLapsedMemberships } = await import('../../src/services/app/member-sweep.js');
const { getMember, updateMemberRow } = await import('../../src/services/app-members/members.js');
const { membershipExt } = await import('../../src/commerce/membership-sale.js');
const { applyOwnerSettingsUpdate } = await import('../../src/services/app/settings.js');
type Shop = Awaited<ReturnType<typeof membershipShop>>;

let shop: Shop;
beforeEach(async () => { stripe.reset(); shop = await membershipShop(stripe); });

const KINDS = {
  membership: { item: { kind: 'membership', app: CLUB, tool: 'member', input: { auto_renew: true } }, key: `commerce.subscription.${membershipExt(CLUB)}.member` },
  plan: { item: { kind: 'subscription', app: STUDIO, tool: MONTHLY, input: { auto_renew: true } }, key: `commerce.subscription.${STUDIO}.${MONTHLY}` },
};
const run = (at = Date.now()) => runSubscriptionRenewals(shop.storage, shop.config, at);
const charged = () => stripe.calls.filter(c => c.method === 'POST' && c.path === 'payment_intents' && c.form.off_session).length;
const record = async (key: string) => (await shop.value<Record<string, any>>(BOB, key))!;
/** The owner's own change, as PATCH /v1/apps/:filename and the MCP tool make it. Answers the notes. */
async function openTo(value: string): Promise<string> {
  const out = await applyOwnerSettingsUpdate(shop.storage, shop.config,
    { ownerGaii: ALICE, ownerName: 'alice', filename: 'club.html', callerGaii: ALICE }, { open_to: value });
  if ('refusal' in out) throw new Error(JSON.stringify(out.refusal));
  return out.notes.join(' ');
}
/** Time passes: the paid period of bob's record ends in `days`. */
async function endsIn(key: string, days: number): Promise<string> {
  const until = new Date(Date.now() + days * DAY).toISOString();
  await shop.put(BOB, key, { ...await record(key), active_until: until });
  if (key === KINDS.membership.key) {
    await updateMemberRow(shop.storage, CLUB, 'bob', cur => ({ ...cur!, expiresAt: until, paid: { ...cur!.paid!, until } }));
  }
  return until;
}

describe('a renewal while only the owner opens the app', () => {
  for (const [kind, { item, key }] of Object.entries(KINDS)) {
    it(`a ${kind}: the card is not charged, the period runs to its date, and it renews when the app opens again`, async () => {
      await shop.buy('bob', item);
      const until = await endsIn(key, 1);
      await openTo('owner');

      const asked = Date.now();
      expect(await run()).toEqual([expect.objectContaining({ result: 'skipped' })]);
      expect(charged()).toBe(0);
      expect(await record(key)).toMatchObject({ active_until: until, auto_renew: true, renewal_waits: { who: 'app', period: until } });
      const seen = (await listSubscriptions(shop.storage, BOB))[0]!;
      expect(seen).toMatchObject({ active: true, active_until: until, renewal_waits: { for: 'app' } });
      expect(Date.parse(seen.renewal_waits!.since)).toBeGreaterThanOrEqual(asked);

      // The next day: still nothing, and the wait says the same moment.
      await run();
      expect((await listSubscriptions(shop.storage, BOB))[0]!.renewal_waits!.since).toBe(seen.renewal_waits!.since);
      // After the paid period nothing runs, and still nothing is charged.
      const later = Date.now() + 10 * DAY;
      await run(later);
      expect(charged()).toBe(0);
      if (kind === 'plan') expect(await activeSubscriptions(shop.storage, BOB, STUDIO, later, 'alice')).toEqual([]);

      // Use kept: open for people signed in, one charge and a whole period from that day.
      await openTo('signed-in');
      expect(await run(later)).toEqual([expect.objectContaining({ result: 'renewed' })]);
      await run(later);
      expect(charged()).toBe(1);
      const now = await record(key);
      expect(Math.round((Date.parse(now.active_until) - later) / DAY)).toBe(30);
      expect(now.renewal_waits).toBeUndefined();
    });

    it(`a ${kind}: use kept, an app the operator hid renews as before`, async () => {
      await shop.buy('bob', item);
      await endsIn(key, 1);
      await shop.storage.setAppOperatorHidden(ALICE, 'club.html', true, { by: 'carol' });
      expect(await run()).toEqual([expect.objectContaining({ result: 'renewed' })]);
      expect(charged()).toBe(1);
    });
  }

  it('the membership keeps its row while it waits, without access after its end', async () => {
    await shop.buy('bob', KINDS.membership.item);
    await endsIn(KINDS.membership.key, 1);
    await openTo('owner');
    await run();
    const until = await endsIn(KINDS.membership.key, -2);
    const rec = await record(KINDS.membership.key);
    await shop.put(BOB, KINDS.membership.key, { ...rec, renewal_waits: { ...rec.renewal_waits, period: until } });
    await sweepLapsedMemberships(shop.storage, shop.config);
    expect(await shop.row('bob')).not.toBeNull();
    expect(await getMember(shop.storage, CLUB, 'bob')).toBeNull();
    await openTo('anyone');
    expect(await run()).toEqual([expect.objectContaining({ result: 'renewed' })]);
    expect((await getMember(shop.storage, CLUB, 'bob'))?.role).toBe('member');
  });

  it('a charge that a stopped run left behind goes back while the app is closed', async () => {
    await shop.buy('bob', KINDS.plan.item);
    await endsIn(KINDS.plan.key, 1);
    stripe.failures.push({ match: /^POST payment_intents$/, how: 'lost', times: 4 });
    await run();
    stripe.failures.length = 0;
    const held = stripe.held();
    await openTo('owner');
    // Two hours later, inside the paid period: the renewal waits, so the money does not.
    await run(Date.now() + 2 * 3_600_000);
    expect(stripe.held()).toBeLessThan(held);
    expect((await record(KINDS.plan.key)).charges).toHaveLength(1);
  });
});

describe('what the owner is told when they close the app', () => {
  it('how many paid memberships wait, and nothing about them when none renews', async () => {
    expect(await openTo('owner')).not.toMatch(/membership/);
    await openTo('anyone');
    await shop.buy('bob', KINDS.membership.item);
    await shop.buy('erin', KINDS.membership.item);
    expect(await openTo('owner')).toMatch(/2 paid memberships wait/);
    await openTo('anyone');
    await cancelSubscription(shop.storage, BOB, membershipExt(CLUB), 'member');
    expect(await openTo('owner')).toMatch(/1 paid membership waits/);
  });

  it('a membership on the owner\'s own Stripe is not counted as waiting: that one is stopped there', async () => {
    await shop.buy('bob', KINDS.membership.item);
    await updateMemberRow(shop.storage, CLUB, 'bob', cur => ({ ...cur!, paid: { ...cur!.paid!, via: 'stripe', stripeSubscription: 'sub_1' } }));
    const note = await openTo('owner');
    expect(note).not.toMatch(/membership waits/);
    expect(note).toMatch(/1 membership renews on your own Stripe/);
  });
});
