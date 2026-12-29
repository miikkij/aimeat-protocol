/**
 * @file src/commerce/product-sale.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description One product of an app sold once, to a buyer who needs no account: the purchase, its
 *   payment on the app owner's own Stripe, and the question an app asks afterwards: is this paid.
 *
 *   1. openProductPurchase (POST /v1/apps/:owner/:filename/purchases): the buyer names a product of
 *      the app (services/app-record/products.ts) and, when the payment is for one thing, that thing (`ref`).
 *      The node keeps a purchase record and opens Stripe's own card page on the owner's Stripe
 *      account for exactly the product's price. The page returns to the address the app gave, so the
 *      buyer comes back to the app that sold.
 *   2. completeProductPurchase: when the buyer comes back (POST …/purchases/:id/complete with the
 *      Stripe session id) or, when they never do, from the seller's webhook
 *      (stripe-checkout-complete.ts). The payment is read back from Stripe by the card page handler's
 *      collect: paid, for this purchase, in this amount. Nothing the caller sends says it was paid.
 *   3. readProductPurchase and useProductPurchase: the purchase id is what the buyer holds. Whoever
 *      holds it reads the purchase and binds its things, so a link that carries it can be given to
 *      somebody else (a gift). One payment covers `uses` things; each is named by a `ref` the app
 *      chooses, the same ref again keeps its place, and a ref past the last place is refused.
 *
 *   TEST AND LIVE. A purchase paid in Stripe's test mode, or on the test money rail, is marked
 *   `test`. It reads as paid only while the seller's own key is a test key (or the node runs the
 *   test money rail and the seller has no key). The day the seller stores a live key, every test
 *   purchase stops opening anything, with no step for the app to forget.
 *
 *   A REFUND ENDS IT. The seller's `charge.refunded` ends the purchase the payment made
 *   (endProductPurchasesByCharge).
 *
 *   THE RECORD. Platform namespace `app-product-purchase`, key
 *   `appprodpur.<app key segment>.<purchase id>`, private. It holds no name and no address: the
 *   buyer is whoever holds the id.
 *
 *   LIFECYCLE. sweepProductPurchases (the hourly member sweep) deletes an open purchase after 23
 *   hours, a refunded one after 30 days and a paid one 30 days after its right ended. A paid
 *   purchase with no end stays until the app or its author's account is removed
 *   (deleteProductPurchasesOfApp, eraseProductPurchasesOf).
 * @structure NS_PRODUCT_PURCHASE · ProductPurchase · PurchaseView · isProductPurchaseId ·
 *   appOfProductBuyer · openProductPurchase · completeProductPurchase · hasProductPurchase · readProductPurchase ·
 *   useProductPurchase · purchasesForCall · listProductPurchases · endProductPurchasesByCharge ·
 *   sweepProductPurchases · deleteProductPurchasesOfApp · eraseProductPurchasesOf
 * @version-history
 *   2026-12-29 — sweepProductPurchases deletes for good, not to the bin (security review portion 92, part K).
 *   2026-12-26 — The seller's income is written with the paid mark, while the seller's account stands
 *     (security review portion U3).
 *   2026-12-26 — hasProductPurchase(), for the routes of an app closed to new sales.
 *   2026-12-25 — Imports sellerKeyMode from psp-secrets.ts, where it moved.
 *   2026-12-25 — The purchases are read by the last row of each page: a purchase deleted meanwhile left another
 *     one out, so a refund or a seller's erasure missed it (security review portion 59, F-bc9dc1a667).
 *   2026-12-25 — A payment made while the seller's account was erased goes back, or the operator is told;
 *     it was answered as a purchase paid already.
 *   2026-12-22 — A paid product books the seller's income (sale-income.ts).
 *   2026-12-22 — A deactivated seller opens no purchase, and a page paid after that goes back; a refund ends
 *     a purchase of an app that moved to another owner; the seller's feed names the sale (security review
 *     portion 34, F-c8c06bc260, F-6a0a95e1f2, coherence C10). The test payment rule is in
 *     commerce/seller-money-mode.ts, shared with a membership, a plan and an account's package (C4).
 *   2026-12-17 — A card page paid while it was open and brought back after the purchase's day is marked paid
 *     (commerce/late-card-page.ts, the party purchase's rule); it was refused as expired with the money kept.
 *     An open purchase with a card page is swept three days after its day (secaudit portion 28, coherence C1).
 *   2026-12-16 — A purchase of a product of an app the operator hid is refused 404 APP_NOT_FOUND
 *     (services/app-access/purchase-gate.ts appSaleRefused); a purchase opened before the hide is completed as
 *     before (security review portion 22, C2, F-8caf6a103a).
 *   2026-12-13 — productPurchasesOf: what eraseProductPurchasesOf deletes, for the account's data export.
 *   2026-12-08 — An app in operator custody opens no purchase: 423 APP_IN_CUSTODY.
 *   2026-12-08 — A purchase is read under the app's former names too, when the app moved to another
 *     owner: the receipt stays where the sale wrote it and still opens the app (findPurchase).
 *   2026-12-07 — The not-found answer names the app as sent (appNotFoundMessage; wish-app-name-without-html-close-it-for-good-every-input-a-covera).
 *   v1.0.1 — 2026-12-03 — sellerInTestMode reads sellerMoneyMode, the rule the products' `mode` and an
 *     EXCHANGE offering's detail share.
 *   v1.0.0 — 2026-12-01 — Initial (wish-stripe-maksujen-nopea-k-ytt-notto-sovelluksiin-maksupohja-ja).
 */
