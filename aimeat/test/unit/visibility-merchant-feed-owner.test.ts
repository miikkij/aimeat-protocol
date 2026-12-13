/**
 * @file test/unit/visibility-merchant-feed-owner.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The owner's product listing (services/visibility/merchant-feed.ts, listOwnerProducts),
 *   which every product feed, the Stripe catalog, the UCP guest checkout and the agent order intake
 *   read, on a real storage of each provider. It lists this owner's offers and priced app tools
 *   completely, however many records other accounts keep: another account's `agents.*` records and
 *   priced tools that sort before the owner's must not push the owner's products out of the list.
 *
 *   Security register finding F-72cdbc0389. FAIL FIRST, 2026-12-13: the two crowding tests were red
 *   on the code before the fix (the listing read a node-wide window of 2000 rows and 2000 tools and
 *   kept the owner's afterwards); the use test was green before and after.
 * @usage cd aimeat && pnpm exec vitest run test/unit/visibility-merchant-feed-owner.test.ts
 *   With PostgreSQL: node --env-file=.env.test.postgres-kysely node_modules/vitest/vitest.mjs run test/unit/visibility-merchant-feed-owner.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-13 — Initial (finding F-72cdbc0389).
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { requirePostgresWhenAsked } from './postgres-arm.js';
import type { MemoryRecord, Storage } from '../../src/storage/interface.js';
import type { AimeatConfig } from '../../src/config.js';
import { registerPaymentHandler } from '../../src/commerce/payment-handlers.js';
import type { PaymentHandler } from '../../src/commerce/types.js';
import { listOwnerProducts } from '../../src/services/visibility/merchant-feed.js';
import type { FeedSettings } from '../../src/services/visibility/merchant-feed.js';
import { twoProviders, NODE, now, people } from './erasure-test-kit.js';

requirePostgresWhenAsked('visibility-merchant-feed-owner');

const { names, storageOf } = twoProviders(['sqlite', ...(process.env.DATABASE_URL ? ['postgres-kysely'] : [])]);
const config = { baseUrl: 'https://place.example', nodeId: NODE } as AimeatConfig;
const settings: FeedSettings = { enabled: true, brand: null, returnPolicyLabel: null, productLinks: {}, storeUrl: null, currency: 'USD' };
const USD = (amount: number) => ({ amount, currency: 'USD' });

beforeAll(() => { registerPaymentHandler({ id: 'com.stripe.spt', currencies: ['USD', 'EUR'] } as unknown as PaymentHandler); });

const row = (ownerGaii: string, key: string, value: Record<string, unknown>, visibility = 'owner'): MemoryRecord => ({
  key, ownerGaii, value, visibility, tags: [], ttlHours: null, version: 1, createdAt: now(), updatedAt: now(),
} as unknown as MemoryRecord);

/** Alice's agent `star` publishes one public offer, and alice one public app with one priced tool. */
async function aliceSells(s: Storage, p: { aliceGhii: string; star: string }): Promise<void> {
  await s.setMemory(row(p.star, 'agents.star.offers', { offers: [
    { id: 'audit', title: 'Audit', ask: 'An audit.', priceMoney: USD(19_990_000), visibility: 'public' },
  ] }));
  await s.setMemory(row(p.aliceGhii, 'apps.zzshop.html.tools', { tools: [
    { name: 'quote', description: 'A quote.', priceMoney: USD(5_000_000) },
  ] }, 'public'));
}

describe.each(names)('%s: the owner\'s product listing', provider => {
  const st = () => storageOf(provider) as Storage;

  // First, because the storage is shared by the file and the two crowding tests below leave their rows in it.
  it('USE KEPT: lists the owner\'s public offer and priced tool, and no other account\'s product', async () => {
    const s = st();
    const p = await people(s);
    await aliceSells(s, p);
    // bob's own offer and tool are bob's, and stay out of alice's listing.
    const bobAgent = `bobbot#${p.bobGhii}`;
    await s.setMemory(row(bobAgent, 'agents.bobbot.offers', { offers: [
      { id: 'other', title: 'Other', ask: 'Other.', priceMoney: USD(1_000_000), visibility: 'public' },
    ] }));
    await s.setMemory(row(p.bobGhii, 'apps.bobshop.html.tools', { tools: [{ name: 'other', priceMoney: USD(1_000_000) }] }, 'public'));
    // A private offer of alice's is not listed.
    await s.setMemory(row(p.scout, 'agents.scout.offers', { offers: [
      { id: 'secret', title: 'Secret', ask: 'Secret.', priceMoney: USD(1_000_000), visibility: 'private' },
    ] }));
    const { products } = await listOwnerProducts(s, config, p.aliceGhii, settings, 'USD');
    expect(products.map((x) => [x.sku, x.priceMicros, x.agentCheckout]).sort()).toEqual([
      [`app-tool:${p.alice}/zzshop.html:quote`, 5_000_000, true],
      [`offer:${p.star}:audit`, 19_990_000, true],
    ]);
  });

  it('lists the owner\'s offer when another account keeps more than 2000 `agents.*` records that sort before it', async () => {
    const s = st();
    const p = await people(s);
    await aliceSells(s, p);
    const crowd: MemoryRecord[] = [];
    for (let i = 0; i < 2001; i++) crowd.push(row(p.bobGhii, `agents.a${String(i).padStart(5, '0')}.notes`, { n: i }));
    await s.bulkSetMemory(crowd);
    const { products } = await listOwnerProducts(s, config, p.aliceGhii, settings, 'USD');
    expect(products.map((x) => x.sku)).toContain(`offer:${p.star}:audit`);
  }, 60_000);

  it('lists the owner\'s priced app tool when other accounts publish 2000 priced tools that sort before it', async () => {
    const s = st();
    const p = await people(s);
    await aliceSells(s, p);
    const tools = (app: number) => Array.from({ length: 200 }, (_, i) => ({ name: `t${app}-${i}`, priceMoney: USD(1_000_000) }));
    const manifests: MemoryRecord[] = [];
    for (let a = 0; a < 10; a++) manifests.push(row(p.bobGhii, `apps.a${a}.html.tools`, { tools: tools(a) }, 'public'));
    await s.bulkSetMemory(manifests);
    const { products } = await listOwnerProducts(s, config, p.aliceGhii, settings, 'USD');
    expect(products.map((x) => x.sku)).toContain(`app-tool:${p.alice}/zzshop.html:quote`);
  }, 60_000);
});
