/**
 * @file public/views/profile/memory-tab/cart-store.js
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The collection a person gathers on the memory page, kept in this browser over a reload.
 *   It names their keys and files, so it is theirs alone and leaves at Log out (js/person-copies.js).
 *   Before 2026-12-26 its key named the account in another way; that copy is taken over once.
 * @structure cartKey() · loadCart(owner) · saveCart(key, cart)
 * @usage const [key] = useState(cartKey); const [cart, setCart] = useState(() => loadCart(session?.owner)); saveCart(key, cart);
 * @version-history
 *   v1.0.0 — 2026-12-26 — Initial, moved out of memory-tab.js (security review portion 82).
 */
import { ownKey, readOwn, saveAt } from '/js/person-copies.js';
import { swallowed } from '/js/swallowed.js';

const BASE = 'aimeat.mem.cart';

/** The key this page writes to: the person's who opened it, '' for nobody. Take it once per page. */
export const cartKey = () => ownKey(BASE);

/**
 * What the signed-in person gathered, or [].
 * @param {string|null|undefined} owner the account's name, as the old key held it
 * @returns {any[]}
 */
export function loadCart(owner) {
  try {
    let raw = readOwn(BASE);
    const old = owner ? `${BASE}.${owner}` : '';
    if (old && cartKey()) {
      raw ??= localStorage.getItem(old);
      localStorage.removeItem(old);
    }
    const list = raw ? JSON.parse(raw) : [];
    return Array.isArray(list) ? list : [];
  } catch (err) { swallowed('memory-tab: read the collection', err); return []; }
}

/** Keep it; an empty one is removed, and nothing is kept for a person who logged out. @param {string} key @param {any[]} cart */
export function saveCart(key, cart) {
  saveAt(key, cart.length ? JSON.stringify(cart) : '');
}
