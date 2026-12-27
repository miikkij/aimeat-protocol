/**
 * @file test/unit/subscription-renewal-waits-and-fee.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A plan and a membership that renew by themselves (security review portion 34):
 *   - F-902f326320, F-c64d9ed2c1: nothing is charged while the seller's or the buyer's account is
 *     deactivated; the renewal waits, the paid period runs to its own date, and a reactivation within 30
 *     days renews from that day;
 *   - an answer the payment provider never gave is asked for again, so a card is charged at most once;
 *   - coherence C10: the buyer and the seller are told of a renewal;
 *   - C1: a renewal of a plan books the operator's fee, and one of a membership does not;
 *   - F-16fa8c1f54: every subscription is read, also past the first page;
 *   - F-f00197d594, F-d8e0a997ad, F-d1243c19fb: two purchases at once keep both periods, a checkout line is
 *     one period, and a subscription counts for the seller's extension only;
 *   - C11: an app the operator hid sells no new plan, and the running ones go on.
 *
 *   Real SQLite and the node's own commerce rails; Stripe is test/helpers/fake-stripe.ts.
 * @usage cd aimeat && pnpm exec vitest run test/unit/subscription-renewal-waits-and-fee.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-22 — Initial (security review portion 34).
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { fakeStripe } from '../helpers/fake-stripe.js';

const stripe = fakeStripe();
vi.mock('../../src/utils/url-validator.js', async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  safeFetch: (url: string, init: RequestInit) => stripe.fetch(url, init),
}));

const { membershipShop, eventually, CLUB, STUDIO, MONTHLY, PRICES, DAY } = await import('../helpers/membership-shop.js');
const { noticesOf, recordOf, ALICE, BOB, CAROL } = await import('../helpers/checkout-fixture.js');
const { runSubscriptionRenewals, activeSubscriptions, listSubscriptions, cancelSubscription } = await import('../../src/commerce/subscriptions.js');
const { sweepLapsedMemberships } = await import('../../src/services/app/member-sweep.js');
const { getMember } = await import('../../src/services/app-members/members.js');
const { membershipExt } = await import('../../src/commerce/membership-sale.js');
type Shop = Awaited<ReturnType<typeof membershipShop>>;

let shop: Shop;
beforeEach(async () => { stripe.reset(); shop = await membershipShop(stripe); });

const PLAN = { kind: 'subscription', app: STUDIO, tool: MONTHLY, input: { auto_renew: true } };
const ROLE = { kind: 'membership', app: CLUB, tool: 'member', input: { auto_renew: true } };
const PLAN_KEY = `commerce.subscription.${STUDIO}.${MONTHLY}`;
const ROLE_KEY = `commerce.subscription.${membershipExt(CLUB)}.member`;
const daysTo = (iso: string | null | undefined, from = Date.now()): number => Math.round((Date.parse(iso ?? '') - from) / DAY);
const codeOf = async (work: Promise<unknown>): Promise<string> => work.then(() => 'done', (e: { code?: string }) => e.code ?? String(e));
const run = (at = Date.now()) => runSubscriptionRenewals(shop.storage, shop.config, at);
/** Time passes: the paid period of bob's record ends in `days`. */
async function endsIn(key: string, days: number): Promise<string> {
  const until = new Date(Date.now() + days * DAY).toISOString();
  const rec = (await shop.value(BOB, key))!;
  await shop.put(BOB, key, { ...rec, active_until: until });
  if (key === ROLE_KEY) {
    const row = (await shop.row('bob'))!;
    const stored = (await shop.storage.listAllMemory({ prefix: 'appmember.', limit: 100, offset: 0 } as never)).items.find(r => (r.value as { owner?: string }).owner === 'bob')!;
    await shop.storage.setMemory({ ...stored, value: { ...row, expiresAt: until, paid: { ...row.paid!, until } } as never, version: stored.version + 1 });
  }
  return until;
}
const charged = () => stripe.calls.filter(c => c.method === 'POST' && c.path === 'payment_intents' && c.form.off_session).length;

