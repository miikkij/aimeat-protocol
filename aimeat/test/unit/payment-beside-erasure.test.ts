/**
 * @file test/unit/payment-beside-erasure.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The account of the seller, or of the buyer, is erased while a payment is collected. One
 *   table: a row for each path that collects a payment and stores its sale afterwards. In every row the
 *   money goes back exactly once, or, when the rail cannot return it, the operator is told exactly once;
 *   nothing is left under the erased name, which the next person to register it would read; and the same
 *   purchase with no erasure completes.
 *
 *   Real storage and real payment handlers. Stripe is test/helpers/fake-stripe.ts; the x402 rail and the
 *   test money rail are stand-ins that count what they return. The erasure runs inside the request that
 *   takes the money: after the provider made the payment and before its answer arrives.
 * @structure World · PATHS (one entry for each path) · leftUnder · the table · the party purchase's second request
 * @usage cd aimeat && node node_modules/vitest/vitest.mjs run test/unit/payment-beside-erasure.test.ts
 *   PostgreSQL too: node --env-file=.env.test.postgres-kysely node_modules/vitest/vitest.mjs run test/unit/payment-beside-erasure.test.ts
 * @version-history
 *   2026-12-26 — The seller is erased while the income is booked (security review portion U3).
 *   2026-12-25 — Imports X402_HANDLER_ID from commerce/x402-facilitator.ts, where it moved.
 *   v1.0.0 — 2026-12-25 — Initial (security review portion 58).
 */
import { randomUUID } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fakeStripe } from '../helpers/fake-stripe.js';
import { requirePostgresWhenAsked } from './postgres-arm.js';
import type { PaymentHandler } from '../../src/commerce/types.js';
import type { Offering } from '../../src/services/exchange/market.js';
import type { ForeignPeer } from '../../src/services/a2a/foreign.js';

const stripe = fakeStripe();
type Moment = 'charge' | 'page' | 'delivery';
/** What happens once, after the provider (or, at `delivery`, the seller's service) did what `on` names and before its answer arrives. */
let during: { on: Moment; work: () => Promise<void> } | null = null;
async function crossed(on: Moment): Promise<void> {
  if (during?.on !== on) return;
  const { work } = during;
  during = null;
  await work();
}
vi.mock('../../src/utils/url-validator.js', async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  safeFetch: async (url: string, init: RequestInit) => {
    if (!url.startsWith('https://api.stripe.com/')) return new Response(JSON.stringify({ ucp: { version: '2026-08-25', capabilities: {} }, keys: [] }), { status: 200 });
    const answer = await stripe.fetch(url, init);
    if (init.method === 'POST' && url.endsWith('/payment_intents')) await crossed('charge');
    if (url.includes('/checkout/sessions/')) await crossed('page');
    return answer;
  },
}));

/** What the operator was told about payments: every system message the node sent. */
const told: string[] = [];
vi.mock('../../src/services/message/send.js', async (orig) => {
  const real = await orig<typeof import('../../src/services/message/send.js')>();
  return { ...real, sendDirectMessage: async (...a: Parameters<typeof real.sendDirectMessage>) => {
    if (a[1].kind === 'system-fault') told.push(`${a[1].subject}\n${a[1].body}`);
    return real.sendDirectMessage(...a);
  } };
});

const REPO = 'aimeat-test-001-repo';
const RENEWAL = { amount: 5_000_000, currency: 'EUR', period_days: 30 };
vi.mock('../../src/services/packages/sale/package-sale-client.js', async (orig) => {
  const granted = async () => ({ ok: true, status: 200, body: { data: { entitlement: { nodeId: 'x' }, revoked: true } } });
  return {
    ...(await orig<Record<string, unknown>>()), saleGrant: async () => { await crossed('delivery'); return granted(); }, saleRevoke: granted,
    saleOffer: async (_d: unknown, _r: string, group: string) => ({ ok: true, status: 200, body: { data: {
      group_id: group, author: 'vendor', state: 'on_sale', all_terms: [], latest: { version: '1.0.0', items: [], hash: 'h1' },
      terms: { id: 't1', grant: 'payment', price: { amount: 5_000_000, currency: 'EUR' }, updates: { included_days: 30, renewal: RENEWAL }, channel: 'stable' },
    } } }),
  };
});