import { randomUUID } from 'node:crypto';
import type { AimeatConfig } from '../config.js';
import type { Storage } from '../storage/interface.js';
import { listAllMemoryPages } from '../storage/memory-pages.js';
import type { CheckoutSessionRecord } from './types.js';
import { CommerceError } from './errors.js';
import { getPaymentHandler } from './payment-handlers.js';
import { STRIPE_CHECKOUT_HANDLER_ID, openStripeCheckout } from './stripe-checkout.js';
import { TEST_MONEY_HANDLER_ID } from './test-money-handler.js';
import { sellerKeyMode } from './psp-secrets.js';
import { latePurchase, expiredAfterCollect, openPurchaseStale, refuseAfterPaidPage } from './late-card-page.js';
import { refusePaymentWithNoSale } from './undelivered-payment.js';
import { paymentAccounts } from './payment-accounts.js';
import { sellerMaySell, requireSellerOpen } from './seller-open.js';
import { writeSaleIncome } from './sale-income.js';
import { emitChange } from '../services/event-bus.js';
import { testPaymentCounts, isTestPayment, testRailRefusal } from './seller-money-mode.js';
import { recordAccountEvent } from '../services/account/events.js';
import { readAppProducts, type AppProduct } from '../services/app-record/products.js';
import { resolveOwnerAppRef, appDisplayName, appNotFoundMessage } from '../services/app-record/app-ref.js';
import { appKeySegment, equalAppId, canonicalAppId } from '../services/app-record/record-keys.js';
import { formerRefsOf } from '../services/app-rights/former-names.js';
import { appInCustody, APP_IN_CUSTODY, APP_IN_CUSTODY_MESSAGE } from '../services/app-record/custody-gate.js';
import { updateRecord, UNCHANGED } from '../services/record-cas.js';
import { appSaleRefused } from '../services/app-access/purchase-gate.js';
import { resolveGhii } from '../utils/ghii-resolver.js';
import { localAccountName } from '../utils/gaii.js';
import { logger } from '../utils/logger.js';

export const NS_PRODUCT_PURCHASE = 'app-product-purchase';
const KEY_PREFIX = 'appprodpur.';
// Under a day: Stripe refuses a card page whose expiry is 24 hours or more from its creation.
const OPEN_MS = 23 * 3_600_000;
const KEEP_ENDED_MS = 30 * 86_400_000;
const DAY_MS = 86_400_000;
/** What `aimeat_buyer` says in the card page's metadata: the app the purchase belongs to. */
const BUYER_PREFIX = 'guest:app-product:';
const OWNER_RE = /^[A-Za-z0-9_-]{1,60}$/;
const FILENAME_RE = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,99}$/;
/** A thing a payment is for, as the app names it: printable, no spaces, at most 200 characters. */
const REF_RE = /^[\x21-\x7e]{1,200}$/;

