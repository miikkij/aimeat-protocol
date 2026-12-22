/**
 * @file test/unit/checkout-held-payment-wrong-word.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A failed delivery tells the buyer that completing the same checkout again charges nothing
 *   more. The seller's record then says `returned`, while Stripe still has the whole payment with the
 *   seller. The buyer's next try must not take the price a second time without a word.
 *
 *   Real SQLite, the real session service, handlers and memory write; Stripe is test/helpers/fake-stripe.ts.
 * @usage cd aimeat && pnpm exec vitest run test/unit/checkout-held-payment-wrong-word.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-22 — Initial (security review portion 34, change-prover round 5).
 */
import { it, expect, vi } from 'vitest';
import { fakeStripe } from '../helpers/fake-stripe.js';

const stripe = fakeStripe();
vi.mock('../../src/utils/url-validator.js', async (orig) => ({ ...(await orig<Record<string, unknown>>()), safeFetch: (u: string, i: RequestInit) => stripe.fetch(u, i) }));

const { checkoutShop, ALICE } = await import('../helpers/checkout-fixture.js');
const { completeSession } = await import('../../src/commerce/session-service.js');
const { writeMemoryRecord } = await import('../../src/services/memory/write.js');

it('the buyer was told that nothing more is charged, and is not charged twice for one book', async () => {
  const shop = await checkoutShop();
  const { id } = await shop.open(['book']);
  const pay = async () => completeSession(shop.storage, shop.config, await shop.read(id), 'com.stripe.spt', 'pm_card');
  shop.broken.set('book', 'the press stopped');
  stripe.failures.push({ match: /POST refunds/, how: 'refuse', times: 1 });
  await expect(pay()).rejects.toThrow(/complete it again: this payment then pays for it, and nothing more is charged/);
  shop.broken.clear();

  const key = `commerce.undelivered.${id}`;
  const value = (await shop.storage.getMemory(ALICE, key))!.value as Record<string, unknown>;
  expect(await writeMemoryRecord({ storage: shop.storage, config: shop.config }, { principal: ALICE, targetGaii: ALICE, scopes: ['*'], roles: ['owner'] },
    { key, value: { ...value, status: 'returned' }, tags: ['commerce'], ttlHours: null, visibility: 'owner', pipeline: 'test' } as never)).toMatchObject({ ok: true });

  await pay().catch(() => undefined);   // a refusal that says why is an answer too
  expect(stripe.held()).toBe(500);
});
