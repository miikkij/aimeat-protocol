/**
 * @file test/helpers/membership-shop.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The shop of checkout-fixture.ts with recurring things to sell: alice's app club.html, whose
 *   roles `member` and `gold` have a price and a period, and alice's extension `studio` with a plan. The
 *   node's own commerce rails are registered as at boot (server-bootstrap/commerce-rails.ts), so a buyer
 *   without an account, a checkout, a renewal and a Stripe event run the code a node runs. bob and erin
 *   have a verified email address.
 * @structure CLUB · STUDIO · MONTHLY · MembershipShop · membershipShop · eventually
 * @usage const shop = await membershipShop(); await shop.guest('member', 'bob@example.com');
 * @version-history
 *   v1.0.0 — 2026-12-22 — Initial (security review portion 34).
 */
import { checkoutShop, SHOP_NODE, ALICE, type CheckoutShop } from './checkout-fixture.js';
import type { FakeStripe } from './fake-stripe.js';
import type { ExtensionRecord } from '../../src/storage/interface.js';
import { registerCommerceRails } from '../../src/server-bootstrap/commerce-rails.js';
import { putCarryPlan, getMemberRow, type AppMemberRecord } from '../../src/services/app-members/members.js';
import { inviteEmailHash } from '../../src/services/invitations.js';
import { openGuestPurchase, completeGuestPurchase } from '../../src/commerce/membership-guest.js';
import { createSession, completeSession } from '../../src/commerce/session-service.js';
import { PLANS_KEY, type SubscriptionRecord } from '../../src/commerce/subscriptions.js';
import { membershipExt } from '../../src/commerce/membership-sale.js';

export const CLUB = 'alice/club.html';
export const STUDIO = 'studio';
export const MONTHLY = 'monthly';
/** What each thing sells for, in micros: member 5 EUR, gold 20 EUR, the plan 4 EUR. */
export const PRICES = { member: 5_000_000, gold: 20_000_000, plan: 4_000_000 };
export const DAY = 86_400_000;

export interface MembershipShop extends CheckoutShop {
  /** Put a record as it is. */
  put(owner: string, key: string, value: unknown): Promise<void>;
  value<T = Record<string, unknown>>(owner: string, key: string): Promise<T | null>;
  /** Buy a role for an address without an account: the card page is opened, paid and brought back. */
  guest(role: string, email: string): Promise<{ purchase: string; page: string }>;
  openGuest(role: string, email: string): Promise<{ purchase: string; page: string }>;
  /** Buy a line on the signed-in checkout with a card. Answers the payment's id. */
  buy(buyer: string, item: Record<string, unknown>): Promise<string>;
  row(account: string): Promise<AppMemberRecord | null>;
  sub(buyer: string, role: string): Promise<SubscriptionRecord | null>;
  planSub(buyer: string): Promise<SubscriptionRecord | null>;
  sellerKey(key: string): Promise<void>;
  close(account: string, closed: boolean): Promise<void>;
  /** What the club sells and for how many days; `seats` limits a role. */
  sells(roles: Array<'member' | 'gold'>, more?: Record<string, unknown>): Promise<void>;
}