export interface ProductPurchase {
  id: string;
  appId: string;
  product: string;
  title: string;
  amount: number;
  currency: string;
  uses: number;
  /** The things this payment covers so far, in the order they were bound. */
  refs: string[];
  status: 'open' | 'paid' | 'refunded';
  /** The Stripe card pages the node opened for this purchase; only these complete it. */
  cardPages: string[];
  /** Paid in Stripe's test mode or on the test money rail. */
  test?: boolean;
  trackingCode?: string;
  validDays?: number;
  createdAt: string;
  /** Until when an open purchase can be paid. */
  expiresAt: string;
  paidAt?: string;
  /** When the right ends; absent when it has no end. */
  validUntil?: string;
  refundedAt?: string;
}

/** The purchase as its holder and the app read it. */
export interface PurchaseView {
  purchase: string;
  product: string;
  title: string;
  /** Paid, not refunded, not past its end, and not a test payment on a live seller. */
  paid: boolean;
  /** Why it is not paid, when it is not: OPEN, REFUNDED, EXPIRED or TEST_PURCHASE. */
  reason?: 'OPEN' | 'REFUNDED' | 'EXPIRED' | 'TEST_PURCHASE';
  test: boolean;
  uses: number;
  uses_left: number;
  refs: string[];
  paid_at: string | null;
  valid_until: string | null;
}

export const isProductPurchaseId = (id: string): boolean => /^ap_[a-f0-9]{24}$/.test(id);
const keyOf = (appId: string, id: string) => `${KEY_PREFIX}${appKeySegment(appId)}.${id}`;
const prefixOf = (appId: string) => `${KEY_PREFIX}${appKeySegment(appId)}.`;
const parse = (v: unknown): ProductPurchase | null => {
  const p = v as ProductPurchase | undefined;
  return p && typeof p.id === 'string' && typeof p.appId === 'string' && Array.isArray(p.refs) ? p : null;
};

/** The app a card page's `aimeat_buyer` names, for the webhook; null when it names none. */
export function appOfProductBuyer(buyer: string): string | null {
  return buyer.startsWith(BUYER_PREFIX) ? buyer.slice(BUYER_PREFIX.length) : null;
}

interface SoldProduct { appId: string; owner: string; filename: string; sellerGhii: string; product: AppProduct; open: boolean }

/** The app and its product as the sale reads them, or the refusal that names what is missing. */
async function readSoldProduct(storage: Storage, config: AimeatConfig, appRef: string, productId: string): Promise<SoldProduct> {
  const resolved = await resolveOwnerAppRef(storage, String(appRef ?? ''));
  const slash = resolved.indexOf('/');
  const owner = slash > 0 ? resolved.slice(0, slash) : '';
  const filename = slash > 0 ? resolved.slice(slash + 1) : '';
  if (!OWNER_RE.test(owner) || !FILENAME_RE.test(filename)) throw new CommerceError('APP_NOT_FOUND', 404, appNotFoundMessage(String(appRef ?? '')));
  const sellerGhii = await resolveGhii(storage, owner, config);
  // An app the operator hid opens no new sale, and answers as a missing one (services/app-access/purchase-gate.ts).
  const app = await storage.getApp(sellerGhii, filename);
  if (!app || appSaleRefused(app)) throw new CommerceError('APP_NOT_FOUND', 404, `No app ${owner}/${filename} on this node.`);
  const appId = `${owner}/${filename}`;
  const declared = await readAppProducts(storage, appId);
  const product = declared?.products.find(p => p.id === productId);
  if (!declared || !product) {
    throw new CommerceError('PRODUCT_NOT_FOUND', 404, `${appDisplayName(filename)} sells no product "${String(productId).slice(0, 40)}".`);
  }
  return { appId, owner, filename, sellerGhii, product, open: declared.open };
}

/** The purchase as Stripe's card page reads a checkout: the amount, the title, the metadata. */
function asCheckout(p: ProductPurchase): CheckoutSessionRecord {
  return {
    id: p.id, status: 'open', total: p.amount, currency: p.currency, buyerGhii: `${BUYER_PREFIX}${canonicalAppId(p.appId)}`,
    items: [{ kind: 'app-product', agent: p.appId, offerId: p.product, quantity: 1, title: p.title, unitPrice: p.amount }],
    expiresAt: p.expiresAt, updatedAt: p.createdAt, createdAt: p.createdAt,
  } as unknown as CheckoutSessionRecord;
}

function record(p: ProductPurchase) {
  const now = new Date().toISOString();
  return {
    key: keyOf(p.appId, p.id), ownerGaii: NS_PRODUCT_PURCHASE, value: p as unknown as Record<string, unknown>, visibility: 'private' as const,
    tags: ['app-product'], ttlHours: null, version: 1, createdAt: now, updatedAt: now,
  };
}

