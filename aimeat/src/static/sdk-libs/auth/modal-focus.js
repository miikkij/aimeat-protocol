/**
 * @file src/static/sdk-libs/auth/modal-focus.js
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The sign-in dialog's keyboard focus. The dialog is a div drawn over the page, and
 *   until 2026-12-20 the focus stayed on the button that opened it: the next Tab went to the page
 *   behind, and the fields came after the page's footer links (ACCESSIBILITY.md, limitation 1).
 *
 *   holdFocus(modal) does three things for the life of one dialog. When the dialog opens, focus moves
 *   to its first field (or its first control, when the view on screen has no field). A redraw takes the
 *   focused field away; the focus then goes to the same field of the new drawing, at the same place in
 *   its text, and to the first field only when that field is gone. While it is
 *   open, Tab and Shift+Tab go round the dialog's own controls and never leave it. When it leaves the
 *   page, by any of its ways out, focus goes back to the control that opened it, if that control is
 *   still on the page and nothing else has taken the focus. The role and the name of the dialog are
 *   in its markup (modal.js, buildModalInner), because a redraw replaces everything inside `modal`.
 *
 *   focusSoon(el, ms) is how a step puts the focus on its own field after a moment. It leaves the focus
 *   with the person who has gone to another field meanwhile.
 * @structure holds(root, el) · focusOn(el) · focusSoon(el, ms) · focusables(root) · firstTarget(root) · followViewport(modal) ·
 *   sameField(root, was) · holdFocus(modal)
 * @usage
 *   document.body.appendChild(modal);
 *   render(true);
 *   holdFocus(modal);   // after the first drawing
 * @version-history
 *   v1.2.0 -- 2026-12-27 -- A redraw gives the focus back to the field that had it. It went to the first field,
 *     so the end of a password typed while the dialog's words arrived showed in the username field. And
 *     focusSoon: a step's delayed focus never leaves a field the person has gone to.
 *   v1.1.0 -- 2026-12-21 -- The dialog follows the visual viewport (followViewport): on an iPhone the
 *     keyboard covered the username field, and the dialog could not scroll it into view.
 *   v1.0.0 -- 2026-12-20 -- Initial: focus on open, Tab kept inside, focus back on close.
 */

var FOCUSABLE = 'a[href],button:not([disabled]),input:not([disabled]):not([type="hidden"]),select:not([disabled]),'
  + 'textarea:not([disabled]),[tabindex]:not([tabindex="-1"])';

// The dialog is also drawn on the minimal page of the unit tests, whose elements have no contains(),
// no layout and no focus(); there these helpers answer as if the element were not on the page.
/** Whether `el` is `root` or inside it. */
function holds(root, el) {
  return !!el && !!root && typeof root.contains === 'function' && root.contains(el);
}

/** Move the focus to `el` when it can take it. */
function focusOn(el) {
  if (el && typeof el.focus === 'function') { placed = el; el.focus(); }
}

/** The element this file focused last, which is not a place the person chose. */
var placed = /** @type {Element|null} */ (null);

/**
 * Focus `el` in `ms` milliseconds, unless the person has gone to another field by then. The timer can come
 * late on a busy page, and what is typed must stay in the field it was begun in.
 * @param {any} el
 * @param {number} ms
 */
export function focusSoon(el, ms) {
  var before = document.activeElement;
  setTimeout(function () {
    var now = document.activeElement;
    if (now && now !== before && now !== placed && now !== el && /^(INPUT|TEXTAREA|SELECT)$/.test(now.tagName)) return;
    focusOn(el);
  }, ms);
}

