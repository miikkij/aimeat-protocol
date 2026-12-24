/**
 * @file test/unit/prover-fk10-commit-answer-lost.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Bob buys one more period. A purchase that was not written is given back and his first period stays. One that was
 *   written although the answer of the commit was lost on the way is his: the payment stays and he has both periods.
 * @usage cd aimeat && pnpm exec vitest run test/unit/prover-fk10-commit-answer-lost.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-23 — Initial.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { fakeStripe } from '../helpers/fake-stripe.js';

const stripe = fakeStripe();
vi.mock('../../src/utils/url-validator.js', async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  safeFetch: (url: string, init: RequestInit) => stripe.fetch(url, init),
}));

const { membershipShop, CLUB, DAY } = await import('../helpers/membership-shop.js');
const { resetVatSeedCache } = await import('../../src/services/finance/vat-codes.js');
type Shop = Awaited<ReturnType<typeof membershipShop>>;

let shop: Shop;
beforeEach(async () => { resetVatSeedCache(); stripe.reset(); shop = await membershipShop(stripe); });
afterEach(() => { vi.restoreAllMocks(); });
const daysTo = (iso: string | null | undefined): number => Math.round((Date.parse(iso ?? '') - Date.now()) / DAY);
const { stripeWebhook } = await import('../helpers/stripe-webhook.js');
const { watchPurchase } = await import('../helpers/unfinished-purchase.js');

describe('a second purchase that the checkout gives back', () => {
  it.each([['nothing was committed (control)', false], ['it was committed, and the answer was lost', true]])('%s: the first period stays', async (_what, committed) => {
    const line = { kind: 'membership', app: CLUB, tool: 'member', input: { auto_renew: true } };
    await shop.buy('bob', line);
    let lost = false;
    const real = shop.storage.transaction.bind(shop.storage) as <T>(fn: () => Promise<T>) => Promise<T>;
    const watch = committed ? null : watchPurchase(shop.storage, { fails: true });
    let depth = 0;
    if (committed) {
      let rowSeen = false;
      const ver = shop.storage.setMemoryIfVersion.bind(shop.storage);
      vi.spyOn(shop.storage, 'setMemoryIfVersion').mockImplementation(async (r, v) => {
        const m = r.value as { appId?: string; owner?: string; paid?: unknown } | null;
        if (m?.appId && m.owner && m.paid) rowSeen = true;
        return ver(r, v);
      });
      vi.spyOn(shop.storage, 'transaction').mockImplementation((async (fn: () => Promise<unknown>) => {
        const outer = depth++ === 0;
        try {
          const out = await real(fn);
          if (outer && rowSeen && !lost) { lost = true; throw new Error('Connection terminated unexpectedly'); }
          return out;
        } finally { depth--; }
      }) as typeof shop.storage.transaction);
    }
    const outcome = await shop.buy('bob', line).then(() => 'bought', () => 'given back');
    watch?.restore(); vi.restoreAllMocks();
    expect(lost).toBe(committed);
    if (committed) {
      // What was written is what Bob bought: nothing is given back, and both periods are his.
      const row = await shop.row('bob');
      expect({ outcome, held: stripe.held(), role: row?.role, days: daysTo(row?.expiresAt), renews: (await shop.sub('bob', 'member'))?.auto_renew })
        .toEqual({ outcome: 'bought', held: 1000, role: 'member', days: 60, renews: true });
      return;
    }
    expect(outcome).toBe('given back');
    expect(stripe.held()).toBe(500);   // The second payment went back, the first one is with the seller.
    const second = [...stripe.intents.keys()].at(-1)!;
    const hook = await stripeWebhook(shop.storage, shop.config, 'alice');
    try {
      expect((await hook.deliver('charge.refunded', {
        id: `ch_of_${second}`, payment_intent: second, amount: 500, amount_captured: 500, amount_refunded: 500, refunded: true, currency: 'eur', description: 'AIMEAT checkout unit',
      }, `evt_refund_${second}`)).status).toBe(200);
    } finally { await hook.close(); }
    const row = await shop.row('bob');
    expect({ role: row?.role, days: daysTo(row?.expiresAt), renews: (await shop.sub('bob', 'member'))?.auto_renew }).toEqual({ role: 'member', days: 30, renews: true });
  });
});
