/**
 * @file public/js/writes-elsewhere.js
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Whether the person writes in another field now. A page that puts the cursor in a field some
 *   time after it opened (an editor that loads, a box that waits for its data) asks this first: moving the
 *   cursor then would send the rest of what they write into the wrong field.
 * @structure writesElsewhere(field?)
 * @usage if (!writesElsewhere(box)) box.focus();
 * @version-history
 *   v1.0.0 — 2026-12-27 — Initial.
 */

/**
 * @param {Element | null} [field] The field the page wants to focus; the cursor in it is not elsewhere.
 * @returns {boolean}
 */
export function writesElsewhere(field = null) {
  const at = document.activeElement;
  return !!at && at !== field && at.matches('input, textarea, select, [contenteditable="true"]');
}
