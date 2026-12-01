/**
 * @file _core/purchases.js
 * @description Shared SDK-libs core: the purchase ids this browser holds for an app. A product of an
 *   app is bought once, without an account (AIMEAT.commerce.buyProduct), so the buyer is whoever
 *   holds the purchase id. The id is kept in the browser's storage for the app, and a link that
 *   carries it (?aimeat_purchase=ap_…) hands it to whoever opens the link.
 *
 *   aimeat-commerce keeps the list; aimeat-data reads it to present the ids to the app's own
 *   extension (the header X-AIMEAT-Purchases), where the node resolves them into
 *   ctx.caller.purchases.
 * @structure PURCHASE_ID_RE · thisApp() · heldPurchaseIds(app) · holdPurchase(app, id) · dropPurchase(app, id) · purchasesHeader(app)
 * @usage import { heldPurchaseIds, holdPurchase } from '../_core/purchases.js';
 * @version-history
 *   v1.0.0 — 2026-12-01 — Initial.
 */
import { appRef } from './app-ref.js';

/** A purchase id as the node makes it. */
export const PURCHASE_ID_RE = /^ap_[a-f0-9]{24}$/;
/** How many ids one browser keeps for one app; the oldest goes first. */
const MAX_HELD = 20;
const STORE_PREFIX = 'aimeat.purchases.';

/**
 * The app this page is, as owner/file.html, from the block the node injects. Null on a page the
 * node did not serve (a raw file, a test page).
 * @returns {string|null}
 */
export function thisApp() {
  const ref = appRef();
  return ref ? String(ref.owner).split('@')[0] + '/' + ref.filename : null;
}

/**
 * @param {string} app
 * @returns {string[]}
 */
function stored(app) {
  try {
    const raw = window.localStorage.getItem(STORE_PREFIX + app);
    const list = raw ? JSON.parse(raw) : [];
    return Array.isArray(list) ? list.filter(function (id) { return typeof id === 'string' && PURCHASE_ID_RE.test(id); }) : [];
  } catch (e) {
    // Storage is closed (a private window, a blocked origin): the page holds what its address carries.
    console.warn('aimeat-commerce: the held purchases could not be read from this browser', e);
    return [];
  }
}

/**
 * @param {string} app
 * @param {string[]} ids
 */
function store(app, ids) {
  try {
    window.localStorage.setItem(STORE_PREFIX + app, JSON.stringify(ids.slice(0, MAX_HELD)));
  } catch (e) {
    // Storage is closed: the id lives for this page only, and a link that carries it still works.
    console.warn('aimeat-commerce: a purchase id could not be kept in this browser; keep the purchase link', e);
  }
}

/**
 * Keep a purchase id for the app, newest first.
 * @param {string} app
 * @param {string} id
 */
export function holdPurchase(app, id) {
  if (!app || !PURCHASE_ID_RE.test(id)) return;
  store(app, [id].concat(stored(app).filter(function (x) { return x !== id; })));
}

/**
 * Forget a purchase id (it was never paid, or the node no longer knows it).
 * @param {string} app
 * @param {string} id
 */
export function dropPurchase(app, id) {
  if (!app) return;
  store(app, stored(app).filter(function (x) { return x !== id; }));
}

/**
 * The ids this browser holds for the app, newest first. An id in the page address
 * (?aimeat_purchase=ap_…, a link somebody was given) is held from then on.
 * @param {string|null} app
 * @returns {string[]}
 */
export function heldPurchaseIds(app) {
  if (!app) return [];
  try {
    const carried = new URLSearchParams(window.location.search).get('aimeat_purchase');
    if (carried && PURCHASE_ID_RE.test(carried)) holdPurchase(app, carried);
  } catch (e) {
    // No address to read (a worker, a test harness).
    console.warn('aimeat-commerce: the page address could not be read for a purchase link', e);
  }
  return stored(app);
}

/**
 * The header that presents the held ids to the app's own extension, or an empty object when the
 * browser holds none. The node reads at most five.
 * @param {string|null} app
 * @returns {Record<string, string>}
 */
export function purchasesHeader(app) {
  const ids = heldPurchaseIds(app).slice(0, 5);
  return ids.length ? { 'X-AIMEAT-Purchases': ids.join(',') } : {};
}
