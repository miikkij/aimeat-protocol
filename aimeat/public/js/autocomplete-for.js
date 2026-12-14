/**
 * @file public/js/autocomplete-for.js
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What a field tells the browser about filling it (the autocomplete attribute), for the
 *   typed fields (components/TextField.js). Its own module so a unit test can hold the rule.
 *
 *   Chrome fills a saved password into a hidden field marked autocomplete="off", and the sign-in name
 *   into the text field before it: on 2026-12-14 the admin Config page's Support group got the
 *   operator's name and password in two settings, unasked. "new-password" is the value Chrome does
 *   not fill a saved password into, so a hidden key that password managers keep out of says that.
 * @structure autoCompleteFor({ autoComplete, keepOut, hidden })
 * @usage import { autoCompleteFor } from '/js/autocomplete-for.js';
 * @version-history
 *   v1.0.0 — 2026-12-14 — Initial (wish-config-sivun-salaiset-kent-t-selain-ei-t-yt-niit).
 */

/**
 * The autocomplete value of a field, or undefined for the browser's own default.
 * @param {{ autoComplete?: string, keepOut?: boolean, hidden?: boolean }} field
 *   autoComplete: the page's own value, which always wins; keepOut: password managers keep out of the
 *   field; hidden: the field is typed hidden (a key, a token)
 * @returns {string | undefined}
 */
export function autoCompleteFor({ autoComplete, keepOut, hidden }) {
  if (autoComplete) return autoComplete;
  if (!keepOut) return undefined;
  return hidden ? 'new-password' : 'off';
}
