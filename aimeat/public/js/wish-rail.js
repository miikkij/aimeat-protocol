/**
 * @file public/js/wish-rail.js
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Where a wish typed on the front page goes once the person is signed in. The wish box
 *   stores the sentence in this tab's sessionStorage ('aimeat.wish', views/landing-doors.js). With a
 *   chat that answers, the person lands in the chat with the sentence in the composer, as before
 *   (views/chat.js drains it). With a chat that cannot answer (no chat agent, an agent that does not
 *   start, or no key that may pay), the person lands on their home, where the wish is their first task
 *   (views/home/wish-task.js). Decided 2026-11-28 (Jouni): a node with the chat off showed "the chat is
 *   off on this server" and the wish was gone.
 *
 *   The wish is only carried and shown: nothing is created from it without the person's press.
 *
 *   No imports: the unit test and the E2E suite load this file in node, and the SPA passes in how it
 *   reads the chat status and which storage it uses.
 * @structure WISH_KEY · readWish(store) · clearWish(store) · chatAnswers(status) · wishLanding(readStatus)
 * @usage import { readWish, wishLanding } from '/js/wish-rail.js';
 * @version-history
 *   v1.0.0 — 2026-11-28 — Initial.
 */

/** The sessionStorage key the front page's wish box writes and the chat composer drains. */
export const WISH_KEY = 'aimeat.wish';

/** The chat's own page, where a wish lands while the chat answers. */
export const CHAT_PATH = '/v1/chat';
/** The person's home, where a wish lands while the chat cannot answer. */
export const HOME_PATH = '/v1/home';

/**
 * The wish waiting in this tab, trimmed; '' when there is none, when it is only white space, or when
 * the storage refuses (a private window).
 * @param {{ getItem: (key: string) => string|null }} store
 * @returns {string}
 */
export function readWish(store) {
  try {
    return String(store?.getItem(WISH_KEY) || '').trim();
  } catch (err) {
    console.warn('[aimeat] the wish could not be read:', err);
    return '';
  }
}

/**
 * The person removed the wish, or it went where it belongs.
 * @param {{ removeItem: (key: string) => void }} store
 */
export function clearWish(store) {
  try {
    store?.removeItem(WISH_KEY);
  } catch (err) {
    console.warn('[aimeat] the wish could not be removed:', err);
  }
}

/**
 * Whether the chat answers, by the same test the chat page uses (views/chat.js): GET /v1/chat/status
 * `state` is 'ready', or, from a node older than `state`, `enabled` is true.
 * @param {any} status the data of GET /v1/chat/status
 * @returns {boolean}
 */
export function chatAnswers(status) {
  if (!status || typeof status !== 'object') return false;
  return status.state ? status.state === 'ready' : status.enabled === true;
}

/**
 * Where a person with a waiting wish goes: the chat while it answers, the home while it does not.
 * A status that cannot be read keeps the path the front page always took (the chat), because that is
 * the behaviour when the chat is available.
 * @param {() => Promise<any>} readStatus resolves to the data of GET /v1/chat/status, or null
 * @returns {Promise<string>}
 */
export async function wishLanding(readStatus) {
  let status;
  try {
    status = await readStatus();
  } catch (err) {
    console.warn('[aimeat] the chat status could not be read for the wish:', err);
    return CHAT_PATH;
  }
  if (!status) return CHAT_PATH;
  return chatAnswers(status) ? CHAT_PATH : HOME_PATH;
}
