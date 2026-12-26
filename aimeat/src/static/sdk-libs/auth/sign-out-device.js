/**
 * @file src/static/sdk-libs/auth/sign-out-device.js
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description This browser as a push device, at a sign-out. After signing out, the browser must not go
 *   on showing the account's notifications. The sign-out request names the browser's push address, the
 *   node ends that device, and the browser then drops its own subscription. When the node answers that
 *   the address belongs to no device of the account that signed out (another account uses notifications
 *   in this browser), the subscription stays.
 *
 *   On a page outside the node's own address and its subdomains the subscription may be the site's own,
 *   so there it is dropped only when the node says it ended the device.
 * @structure onNodeSite · thisDevice · announceLogOut · leaveDevice · revokeWithDevice · revokeLate
 * @usage
 *   announceLogOut(session, isAppOrigin()); await revokeWithDevice(jwt, await thisDevice());
 * @version-history
 *   v1.2.0 — 2026-12-26 — announceLogOut: the person's unsent messages leave the browser at Log out, and
 *     'logout' says it was one: { reason: 'signed_out', ghii, owner } (Jouni, 2026-12-26).
 *   v1.1.0 — 2026-12-25 — revokeLate(jwt, alone): a token that arrives after the sign-out is ended at the
 *     node; the sign-out request outlives the page (keepalive); onNodeSite is exported (security review
 *     portion 55).
 *   v1.0.0 — 2026-12-24 — Initial (security review, item 32.1).
 */
import { APEX_URL, NODE_URL } from './config.js';
import { emit } from './events.js';
import { leaveBrowser, personOf } from '../../../../public/js/leave-browser.js';

/** How long a sign-out waits for the browser's service worker or push service, in milliseconds. */
const WAIT_MS = 1500;

/** The promise's value, or `none` when it failed or did not answer in time. */
function inTime(promise, none) {
  return new Promise((resolve) => {
    const timer = setTimeout(() => resolve(none), WAIT_MS);
    promise.then((v) => { clearTimeout(timer); resolve(v); }, (e) => {
      clearTimeout(timer);
      console.warn('[aimeat-auth] This browser\'s notifications could not be read or switched off:', e && e.message);
      resolve(none);
    });
  });
}

/** True on the node's own address and on a subdomain of it, where a push subscription is the node's. */
export function onNodeSite() {
  try {
    const node = new URL(APEX_URL).hostname;
    return location.hostname === node || location.hostname.endsWith('.' + node);
  } catch (e) {
    console.warn('[aimeat-auth] The node\'s own address could not be read, so this browser\'s notifications stay unless the node ended them:', e && /** @type {Error} */ (e).message);
    return false;
  }
}

/**
 * The push subscription this browser holds on this origin, or null. It never asks for permission and
 * never registers a service worker.
 * @returns {Promise<PushSubscription | null>}
 */
export async function thisDevice() {
  if (typeof navigator === 'undefined' || !('serviceWorker' in navigator)) return null;
  return inTime((async () => {
    const registration = await navigator.serviceWorker.getRegistration('/');
    return registration && registration.pushManager ? registration.pushManager.getSubscription() : null;
  })(), null);
}

/**
 * Say that this person logged out. On the node's own address what its pages kept in this browser for
 * the person goes first (public/js/leave-browser.js), whatever page the person pressed Log out on; an
 * app's own address keeps nothing of them, and the node's page removes its own there
 * (app-frame-core.js). A listener tells a log out from a session that ended by `reason: 'signed_out'`.
 * @param {{ ghii?: string|null, owner?: string|null }|null} session the session that ended
 * @param {boolean} onAppOrigin
 */
export function announceLogOut(session, onAppOrigin) {
  if (!onAppOrigin) leaveBrowser(personOf(session));
  emit('logout', { reason: 'signed_out', ghii: session?.ghii || null, owner: session?.owner || null });
}

/**
 * Drop the browser's subscription after the sign-out. `ended` is the node's `push_device_ended`: true
 * when it ended the device, false when the device is not the signed-out account's, and null or undefined
 * when the node could not judge it or gave no answer.
 * @param {PushSubscription | null} device
 * @param {boolean | null | undefined} ended
 */
export async function leaveDevice(device, ended) {
  if (!device || ended === false) return;
  if (ended !== true && !onNodeSite()) return;
  await inTime(device.unsubscribe(), false);
}

/**
 * The sign-out request of session.js: end the session at the node, with this browser's push address in
 * it, so the node stops sending the account's notifications here; then drop the browser's subscription.
 * It never throws, because the page has already cleared its own state.
 * @param {string | null | undefined} jwt
 * @param {PushSubscription | null} device
 */
export async function revokeWithDevice(jwt, device) {
  let ended = null;
  try {
    // keepalive: the page may go right after a Log out, and the isolated frame is replaced by one for nobody.
    const res = await fetch(NODE_URL + '/v1/auth/revoke', {
      method: 'POST', credentials: 'include', keepalive: true,
      headers: { 'Content-Type': 'application/json', ...(jwt ? { 'Authorization': 'Bearer ' + jwt } : {}) },
      ...(device ? { body: JSON.stringify({ push_endpoint: device.endpoint }) } : {}),
    });
    if (device) ended = (await res.json())?.data?.push_device_ended;
  } catch (e) { // the node's refresh cookie may still be valid
    console.warn('[aimeat-auth] Sign-out could not reach the node; the server session may still be open:', e && /** @type {Error} */ (e).message);
  }
  await leaveDevice(device, ended);
}

/**
 * End a token that arrived after the sign-out. A renewal that was under way may have set a new sign-in
 * cookie too, so the cookie goes with the request while nobody is signed in (`alone`); once somebody
 * has signed in again the cookie is theirs and stays out of it.
 * @param {string} jwt
 * @param {boolean} alone nobody is signed in in this page now
 * @returns {Promise<void>}
 */
export async function revokeLate(jwt, alone) {
  try {
    await fetch(NODE_URL + '/v1/auth/revoke', {
      method: 'POST', credentials: alone ? 'include' : 'omit',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + jwt },
    });
  } catch (e) {
    console.warn('[aimeat-auth] A token that arrived after the sign-out could not be ended at the node; it ends by itself within the hour:', e && /** @type {Error} */ (e).message);
  }
}