/** The A2A offering of the seller of the row at work. */
let a2aSeller = { name: '', ghii: '' };
vi.mock('../../src/services/a2a/offering.js', async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  findSellableOffering: async () => ({ ok: true, offering: {
    offeringId: `a2a-${a2aSeller.name}`, providerGhii: a2aSeller.ghii, providerOwner: a2aSeller.name, ext: `agentwork:${a2aSeller.name}/worker`,
    action: 'summarize', unit: 'money', title: 'Summarise', kind: 'agent-work', state: 'listed', surface: { kind: 'agent-work', agentName: 'worker', taskType: 'summarize' },
  } }),
  priceForForeignCaller: async () => ({ ok: true, price: { unit: 'money', amount: 5_000_000, currency: 'USD', requirements: { resource: 'https://node.test/x', description: 'Summarise' } } }),
}));

const { twoProviders, people, holdFirst, settledOrWaiting, NODE } = await import('./erasure-test-kit.js');
const { loadConfig } = await import('../../src/config.js');
const { setThisNodeId } = await import('../../src/utils/gaii.js');
const { eraseOwner } = await import('../../src/services/owner/erasure.js');
const { registerPaymentHandler } = await import('../../src/commerce/payment-handlers.js');
const { stripePaymentHandler } = await import('../../src/commerce/stripe-handler.js');
const { openStripeCheckout, stripeCheckoutHandler } = await import('../../src/commerce/stripe-checkout.js');
const { X402_HANDLER_ID } = await import('../../src/commerce/x402-facilitator.js');
const { registerSellableResolver } = await import('../../src/commerce/sellable-resolvers.js');
const { createSession, completeSession } = await import('../../src/commerce/session-service.js');
const { rememberCardPage } = await import('../../src/commerce/session-claim.js');
const { completeProductPurchase, openProductPurchase } = await import('../../src/commerce/product-sale.js');
const { completeGuestPurchase, openGuestPurchase } = await import('../../src/commerce/membership-guest.js');
const { completeGuestCheckout, createGuestCheckout } = await import('../../src/commerce/ucp-guest-checkout.js');
const { PLANS_KEY, allowRaisedPrice } = await import('../../src/commerce/subscriptions.js');
const { completeFromStripeCheckout } = await import('../../src/commerce/stripe-checkout-complete.js');
const { keepRenewalNote } = await import('../../src/commerce/renewal-notes.js');
const { settleLeftRenewals } = await import('../../src/commerce/renewal-left-charges.js');
const { putCarryPlan } = await import('../../src/services/app-members/members.js');
const { writeAppProducts } = await import('../../src/services/app-record/products.js');
const cat = await import('../../src/services/packages/sale/package-sale-catalogue.js');
const { completePlacePurchase, NS_PLACE_PURCHASE } = await import('../../src/services/packages/sale/package-place-purchase.js');
const { runAutoRenewals } = await import('../../src/services/packages/sale/package-renewals.js');
const { ForeignA2AHandler } = await import('../../src/services/a2a/foreign-handler.js');
const { publishPackage } = await import('../../src/services/datapackage/store.js');
const { putOffering } = await import('../../src/services/exchange/market.js');
const { completePartyPurchase, openPartyPurchase } = await import('../../src/services/exchange/party-buy.js');
const { resetVatSeedCache } = await import('../../src/services/finance/vat-codes.js');

type AimeatConfig = import('../../src/config.js').AimeatConfig;
type People = import('./erasure-test-kit.js').People;
type TestStorage = import('./erasure-test-kit.js').TestStorage;

requirePostgresWhenAsked('payment-beside-erasure');
const { names, storageOf } = twoProviders(['sqlite', ...(process.env.DATABASE_URL ? ['postgres-kysely'] : [])]);

const DAY = 86_400_000;
const PRICE = 5_000_000;
const SPT = 'com.stripe.spt';
const CARD_PAGE = 'com.stripe.checkout';
const at = (): string => new Date().toISOString();
const base = {
  ...loadConfig().config, nodeId: NODE, baseUrl: 'https://node.test', encryptionKey: null, commerceFeePercent: 10, burnRate: 0,
  registrationMode: 'open', testMoneyHandler: true, x402Enabled: true,
} as AimeatConfig;

/** The two stand-in rails: how many payments they hold, and how often they were asked to return one. */
const rail = { held: 0, asked: 0, returns: true };
const standIn = (id: string, currencies: string[], canReturn: boolean): PaymentHandler => ({
  id, title: 'stand-in', currencies,
  async collect(_ctx: unknown, a: { reference: string }) { rail.held++; await crossed('charge'); return { trackingCode: `pay_${a.reference}` }; },
  async findSaved() { await crossed('page'); return rail.held ? { trackingCode: 'pay_left' } : null; },
  async payout() { /* the seller has it already */ },
  async refund() {
    rail.asked++;
    if (!canReturn) return { outcome: 'not_possible', detail: 'An onchain transfer cannot be reversed.' };
    if (!rail.returns) return { outcome: 'failed', detail: 'The rail did not answer.' };
    rail.held--;
    return { outcome: 'refunded' };
  },
} as unknown as PaymentHandler);