function view(p: ProductPurchase, sellerTest: boolean, now = Date.now()): PurchaseView {
  const reason: PurchaseView['reason'] = p.status === 'open' ? 'OPEN'
    : p.status === 'refunded' ? 'REFUNDED'
      : p.validUntil && Date.parse(p.validUntil) < now ? 'EXPIRED'
        : p.test && !sellerTest ? 'TEST_PURCHASE' : undefined;
  return {
    purchase: p.id, product: p.product, title: p.title, paid: !reason, ...(reason ? { reason } : {}),
    test: !!p.test, uses: p.uses, uses_left: Math.max(0, p.uses - p.refs.length), refs: [...p.refs],
    paid_at: p.paidAt ?? null, valid_until: p.validUntil ?? null,
  };
}

async function sellerPsp(storage: Storage, sellerGhii: string): Promise<unknown> {
  return (await storage.getMemory(sellerGhii, 'commerce.psp'))?.value ?? undefined;
}

/**
 * Open the purchase and its card page. `returnUrl` is where the buyer comes back, with
 * `aimeat_checkout=<purchase id>&stripe_session=<cs id>` after paying and `cancelled=1` when they
 * gave up. `ref` names the one thing the payment is for; a pack leaves it out and binds later.
 */
export async function openProductPurchase(
  storage: Storage, config: AimeatConfig,
  a: { appRef: string; product: string; ref?: string; email?: string; returnUrl: string },
): Promise<{ purchase: string; url: string | null; testMoney?: true }> {
  const sold = await readSoldProduct(storage, config, a.appRef, a.product);
  if (!sold.open) throw new CommerceError('SALE_NOT_OPEN', 409, `${appDisplayName(sold.filename)} has not opened its sale yet.`);
  if (await appInCustody(storage, config.nodeId, sold.appId)) throw new CommerceError(APP_IN_CUSTODY, 423, APP_IN_CUSTODY_MESSAGE);
  // A deactivated seller opens no sale (commerce/seller-open.ts). What was bought before stays open to its holder.
  await requireSellerOpen(storage, sold.sellerGhii, { what: appDisplayName(sold.filename) });
  if (a.ref !== undefined && !REF_RE.test(a.ref)) throw new CommerceError('INVALID_INPUT', 400, 'ref must be 1 to 200 printable characters with no space.');
  const email = typeof a.email === 'string' ? a.email.trim() : '';
  const now = new Date();
  const p: ProductPurchase = {
    id: `ap_${randomUUID().replace(/-/g, '').slice(0, 24)}`, appId: sold.appId, product: sold.product.id,
    title: `${appDisplayName(sold.filename)} · ${sold.product.title}`.slice(0, 250),
    amount: sold.product.amount, currency: sold.product.currency, uses: sold.product.uses,
    refs: a.ref !== undefined ? [a.ref] : [], status: 'open', cardPages: [],
    ...(sold.product.validDays ? { validDays: sold.product.validDays } : {}),
    createdAt: now.toISOString(), expiresAt: new Date(now.getTime() + OPEN_MS).toISOString(),
  };
  const psp = await sellerPsp(storage, sold.sellerGhii);
  // The test money rail, where the node runs it, needs no card page: completion names the handler.
  if (sellerKeyMode(config, psp) === 'none' && getPaymentHandler(TEST_MONEY_HANDLER_ID)) {
    await storage.setMemory(record(p));
    return { purchase: p.id, url: null, testMoney: true };
  }
  // The address only fills in the card page; the purchase record keeps none.
  const page = await openStripeCheckout(config, asCheckout(p), psp, a.returnUrl, email ? { customerEmail: email.slice(0, 254) } : {});
  p.cardPages = [page.stripeSession];
  await storage.setMemory(record(p));
  return { purchase: p.id, url: page.url };
}

/**
 * Collect a purchase and mark it paid. `instrument` is the Stripe session id (`cs_…`), or, on a
 * node running the test money rail, that rail's instrument. Paid already: answered as such, nothing
 * charged again. `sellerGhii`, when the seller's webhook calls, must be the app's owner.
 */
