/**
 * @file src/static/sdk-libs/auth/modal-focus.js
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The sign-in dialog's keyboard focus. The dialog is a div drawn over the page, and
 *   until 2026-12-20 the focus stayed on the button that opened it: the next Tab went to the page
 *   behind, and the fields came after the page's footer links (ACCESSIBILITY.md, limitation 1).
 *
 *   holdFocus(modal) does three things for the life of one dialog. When the dialog opens, focus moves
 *   to its first field (or its first control, when the view on screen has no field), and again after
 *   a redraw that took the focused field away. While it is
 *   open, Tab and Shift+Tab go round the dialog's own controls and never leave it. When it leaves the
 *   page, by any of its ways out, focus goes back to the control that opened it, if that control is
 *   still on the page and nothing else has taken the focus. The role and the name of the dialog are
 *   in its markup (modal.js, buildModalInner), because a redraw replaces everything inside `modal`.
 * @structure focusables(root) · firstTarget(root) · holdFocus(modal)
 * @usage
 *   document.body.appendChild(modal);
 *   render(true);
 *   holdFocus(modal);   // after the first drawing
 * @version-history
 *   v1.0.0 -- 2026-12-20 -- Initial: focus on open, Tab kept inside, focus back on close.
 */

var FOCUSABLE = 'a[href],button:not([disabled]),input:not([disabled]):not([type="hidden"]),select:not([disabled]),'
  + 'textarea:not([disabled]),[tabindex]:not([tabindex="-1"])';

/** The controls a person can reach with Tab inside `root`, in document order, visible ones only. */
function focusables(root) {
  return Array.prototype.filter.call(root.querySelectorAll(FOCUSABLE), function (/** @type {HTMLElement} */ el) {
    return el.getClientRects().length > 0 && getComputedStyle(el).visibility !== 'hidden';
  });
}

/** Where focus goes when the dialog opens: the first field a person types in, else the first control. */
function firstTarget(root) {
  var all = focusables(root);
  for (var k = 0; k < all.length; k++) {
    var el = all[k];
    if ((el.tagName === 'INPUT' && !/^(checkbox|radio|button|submit)$/.test(el.type)) || el.tagName === 'TEXTAREA') return el;
  }
  return all[0] || null;
}

/**
 * Keep the keyboard focus with the dialog from the moment it opens until it leaves the page.
 * @param {HTMLElement} modal the dialog's outer element, already on the page and drawn once
 */
export function holdFocus(modal) {
  var opener = /** @type {HTMLElement|null} */ (document.activeElement && document.activeElement !== document.body ? document.activeElement : null);

  // The dialog's opening animation does not move the fields, so the focus goes now; a timeout lets
  // a caller that opens a step of its own straight after the first drawing focus that step instead.
  setTimeout(function () {
    if (!document.body.contains(modal) || modal.contains(document.activeElement)) return;
    var target = firstTarget(modal);
    if (target) target.focus();
  }, 30);

  function onKey(/** @type {KeyboardEvent} */ e) {
    if (!document.body.contains(modal)) { document.removeEventListener('keydown', onKey, true); return; }
    if (e.key !== 'Tab') return;
    var all = focusables(modal);
    if (!all.length) return;
    var first = all[0], last = all[all.length - 1], active = document.activeElement;
    if (!modal.contains(active)) { e.preventDefault(); first.focus(); return; }
    if (e.shiftKey && active === first) { e.preventDefault(); last.focus(); return; }
    if (!e.shiftKey && active === last) { e.preventDefault(); first.focus(); }
  }
  document.addEventListener('keydown', onKey, true);

  // The dialog draws itself again when its full dictionary arrives, when the language changes and
  // when a tab switches; each drawing replaces every element, and the field that had the focus goes
  // with it. When a drawing leaves the focus nowhere, it goes to the first field of the new drawing.
  var redraws = typeof MutationObserver === 'function' ? new MutationObserver(function () {
    var active = document.activeElement;
    if (!active || active === document.body) {
      var target = firstTarget(modal);
      if (target) target.focus();
    }
  }) : null;
  if (redraws) redraws.observe(modal, { childList: true });

  // Every way out calls modal.remove() (the X, Cancel, Escape, the page behind, a finished sign-in,
  // a newer dialog), so that is where the focus is given back.
  var removeBefore = modal.remove.bind(modal);
  modal.remove = function () {
    var hadFocus = modal.contains(document.activeElement);
    removeBefore();
    document.removeEventListener('keydown', onKey, true);
    if (redraws) redraws.disconnect();
    var free = hadFocus || !document.activeElement || document.activeElement === document.body;
    if (opener && free && document.body.contains(opener)) opener.focus();
  };
}