interface World { s: TestStorage; p: People; config: AimeatConfig }
/** One path, ready to be paid: `pay` runs the request that collects, and `sold` says whether the sale is stored. */
interface Path { pay: () => Promise<unknown>; sold: () => Promise<boolean> }
interface PathRow {
  name: string;
  on: 'charge' | 'page';
  /** Whether the buyer has an account here. */
  localBuyer?: true;
  /** A rail that can never return a payment. */
  neverReturns?: true;
  /** What the operation answers when nothing crosses it is a refusal, and the payment goes back. */
  refuses?: true;
  /** Its delivery asks a service, which takes time after the payment: an account can be erased then too. */
  delivers?: true;
  /** Paid here with a test payment, which books no income. Its booking is the place package's (settleSessionlessSale). */
  noIncome?: true;
  open: (w: World) => Promise<Path>;
}

const put = async (s: TestStorage, ownerGaii: string, key: string, value: unknown): Promise<void> => {
  await s.setMemory({ key, ownerGaii, value: value as Record<string, unknown>, visibility: 'private', tags: [], ttlHours: null, version: 1, createdAt: at(), updatedAt: at() });
};
const valueOf = async (s: TestStorage, owner: string, key: string): Promise<Record<string, unknown> | null> => ((await s.getMemory(owner, key))?.value as Record<string, unknown> | undefined) ?? null;
const newestPage = (): string => [...stripe.pages.keys()].at(-1)!;

/** An app of the seller's, `<owner>/shop.html`. */
async function anApp({ s, p }: World): Promise<string> {
  const data = Buffer.from('<html><body>shop</body></html>');
  await s.createApp({
    ownerGaii: p.aliceGhii, ownerName: p.alice, filename: 'shop.html', versionNumber: 1,
    manifest: { name: 'shop', description: 'd', version: '1.0.0', author: p.alice, category: 'tool', tags: [] },
    mimeType: 'text/html', size: data.length, data, createdAt: at(),
  } as never);
  return `${p.alice}/shop.html`;
}

registerSellableResolver({
  kind: 'beside-thing',
  async resolve(_s, _c, ref) {
    const owner = String(ref.offer_id);
    return {
      kind: 'beside-thing', agentGaii: `${owner}@${NODE}`, agentName: owner, offerId: owner, title: 'A thing', sellerOwner: owner, sellerGhii: `${owner}@${NODE}`,
      unitPrice: PRICE, tollMorsels: 2, psp: { secretKey: 'sk_live_stand_in' }, async fulfill() { await crossed('delivery'); return { result: { got: 'thing' } }; },
    };
  },
});
registerSellableResolver({
  kind: 'offer',
  async resolve(_s, _c, ref) {
    const owner = String(ref.offer_id);
    return { kind: 'offer', agentGaii: `star#${owner}@${NODE}`, agentName: 'star', offerId: owner, title: 'A map', sellerOwner: owner, sellerGhii: `${owner}@${NODE}`, unitPrice: PRICE, tollMorsels: 0 };
  },
});

const aCheckout = ({ s, p, config }: World) => createSession(s, config, {
  buyerOwner: p.bob, buyerIdentity: p.bobGhii, currency: 'EUR', items: [{ kind: 'beside-thing', offer_id: p.alice }],
});
const checkoutSold = async ({ s, p }: World, id: string): Promise<boolean> => (await valueOf(s, p.bobGhii, `commerce.session.${id}`))?.status === 'completed'
  && !!(await valueOf(s, p.aliceGhii, `commerce.order.${id}`));

/** A paid product purchase of the seller's app, before the buyer comes back. */
async function aProductPage(w: World): Promise<{ app: string; id: string; page: string }> {
  const app = await anApp(w);
  expect(await writeAppProducts(w.s, { appId: app, open: true, by: w.p.aliceGhii, products: [{ id: 'card', title: 'A card', amount: PRICE, currency: 'EUR' }] })).toHaveProperty('products');
  const { purchase: id } = await openProductPurchase(w.s, w.config, { appRef: app, product: 'card', returnUrl: 'https://cards.test/' });
  const page = newestPage();
  stripe.payPage(page);
  return { app, id, page };
}
const productStatus = async ({ s }: World, id: string): Promise<unknown> => {
  const row = (await s.listAllMemoryByKeyShape('appprodpur.', '', { valueContains: id }))[0];
  return (row?.value as { status?: string } | undefined)?.status;
};

