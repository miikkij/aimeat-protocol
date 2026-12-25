/**
 * @file commerce/products.js
 * @description One product of an app sold once, for the app's own page: what the app sells, the
 *   purchase on Stripe's own card page on the owner's Stripe account, and the question the app asks
 *   afterwards: is this paid. The buyer needs no account. The purchase id is what the buyer holds:
 *   this browser keeps it, and a link that carries it hands the purchase to whoever opens the link.
 *
 *   The node decides everything that matters: the price, whether the card payment was made, what a
 *   payment covers, and that a test payment opens nothing on a seller with a live key. The page only
 *   asks. The same answer reaches the app's extension as ctx.caller.purchases, so content the server
 *   hands out is gated there and never in the page alone.
 * @structure makeProducts(refuse) → { products, buyProduct, finishPurchase, purchase, usePurchase,
 *   heldPurchases, paidPurchase, isPaid, purchaseLink, saleCheck }
 * @usage
 *   await AIMEAT.commerce.finishPurchase();                       // on every load: completes a return from the card page
 *   if (!(await AIMEAT.commerce.isPaid('card', greetingId))) {
 *     await AIMEAT.commerce.buyProduct('card', { ref: greetingId }); // leaves for the card page, comes back here
 *   }
 * @version-history
 *   v1.0.2 — 2026-12-25 — finishPurchase() cleans the address after the node answered (_core/card-return.js),
 *     so a lost connection is tried again on the next load (security review portion 56).
 *   v1.0.0 — 2026-12-01 — Initial (wish-stripe-maksujen-nopea-k-ytt-notto-sovelluksiin-maksupohja-ja).
 *   v1.0.1 — 2026-12-16 — plain() goes through publicFetch with `mayBeOpen` (_core/public-fetch.js):
 *     on a node that shows its content to signed-in accounts only, a signed-in person's product list
 *     was answered 401 SIGN_IN_REQUIRED, because it went out with no session. A request with nobody
 *     signed in is sent exactly as before (docs/pitfalls.md §124).
 */
import { resolveNodeUrl } from '../_core/config.js';
import { publicFetch } from '../_core/public-fetch.js';
import { cardReturn, settleCardReturn, withoutCardReturn } from '../_core/card-return.js';
import { thisApp, heldPurchaseIds, holdPurchase, dropPurchase, PURCHASE_ID_RE } from '../_core/purchases.js';

/** owner/file.html → /v1/apps/<owner>/<file>. */
function base(app) {
  const parts = String(app).split('/');
  return '/v1/apps/' + encodeURIComponent(parts[0] || '') + '/' + encodeURIComponent(parts[1] || '');
}

/** A request that needs no session, in the envelope shape the session's fetch answers; the session goes along only where the node asks for one. */
async function plain(path, opts) {
  const r = await publicFetch(resolveNodeUrl() + path, { ...opts, headers: { 'Content-Type': 'application/json', ...(opts && opts.headers) } }, { mayBeOpen: true });
  let body;
  try {
    body = await r.json();
  } catch (e) {
    // An answer that is not the node's envelope (a proxy's page) is a refusal with its own words.
    return { ok: false, status: r.status, data: undefined, error: { code: 'UNREADABLE_ANSWER', message: 'The node answered something that is not JSON (' + String(e) + ')' } };
  }
  return { ok: r.ok, status: r.status, data: body && body.data, error: body && body.error };
}

/**
 * @param {(res: any, fallback: string) => Error} refuse  the lib's error builder (commerceError)
 * @param {(path: string, opts?: RequestInit) => Promise<any>} call  the account session's fetch, for the owner's reads
 */
