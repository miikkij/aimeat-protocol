/**
 * @file public/js/services/pressed-sentence.js
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Whether the sentence in a page's address (`say=`) came from a press in this page load.
 *   The home sends a person's sentence to the page that plans it, and that page asks an AI model at once,
 *   which uses the person's own AI allowance. Anybody can write such an address, so the address alone
 *   only fills the box: the page asks the model by itself only when navigateWith() brought the person,
 *   and one time.
 *
 *   The mark is kept in memory, so a link from another site, a reload and a new tab never have it. The
 *   person then presses the page's own button.
 * @structure navigateWith(navigate, path, sentence) · takePressed(sentence)
 * @usage navigateWith(navigate, '/v1/home?new-goal=1&say=' + encodeURIComponent(s), s);
 *   const [pressed] = useState(() => takePressed(said));
 * @version-history
 *   v1.0.0 — 2026-12-26 — Initial (security review portion 81).
 */

/** @type {string | null} */
let pressed = null;

/**
 * Open a page with the sentence the person just gave with a press.
 * @param {((path: string) => void) | undefined} navigate
 * @param {string} path the page's address, with the sentence as `say=`
 * @param {string} sentence the same sentence, '' when the person asked for a suggestion
 */
export function navigateWith(navigate, path, sentence) {
  pressed = sentence;
  navigate?.(path);
}

/**
 * Whether this sentence came from navigateWith(). Any answer uses the mark up.
 * @param {string | null} sentence the address's `say`, null when it has none
 * @returns {boolean}
 */
export function takePressed(sentence) {
  const yes = sentence !== null && pressed === sentence;
  pressed = null;
  return yes;
}