const PATHS: PathRow[] = [
  { name: 'a party buys a data package (party-buy)', on: 'charge', noIncome: true, async open({ s, p, config }) {
    expect((await publishPackage({ storage: s, config }, p.aliceGhii, {
      name: 'feed', changes: 'First.', visibility: 'private', resources: [{ name: 'items', rows: [{ id: 1 }], schema: 'infer' }],
    } as Parameters<typeof publishPackage>[2], { gaii: p.aliceGhii, kind: 'manual' })).ok).toBe(true);
    const offeringId = `off-${p.alice}`;
    await putOffering(s, {
      offeringId, providerGhii: p.aliceGhii, providerOwner: p.alice, kind: 'datapackage', ext: `datapkg:${p.alice}/feed`, action: 'read',
      surface: { kind: 'datapackage', ownerName: p.alice, packageName: 'feed', ifaceVersion: 1, model: 'per_read' },
      title: 'Feed', description: 'A table', unit: 'money', basePrice: 1_000_000, currency: 'EUR', plans: [], state: 'listed',
    } as unknown as Offering);
    const opened = await openPartyPurchase({ storage: s, config }, offeringId,
      { handler: 'test.money', reads: 5, party: { display_name: 'Buyer', kind: 'program', name: `buyer${randomUUID().slice(0, 8)}` } }, null);
    if (!opened.ok) throw new Error(`open: ${opened.code} ${opened.message}`);
    let done: { ok: boolean } | null = null;
    return {
      pay: async () => { done = await completePartyPurchase({ storage: s, config }, String(opened.purchase.id), { handler: 'test.money', instrument: 'card' }); return done; },
      sold: async () => done?.ok === true,
    };
  } },
  { name: 'a signed-in checkout paid by card (session-complete)', on: 'charge', localBuyer: true, delivers: true, async open(w) {
    const session = await aCheckout(w);
    return { pay: () => completeSession(w.s, w.config, session, SPT, 'pm_card'), sold: () => checkoutSold(w, session.id) };
  } },
  { name: 'a signed-in checkout paid on its card page (session-complete, collect-payment)', on: 'page', localBuyer: true, async open(w) {
    const opened = await aCheckout(w);
    const page = (await openStripeCheckout(w.config, opened, { secretKey: 'sk_live_stand_in' }, 'https://shop.test/back')).stripeSession;
    await rememberCardPage(w.s, opened, page);
    stripe.payPage(page);
    const session = (await valueOf(w.s, w.p.bobGhii, `commerce.session.${opened.id}`))!;
    return { pay: () => completeSession(w.s, w.config, session as never, CARD_PAGE, page), sold: () => checkoutSold(w, opened.id) };
  } },
  { name: 'a signed-in checkout completed by its card page\'s webhook (stripe-checkout-complete)', on: 'page', localBuyer: true, async open(w) {
    const opened = await aCheckout(w);
    const page = (await openStripeCheckout(w.config, opened, { secretKey: 'sk_live_stand_in' }, 'https://shop.test/back')).stripeSession;
    await rememberCardPage(w.s, opened, page);
    stripe.payPage(page);
    const event = { id: page, payment_status: 'paid', metadata: { aimeat_session: opened.id, aimeat_buyer: w.p.bobGhii, aimeat_node: NODE } };
    return { pay: () => completeFromStripeCheckout(w.s, w.config, w.p.aliceGhii, event), sold: () => checkoutSold(w, opened.id) };
  } },
  { name: 'a paid card page of a checkout that is refused (session-card-page)', on: 'page', localBuyer: true, refuses: true, async open(w) {
    const opened = await aCheckout(w);
    const page = (await openStripeCheckout(w.config, opened, { secretKey: 'sk_live_stand_in' }, 'https://shop.test/back')).stripeSession;
    await rememberCardPage(w.s, opened, page);
    stripe.payPage(page);
    const row = (await w.s.getMemory(w.p.bobGhii, `commerce.session.${opened.id}`))!;
    const session = { ...row.value as Record<string, unknown>, status: 'canceled' };
    await w.s.setMemory({ ...row, value: session, version: row.version + 1 });
    return { pay: () => completeSession(w.s, w.config, session as never, CARD_PAGE, page), sold: async () => false };
  } },
  { name: 'a product of an app (product-sale)', on: 'page', async open(w) {
    const { app, id, page } = await aProductPage(w);
    return { pay: () => completeProductPurchase(w.s, w.config, app, id, page), sold: async () => await productStatus(w, id) === 'paid' };
  } },
  { name: 'a product whose seller is deactivated (late-card-page)', on: 'page', refuses: true, async open(w) {
    const { app, id, page } = await aProductPage(w);
    await w.s.updateOwner(w.p.alice, { disabledAt: at() } as never);
    return { pay: () => completeProductPurchase(w.s, w.config, app, id, page), sold: async () => false };
  } },
  { name: 'a membership without an account (membership-guest)', on: 'page', async open(w) {
    const app = await anApp(w);
    await putCarryPlan(w.s, {
      appId: app, setBy: w.p.alice, roles: { member: [] }, terms: { member: { days: 30 } }, sale: { member: { amount: PRICE, currency: 'EUR', renews: false, stripePrices: [] } },
    } as never);
    const { purchase: id } = await openGuestPurchase(w.s, w.config, { appRef: app, role: 'member', email: `g${randomUUID().slice(0, 8)}@example.com`, returnUrl: 'https://node.test/back' });
    const page = newestPage();
    stripe.payPage(page);
    return {
      pay: () => completeGuestPurchase(w.s, w.config, id, page),
      sold: async () => (await valueOf(w.s, 'app-member-purchase', `appmempur.${id}`))?.status === 'delivered',
    };
  } },
  { name: 'a package for a place (package-place-purchase)', on: 'page', delivers: true, async open(w) {
    const group = await onSale(w);
    const id = `pp_${randomUUID().replace(/-/g, '').slice(0, 24)}`;
    const node = `aimeat-place-${id.slice(3, 9)}-a`;
    const p = {
      id, repository: REPO, groupId: group, act: 'buy', node: { node_id: node, url: `https://${node}.example`, public_key: 'AAAA' }, buyer: `place.${node}`,
      by: 'erin', title: 'Kit', amount: PRICE, currency: 'EUR', autoRenew: false, status: 'open', cardPages: [] as string[], createdAt: at(), expiresAt: new Date(Date.now() + 3_600_000).toISOString(),
    };
    const page = (await openStripeCheckout(w.config, { id, total: PRICE, currency: 'EUR', buyerGhii: `place:${node}`, items: [{ title: 'Kit', quantity: 1 }], status: 'open', updatedAt: p.createdAt, expiresAt: p.expiresAt } as never, { secretKey: 'sk_live_stand_in' }, 'https://node.test/back')).stripeSession;
    p.cardPages = [page];
    await put(w.s, NS_PLACE_PURCHASE, `pp.${id}`, p);
    stripe.payPage(page);
    return {
      pay: () => completePlacePurchase(w.s, w.config, id, page, { peers: new Map() }),
      sold: async () => (await valueOf(w.s, NS_PLACE_PURCHASE, `pp.${id}`))?.status === 'delivered' && !!(await valueOf(w.s, w.p.aliceGhii, `commerce.order.${id}`)),
    };
  } },
  { name: 'the renewal of a package (package-renewals)', on: 'charge', localBuyer: true, delivers: true, async open(w) {
    const { s, p, config } = w;
    const group = await onSale(w);
    const home = `aimeat-home-${p.bob}-a`;
    await cat.claimNodeHolder(s, REPO, group, home, p.bob);
    await cat.putSubscription(s, {
      repository: REPO, group_id: group, node_id: home, buyer: p.bob, terms_id: 't1', renewal: RENEWAL, updates_until: new Date(Date.now() + DAY).toISOString(), auto_renew: true,
      payment: { handler: SPT, customer: 'cus_bob', payment_method: 'pm_bob' }, last_order: 'cs_bob', createdAt: at(), updatedAt: at(),
    });
    const renew = async () => (await runAutoRenewals({ storage: s, config, peers: new Map() })).find(o => o.buyer === p.bob);
    return { pay: renew, sold: async () => Date.parse((await cat.subscriptionFor(s, p.bob, REPO, group, home))?.updates_until ?? at()) > Date.now() + 20 * DAY };
  } },
  { name: 'the renewal of a subscription (subscriptions)', on: 'charge', localBuyer: true, async open({ s, p, config }) {
    const ext = `studio${p.alice}`;
    await s.createExtension({
      name: ext, version: '1.0.0', description: 'fixture', author: p.alice, status: 'active', requiredApis: [], actions: [], config: {}, limits: { memoryMb: 16, timeoutMs: 1000, maxApiCalls: 1 },
      federation: { advertise: false, capabilities: [] }, installedBy: p.alice, installedAt: at(),
    } as never);
    await put(s, `ext:${ext}`, PLANS_KEY, { plans: [{ id: 'monthly', title: 'Monthly', amount: PRICE, currency: 'EUR', period_days: 30 }] });
    const period = new Date(Date.now() + DAY).toISOString();
    await put(s, p.bobGhii, `commerce.subscription.${ext}.monthly`, {
      ext, plan: 'monthly', title: 'Monthly', seller_ghii: p.aliceGhii, buyer_ghii: p.bobGhii, amount: PRICE, currency: 'EUR', period_days: 30, started_at: new Date(Date.now() - 28 * DAY).toISOString(),
      active_until: period, auto_renew: true, kept_payment: { handler: SPT, customer: 'cus_bob', payment_method: 'pm_bob' }, updated_at: at(),
    });
    return {
      pay: () => allowRaisedPrice(s, config, p.bobGhii, { ext, plan: 'monthly', period, amount: PRICE, currency: 'EUR' }),
      sold: async () => Date.parse(String((await valueOf(s, p.bobGhii, `commerce.subscription.${ext}.monthly`))?.active_until ?? at())) > Date.now() + 20 * DAY,
    };
  } },
  { name: 'a renewal charge a stopped server left behind (renewal-left-charges)', on: 'page', localBuyer: true, refuses: true, async open({ s, p, config }) {
    const reference = `subrenew:${p.bobGhii}:studio:monthly:2026-12-01`;
    await keepRenewalNote(s, {
      by: 'subscription', reference, buyer_ghii: p.bobGhii, buyer_in_reference: p.bobGhii, seller_ghii: p.aliceGhii, handler: 'test.money', amount: PRICE, currency: 'EUR',
      period_days: 30, title: 'Monthly', of: { ext: 'studio', plan: 'monthly' }, at: at(),
    });
    rail.held = 1;
    const hooks = {
      stillDue: async (n: { reference: string }) => n.reference !== reference, given: async () => false, closed: async () => {}, link: () => '/v1/profile',
      notReturned: () => ({ type: 'subscription_renewal_not_recorded', title: 'Not returned', body: 'Not returned.' }),
    };
    return { pay: () => settleLeftRenewals({ storage: s, config }, 'subscription', hooks as never, Date.now() + 2 * 3_600_000), sold: async () => false };
  } },
  { name: 'a shopping platform\'s guest checkout (ucp-guest-checkout)', on: 'charge', async open({ s, p, config }) {
    const profileUrl = `https://platform-${p.alice}.example/ucp.json`;
    const session = await createGuestCheckout(s, config, {
      profileUrl, lineItems: [{ item: { id: `offer:${p.star}:${p.alice}` }, quantity: 1 }], buyer: { email: 'erin@example.com' }, currency: 'EUR',
    });
    const card = { instruments: [{ selected: true, credential: { type: 'stripe_payment_token', token: 'spt_erin1234' } }] };
    return {
      pay: () => completeGuestCheckout(s, config, session.id, profileUrl, card),
      sold: async () => (await s.listMemory(p.aliceGhii, { prefix: 'commerce.order.' })).length === 1,
    };
  } },
  { name: 'work an agent of another node pays for (a2a foreign-handler)', on: 'charge', neverReturns: true, noIncome: true, async open({ s, p, config }) {
    a2aSeller = { name: p.alice, ghii: p.aliceGhii };
    const agent = { owner: p.alice, name: 'worker', gaii: `worker#${p.aliceGhii}` };
    const peer = {
      gaii: `scout#${p.bob}@far.example`, keyX: 'x', kid: 'k', cardUri: 'https://far.example/card', jwksUri: 'https://far.example/jwks', displayName: 'scout', firstSeenAt: '', lastSeenAt: '', keyHost: 'far.example', hostIsNode: true,
    } as ForeignPeer;
    const send = (header?: string, taskId?: string) => new ForeignA2AHandler(s, config, agent as never, peer, {} as never, { header } as never).sendMessage({
      message: { messageId: randomUUID(), role: 'ROLE_USER', ...(taskId ? { taskId } : {}), parts: [{ content: { $case: 'text', value: 'Summarise this.' } }] },
    } as never, {} as never) as Promise<{ id: string }>;
    const { id } = await send();
    const proof = Buffer.from(JSON.stringify({
      x402Version: 1, scheme: 'exact', network: 'base-sepolia', payload: { signature: '0x00', authorization: { nonce: randomUUID(), from: '0x1', to: '0x2', value: String(PRICE) } },
    })).toString('base64');
    return { pay: () => send(proof, id), sold: async () => Number((await valueOf(s, 'exchange-work', `xwork.${id}`))?.chargedUnits ?? 0) === PRICE };
  } },
];

