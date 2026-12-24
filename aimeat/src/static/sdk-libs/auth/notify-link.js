/**
 * @file auth/notify-link.js
 * @description The link of a notification an app sends. The node takes a path of its own only, so a
 *   notification never opens another site; an app knows its own page by the address in the browser, which
 *   on an app origin is another host. This turns an address inside this page into the app's path on the
 *   node, which opens the app at the same view. Every other link goes to the node as it was given.
 * @structure notifyLink(link, session, here)
 * @usage body: JSON.stringify({ title, link: notifyLink(opts.link, session) })
 * @version-history
 *   v1.0.0 — 2026-12-24 — Initial: an app's `location.origin + '#/loans/1'` was refused with a 400 the app
 *     did not show, so the person got no notification.
 */
import { APEX_URL } from './config.js';

/**
 * @param {any} link  what the app gave: a path of the node, an address of this page, or a view ('#/loans/1')
 * @param {any} session  its `_app` is `<owner>/<file>` on an app origin
 * @param {string} [here]  the page's address; the browser's own by default
 * @returns {any}
 */
export function notifyLink(link, session, here) {
  const page = here || (typeof location === 'undefined' ? '' : location.href);
  if (typeof link !== 'string' || !link || link.charAt(0) === '/' || !page) return link;
  let to;
  let at;
  try { at = new URL(page); to = new URL(link, page); } catch (e) {
    console.warn('[aimeat-auth] notify: the link is no address, and the node will refuse it: ' + link, e);
    return link;
  }
  if (to.origin !== at.origin) return link;
  const rest = to.search + to.hash;
  if (session && session._app && to.pathname === at.pathname) return '/v1/apps/' + String(session._app).split('/').map(encodeURIComponent).join('/') + rest;
  // Served on the node's own address, the page's path is a path of the node.
  return APEX_URL && at.href.indexOf(APEX_URL + '/') === 0 ? to.pathname + rest : link;
}
