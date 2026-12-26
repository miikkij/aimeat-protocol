/**
 * @file atelier/ai-person.js
 * @description Whose conversation an AI block holds. The four AI blocks (aide.js, ai-chat.js, ai-task.js,
 *   decision.js) keep a person's questions and the answers while the page is open, and an account change does
 *   not reload the page. This one helper tells a block when the person whose text it holds has left, so it
 *   can empty itself, and tells a call that was under way that its answer has no reader any more.
 *
 *   A person who signs in where nobody was signed in leaves nobody: the block keeps what it holds. A renewed
 *   session of the same person is no change (_core/account-change.js onPersonChange).
 * @structure followPerson(root, onLeft) → { mark, stop }
 * @usage
 *   const person = followPerson(root, reset);
 *   const left = person.mark(); const r = await call(); if (left()) return null;
 * @version-history
 *   v0.84.0 — 2026-12-26 — Initial (security review portion 84).
 */
import { onPersonChange } from '../_core/account-change.js';

/**
 * @param {HTMLElement} root  the block's own element
 * @param {() => void} onLeft  called when the person the block held text for is not signed in any more
 * @returns {{ mark: () => () => boolean, stop: () => void }}
 *   mark() notes who is here now and returns the question "has that person left since?"
 */
export function followPerson(root, onLeft) {
  let count = 0;
  const stop = onPersonChange(function (/** @type {string} */ _next, /** @type {string} */ left) {
    if (!left) return;
    count += 1;
    onLeft();
    // A block the app took off the page without destroy() is empty now and listens no further, as watch() does.
    if (!root.isConnected) stop();
  });
  return {
    mark: function () {
      const mine = count;
      return function () { return mine !== count; };
    },
    stop: stop,
  };
}
