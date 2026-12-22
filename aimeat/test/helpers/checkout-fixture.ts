/**
 * @file test/helpers/checkout-fixture.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A shop for the unit tests of the checkout's money: a seller (alice) with a Stripe key, a
 *   buyer (bob), an operator (carol), and things to sell whose delivery the test controls. The real
 *   session service, handlers and SQLite run; only Stripe is a fake (test/helpers/fake-stripe.ts).
 * @structure SHOP_NODE · ALICE · BOB · CAROL · CheckoutShop · checkoutShop · noticesOf · orderOf · recordOf
 * @usage const shop = await checkoutShop(); const s = await shop.open(['book']); const page = await shop.page(s);
 * @version-history
 *   v1.0.0 — 2026-12-22 — Initial (security review portion 34).
 */
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import type { Storage } from '../../src/storage/interface.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import { registerPaymentHandler } from '../../src/commerce/payment-handlers.js';
import { registerSellableResolver } from '../../src/commerce/sellable-resolvers.js';
import { stripePaymentHandler } from '../../src/commerce/stripe-handler.js';
import { openStripeCheckout, stripeCheckoutHandler } from '../../src/commerce/stripe-checkout.js';
import { rememberCardPage } from '../../src/commerce/session-claim.js';
import { createSession, getSession } from '../../src/commerce/session-service.js';
import type { CheckoutSessionRecord } from '../../src/commerce/types.js';

export const SHOP_NODE = 'unit-shop-001';
export const ALICE = `alice@${SHOP_NODE}`;
export const DAVE = `dave@${SHOP_NODE}`;
export const BOB = `bob@${SHOP_NODE}`;
export const CAROL = `carol@${SHOP_NODE}`;

export interface CheckoutShop {
  storage: Storage;
  config: AimeatConfig;
  /** The names of the things delivered, in order. */
  delivered: string[];
  /** The things whose delivery fails, and the words it fails with. */
  broken: Map<string, string>;
  /** The price of each thing in micros; 5 EUR when not set. */
  prices: Map<string, number>;
  /** Who sells each thing: alice when not set. */
  sellers: Map<string, string>;
  open(things: string[], quantity?: number): Promise<CheckoutSessionRecord>;
  read(id: string): Promise<CheckoutSessionRecord>;
  /** Open a card page as the route does, and answer its id. */
  page(s: CheckoutSessionRecord): Promise<string>;
  /** Change the stored session without the service: time passes, a process stops. */
  edit(id: string, change: (s: CheckoutSessionRecord) => CheckoutSessionRecord): Promise<void>;
  closeSeller(closed: boolean): Promise<void>;
}

export async function checkoutShop(): Promise<CheckoutShop> {
  const storage = new SqliteStorage(':memory:') as unknown as Storage;
  const config = {
    ...loadConfig().config, nodeId: SHOP_NODE, baseUrl: 'https://node.test', encryptionKey: null, commerceFeePercent: 10, operatorFeeAccount: 'carol', burnRate: 0,
  } as AimeatConfig;
  const at = new Date().toISOString();
  for (const [name, roles] of [['alice', ['owner']], ['dave', ['owner']], ['bob', ['owner']], ['carol', ['owner', 'operator']]] as const) {
    await storage.createOwner({ name, displayName: name, publicKey: 'pk', roles: [...roles], createdAt: at } as never);
    await storage.createGHII({ username: name, nodeId: SHOP_NODE, ghii: `${name}@${SHOP_NODE}`, displayName: name, verificationLevel: 0, ownerName: name, createdAt: at, updatedAt: at } as never);
    await storage.creditBalance(`${name}@${SHOP_NODE}`, 100);
  }
  for (const seller of [ALICE, DAVE]) {
    await storage.setMemory({
      key: 'commerce.psp', ownerGaii: seller, value: { provider: 'stripe', secretKey: 'sk_test_stand_in' }, visibility: 'private',
      tags: ['commerce'], ttlHours: null, version: 1, createdAt: at, updatedAt: at,
    });
  }
  registerPaymentHandler(stripePaymentHandler(config));
  registerPaymentHandler(stripeCheckoutHandler(config));

  const delivered: string[] = [];
  const broken = new Map<string, string>();
  const prices = new Map<string, number>();
  const sellers = new Map<string, string>();
  registerSellableResolver({
    kind: 'unit-thing',
    async resolve(_storage, _config, ref) {
      const thing = ref.offer_id ?? '';
      const owner = sellers.get(thing) ?? 'alice';
      return {
        kind: 'unit-thing', agentGaii: `${owner}@${SHOP_NODE}`, agentName: owner, offerId: thing, title: `The ${thing}`,
        sellerOwner: owner, sellerGhii: `${owner}@${SHOP_NODE}`, unitPrice: prices.get(thing) ?? 5_000_000, tollMorsels: 0, psp: { secretKey: 'sk_test_stand_in' },
        async fulfill() {
          const why = broken.get(thing);
          if (why) throw new Error(why);
          delivered.push(thing);
          return { result: { got: thing } };
        },
      };
    },
  });

  const key = (id: string) => `commerce.session.${id}`;
  const read = async (id: string) => (await getSession(storage, BOB, id, config))!;
  return {
    storage, config, delivered, broken, prices, sellers, read,
    open: (things, quantity) => createSession(storage, config, {
      buyerOwner: 'bob', buyerIdentity: BOB, currency: 'EUR', items: things.map(t => ({ kind: 'unit-thing', offer_id: t, ...(quantity ? { quantity } : {}) })),
    }),
    async page(s) {
      const page = await openStripeCheckout(config, s, { secretKey: 'sk_test_stand_in' }, 'https://shop.test/back');
      await rememberCardPage(storage, s, page.stripeSession);
      return page.stripeSession;
    },
    async edit(id, change) {
      const rec = (await storage.getMemory(BOB, key(id)))!;
      await storage.setMemory({ ...rec, value: change(rec.value as unknown as CheckoutSessionRecord) as unknown as Record<string, unknown>, version: rec.version + 1 });
    },
    async closeSeller(closed) {
      await storage.updateOwner('alice', { disabledAt: closed ? '2026-12-20T08:00:00.000Z' : null } as never);
    },
  };
}

/** The types of the notices an account has, oldest first. */
export async function noticesOf(storage: Storage, ghii: string): Promise<string[]> {
  const rows = await storage.listMemory(ghii, { prefix: 'notif.' });
  return rows.map(r => (r.value as { type?: string }).type ?? '').sort();
}

/** The seller's copy of an order, or null. */
export async function orderOf(storage: Storage, seller: string, id: string): Promise<CheckoutSessionRecord | null> {
  return ((await storage.getMemory(seller, `commerce.order.${id}`))?.value as unknown as CheckoutSessionRecord | undefined) ?? null;
}

/** Every record under a prefix of one account. */
export async function recordOf(storage: Storage, ghii: string, prefix: string): Promise<Array<Record<string, unknown>>> {
  return (await storage.listMemory(ghii, { prefix })).map(r => r.value as Record<string, unknown>);
}
