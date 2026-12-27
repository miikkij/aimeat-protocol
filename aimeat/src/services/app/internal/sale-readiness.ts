/**
 * @file src/services/app/internal/sale-readiness.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Whether an app is ready to take real money, as one answer its owner reads before the
 *   sale opens: the mode of the stored Stripe key, the webhook, what is for sale and whether the sale
 *   is open, prices Stripe refuses, the legal pages a seller owes, and what the node does with test
 *   purchases on a live key.
 *
 *   WHY. The first app that sold one thing once passed its own live check 24 of 24 while the owner's
 *   demo path still opened the paid content on the live address, and nobody could say from the node
 *   whether the stored key was a test key (the developer's decision, 2026-12-01). Every line here is
 *   read from the node's own records, so the answer is the same on REST, over MCP and from the SDK.
 *
 *   A `blocker` is something a sale cannot work without; a `warn` is something the owner decides.
 *   `ready` is true when no line is a blocker. Nothing here changes anything.
 * @structure SaleCheckLine · SaleCheck · saleReadiness
 * @usage const check = await saleReadiness(storage, config, 'alice/cards.html');
 * @version-history
 *   2026-12-25 — Imports sellerKeyMode from commerce/psp-secrets.ts, where it moved.
 *   2026-12-22 — The test purchases line says what holds for each kind sold: a product, a membership, an
 *     extension's plan and a package stop alike, a membership, plan or package bought before that day
 *     carries no mark, and a sale made in the seller's own Stripe carries none (security review portion 34, C4).
 *   v1.0.0 — 2026-12-01 — Initial (wish-stripe-maksujen-nopea-k-ytt-notto-sovelluksiin-maksupohja-ja).
 */
import type { AimeatConfig } from '../../../config.js';
import type { Storage } from '../../../storage/interface.js';
import { sellerKeyMode } from '../../../commerce/psp-secrets.js';
import { getPaymentHandler } from '../../../commerce/payment-handlers.js';
import { TEST_MONEY_HANDLER_ID } from '../../../commerce/test-money-handler.js';
import { MONEY_SCALE } from '../../../commerce/money.js';
import { readAppProducts } from '../../app-record/products.js';
import { getCarryPlan } from '../../app-members/members.js';
import { legalReadiness } from '../../app-build/legal-readiness.js';
import { resolveGhii } from '../../../utils/ghii-resolver.js';

export interface SaleCheckLine {
  id: 'payment' | 'webhook' | 'for_sale' | 'price' | 'legal' | 'test_purchases';
  state: 'ok' | 'warn' | 'blocker';
  /** What the node found, in a sentence the owner can read. */
  says: string;
  /** What to do about it, when there is something to do. */
  fix?: string;
}

export interface SaleCheck {
  app: string;
  /** No line is a blocker. */
  ready: boolean;
  /** `live` and `test` are the stored Stripe key's mode; `test-money` is a node that runs the test rail for a seller with no key. */
  mode: 'live' | 'test' | 'test-money' | 'none';
  sells: { products: string[]; products_open: boolean; roles: string[] };
  lines: SaleCheckLine[];
}

/** Stripe's lowest card charge in EUR and USD, in micro-units (0.50). */
const STRIPE_MINIMUM = 0.5 * 10 ** MONEY_SCALE;