describe('a deactivated account (F-902f326320, F-c64d9ed2c1)', () => {
  for (const [who, account] of [['seller', 'alice'], ['buyer', 'bob']] as const) {
    it(`ATTACK: the ${who}'s: the card is not charged, the period runs out, and the renewal is made when the account is back`, async () => {
      await shop.buy('bob', PLAN);
      const until = await endsIn(PLAN_KEY, 1);
      await shop.close(account, true);
      expect(await run()).toEqual([expect.objectContaining({ result: 'skipped' })]);
      expect(charged()).toBe(0);
      expect(await shop.planSub('bob')).toMatchObject({ active_until: until, auto_renew: true, renewal_waits: { who, period: until } });
      expect((await listSubscriptions(shop.storage, BOB))[0]).toMatchObject({ active: true, renewal_waits: { for: who } });
      // After the end nothing runs, and still nothing is charged.
      const later = Date.now() + 10 * DAY;
      await run(later);
      expect(charged()).toBe(0);
      expect(await activeSubscriptions(shop.storage, BOB, STUDIO, later, 'alice')).toEqual([]);
      // Back within 30 days: one charge, and a whole period from that day.
      await shop.close(account, false);
      expect(await run(later)).toEqual([expect.objectContaining({ result: 'renewed' })]);
      expect(charged()).toBe(1);
      const now = (await shop.planSub('bob'))!;
      expect(daysTo(now.active_until, later)).toBe(30);
      expect(now.renewal_waits).toBeUndefined();
    });
  }

  it('a wait longer than 30 days has ended: the card is not charged when the account is back', async () => {
    await shop.buy('bob', PLAN);
    await endsIn(PLAN_KEY, 1);
    await shop.close('alice', true);
    await run();
    await shop.close('alice', false);
    await run(Date.now() + 40 * DAY);
    expect(charged()).toBe(0);
  });

  it('a membership whose renewal waits keeps its row without access, and gets both back', async () => {
    await shop.buy('bob', ROLE);
    await endsIn(ROLE_KEY, 1);
    await shop.close('alice', true);
    await run();
    await endsIn(ROLE_KEY, 0 - 2);
    // The wait names the period it waits for, so the moved date is written on it too.
    const rec = (await shop.value<Record<string, any>>(BOB, ROLE_KEY))!;
    await shop.put(BOB, ROLE_KEY, { ...rec, renewal_waits: { ...rec.renewal_waits, period: rec.active_until } });
    await sweepLapsedMemberships(shop.storage, shop.config);
    expect(await shop.row('bob')).not.toBeNull();
    expect(await getMember(shop.storage, CLUB, 'bob')).toBeNull();
    await shop.close('alice', false);
    expect(await run()).toEqual([expect.objectContaining({ result: 'renewed' })]);
    expect((await getMember(shop.storage, CLUB, 'bob'))?.role).toBe('member');
    expect(daysTo((await shop.row('bob'))?.expiresAt)).toBe(30);
  });
});

describe('an answer the payment provider never gave', () => {
  it('ATTACK: the charge that was made is found the next day, and the card is charged once', async () => {
    await shop.buy('bob', PLAN);
    await endsIn(PLAN_KEY, 1);
    stripe.failures.push({ match: /^POST payment_intents$/, how: 'lost', times: 4 });
    expect(await run()).toEqual([expect.objectContaining({ result: 'failed' })]);
    const held = stripe.held();
    expect(await shop.planSub('bob')).toMatchObject({ auto_renew: true, pending_renewal: { amount: PRICES.plan } });
    expect(await noticesOf(shop.storage, BOB)).toContain('subscription_renewal_unknown');
    stripe.failures.length = 0;
    expect(await run()).toEqual([expect.objectContaining({ result: 'renewed' })]);
    expect(stripe.held()).toBe(held);
    const rec = (await shop.planSub('bob'))!;
    expect(daysTo(rec.active_until)).toBe(31);
    expect(rec.pending_renewal).toBeUndefined();
    // The record the seller got of the unanswered charge is closed by the answer.
    const possible = await recordOf(shop.storage, ALICE, 'commerce.possible');
    expect(possible.every(p => p.status !== 'open')).toBe(true);
  });
});

describe('a renewal that was made (C10, C1)', () => {
  it('ATTACK: the buyer and the seller are told, once', async () => {
    await shop.buy('bob', PLAN);
    await endsIn(PLAN_KEY, 1);
    await run();
    await run();
    expect((await noticesOf(shop.storage, BOB)).filter(t => t === 'subscription_renewed')).toHaveLength(1);
    const heard = await eventually(async () => {
      const all = await shop.storage.listAccountEvents({ ownerGhii: ALICE, kind: 'payment_received', limit: 50 });
      const hit = all.filter(e => e.subject?.startsWith('subrenew:'));
      return hit.length ? hit : null;
    });
    expect(heard).toHaveLength(1);
  });

  it('ATTACK: a plan\'s renewal books the operator\'s fee as the first period did; a membership\'s books none', async () => {
    const fees = async () => (await recordOf(shop.storage, CAROL, 'commerce.platform-fee.')).map(r => r.fee);
    await shop.buy('bob', PLAN);
    const first = await fees();
    expect(first).toEqual([PRICES.plan / 10]);
    await endsIn(PLAN_KEY, 1);
    await run();
    expect(await fees()).toEqual([PRICES.plan / 10, PRICES.plan / 10]);
    await shop.buy('bob', ROLE);
    await endsIn(ROLE_KEY, 1);
    expect(await run()).toEqual(expect.arrayContaining([expect.objectContaining({ plan: 'member', result: 'renewed' })]));
    expect(await fees()).toHaveLength(2);
  });
});