/** The controls a person can reach with Tab inside `root`, in document order, visible ones only. */
function focusables(root) {
  if (typeof root.querySelectorAll !== 'function') return [];
  return Array.prototype.filter.call(root.querySelectorAll(FOCUSABLE), function (/** @type {HTMLElement} */ el) {
    if (typeof el.getClientRects !== 'function' || typeof getComputedStyle !== 'function') return false;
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

/** The field of the present drawing that `was`, a field of an earlier one, stood for; null when it is gone. */
function sameField(root, was) {
  var again = was && was.id && !holds(root, was) ? document.getElementById(was.id) : null;
  return again && focusables(root).indexOf(again) >= 0 ? again : null;
}

/**
 * Keep the dialog inside the part of the window a person sees. A phone's on-screen keyboard shrinks
 * the visual viewport and leaves the layout viewport as it was, so a scrim fixed to the layout
 * viewport reaches under the keyboard, has nothing to scroll, and the focused field stays hidden.
 * This writes the visual viewport's top and height on the dialog (modal-styles.js reads them on the
 * scrim, which a redraw replaces, so they live on `modal`) and brings a focused field into view.
 * @param {HTMLElement} modal the dialog's outer element
 * @returns {() => void} stops following
 */
function followViewport(modal) {
  var vv = typeof window !== 'undefined' ? window.visualViewport : null;
  if (!vv || !modal.style || typeof modal.style.setProperty !== 'function') return function () {};
  var view = vv;
  function place() {
    modal.style.setProperty('--aimeat-vv-top', view.offsetTop + 'px');
    modal.style.setProperty('--aimeat-vv-height', view.height + 'px');
    var active = /** @type {HTMLElement|null} */ (document.activeElement);
    if (holds(modal, active) && active && /^(INPUT|TEXTAREA|SELECT)$/.test(active.tagName) && typeof active.scrollIntoView === 'function') {
      active.scrollIntoView({ block: 'nearest' });
    }
  }
  place();
  view.addEventListener('resize', place);
  view.addEventListener('scroll', place);
  return function () {
    view.removeEventListener('resize', place);
    view.removeEventListener('scroll', place);
  };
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
    if (!holds(document.body, modal) || holds(modal, document.activeElement)) return;
    focusOn(firstTarget(modal));
  }, 30);

  function onKey(/** @type {KeyboardEvent} */ e) {
    if (!holds(document.body, modal)) { document.removeEventListener('keydown', onKey, true); return; }
    if (e.key !== 'Tab') return;
    var all = focusables(modal);
    if (!all.length) return;
    var first = all[0], last = all[all.length - 1], active = document.activeElement;
    if (!holds(modal, active)) { e.preventDefault(); focusOn(first); return; }
    if (e.shiftKey && active === first) { e.preventDefault(); focusOn(last); return; }
    if (!e.shiftKey && active === last) { e.preventDefault(); focusOn(first); }
  }
  document.addEventListener('keydown', onKey, true);

  // The dialog draws itself again when its full dictionary arrives, when the language changes and
  // when a tab switches; each drawing replaces every element, and the field that had the focus goes
  // with it. The person may be in the middle of a word there, so the same field of the new drawing gets
  // the focus, with the cursor where it was; without one, the first field.
  var had = /** @type {any} */ (null);
  if (typeof modal.addEventListener === 'function') modal.addEventListener('focusin', function (e) { had = e.target; });
  var redraws = typeof MutationObserver === 'function' ? new MutationObserver(function () {
    var active = document.activeElement;
    if (active && active !== document.body) return;
    var was = had, again = /** @type {any} */ (sameField(modal, was));
    focusOn(again || firstTarget(modal));
    // An email field has no cursor place to read (null), and the browser puts the cursor at its end.
    if (again && typeof was.selectionStart === 'number') again.setSelectionRange(was.selectionStart, was.selectionEnd);
  }) : null;
  if (redraws) redraws.observe(modal, { childList: true });

  var stopViewport = followViewport(modal);

  // Every way out calls modal.remove() (the X, Cancel, Escape, the page behind, a finished sign-in,
  // a newer dialog), so that is where the focus is given back.
  var removeBefore = modal.remove.bind(modal);
  modal.remove = function () {
    var hadFocus = holds(modal, document.activeElement);
    removeBefore();
    document.removeEventListener('keydown', onKey, true);
    if (redraws) redraws.disconnect();
    stopViewport();
    var free = hadFocus || !document.activeElement || document.activeElement === document.body;
    if (opener && free && holds(document.body, opener)) focusOn(opener);
  };
}