/** A package the seller sells on this node's catalogue. */
async function onSale({ s, p }: World): Promise<string> {
  const group = `kit${p.alice}::vendor`;
  expect(await cat.setCatalogueEntry(s, { owner: p.alice }, {
    repository: REPO, group_id: group, price: { amount: PRICE, currency: 'EUR' }, renewal: RENEWAL, seller_of_record: p.alice, state: 'on_sale',
  })).toHaveProperty('entry');
  await cat.recordReview(s, REPO, group, { version: '1.0.0', capabilities_hash: 'h1', at: at(), by: 'op' });
  return group;
}

/** Everything the next person to register the name would find: records, events, vouchers, ledger rows. */
async function leftUnder(s: TestStorage, ghii: string): Promise<string[]> {
  return [
    ...(await s.listMemory(ghii)).map(r => `record ${r.key}`),
    ...(await s.listAccountEvents({ ownerGhii: ghii, limit: 50 } as never)).map(e => `event ${e.kind}`),
    ...(await s.listVouchers({ ownerGhii: ghii } as never)).map(v => `voucher ${v.description}`),
    ...(await s.getTransactions(ghii)).map(t => `ledger ${t.type}`),
  ];
}
/** The commerce records of others that name the erased person. */
const namedIn = async (s: TestStorage, ghii: string): Promise<string[]> =>
  (await s.listAllMemoryByKeyShape('commerce.', '', { valueContains: ghii })).map(r => `${r.ownerGaii} ${r.key}`);