export function makeProducts(refuse, call) {
  /** The app a call is about: the one named, or the page's own. */
  const appOf = function (app) {
    const a = app || thisApp();
    if (!a) throw new Error('aimeat-commerce: this page is not a served app; pass { app: "owner/file.html" }');
    return a;
  };
  const returnUrl = function (opts) { return (opts && opts.returnUrl) || withoutCardReturn(window.location.href.split('#')[0]); };

  const api = {
    /**
     * What the app sells once: { app, name, seller, open, mode, products: [{ id, title, description?,
     * amount, currency, uses, valid_days }] }. amount is in micro-units (fmtMoney shows it). `open`
     * false: nothing can be bought yet. `mode` 'test': the card page takes test cards only and no
     * money moves. Works logged out.
     * @param {string} [app] owner/file.html; default: this page's app
     */
    async products(app) {
      const res = await plain(base(appOf(app)) + '/products');
      if (!res.ok) throw refuse(res, 'The products could not be read');
      return res.data;
    },

    /**
     * Buy one product. Sends the person to Stripe's card page on the owner's Stripe account; they
     * come back to this page (or `returnUrl`), where finishPurchase() completes it. No account is
     * needed. `ref` names the one thing the payment is for (a card, a level, a document), in the
     * app's own words; a pack leaves it out and binds its things later with usePurchase().
     * On a node that runs the test money rail for a seller with no Stripe key, the purchase
     * completes at once and the paid purchase is the answer, with no card page.
     * @param {string} product the product's id
     * @param {{ ref?: string, email?: string, returnUrl?: string, redirect?: boolean, app?: string }} [opts]
     *   email only fills in the card page. redirect: false resolves with { purchase, url } instead of leaving.
     */
    async buyProduct(product, opts) {
      const app = appOf(opts && opts.app);
      const body = { product: product, return_url: returnUrl(opts) };
      if (opts && opts.ref !== undefined) body.ref = String(opts.ref);
      if (opts && opts.email) body.email = String(opts.email);
      const open = await plain(base(app) + '/purchases', { method: 'POST', body: JSON.stringify(body) });
      if (!open.ok) throw refuse(open, 'The purchase could not be opened');
      // Held before the page leaves: a buyer who pays and closes the card page still has the id here.
      holdPurchase(app, open.data.purchase);
      if (open.data.test_money) {
        const done = await plain(base(app) + '/purchases/' + encodeURIComponent(open.data.purchase) + '/complete', {
          method: 'POST', body: JSON.stringify({ handler: 'test.money', instrument: 'testpm' }) });
        if (!done.ok) throw refuse(done, 'The test purchase could not be completed');
        return done.data;
      }
      if (opts && opts.redirect === false) return { purchase: open.data.purchase, url: open.data.url };
      window.location.assign(open.data.url);
      return { purchase: open.data.purchase, url: open.data.url };
    },

    /**
     * On the page the card page returned to: complete the purchase. Call it on every load. Resolves
     * with null when this page was not opened by a card page for a product, { cancelled: true,
     * purchase } when the person gave up, and the purchase ({ purchase, product, paid, refs, uses,
     * uses_left, valid_until, test }) when it was paid.
     * @param {{ app?: string }} [opts]
     */
    async finishPurchase(opts) {
      const back = cardReturn();
      if (!back || !PURCHASE_ID_RE.test(back.id)) return null;
      const id = back.id;
      const app = appOf(opts && opts.app);
      const res = await settleCardReturn(id, /** @returns {Promise<any>} */ async function () {
        return back.cancelled ? { cancelled: true } : plain(base(app) + '/purchases/' + encodeURIComponent(id) + '/complete', {
          method: 'POST', body: JSON.stringify({ stripe_session: back.stripeSession }) });
      });
      if (res.cancelled) {
        dropPurchase(app, id);
        return { cancelled: true, purchase: id };
      }
      if (!res.ok) throw refuse(res, 'The purchase could not be completed');
      holdPurchase(app, id);
      return res.data;
    },

    /**
     * One purchase by its id: { purchase, product, title, paid, reason?, test, uses, uses_left, refs,
     * paid_at, valid_until }. `paid` false carries `reason`: OPEN (not paid yet), REFUNDED, EXPIRED,
     * or TEST_PURCHASE (a test payment, and the seller now takes real cards).
     * @param {string} id
     * @param {{ app?: string }} [opts]
     */
    async purchase(id, opts) {
      const res = await plain(base(appOf(opts && opts.app)) + '/purchases/' + encodeURIComponent(id));
      if (!res.ok) throw refuse(res, 'The purchase could not be read');
      return res.data;
    },

    /**
     * Bind one thing to a paid purchase (a pack). The same `ref` again answers the same purchase
     * and takes no new place; one past the last place throws with code USES_SPENT.
     * @param {string} id
     * @param {string} ref
     * @param {{ app?: string }} [opts]
     */
    async usePurchase(id, ref, opts) {
      const res = await plain(base(appOf(opts && opts.app)) + '/purchases/' + encodeURIComponent(id) + '/use', {
        method: 'POST', body: JSON.stringify({ ref: String(ref) }) });
      if (!res.ok) throw refuse(res, 'The purchase could not be used');
      return res.data;
    },

    /**
     * The purchases this browser holds for the app, as the node answers each now. An id the node no
     * longer knows is forgotten here too.
     * @param {{ app?: string }} [opts]
     */
    async heldPurchases(opts) {
      const app = appOf(opts && opts.app);
      const out = [];
      for (const id of heldPurchaseIds(app)) {
        const res = await plain(base(app) + '/purchases/' + encodeURIComponent(id));
        if (res.ok) out.push(res.data);
        else if (res.status === 404) dropPurchase(app, id);
      }
      return out;
    },

    /**
     * The paid purchase of `product` that covers `ref`, among the ones this browser holds, or null.
     * Without `ref`: any paid purchase of the product. A pack with a free place does not cover a
     * new ref by itself: bind it with usePurchase() when the person chooses to.
     * @param {string} product
     * @param {string} [ref]
     * @param {{ app?: string }} [opts]
     */
    async paidPurchase(product, ref, opts) {
      const held = await api.heldPurchases(opts);
      return held.find(function (p) {
        return p.paid && p.product === product && (ref === undefined || p.refs.indexOf(String(ref)) !== -1);
      }) || null;
    },

    /**
     * Whether this browser holds a paid purchase of `product` that covers `ref`. The page shows or
     * hides with it; content the server hands out is gated in the extension (ctx.caller.purchases).
     * @param {string} product
     * @param {string} [ref]
     * @param {{ app?: string }} [opts]
     */
    async isPaid(product, ref, opts) {
      return !!(await api.paidPurchase(product, ref, opts));
    },

    /**
     * An address that carries a purchase: whoever opens it holds the purchase from then on (a gift).
     * @param {string} id
     * @param {string} [url] default: this page
     */
    purchaseLink(id, url) {
      const u = new URL(url || window.location.href.split('#')[0]);
      u.searchParams.set('aimeat_purchase', id);
      return u.toString();
    },

    /**
     * The owner's check before real money: { ready, mode, sells, lines: [{ id, state, says, fix? }] }.
     * state is ok, warn or blocker. The app's owner, signed in.
     * @param {{ app?: string }} [opts]
     */
    async saleCheck(opts) {
      const res = await call(base(appOf(opts && opts.app)) + '/sale-check');
      if (!res.ok) throw refuse(res, 'The sale check could not be read');
      return res.data;
    },
  };
  return api;
}