export async function completeProductPurchase(
  storage: Storage, config: AimeatConfig, appRef: string, id: string, instrument: unknown, opts: { handler?: string; sellerGhii?: string } = {},
): Promise<{ already: boolean; view: PurchaseView }> {
  const notFound = () => new CommerceError('NOT_FOUND', 404, 'No such purchase.');
  if (!isProductPurchaseId(id)) throw notFound();
  const appId = await resolveOwnerAppRef(storage, String(appRef ?? ''));
  const p = parse((await storage.getMemory(NS_PRODUCT_PURCHASE, keyOf(appId, id)))?.value);
  if (!p || !equalAppId(p.appId, appId)) throw notFound();
  const sellerGhii = await resolveGhii(storage, p.appId.split('/')[0] ?? '', config);
  if (opts.sellerGhii && opts.sellerGhii !== sellerGhii) throw notFound();
  const psp = await sellerPsp(storage, sellerGhii);
  if (p.status !== 'open') return { already: true, view: view(p, testPaymentCounts(config, psp)) };
  const expired = () => new CommerceError('PURCHASE_EXPIRED', 409, 'This purchase was opened more than a day ago. Start it again.');
  const handlerId = opts.handler === TEST_MONEY_HANDLER_ID ? TEST_MONEY_HANDLER_ID : STRIPE_CHECKOUT_HANDLER_ID;
  // Past its day, a card page paid while it was open is still marked paid (commerce/late-card-page.ts).
  const late = latePurchase(p.expiresAt, handlerId);
  if (late.refuse) throw expired();
  const handler = getPaymentHandler(handlerId);
  if (!handler) throw new CommerceError('UNKNOWN_PAYMENT_HANDLER', 422, `Payment handler not available on this node: ${handlerId}`);
  if (handlerId === STRIPE_CHECKOUT_HANDLER_ID && !(typeof instrument === 'string' && p.cardPages.includes(instrument))) {
    throw new CommerceError('PAYMENT_MISMATCH', 409, 'That card payment was not made for this purchase.');
  }
  // The test money rail stands in for a card only for a seller with no key of their own.
  const wrongRail = testRailRefusal(config, { handler: handlerId, psp });
  if (wrongRail) throw wrongRail;
  const owner = localAccountName(sellerGhii);
  const buyerRef = `${BUYER_PREFIX}${canonicalAppId(p.appId)}`;
  const ctx = { config, storage, accounts: await paymentAccounts(storage, [sellerGhii]) };
  // The seller's account was deactivated after the page was opened: a payment made on it goes back.
  const closed = await sellerMaySell(storage, sellerGhii, { what: p.title, paid: handlerId === STRIPE_CHECKOUT_HANDLER_ID });
  if (closed) {
    return refuseAfterPaidPage(ctx, {
      purchase: { id: p.id, amount: p.amount, currency: p.currency, title: p.title, cardPages: p.cardPages },
      instrument, buyerRef, seller: { ghii: sellerGhii, owner, psp }, refusal: closed, log: 'product-sale',
      claim: async trackingCode => {
        let mine: boolean | 'gone' = false;
        await updateRecord(storage, NS_PRODUCT_PURCHASE, keyOf(p.appId, id), parse, cur => {
          mine = cur ? cur.status === 'open' : 'gone';
          return cur && mine === true ? { ...cur, status: 'refunded' as const, trackingCode, refundedAt: new Date().toISOString() } : UNCHANGED;
        }, { tag: 'app-product' });
        return mine;
      },
      // The purchase record keeps no text: whoever holds its id reads that it opens nothing.
      note: async () => {},
    });
  }
  let collected: Awaited<ReturnType<typeof handler.collect>>;
  try {
    collected = await handler.collect(ctx, {
      buyerGhii: buyerRef, amount: p.amount, currency: p.currency, reference: p.id, fee: 0, instrument,
      seller: { ghii: sellerGhii, owner, psp },
    });
  } catch (err) {
    if (expiredAfterCollect(late, err)) throw expired();
    throw err;
  }
  const test = isTestPayment(config, { handler: handlerId, psp, instrument });
  const paidAt = new Date();
  // One completion marks it: the record changes on its version, so a webhook and a return that
  // arrive together make one paid purchase. The seller's income is written with it.
  let earned = false;
  const mine = await ctx.accounts.claim([sellerGhii], async () => {
    let claimed: boolean | 'gone' = false;
    await updateRecord(storage, NS_PRODUCT_PURCHASE, keyOf(p.appId, id), parse, cur => {
      claimed = cur ? cur.status === 'open' : 'gone';
      if (!cur || claimed !== true) return UNCHANGED;
      return {
        ...cur, status: 'paid' as const, trackingCode: collected.trackingCode, paidAt: paidAt.toISOString(),
        ...(test ? { test: true } : {}),
        ...(cur.validDays ? { validUntil: new Date(paidAt.getTime() + cur.validDays * DAY_MS).toISOString() } : {}),
      };
    }, { tag: 'app-product' });
    const answer = claimed as boolean | 'gone';
    earned = answer === true && await writeSaleIncome(storage, { sellerGhii, payment: collected.trackingCode, amount: p.amount, currency: p.currency, what: p.title, test });
    return answer;
  });
  // The seller's account, or the purchase with it, went away while the buyer paid: there is nothing to
  // mark paid, and the buyer was answered "paid already" with the money kept. The answer is ACCOUNT_GONE (410).
  if (mine === 'gone') {
    return refusePaymentWithNoSale(ctx, {
      session: { ...asCheckout(p), sellerGhii, buyerGhii: buyerRef }, handler, trackingCode: collected.trackingCode, buyerGhii: buyerRef,
      seller: { ghii: sellerGhii, owner, psp }, reason: 'The seller\'s account was deleted while the payment was made.',
    });
  }
  const now = parse((await storage.getMemory(NS_PRODUCT_PURCHASE, keyOf(p.appId, id)))?.value) ?? p;
  // The seller hears of the sale, as of every other one (session-close.ts announceSale): once, from the
  // completion that marked it paid. The buyer has no account here to tell.
  if (mine) {
    if (earned) emitChange('finance', sellerGhii);
    void recordAccountEvent(storage, {
      ownerGhii: sellerGhii, kind: 'payment_received', actorGaii: sellerGhii, subject: p.id,
      link: '/v1/profile?tab=wallet',
      data: { amount: `${(p.amount / 1_000_000).toFixed(2)} ${p.currency}${test ? ' (test)' : ''}`, what: p.title.slice(0, 120), who: 'a buyer without an account' },
    }, config);
  }
  return { already: !mine, view: view(now, testPaymentCounts(config, psp)) };
}