export async function membershipShop(stripe: FakeStripe): Promise<MembershipShop> {
  const shop = await checkoutShop();
  const { storage, config } = shop;
  Object.assign(config, { testMoneyHandler: true, registrationMode: 'open' });
  const at = new Date().toISOString();
  await storage.createOwner({ name: 'erin', displayName: 'erin', publicKey: 'pk', roles: ['owner'], createdAt: at } as never);
  await storage.createGHII({ username: 'erin', nodeId: SHOP_NODE, ghii: `erin@${SHOP_NODE}`, displayName: 'erin', verificationLevel: 0, ownerName: 'erin', createdAt: at, updatedAt: at } as never);
  for (const name of ['bob', 'erin']) {
    await storage.updateGHII(`${name}@${SHOP_NODE}`, { emailHash: inviteEmailHash(`${name}@example.com`), emailVerifiedAt: at } as never);
  }
  await storage.createApp({
    ownerGaii: ALICE, ownerName: 'alice', filename: 'club.html', versionNumber: 1,
    manifest: { name: 'club', description: 'fixture', version: '1', category: 'tool', tags: [], authorDisplay: 'alice', usesCortex: [] },
    mimeType: 'text/html', size: 4, data: Buffer.from('test'), createdAt: at,
  } as never);
  await storage.createExtension({
    name: STUDIO, version: '1.0.0', description: 'fixture', author: 'alice', status: 'active', requiredApis: [], actions: [],
    config: { app: CLUB }, limits: { memoryMb: 16, timeoutMs: 1000, maxApiCalls: 1 }, federation: { advertise: false, capabilities: [] },
    installedBy: 'alice', installedAt: at,
  } as unknown as ExtensionRecord);
  await registerCommerceRails(config, new Map());

  const put: MembershipShop['put'] = async (owner, key, value) => {
    const now = new Date().toISOString();
    const had = await storage.getMemory(owner, key);
    await storage.setMemory({ key, ownerGaii: owner, value: value as Record<string, unknown>, visibility: 'private', tags: [], ttlHours: null, version: (had?.version ?? 0) + 1, createdAt: now, updatedAt: now });
  };
  const value: MembershipShop['value'] = async (owner, key) => ((await storage.getMemory(owner, key))?.value ?? null) as never;
  await put(`ext:${STUDIO}`, PLANS_KEY, { plans: [{ id: MONTHLY, title: 'Studio monthly', amount: PRICES.plan, currency: 'EUR', period_days: 30 }] });

  const sells: MembershipShop['sells'] = async (roles, more = {}) => {
    await putCarryPlan(storage, {
      appId: CLUB, setBy: 'alice', roles: { member: [], gold: [] }, terms: { member: { days: 30 }, gold: { days: 30 } },
      sale: Object.fromEntries(roles.map(r => [r, { amount: PRICES[r], currency: 'EUR', renews: true, stripePrices: [`price_${r}`] }])), ...more,
    } as never);
  };
  await sells(['member', 'gold']);
  // A stand-in for a live key: what is bought is real money, as on a node that sells. Nothing leaves the process.
  await put(ALICE, 'commerce.psp', { provider: 'stripe', secretKey: 'sk_live_stand_in' });

  const openGuest: MembershipShop['openGuest'] = async (role, email) => {
    const opened = await openGuestPurchase(storage, config, { appRef: CLUB, role, email, returnUrl: 'https://node.test/back' });
    const page = [...stripe.pages.keys()].at(-1)!;
    return { purchase: opened.purchase, page };
  };
  return {
    ...shop, put, value, sells, openGuest,
    async guest(role, email) {
      const g = await openGuest(role, email);
      stripe.payPage(g.page);
      await completeGuestPurchase(storage, config, g.purchase, g.page);
      return g;
    },
    async buy(buyer, item) {
      const s = await createSession(storage, config, { buyerOwner: buyer, buyerIdentity: `${buyer}@${SHOP_NODE}`, currency: 'EUR', items: [item as never] });
      await completeSession(storage, config, s, 'com.stripe.spt', 'pm_card');
      return [...stripe.intents.keys()].at(-1)!;
    },
    row: account => getMemberRow(storage, CLUB, account),
    sub: (buyer, role) => value(`${buyer}@${SHOP_NODE}`, `commerce.subscription.${membershipExt(CLUB)}.${role}`),
    planSub: buyer => value(`${buyer}@${SHOP_NODE}`, `commerce.subscription.${STUDIO}.${MONTHLY}`),
    sellerKey: key => put(ALICE, 'commerce.psp', { provider: 'stripe', secretKey: key }),
    async close(account, closed) { await storage.updateOwner(account, { disabledAt: closed ? '2026-12-20T08:00:00.000Z' : null } as never); },
  };
}

/** Wait until `ask` answers something: for what the node writes after it answered. */
export async function eventually<T>(ask: () => Promise<T | null | undefined | false>, ms = 3000): Promise<T> {
  const end = Date.now() + ms;
  for (;;) {
    const got = await ask();
    if (got) return got;
    if (Date.now() > end) throw new Error('what the test waits for did not come');
    await new Promise(r => setTimeout(r, 20));
  }
}