/** For what a request writes after its answer. */
const settle = () => new Promise(r => setTimeout(r, 80));

describe.each(names)('an account erased while its payment is collected, %s', (which) => {
  let w: World;
  let operator = '';
  const erase = (name: string) => eraseOwner(w.s, NODE, name, w.config, { legalConsent: { confirmed: true } } as never);

  beforeEach(async () => {
    setThisNodeId(NODE);
    resetVatSeedCache();
    stripe.reset();
    during = null; told.length = 0;
    Object.assign(rail, { held: 0, asked: 0, returns: true });
    const s = storageOf(which);
    const p = await people(s);
    operator = `aaop${randomUUID().slice(0, 8)}`;
    await s.createOwner({ name: operator, displayName: operator, publicKey: 'pk', roles: ['owner', 'operator'], createdAt: at() });
    await s.createGHII({ ghii: `${operator}@${NODE}`, username: operator, nodeId: NODE, ownerName: operator, displayName: operator, verificationLevel: 0, totpEnabled: false, createdAt: at(), updatedAt: at() });
    w = { s, p, config: { ...base, operatorFeeAccount: operator } as AimeatConfig };
    for (const ghii of [p.aliceGhii, p.bobGhii]) await s.creditBalance(ghii, 100);
    await put(s, p.aliceGhii, 'commerce.psp', { provider: 'stripe', secretKey: 'sk_live_stand_in' });
    registerPaymentHandler(stripePaymentHandler(w.config));
    registerPaymentHandler(stripeCheckoutHandler(w.config));
    registerPaymentHandler(standIn('test.money', ['EUR'], true));
    registerPaymentHandler(standIn(X402_HANDLER_ID, ['USD'], false));
  });
  afterEach(async () => {
    await settle();
    await w.s.updateOwner(operator, { roles: ['owner'] } as never);
    for (const name of [w.p.alice, w.p.bob, operator]) if (await w.s.getOwner(name)) await erase(name);
    setThisNodeId(null);
  });

  /** What the buyers paid and did not get back, in payments. */
  const held = (): number => stripe.held() / 500 + rail.held;
  const refundsAsked = (): number => stripe.calls.filter(c => c.method === 'POST' && c.path === 'refunds').length + rail.asked;

  it.each(PATHS)('$name: with no erasure it ends as before', async (row) => {
    const path = await row.open(w);
    const answer = await path.pay().catch((e: unknown) => e);
    await settle();
    expect(await path.sold(), JSON.stringify(answer)).toBe(!row.refuses);
    expect(held()).toBe(row.refuses ? 0 : 1);
    expect(told).toEqual([]);
  }, 60_000);

  const rows = PATHS.flatMap(path => [
    ...(path.neverReturns ? [] : [{ path, who: 'seller' as const, returns: true }]),
    { path, who: 'seller' as const, returns: false },
    ...(path.localBuyer ? [{ path, who: 'buyer' as const, returns: true }, { path, who: 'buyer' as const, returns: false }] : []),
  ]).flatMap(r => [{ ...r, moment: r.path.on as Moment }, ...(r.path.delivers ? [{ ...r, moment: 'delivery' as const }] : [])])
    .map(r => ({ ...r, what: r.path.name, when: r.moment === 'delivery' ? ' while it is delivered' : '', how: r.returns ? 'the payment goes back once' : 'a payment that cannot go back is told to the operator once' }));

  it.each(rows)('$what: the $who is erased$when, $how', async ({ path: row, who, returns, moment }) => {
    const path = await row.open(w);
    if (!returns) { rail.returns = false; stripe.failures.push({ match: /^POST refunds$/, how: 'refuse', times: 99 }); }
    const gone = who === 'seller' ? w.p.alice : w.p.bob;
    let erased = false;
    during = { on: moment, work: async () => { await erase(gone); erased = true; } };
    const answer = await path.pay().then(a => JSON.stringify(a), (e: { code?: string; message?: string }) => `${e.code} ${e.message}`);
    await settle();
    expect(erased).toBe(true);
    expect(await path.sold()).toBe(false);
    expect({ held: held(), told: told.length, left: await leftUnder(w.s, `${gone}@${NODE}`), named: await namedIn(w.s, `${gone}@${NODE}`) }, answer)
      .toEqual({ held: returns ? 0 : 1, told: returns ? 0 : 1, left: [], named: [] });
    if (returns) expect(refundsAsked()).toBe(1);
    // The operator finds the payment at the provider by its reference.
    else expect(told[0]).toMatch(/pi_\d+|pay_/);
    expect(answer).not.toMatch(/PURCHASE_BUSY|checkout_locked|"already":true/);
  }, 60_000);

  // The income is written with the sale, so an erasure that starts then waits for the sale and takes the name
  // out of the row too. Before, it was written after the commit and stayed under the freed name.
  it.each(PATHS.filter(row => !row.refuses && !row.noIncome))('$name: the seller is erased while the income is booked, and no income or fee row keeps the name', async (row) => {
    const path = await row.open(w);
    const booking = holdFirst(w.s, 'listVouchers', 'before', a => !!(a[0] as { trackingCode?: string }).trackingCode);
    const booked = vi.spyOn(w.s, 'createVoucher');
    let vouchers: string[];
    try {
      const paying = path.pay().catch((e: unknown) => e);
      await Promise.race([booking.began, paying.then(() => { throw new Error('no income was booked'); })]);
      const erased = erase(w.p.alice);
      await settledOrWaiting(erased);
      booking.release();
      await Promise.all([paying, erased]);
      await settle();
      vouchers = booked.mock.calls.map(c => c[0].id);
    } finally {
      // A test that ends early leaves no call waiting: the next one uses the same storage.
      booking.release();
      booking.restore();
      booked.mockRestore();
    }
    expect((await leftUnder(w.s, w.p.aliceGhii)).filter(r => r.startsWith('voucher') || r.startsWith('record'))).toEqual([]);
    expect((await namedIn(w.s, w.p.aliceGhii)).filter(r => r.includes('commerce.platform-fee.'))).toEqual([]);
    // The row is there, as the books of an erased account are: under a pseudonym.
    expect(vouchers).toHaveLength(1);
    expect((await w.s.getVoucher(vouchers[0]!))?.ownerGhii).toMatch(/^erased/);
    expect(held(), 'the sale stands').toBe(1);
  }, 60_000);

  it('a party purchase another request finished and refunded before its record went is not refunded again', async () => {
    const row = PATHS[0]!;
    const path = await row.open(w);
    const realNow = Date.now;
    let second = '';
    let askedBySecond = 0;
    during = { on: 'charge', work: async () => {
      // The first request's claim lapses, a second request collects the same payment, cannot deliver and returns it.
      vi.spyOn(Date, 'now').mockImplementation(() => realNow() + 11 * 60_000);
      vi.spyOn(w.s, 'createConsent').mockRejectedValueOnce(new Error('the disk is full'));
      second = JSON.stringify(await path.pay());
      askedBySecond = rail.asked;
      await erase(w.p.alice);
    } };
    try { await path.pay(); } finally { vi.restoreAllMocks(); }
    expect(second).toContain('the payment was refunded');
    expect(askedBySecond).toBe(1);
    expect(rail.asked).toBe(1);
    expect(told).toHaveLength(1);
    expect(await leftUnder(w.s, w.p.aliceGhii)).toEqual([]);
  }, 60_000);
});