/**
 * The purchase `id` of the app `appId` (`owner/filename`), under its name now or, for an app that moved
 * to another owner, under a name it had: the receipt stays where the sale wrote it, and what the buyer
 * bought still opens the app (services/app-rights/former-names.ts). Null when there is none.
 */
async function findPurchase(storage: Storage, config: AimeatConfig, appId: string, id: string): Promise<ProductPurchase | null> {
  const p = parse((await storage.getMemory(NS_PRODUCT_PURCHASE, keyOf(appId, id)))?.value);
  if (p && equalAppId(p.appId, appId)) return p;
  const slash = appId.indexOf('/');
  const ownerGhii = await resolveGhii(storage, appId.slice(0, slash), config);
  for (const ref of await formerRefsOf(storage, ownerGhii, appId.slice(slash + 1))) {
    const old = parse((await storage.getMemory(NS_PRODUCT_PURCHASE, keyOf(ref, id)))?.value);
    if (old && equalAppId(old.appId, ref)) return old;
  }
  return null;
}

/** Whether the app has a purchase with this id. */
export async function hasProductPurchase(storage: Storage, config: AimeatConfig, appId: string, id: string): Promise<boolean> {
  return isProductPurchaseId(id) && await findPurchase(storage, config, appId, id) !== null;
}

/** Read one purchase of an app by its id. Unknown, or another app's: NOT_FOUND. */
async function load(storage: Storage, config: AimeatConfig, appRef: string, id: string): Promise<ProductPurchase> {
  const notFound = () => new CommerceError('NOT_FOUND', 404, 'No such purchase.');
  if (!isProductPurchaseId(id)) throw notFound();
  const appId = await resolveOwnerAppRef(storage, String(appRef ?? ''));
  const p = await findPurchase(storage, config, appId, id);
  if (!p) throw notFound();
  return p;
}

async function sellerTestOf(storage: Storage, config: AimeatConfig, appId: string): Promise<boolean> {
  const sellerGhii = await resolveGhii(storage, appId.split('/')[0] ?? '', config);
  return testPaymentCounts(config, await sellerPsp(storage, sellerGhii));
}

