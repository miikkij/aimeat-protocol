/**
 * @file src/static/sdk-libs/auth/modal-speech.js
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What the sign-in dialog says to a screen reader without the focus moving.
 *
 *   speakMessages(modal) marks the dialog's message lines after each drawing: an error line
 *   (.aimeat-err) is an alert, and a line that reports progress or success (.aimeat-msg, and the hints
 *   whose id ends in -msg) is a status. They were plain paragraphs, so a refused sign-in showed its
 *   reason on the screen and a screen reader said nothing (WCAG 4.1.3).
 *
 *   closeOnEscape(modal, form) is the dialog's Escape. With nothing typed the first press closes it.
 *   With something typed the first press keeps the text and says, on the screen and to a screen
 *   reader, that a second press closes; until 2026-12-22 every press was ignored without a word. Any
 *   other key or a new drawing starts again from the first press. The listener is added once per dialog,
 *   because one per drawing would count a single press several times.
 * @structure speakMessages(root) · ESC_NOTE_HTML · closeOnEscape(modal, form)
 * @usage
 *   speakMessages(modal);                       // in wireModal, after each drawing
 *   closeOnEscape(modal, { locked, typed, words });   // once, when the dialog opens
 * @version-history
 *   v1.0.1 -- 2026-12-24 -- The note about a second Escape is an alert. As a status it waited for other
 *     speech, and with an error showing VoiceOver did not read it at all.
 *   v1.0.0 -- 2026-12-22 -- Initial: the first run with NVDA and VoiceOver.
 */

/** The line that says what a second Escape does. In the markup from the start: a live region has to
 *  be on the page before its text changes, or the change is not read. An alert, not a status: it
 *  answers a key press that seems to do nothing, and VoiceOver dropped the status while an error showed. */
export var ESC_NOTE_HTML = '<p id="aimeat-esc-note" class="aimeat-esc-note" role="alert"></p>';

/** Give every message line in `root` the role that makes a screen reader read it when it changes. */
export function speakMessages(root) {
  root.querySelectorAll('.aimeat-err').forEach(function (/** @type {Element} */ el) { el.setAttribute('role', 'alert'); });
  root.querySelectorAll('.aimeat-msg, .aimeat-hint[id$="-msg"]').forEach(function (/** @type {Element} */ el) { el.setAttribute('role', 'status'); });
}

/**
 * Close the dialog on Escape: at once when nothing is typed, on the second press when something is.
 * @param {HTMLElement} modal the dialog's outer element, already on the page
 * @param {{ locked: () => boolean, typed: () => boolean, words: () => string }} form
 *   locked: a step that only its own button closes · typed: a field holds text · words: the note's text
 */
export function closeOnEscape(modal, form) {
  /** @type {HTMLElement|null} */ var asked = null;
  function forget() {
    if (asked) asked.textContent = '';
    asked = null;
  }
  function onKey(/** @type {KeyboardEvent} */ e) {
    if (!document.body.contains(modal)) { document.removeEventListener('keydown', onKey); return; }
    if (e.key !== 'Escape') { forget(); return; }
    // Escape inside an input method closes its candidate list, and a held key repeats: neither is a press.
    if (e.isComposing || e.repeat || form.locked()) return;
    var note = document.getElementById('aimeat-esc-note');
    if (!form.typed() || !note || asked === note) { modal.remove(); return; }
    asked = note;
    note.textContent = form.words();
    if (typeof note.scrollIntoView === 'function') note.scrollIntoView({ block: 'nearest' });
  }
  document.addEventListener('keydown', onKey);
}
