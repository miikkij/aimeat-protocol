/**
 * @file _core/card-return.js
 * @description The page Stripe's card page returned to. The node adds `aimeat_checkout` (what was paid)
 *   and `stripe_session` (the payment) to the return address, or `cancelled=1` when the person gave up
 *   (src/commerce/stripe-checkout.ts). This file reads those three, completes the checkout, and says how
 *   it ended in one way for AIMEAT.commerce and AIMEAT.iam.
 *
 *   A checkout that is not open any more has one of three meanings, and only the checkout itself says
 *   which: the node completed it from Stripe's own notice, another request is completing it now, or it
 *   was cancelled or lapsed. Only the first one is a purchase.
 *
 *   The parameters are removed when the node has answered, so a page that lost its connection tries again
 *   on the next load. While the request runs, a second component on the page gets the same answer.
 *   The node's own pages have the same rule in public/js/services/packages.js (finishCheckout).
 * @structure cardReturn · withoutCardReturn · settleCardReturn · completeCardCheckout
 * @usage
 *   const back = cardReturn(); if (!back) return null;
 *   return settleCardReturn(back.id, async () => completeCardCheckout(back.id, back.stripeSession, authFetch));
 * @version-history
 *   v1.0.0 — 2026-12-25 — Initial, from iam/membership.js and commerce/index.js (security review portion 56).
 */

const PARAMS = ['aimeat_checkout', 'stripe_session', 'cancelled'];

/** The node's codes for a sign-in that is missing or has ended (src/auth/deny.ts): session.fetch answers them, it does not throw. */
const SIGNED_OUT = ['AUTH_REQUIRED', 'INVALID_TOKEN'];

/** The completions that run now, by purchase id. */
const running = new Map();

/**
 * What the card page returned to this page with, or null when it was not opened by one.
 * @returns {{ id: string, stripeSession: string|null, cancelled: boolean }|null}
 */
export function cardReturn() {
  const q = new URLSearchParams(window.location.search);
  const id = q.get('aimeat_checkout');
  return id ? { id: id, stripeSession: q.get('stripe_session'), cancelled: q.get('cancelled') === '1' } : null;
}

/** An address without the card page's parameters. A new purchase returns to it: a `cancelled=1` left from an earlier one would report the new payment as given up. */
export function withoutCardReturn(href) {
  const u = new URL(href);
  if (!PARAMS.some(function (k) { return u.searchParams.has(k); })) return String(href);
  for (const k of PARAMS) u.searchParams.delete(k);
  return u.toString();
}

/**
 * Run `finish` for one return, and take the parameters out of the address when the node has answered,
 * a refusal included. A throw of `finish` is no answer (no connection, nobody signed in), and neither is
 * a refusal that says the sign-in has ended: the address stays, and the next load tries again.
 * @template T
 * @param {string} id
 * @param {() => Promise<T>} finish
 * @returns {Promise<T>}
 */
export function settleCardReturn(id, finish) {
  const now = running.get(id);
  if (now) return now;
  const run = Promise.resolve().then(finish).then(function (answer) {
    const refusal = /** @type {any} */ (answer) && /** @type {any} */ (answer).refusal;
    if (!(refusal && refusal.error && SIGNED_OUT.includes(refusal.error.code))) {
      window.history.replaceState(window.history.state, '', withoutCardReturn(window.location.href));
    }
    return answer;
  }).finally(function () { running.delete(id); });
  running.set(id, run);
  return run;
}

/**
 * Complete a checkout with the payment of the card page.
 * @param {string} id
 * @param {string|null} stripeSession
 * @param {(path: string, opts?: RequestInit) => Promise<any>} send  the account session's fetch
 * @returns {Promise<{ state: 'completed'|'completing', session: any } | { state: 'refused', refusal: any }>}
 */
export async function completeCardCheckout(id, stripeSession, send) {
  const path = '/v1/commerce/checkout-sessions/' + encodeURIComponent(id);
  const res = await send(path + '/complete', {
    method: 'POST', body: JSON.stringify({ payment: { handler: 'com.stripe.checkout', instrument: stripeSession } }) });
  if (res.ok) return { state: 'completed', session: res.data.session };
  if (res.error && res.error.code === 'SESSION_NOT_OPEN') {
    const now = await send(path);
    const session = now && now.ok && now.data && now.data.session;
    if (session && (session.status === 'completed' || session.status === 'completing')) return { state: session.status, session: session };
  }
  return { state: 'refused', refusal: res };
}