/** The purchase as its holder reads it. */
export async function readProductPurchase(storage: Storage, config: AimeatConfig, appRef: string, id: string): Promise<PurchaseView> {
  const p = await load(storage, config, appRef, id);
  return view(p, await sellerTestOf(storage, config, p.appId));
}

/**
 * Bind one thing to a paid purchase. The same `ref` again answers the same purchase and takes no
 * new place; a ref past the last place is refused with USES_SPENT.
 */
export async function useProductPurchase(storage: Storage, config: AimeatConfig, appRef: string, id: string, ref: string): Promise<PurchaseView> {
  if (typeof ref !== 'string' || !REF_RE.test(ref)) throw new CommerceError('INVALID_INPUT', 400, 'ref must be 1 to 200 printable characters with no space.');
  const p = await load(storage, config, appRef, id);
  const sellerTest = await sellerTestOf(storage, config, p.appId);
  const before = view(p, sellerTest);
  if (!before.paid) {
    throw new CommerceError(before.reason === 'OPEN' ? 'NOT_PAID' : `PURCHASE_${before.reason}`, before.reason === 'OPEN' ? 402 : 409,
      before.reason === 'OPEN' ? 'This purchase is not paid yet.' : `This purchase opens nothing any more (${before.reason}).`);
  }
  let spent = false;
  await updateRecord(storage, NS_PRODUCT_PURCHASE, keyOf(p.appId, id), parse, cur => {
    spent = false;
    if (!cur || cur.refs.includes(ref)) return UNCHANGED;
    if (cur.refs.length >= cur.uses) { spent = true; return UNCHANGED; }
    return { ...cur, refs: [...cur.refs, ref] };
  }, { tag: 'app-product' });
  if (spent) throw new CommerceError('USES_SPENT', 409, `This purchase covers ${p.uses} and all of them are used.`);
  return view(parse((await storage.getMemory(NS_PRODUCT_PURCHASE, keyOf(p.appId, id)))?.value) ?? p, sellerTest);
}

/**
 * The paid purchases among the ids a call presented, for the extension that gates `appId`
 * (services/extension/invoke.ts → ctx.caller.purchases). An id that is unknown, another app's or
 * not paid is left out, and at most five are read.
 */
export async function purchasesForCall(storage: Storage, config: AimeatConfig, appId: string, ids: string[]): Promise<PurchaseView[]> {
  const wanted = [...new Set(ids.filter(isProductPurchaseId))].slice(0, 5);
  if (!wanted.length) return [];
  const sellerTest = await sellerTestOf(storage, config, appId);
  const out: PurchaseView[] = [];
  for (const id of wanted) {
    const p = await findPurchase(storage, config, appId, id);
    if (!p) continue;
    const v = view(p, sellerTest);
    if (v.paid) out.push(v);
  }
  return out;
}

/** The seller's view: the app's purchases, newest first, one page. Open ones are left out unless asked for. */
export async function listProductPurchases(
  storage: Storage, config: AimeatConfig, appId: string, opts: { limit?: number; offset?: number; status?: string } = {},
): Promise<{ purchases: Array<PurchaseView & { status: ProductPurchase['status']; amount: number; currency: string; created_at: string; payment: string | null }>; total: number; offset: number; has_more: boolean }> {
  const limit = Math.min(200, Math.max(1, opts.limit ?? 50));
  const offset = Math.max(0, opts.offset ?? 0);
  const sellerTest = await sellerTestOf(storage, config, appId);
  const page = await storage.listAllMemory({ ownerPrefix: NS_PRODUCT_PURCHASE, prefix: prefixOf(appId), limit, offset, newestFirst: true });
  const rows = page.items
    .filter(r => r.ownerGaii === NS_PRODUCT_PURCHASE)
    .map(r => parse(r.value))
    .filter((p): p is ProductPurchase => !!p && equalAppId(p.appId, appId) && (!opts.status || p.status === opts.status));
  return {
    purchases: rows.map(p => ({
      ...view(p, sellerTest), status: p.status, amount: p.amount, currency: p.currency, created_at: p.createdAt,
      // The payment as the seller's Stripe names it, so a sale is found there and a refund matched here.
      payment: p.trackingCode ?? null,
    })),
    total: page.total, offset, has_more: offset + page.items.length < page.total,
  };
}

