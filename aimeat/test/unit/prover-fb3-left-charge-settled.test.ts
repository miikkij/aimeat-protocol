/**
 * @file test/unit/prover-fb3-left-charge-settled.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Settling a renewal charge that a stopped server left (src/commerce/renewal-left-charges.ts):
 *   who is told when the buyer's name has a new holder, a stop between the refund and the notice, and a
 *   second job run while a long first run settles.
 * @usage cd aimeat && node node_modules/vitest/vitest.mjs run test/unit/prover-fb3-left-charge-settled.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-23 — Initial (security review portion 36, prover round 3).
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { fakeStripe } from '../helpers/fake-stripe.js';

const stripe = fakeStripe();
/** Runs once after Stripe did what `on` names and before its answer arrives. */
let during: { on: 'charge' | 'refund' | 'search'; work: () => Promise<void> } | null = null;
const kindOf = (url: string, init: RequestInit): string => {
  if (init.method === 'POST' && url.endsWith('/refunds')) return 'refund';
  if (init.method === 'POST' && url.endsWith('/payment_intents') && String(init.body).includes('off_session')) return 'charge';
  return url.includes('search') ? 'search' : '';
};
vi.mock('../../src/utils/url-validator.js', async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  safeFetch: async (url: string, init: RequestInit) => {
    const answer = await stripe.fetch(url, init);
    if (during && kindOf(url, init) === during.on) {
      const { work } = during;
      during = null;
      await work();
    }
    return answer;
  },
}));

const { membershipShop, STUDIO, MONTHLY, DAY } = await import('../helpers/membership-shop.js');
const { ALICE, BOB, SHOP_NODE, recordOf } = await import('../helpers/checkout-fixture.js');
const { runSubscriptionRenewals, cancelSubscription } = await import('../../src/commerce/subscriptions.js');
const { eraseOwner } = await import('../../src/services/owner/erasure.js');

let shop: Awaited<ReturnType<typeof membershipShop>>;
beforeEach(async () => { during = null; stripe.reset(); shop = await membershipShop(stripe); });

const KEY = `commerce.subscription.${STUDIO}.${MONTHLY}`;
const runAt = (now: number) => runSubscriptionRenewals(shop.storage, shop.config, now);
const run = (days: number) => runAt(Date.now() + days * DAY);
const bell = async () => (await recordOf(shop.storage, BOB, 'notif.')).map(n => (n.i18n as { key?: string } | undefined)?.key);
const renewalCharge = () => [...stripe.intents.values()].find(i => i.metadata.aimeat_renewal)!;

/** The server stops when Stripe did `on` and its answer has not arrived: `start` never ends. */
async function stopDuring(on: 'charge' | 'refund', start: () => unknown): Promise<void> {
  const there = new Promise<void>(arrived => { during = { on, work: () => { arrived(); return new Promise<never>(() => {}); } }; });
  void start();
  await there;
}

async function stoppedAfterCharge(): Promise<void> {
  await shop.buy('bob', { kind: 'subscription', app: STUDIO, tool: MONTHLY, input: { auto_renew: true } });
  await shop.put(BOB, KEY, { ...(await shop.value(BOB, KEY))!, active_until: new Date(Date.now() + 2 * DAY).toISOString() });
  await stopDuring('charge', () => run(0));
}

/** The person called bob erases the account, and another person registers the free name. */
async function nameTakenByAnother(): Promise<void> {
  await eraseOwner(shop.storage, SHOP_NODE, 'bob', shop.config);
  const at = new Date().toISOString();
  await shop.storage.createOwner({ name: 'bob', displayName: 'Another Bob', publicKey: 'pk2', roles: ['owner'], createdAt: at } as never);
  await shop.storage.createGHII({ username: 'bob', nodeId: SHOP_NODE, ghii: BOB, displayName: 'Another Bob', verificationLevel: 0, ownerName: 'bob', createdAt: at, updatedAt: at } as never);
}

describe('the buyer erased the account and another person has the name', () => {
  it('the new holder is not told of the earlier person\'s purchase', async () => {
    await stoppedAfterCharge();
    await nameTakenByAnother();
    await run(1);
    expect(renewalCharge().charge.refunded).toBe(true);
    expect(await bell()).toEqual([]);
  });

  it('the seller\'s record of a charge that did not go back does not name the new holder', async () => {
    await stoppedAfterCharge();
    await nameTakenByAnother();
    stripe.failures.push({ match: /refunds/, how: 'refuse', times: 5 });
    await run(1);
    const kept = await recordOf(shop.storage, ALICE, 'commerce.undelivered.');
    expect(kept).toHaveLength(1);
    expect(kept[0]!.buyer).not.toBe(BOB);
  });
});

describe('the server stops again while the charge is settled', () => {
  it('stopped after the refund was made, the buyer is still told of the charge and its refund', async () => {
    await stoppedAfterCharge();
    await cancelSubscription(shop.storage, BOB, STUDIO, MONTHLY);
    await stopDuring('refund', () => run(1));
    expect(renewalCharge().charge.refunded).toBe(true);
    await run(2);
    expect(await bell()).toContain('renewal_charge_returned');
  });
});

describe('a job run that has taken more than an hour, and the next one beside it', () => {
  it('the charge is refunded once, and nobody is told that it was not', async () => {
    await stoppedAfterCharge();
    await cancelSubscription(shop.storage, BOB, STUDIO, MONTHLY);
    const start = Date.now() + DAY;
    const HOUR = 61 * 60_000;
    // The first run renews others for 61 minutes before it settles: the clock moves while it reads its list.
    const real = Date.now;
    let ahead = 0;
    const clock = vi.spyOn(Date, 'now').mockImplementation(() => real() + ahead);
    const list = shop.storage.listAllMemory.bind(shop.storage);
    const slow = vi.spyOn(shop.storage, 'listAllMemory').mockImplementation(async (...a: Parameters<typeof list>) => { ahead = HOUR; return list(...a); });
    // The second process starts its run while the first one asks Stripe.
    during = { on: 'search', work: async () => { await runAt(start + HOUR); } };
    try {
      await runAt(start);
    } finally {
      clock.mockRestore();
      slow.mockRestore();
    }
    expect(during, 'the first run asked Stripe').toBeNull();
    expect(ahead).toBe(HOUR);
    expect({
      back: renewalCharge().charge.refunded, asked: stripe.calls.filter(c => c.path === 'refunds').length,
      kept: (await recordOf(shop.storage, ALICE, 'commerce.undelivered.')).length, told: await bell(),
    }).toMatchObject({ back: true, asked: 1, kept: 0 });
  });
});