/** The check for `appId` (`<owner>/<file>`). The caller has already decided that the principal may read it. */
export async function saleReadiness(storage: Storage, config: AimeatConfig, appId: string): Promise<SaleCheck> {
  const [owner = '', filename = ''] = appId.split('/');
  const ownerGhii = await resolveGhii(storage, owner, config);
  const [psp, declared, plan, app] = await Promise.all([
    storage.getMemory(ownerGhii, 'commerce.psp').then(r => r?.value ?? undefined),
    readAppProducts(storage, appId),
    getCarryPlan(storage, appId),
    storage.getApp(ownerGhii, filename),
  ]);
  const keyMode = sellerKeyMode(config, psp);
  const mode: SaleCheck['mode'] = keyMode !== 'none' ? keyMode : getPaymentHandler(TEST_MONEY_HANDLER_ID) ? 'test-money' : 'none';
  const wallet = `${config.baseUrl}/v1/profile?tab=wallet`;
  const lines: SaleCheckLine[] = [];

  if (mode === 'live') {
    lines.push({ id: 'payment', state: 'ok', says: 'The stored Stripe key is a live key: card payments move real money to your own Stripe account.' });
  } else if (mode === 'test') {
    lines.push({ id: 'payment', state: 'warn',
      says: 'The stored Stripe key is a test key: the card page takes Stripe\'s test cards only and no money moves.',
      fix: `Store the live key on the Wallet page, signed in yourself, before the sale opens to buyers: ${wallet}` });
  } else if (mode === 'test-money') {
    lines.push({ id: 'payment', state: 'warn',
      says: 'No Stripe key is stored, and this node runs the test money rail: a purchase completes without a card and no money moves.',
      fix: `Store your Stripe key on the Wallet page, signed in yourself: ${wallet}` });
  } else {
    lines.push({ id: 'payment', state: 'blocker',
      says: 'No Stripe key is stored, so no card page can open.',
      fix: `Store your Stripe key on the Wallet page, signed in yourself: ${wallet}` });
  }

  const hasWebhook = !!(psp as { webhookSecret?: unknown } | undefined)?.webhookSecret;
  if (keyMode !== 'none') {
    lines.push(hasWebhook
      ? { id: 'webhook', state: 'ok', says: 'A webhook signing secret is stored: a buyer who pays and never comes back is still completed, and a refund in Stripe or a lost chargeback ends the purchase here.' }
      : { id: 'webhook', state: 'warn',
        says: 'No webhook signing secret is stored: a buyer who pays and closes the page is completed only when they open the app again, and a refund made in Stripe or a lost chargeback does not end the purchase here.',
        fix: `In Stripe, add the endpoint ${config.baseUrl}/v1/commerce/webhooks/stripe/${owner} for checkout.session.completed, charge.refunded and charge.dispute.closed, then store its signing secret on the Wallet page: ${wallet}` });
  }

  const products = declared?.products ?? [];
  const roles = Object.entries(plan?.sale ?? {}).filter(([, s]) => typeof s.amount === 'number').map(([role]) => role);
  if (!products.length && !roles.length) {
    lines.push({ id: 'for_sale', state: 'blocker', says: 'The app declares nothing for sale: no product and no role with a price.',
      fix: 'Declare products with aimeat_app_manage action products_set (PUT /v1/apps/{owner}/{filename}/products), or put a price on a role with member_plan_set.' });
  } else if (products.length && !declared?.open) {
    lines.push({ id: 'for_sale', state: 'warn',
      says: `The app declares ${products.length} product${products.length === 1 ? '' : 's'} (${products.map(p => p.id).join(', ')}) and its sale is not open: a purchase is refused with SALE_NOT_OPEN.`,
      fix: 'Open the sale with products_set and open: true when the lines above are as you want them.' });
  } else {
    const parts = [products.length ? `${products.length} product${products.length === 1 ? '' : 's'} (${products.map(p => p.id).join(', ')}), sale open` : '', roles.length ? `the role${roles.length === 1 ? '' : 's'} ${roles.join(', ')}` : ''].filter(Boolean);
    lines.push({ id: 'for_sale', state: 'ok', says: `For sale: ${parts.join(' and ')}.` });
  }

  const tooSmall = products.filter(p => p.amount < STRIPE_MINIMUM);
  if (tooSmall.length) {
    lines.push({ id: 'price', state: 'warn',
      says: `Stripe refuses a card charge below 0.50 in EUR or USD: ${tooSmall.map(p => p.id).join(', ')}.`,
      fix: 'Raise the price, or sell several in one product with uses.' });
  }

  if (app) {
    const legal = legalReadiness(app, { sellsForMoney: true });
    lines.push(legal.missing.length
      ? { id: 'legal', state: 'warn',
        says: `A seller answers for the sale, and the app has no page for: ${legal.missing.join(', ')}.`,
        fix: `Write each with aimeat_app_manage action legal (kind, format, content), or on the app's page in the App Catalog: ${config.baseUrl}/v1/appcat` }
      : { id: 'legal', state: 'ok', says: 'The app has the pages a seller owes: terms, privacy, who sells, refunds, accessibility and support.' });
  }

  // A role sold through the seller's own Stripe links is paid outside this node's checkout, so it has no mark.
  const ownStripe = Object.entries(plan?.sale ?? {}).filter(([, s]) => s.stripePrices.length > 0).map(([role]) => role);
  const kinds = 'a product, a membership, a plan of an extension and a package you sell';
  lines.push({ id: 'test_purchases', state: 'ok',
    says: (mode === 'live'
      ? `A purchase paid with a test key or on the test money rail opens nothing now (${kinds}): the node answers it as not paid (TEST_PURCHASE). `
      : `A purchase made now is marked as a test purchase (${kinds}). The day a live key is stored, every test purchase stops opening anything, with no step in the app. `)
      + 'A membership, a plan or a package bought before 22 December 2026 has no mark and stays open.'
      + (ownStripe.length ? ` A membership bought through your own Stripe links has no mark either (${ownStripe.join(', ')}): remove a test member in the Members section.` : '') });

  return {
    app: appId, ready: !lines.some(l => l.state === 'blocker'), mode,
    sells: { products: products.map(p => p.id), products_open: !!declared?.open, roles },
    lines,
  };
}