/** Every purchase record under a key prefix, read in pages. */
async function scan(storage: Storage, prefix: string): Promise<Array<{ key: string; p: ProductPurchase | null }>> {
  const { items } = await listAllMemoryPages(storage, { ownerPrefix: NS_PRODUCT_PURCHASE, prefix });
  return items.filter(r => r.ownerGaii === NS_PRODUCT_PURCHASE).map(r => ({ key: r.key, p: parse(r.value) }));
}

/**
 * End every purchase one of `refs` paid for, among the sales `sellerGhii` made. Answers how many ended.
 * Only that account's sales are read, so a payment reference cannot reach another seller's. They are
 * found by the account's own key prefix, under the name the app had when it was sold: an app that moved
 * to another owner keeps its earlier sales there, and the list of the account's apps of today left them
 * out, so a refunded purchase went on opening the app (security review portion 34, F-6a0a95e1f2).
 */
export async function endProductPurchasesByCharge(storage: Storage, sellerGhii: string, refs: string[]): Promise<number> {
  const wanted = new Set(refs.filter(r => typeof r === 'string' && r));
  if (!wanted.size) return 0;
  let ended = 0;
  for (const row of await scan(storage, accountPurchasePrefix(localAccountName(sellerGhii)))) {
    if (!row.p || row.p.status !== 'paid' || !row.p.trackingCode || !wanted.has(row.p.trackingCode)) continue;
    try {
      await updateRecord(storage, NS_PRODUCT_PURCHASE, row.key, parse, cur => (cur && cur.status === 'paid'
        ? { ...cur, status: 'refunded' as const, refundedAt: new Date().toISOString() } : UNCHANGED), { tag: 'app-product' });
      ended++;
    } catch (err) {
      logger.error('product-sale: a refunded purchase could not be ended', { app: row.p.appId, purchase: row.p.id, error: String(err) });
    }
  }
  return ended;
}

/**
 * Delete open purchases past their day, and refunded or ended ones after 30 days, for good: the bin would keep
 * the buyer's name past that time, and the seller's erasure does not read it. Answers how many went.
 */
export async function sweepProductPurchases(storage: Storage, now = Date.now()): Promise<number> {
  const stale: string[] = [];
  for (const { key, p } of await scan(storage, KEY_PREFIX)) {
    const old = !p
      || (p.status === 'open' && openPurchaseStale(p.expiresAt, p.cardPages, now))
      || (p.status === 'refunded' && Date.parse(p.refundedAt ?? p.createdAt) + KEEP_ENDED_MS < now)
      || (p.status === 'paid' && !!p.validUntil && Date.parse(p.validUntil) + KEEP_ENDED_MS < now);
    if (old) stale.push(key);
  }
  return stale.length ? storage.bulkDeleteMemory(stale.map(key => ({ ownerGaii: NS_PRODUCT_PURCHASE, key }))) : 0;
}

/** Delete every purchase of one app, when the app is removed. Answers how many went. */
export async function deleteProductPurchasesOfApp(storage: Storage, appId: string): Promise<number> {
  const refs = (await scan(storage, prefixOf(appId))).map(r => ({ ownerGaii: NS_PRODUCT_PURCHASE, key: r.key }));
  if (refs.length) await storage.bulkDeleteMemory(refs);
  return refs.length;
}

/** The key prefix of every purchase made of an app `account` authored. */
const accountPurchasePrefix = (account: string): string => `${KEY_PREFIX}${appKeySegment(`${account.toLowerCase()}/`)}`;

/**
 * The purchases eraseProductPurchasesOf deletes, read by the same prefix: what was bought of the
 * account's apps, for the account's data export. The buyer is the person's counterparty in each sale.
 */
export async function productPurchasesOf(storage: Storage, account: string): Promise<ProductPurchase[]> {
  return (await scan(storage, accountPurchasePrefix(account))).map(r => r.p).filter((p): p is ProductPurchase => !!p);
}

/** Delete the purchases of every app `account` authored, for the account erasure. Answers how many went. */
export async function eraseProductPurchasesOf(storage: Storage, account: string): Promise<number> {
  // The key segment encodes the canonical app id `<account>/<filename>`, so the account's apps are one prefix.
  const refs = (await scan(storage, accountPurchasePrefix(account)))
    .map(r => ({ ownerGaii: NS_PRODUCT_PURCHASE, key: r.key }));
  if (refs.length) await storage.bulkDeleteMemory(refs);
  return refs.length;
}
