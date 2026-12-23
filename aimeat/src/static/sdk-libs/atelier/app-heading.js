/**
 * @file atelier/app-heading.js
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The app's name in the bar is the page's level-1 heading until the page has an h1 of
 *   its own (a hero, a status band, the app's markup). A screen reader's list of headings starts from
 *   that level, and a sign-in card, an app with no hero and a game had none. Only the role changes:
 *   the element, its class and its look stay as they are.
 * @structure appHeading(heading) → stop
 * @usage const stop = appHeading(titleSpan); … stop();
 * @version-history
 *   v0.1.0 — 2026-12-23 — Initial (measured by pnpm a11y:sweep --only-templates: both app shells had no heading).
 */

/** How long after a change the page is asked again, so a screen drawn in many steps asks once. */
const SETTLE_MS = 200;

/**
 * @param {HTMLElement} heading  the bar's title
 * @returns {() => void} stop watching
 */
export function appHeading(heading) {
  function sync() {
    if (document.querySelector('h1')) {
      heading.removeAttribute('role');
      heading.removeAttribute('aria-level');
    } else {
      heading.setAttribute('role', 'heading');
      heading.setAttribute('aria-level', '1');
    }
  }
  sync();
  if (typeof MutationObserver !== 'function' || !document.body) return function () {};
  /** @type {ReturnType<typeof setTimeout>|null} */
  let timer = null;
  const watch = new MutationObserver(function () {
    if (timer === null) timer = setTimeout(function () { timer = null; sync(); }, SETTLE_MS);
  });
  watch.observe(document.body, { childList: true, subtree: true });
  return function () {
    watch.disconnect();
    if (timer !== null) clearTimeout(timer);
  };
}
