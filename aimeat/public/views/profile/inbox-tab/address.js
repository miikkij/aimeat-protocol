/**
 * @file public/views/profile/inbox-tab/address.js
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The address of one conversation, or of one message in it, on the Messages page:
 *   `/v1/profile?tab=messages&conversation=<id>` and `...&message=<id>`. The server forms the same
 *   string (src/services/message/address.ts) for the `url` field of every tool and route that returns a
 *   conversation or a message, and test/unit/message-address.test.ts holds the two together (TARGET-098).
 *
 *   readAddress() reads what a link asks for: the two parameters, or the older form the notices use,
 *   `#inbox/<id>` (and `#inbox/req:<id>` for a contact request), which a cold load used to ignore.
 *   showAddress() keeps the address bar on the open conversation's address, so the address a person
 *   copies is the one a tool gives. findConversation() finds an id in the person's own list, a folded
 *   row included: the page opens only what that list holds and asks the server nothing about any other
 *   id, so an unknown id and another person's id look the same. pointAtMessage() scrolls one message
 *   into view and marks it.
 * @structure MESSAGES_PAGE_PATH · conversationPath · readAddress · showAddress · findConversation · pointAtMessage
 * @usage const asked = readAddress(); if (asked) openAddressed(asked);
 * @version-history
 *   v1.1.0 — 2026-12-12 — A message taller than the thread's pane comes into view at its start: centred,
 *     a long message showed its middle, with its sender and first words above the pane (seen on aimeat.io).
 *   v1.0.0 — 2026-12-12 — Initial (TARGET-098).
 */
import { swallowed } from '/js/swallowed.js';

/** The Messages page itself. */
export const MESSAGES_PAGE_PATH = '/v1/profile?tab=messages';

/** The address of a conversation, or of one message in it, relative to the node. */
export function conversationPath(conversationId, messageId) {
  const m = messageId ? `&message=${encodeURIComponent(messageId)}` : '';
  return `${MESSAGES_PAGE_PATH}&conversation=${encodeURIComponent(conversationId)}${m}`;
}

/**
 * What the address asks the page to open: { conversationId, messageId, fromRequest }, or null.
 * @param {{ search: string, hash: string }} [loc]
 */
export function readAddress(loc = window.location) {
  const q = new URLSearchParams(loc.search || '');
  const conversationId = (q.get('conversation') || '').trim();
  if (conversationId) return { conversationId, messageId: (q.get('message') || '').trim() || null, fromRequest: false };
  const m = /^#inbox\/(req:)?(.+)$/i.exec(loc.hash || '');
  if (!m) return null;
  let id = m[2];
  try { id = decodeURIComponent(id); } catch (err) { swallowed('inbox-tab/address: hash id', err); }
  return { conversationId: id, messageId: null, fromRequest: !!m[1] };
}

/**
 * The address bar names the open conversation, or the Messages page when none is open. Only while the
 * address names the Messages page: another page's address is that page's.
 * @param {string|null} conversationId
 */
export function showAddress(conversationId) {
  try {
    if (window.location.pathname !== '/v1/profile') return;
    if (new URLSearchParams(window.location.search).get('tab') !== 'messages') return;
    const path = conversationId ? conversationPath(conversationId) : MESSAGES_PAGE_PATH;
    if (window.location.pathname + window.location.search + window.location.hash === path) return;
    window.history.replaceState(window.history.state, '', path);
  } catch (err) { swallowed('inbox-tab/address: showAddress', err); }
}

/** The row of the person's own list for one conversation id: a top row or one folded under it. */
export function findConversation(conversations, id) {
  for (const c of conversations || []) {
    if (c.conversationId === id) return c;
    const folded = (c.folded || []).find((f) => f.conversationId === id);
    if (folded) return folded;
  }
  return null;
}

/** The nearest element above `el` that scrolls, or null. */
function scrollerOf(el) {
  for (let p = el.parentElement; p; p = p.parentElement) {
    const y = getComputedStyle(p).overflowY;
    if ((y === 'auto' || y === 'scroll') && p.scrollHeight > p.clientHeight) return p;
  }
  return null;
}

/**
 * Scroll one message of the open thread into view and mark it, once it is drawn. An instant scroll,
 * so the thread's own pin to its newest message (use-thread-ux.js) sees a move and stops. A message
 * taller than the thread's pane comes into view at its start, where its sender and first words are;
 * a shorter one is centred. The mark is flashMessage's, without its centring scroll, which would put a
 * tall message's start out of view again.
 * @param {string} messageId
 * @param {number} [tries]
 */
export function pointAtMessage(messageId, tries = 20) {
  const domId = `inbox-msg-${messageId}`;
  const el = document.getElementById(domId);
  if (!el) {
    if (tries > 0) setTimeout(() => pointAtMessage(messageId, tries - 1), 100);
    return;
  }
  const pane = scrollerOf(el);
  const tall = el.getBoundingClientRect().height > (pane ? pane.clientHeight : window.innerHeight) - 24;
  el.scrollIntoView({ block: tall ? 'start' : 'center' });
  el.classList.add('message--flash');
  setTimeout(() => el.classList.remove('message--flash'), 1400);
}