describe('what a purchase adds (F-f00197d594, F-d8e0a997ad, F-d1243c19fb, F-16fa8c1f54)', () => {
  it('ATTACK: two purchases at the same moment keep both paid periods', async () => {
    // Each read of a subscription takes a moment, so both purchases have read before either writes.
    const st = shop.storage as unknown as Record<string, any>;
    const read = st.getMemory.bind(shop.storage);
    st.getMemory = async (owner: string, key: string) => {
      const rec = await read(owner, key);
      if (key.startsWith('commerce.subscription.')) await new Promise(r => setTimeout(r, 40));
      return rec;
    };
    await Promise.all([shop.buy('bob', PLAN), shop.buy('bob', PLAN)]);
    expect(daysTo((await shop.planSub('bob'))?.active_until)).toBe(60);
    await Promise.all([shop.buy('bob', ROLE), shop.buy('bob', ROLE)]);
    expect(daysTo((await shop.sub('bob', 'member'))?.active_until)).toBe(60);
    expect(daysTo((await shop.row('bob'))?.expiresAt)).toBe(60);
  });

  it('ATTACK: a quantity above one is refused before anything is paid', async () => {
    const held = stripe.held();
    for (const item of [PLAN, ROLE]) expect(await codeOf(shop.buy('bob', { ...item, quantity: 3 }))).toBe('INVALID_ITEM');
    expect(stripe.held()).toBe(held);
    expect(await codeOf(shop.buy('bob', { ...PLAN, quantity: 1 }))).toBe('done');
  });

  it('ATTACK: a subscription does not count for another account\'s extension of the same name', async () => {
    await shop.buy('bob', PLAN);
    expect(await activeSubscriptions(shop.storage, BOB, STUDIO, Date.now(), 'alice')).toHaveLength(1);
    expect(await activeSubscriptions(shop.storage, BOB, STUDIO, Date.now(), 'dave')).toEqual([]);
    // Nor is it renewed for the new account.
    await endsIn(PLAN_KEY, 1);
    const ext = (await shop.storage.getExtension(STUDIO))!;
    await shop.storage.deleteExtension(STUDIO);
    await shop.storage.createExtension({ ...ext, installedBy: 'dave' });
    await run();
    expect(charged()).toBe(0);
  });

  it('ATTACK: the renewal job reads every subscription, page after page', async () => {
    await shop.buy('bob', PLAN);
    await endsIn(PLAN_KEY, 1);
    // The job read the first 10 000 in key order, so as many ended ones of an earlier key come before bob's.
    const at = '2026-01-01T00:00:00.000Z';
    await shop.storage.transaction(async () => {
      for (let i = 0; i < 10_000; i++) {
        await shop.storage.setMemory({
          key: `commerce.subscription.${STUDIO}.aa`, ownerGaii: `reader${i}@unit-shop-001`, value: { ext: STUDIO, plan: 'aa', active_until: at },
          visibility: 'private', tags: [], ttlHours: null, version: 1, createdAt: at, updatedAt: at,
        });
      }
    });
    expect(await run()).toEqual([expect.objectContaining({ buyer: BOB, result: 'renewed' })]);
  }, 60_000);
});

describe('an app the operator hid (C11)', () => {
  it('ATTACK: its plan opens no new sale, and the running plan goes on and renews', async () => {
    await shop.buy('bob', PLAN);
    await shop.storage.setAppOperatorHidden(ALICE, 'club.html', true, { by: 'carol' });
    expect((await shop.storage.getApp(ALICE, 'club.html'))?.operatorHidden).toBeTruthy();
    expect(await codeOf(shop.buy('erin', PLAN))).toBe('APP_NOT_FOUND');
    expect(await activeSubscriptions(shop.storage, BOB, STUDIO, Date.now(), 'alice')).toHaveLength(1);
    await endsIn(PLAN_KEY, 1);
    expect(await run()).toEqual([expect.objectContaining({ result: 'renewed' })]);
    await shop.storage.setAppOperatorHidden(ALICE, 'club.html', false);
    expect(await codeOf(shop.buy('erin', PLAN))).toBe('done');
  });
});

describe('a cancel', () => {
  it('USE KEPT: stops the renewal and leaves the paid period', async () => {
    await shop.buy('bob', PLAN);
    const until = await endsIn(PLAN_KEY, 1);
    await cancelSubscription(shop.storage, BOB, STUDIO, MONTHLY);
    expect(await run()).toEqual([]);
    expect(charged()).toBe(0);
    expect(await activeSubscriptions(shop.storage, BOB, STUDIO, Date.now(), 'alice')).toEqual([{ plan: MONTHLY, active_until: until }]);
  });
});
