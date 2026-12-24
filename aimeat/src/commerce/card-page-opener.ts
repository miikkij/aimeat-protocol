/**
 * @file src/commerce/card-page-opener.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Who opened a checkout's card page, kept so a purchase is delivered as that buyer when
 *   the person pays on Stripe's page and never comes back.
 *
 *   WHY. An app tool that runs an extension action runs over POST /v1/ext/… with the buyer's own token
 *   (services/capabilities/invoke.ts). When the person comes back, the completing request carries it.
 *   When they close the browser on Stripe's page, Stripe's notice completes the checkout and carries no
 *   sign-in, so every such purchase failed to deliver and the payment went back.
 *
 *   THE RULE. The card page route asked everything a purchase asks of its caller before it opened the
 *   page (a person, or an app or service that acts for them; an agent is refused there). The delivery
 *   runs as that same opener, with what it holds NOW:
 *     - a person: their account, without the operator role. On an owner-level access token, the token
 *       is named, so a token that was revoked meanwhile delivers nothing;
 *     - an app the person approved: the grant is read at delivery, so a word the person took away is
 *       gone, and a removed app delivers nothing;
 *     - an ecosystem app: its record is read the same way.
 *   THE CART IS THE ONE THE PAGE WAS OPENED FOR. The opener is kept with a digest of the lines. A cart
 *   somebody changed after that (an app of the same account may) is not run in the opener's name.
 *   Where the opener may no longer run the tool, the delivery fails as it did and the payment goes back.
 *   A purchase pays for a call. It grants no permission.
 *
 *   WHAT IS STORED is the kind of the opener and the id of its record, never a scope list or a token.
 *   The checkout record is written by the checkout service only (utils/reserved-keys.ts), and the field
 *   leaves it when the checkout completes, so the seller's order never holds it.
 * @structure CardPageOpener · StoredCardPageOpener · cartDigest · cardPageOpenerOf · deliveryTokenFor
 * @usage
 *   await rememberCardPage(storage, session, page.stripeSession, cardPageOpenerOf(req.auth!));
 *   const token = await deliveryTokenFor({ config, storage }, session, cs);   // '' when there is none
 * @version-history
 *   v1.0.0 — 2026-12-24 — Initial.
 */
import { createHash } from 'node:crypto';
import type { PaymentContext, CheckoutSessionRecord } from './types.js';
import { AccountDisabledError, issueJWT, type JWTPayload } from '../auth/jwt.js';
import { credentialKind } from '../services/caller-facts.js';
import { logger } from '../utils/logger.js';
import { stableStringify } from '../utils/stable-json.js';

/** The opener of a card page: a person (`pat`: on this access token), an app grant, or an ecosystem app. */
export type CardPageOpener = { by: 'person'; pat?: string } | { by: 'app'; grant: string } | { by: 'ecosystem'; app: string };

/** The opener as the checkout keeps it, with the lines the page was opened for. */
export type StoredCardPageOpener = CardPageOpener & { cart: string };

/** A digest of the lines of a checkout: what, for which input, how many and at what price. */
export const cartDigest = (items: CheckoutSessionRecord['items']): string =>
  createHash('sha256').update(stableStringify(items)).digest('base64url');

/** How long the token lives: the lines of one checkout are delivered one after another within it. */
const DELIVERY_TOKEN_SECONDS = 300;

/** The opener of a page, from the token that asks for it. Undefined for a caller that opens none (an agent, a visitor). */
export function cardPageOpenerOf(auth: {
  sub: string; roles: string[]; scopes?: string[]; anonymous?: boolean; federated?: boolean; app_grant?: string; pat?: string;
}): CardPageOpener | undefined {
  const kind = credentialKind(auth);
  if (kind === 'owner') return { by: 'person', ...(auth.pat ? { pat: auth.pat } : {}) };
  if (kind === 'app' && auth.app_grant) return { by: 'app', grant: auth.app_grant };
  if (kind === 'ecosystem') return { by: 'ecosystem', app: auth.sub };
  return undefined;
}

/**
 * A short token of the buyer who opened this card page, for the delivery of what the page paid. Empty
 * when the page was opened before the node kept its opener, the opener is gone, or the cart changed: the delivery then
 * runs with no buyer signed in, and a line that needs one is refunded.
 */
export async function deliveryTokenFor(ctx: PaymentContext, session: CheckoutSessionRecord, page: string): Promise<string> {
  const opener = session.cardPageOpeners?.[page];
  const payload = opener && opener.cart === cartDigest(session.items) ? await payloadOf(ctx, session, opener) : null;
  if (!payload) return '';
  try {
    // The route the token goes to asks the rest: a revoked access token or grant, an account that is gone.
    return await issueJWT(payload, DELIVERY_TOKEN_SECONDS);
  } catch (err) {
    if (!(err instanceof AccountDisabledError)) throw err;
    logger.warn('[commerce] a paid card page is delivered with no buyer signed in: the account is deactivated', { session: session.id });
    return '';
  }
}

async function payloadOf(ctx: PaymentContext, session: CheckoutSessionRecord, opener: CardPageOpener): Promise<JWTPayload | null> {
  const base = { owner: session.buyerOwner, node: ctx.config.nodeId };
  if (opener.by === 'person') {
    return { ...base, sub: session.buyerOwner, roles: ['owner'], ...(opener.pat ? { via: 'pat' as const, pat: opener.pat } : {}) };
  }
  if (opener.by === 'app') {
    const grant = await ctx.storage.getAppGrant(opener.grant);
    if (!grant || grant.revoked || grant.owner !== session.buyerOwner) return null;
    return { ...base, sub: grant.gaii, roles: ['app'], scopes: grant.scopes, app_grant: grant.grantId, app: grant.app };
  }
  const app = await ctx.storage.getEcosystemApp(opener.app);
  if (!app || app.status !== 'active' || app.owner !== session.buyerOwner) return null;
  return { ...base, sub: app.geai, roles: ['ecosystem'], scopes: app.scopes, eco_app: app.app };
}
