/**
 * @file atelier/dialog.js
 * @description THE DIALOG DEPARTMENT — the modal family the kit was missing, so every app had
 *   been hand-rolling its own overlay, its own focus trap and its own Escape key (and getting
 *   at least one of the three wrong).
 *
 *   BUILT ON NATIVE <dialog> + showModal(), deliberately: the browser gives the focus trap, the
 *   Escape key, the top layer above every stacking context, the inert background and the focus
 *   RETURN to whatever opened it. That is the whole accessibility contract for free and correct,
 *   which is what lets the kit keep its promise that an app never writes a line of ARIA. The kit
 *   adds what the browser does not: the entrance, the look's own surface, the button row, the
 *   scrim, and the phone-shaped variant that arrives from the bottom edge.
 *
 *   FOUR DOORS, ONE MECHANISM: dialog() is the surface; confirm() and prompt() are the two
 *   questions an app actually asks, each answering with a PROMISE so the calling code reads
 *   straight down; sheet() is dialog() arriving from the bottom for a phone. Every one of them
 *   is dismissible, and a dismiss is always the safe answer (false / null) — a person closing a
 *   box must never be read as agreement.
 * @structure dialog(spec) → { el, close, destroy } · confirm(spec) → Promise<boolean> ·
 *   prompt(spec) → Promise<string|null> · sheet(spec) → { el, close, destroy }
 * @usage
 *   const ok = await AIMEAT.atelier.confirm({ title: 'Delete the draft?', tone: 'danger' });
 *   const name = await AIMEAT.atelier.prompt({ title: 'Name this list', label: 'Name' });
 * @parts dialog root · panel · head · title · close · body · text · before · after · actions · action
 * @slots dialog before() · after() · actions() · aside()
 * @variants dialog danger · celebrate · ai · roomy · wide
 * @fork dialog Do not: the focus trap, Escape and focus return are the browser's through native <dialog>, and a hand-rolled overlay loses all three. Put your own markup in body(host) instead.
 * @use dialog open · confirm
 * @version-history
 *   v0.84.0 — 2026-12-26 — confirm() closes with "no" when the person it asked is not signed in any more (security
 *     review portion 84).
 *   v0.84.0 — 2026-12-26 — `focus`: the element inside that has the focus when the dialog opens.
 *   v0.70.0 — 2026-11-21 — An action closes its dialog: without `run` the press closes it with the
 *     action's id as the reason, and a `run` that returns anything but `false` (or whose promise
 *     resolves so) closes it once it has run. `false`, a throw or a rejection keeps it open.
 *     `keepOpen: true` on an action or `autoClose: false` on the dialog keeps the old behaviour.
 *   2026-10-30 - Require a backdrop press before dismissing on click; dragging a text selection
 *     from a field to the backdrop keeps the dialog and its form values open.
 *   v0.59.0 — 2026-09-29 — A dialog wears the app's look (wearLook): it sits on the body, outside
 *     the frame that carries the look's tokens, and a workbench app's dialog drew in the default look.
 *   v0.51.0 — 2026-09-05 — FOUR SLOTS AND ELEVEN NAMED PARTS: `parts.before` opens the body,
 *     `parts.after` closes it, `parts.actions` puts the app's own row (a "don't ask again", a
 *     note) beside the kit's buttons, `parts.aside` marks the head, and `tone` / `size` are
 *     stamped as `data-ak-variant` so an app reads a dialog's shape the way it reads every other
 *     component's. Forking this one is still refused in words: the focus trap, Escape and focus
 *     return are the browser's through native <dialog>.
 *   v0.25.0 — 2026-08-29 — Initial (TARGET-074: the dialog department).
 */
import { el, reducedMotion, wearLook } from './dom.js';
import { t } from './i18n.js';
import { mosaic } from './mosaic.js';
import { slotInto } from './parts-model.js';
import { onPersonChange } from '../_core/account-change.js';

/** How far a dialog travels on entry, and from where — the sheet arrives from the edge. */
const ENTER_FROM = { center: '12px', bottom: '100%' };

/** The tones a dialog can carry: what KIND of moment this is, before a word is read. */
const TONES = ['plain', 'danger', 'celebrate', 'ai'];
/** How much room the surface takes — a question is not a form is not a report. */
const SIZES = ['compact', 'roomy', 'wide'];

/**
 * One modal surface. Returns immediately with a handle; the caller decides when it closes.
 *
 * A dialog's SHAPE is design data, not behaviour: `tone`, `size`, `from` and a `layout` body
 * describe what kind of moment this is and what stands in it, which is why the same four
 * fields travel as a Design Book part and can be adopted like any other arrangement.
 * @param {{
 *   title: string, body?: (host: HTMLElement) => void, text?: string,
 *   layout?: object, sources?: Record<string, () => unknown>,
 *   tone?: 'plain'|'danger'|'celebrate'|'ai', size?: 'compact'|'roomy'|'wide',
 *   actions?: Array<{ id: string, label: string, tone?: 'primary'|'ghost'|'danger', run?: () => unknown, keepOpen?: boolean }>,
 *   from?: 'center'|'bottom', dismissible?: boolean, autoClose?: boolean, focus?: string,
 *   onClose?: (reason: string) => void,
 * }} spec  `focus` is a CSS selector: the element inside the dialog that has the focus when it opens
 * @returns {{ el: HTMLDialogElement, close: (reason?: string) => void, destroy: () => void }}
 */
export function dialog(spec) {
  const from = spec.from === 'bottom' ? 'bottom' : 'center';
  const tone = TONES.indexOf(spec.tone || '') >= 0 ? spec.tone : 'plain';
  const size = SIZES.indexOf(spec.size || '') >= 0 ? spec.size : 'compact';
  const dismissible = spec.dismissible !== false;
  const node = /** @type {HTMLDialogElement} */ (el('dialog', {
    class: 'ak-root ak-dialog ak-dialog--' + from + ' ak-dialog--' + tone + ' ak-dialog--' + size,
    'data-ak-part': 'root',
    'data-ak-variant': (spec.tone && tone !== 'plain') ? tone : (size !== 'compact' ? size : null),
    'aria-labelledby': 'ak-dlg-title',
  }));

  const head = el('div', { class: 'ak-dialog__head', 'data-ak-part': 'head' }, [
    el('h2', { class: 'ak-dialog__title', 'data-ak-part': 'title', id: 'ak-dlg-title', text: spec.title }),
    dismissible ? el('button', {
      type: 'button', class: 'ak-btn ak-btn--ghost ak-dialog__x', 'data-ak-part': 'close',
      'aria-label': t('close'), on: { click: function () { close('dismiss'); } },
    }, '✕') : null,
  ]);
  slotInto(head, spec, 'aside', null, { cls: 'ak-dialog__aside' });
  const body = el('div', { class: 'ak-dialog__body', 'data-ak-part': 'body' });
  slotInto(body, spec, 'before', null, { cls: 'ak-dialog__before', tag: 'div' });
  if (spec.text) body.appendChild(el('p', { class: 'ak-dialog__text', 'data-ak-part': 'text', text: spec.text }));
  // A STORED ARRANGEMENT can be the dialog's body: the same mosaic every screen uses, rendered
  // inside the modal. This is what makes a dialog shape adoptable from the Design Book.
  if (spec.layout) {
    mosaic({ target: body, layout: spec.layout, sources: spec.sources || {} });
  }
  if (spec.body) spec.body(body);
  slotInto(body, spec, 'after', null, { cls: 'ak-dialog__after', tag: 'div' });

  const foot = el('div', { class: 'ak-dialog__actions', 'data-ak-part': 'actions' });
  for (const action of spec.actions || []) {
    foot.appendChild(el('button', {
      type: 'button',
      class: 'ak-btn ak-btn--' + (action.tone === 'danger' ? 'danger' : action.tone === 'primary' ? 'primary' : 'ghost'),
      'data-ak-part': 'action',
      'data-ak-action': action.id,
      on: { click: function () { press(action); } },
    }, action.label));
  }

  /**
   * AN ACTION CLOSES ITS DIALOG. Without `run` the press closes it with the action's id as the
   * reason; with `run` the dialog closes once `run` has returned (or its promise has settled) with
   * anything but `false`. `false`, a throw or a rejection keeps it open, so a form that finds a
   * missing field stays on the screen. `keepOpen: true` on an action, or `autoClose: false` on the
   * dialog, is the old behaviour: the press runs `run` and nothing else.
   * @param {{ id: string, run?: () => unknown, keepOpen?: boolean }} action
   */
  function press(action) {
    const auto = spec.autoClose !== false && action.keepOpen !== true;
    if (!action.run) { if (auto) close(action.id); return; }
    let out;
    try { out = action.run(); } catch (err) {
      if (!auto) throw err;
      console.warn('[aimeat-atelier] dialog action "' + action.id + '" threw, so the dialog stays open:', err);
      return;
    }
    if (!auto) return;
    if (out && typeof (/** @type {any} */ (out)).then === 'function') {
      /** @type {Promise<unknown>} */ (out).then(
        function (v) { if (v !== false) close(action.id); },
        function (err) { console.warn('[aimeat-atelier] dialog action "' + action.id + '" failed, so the dialog stays open:', err); },
      );
      return;
    }
    if (out !== false) close(action.id);
  }
  // The app's own row beside the kit's buttons: a "don't ask again", a note, a second door.
  slotInto(foot, spec, 'actions', null, { cls: 'ak-dialog__extra' });

  node.appendChild(el('div', { class: 'ak-dialog__panel', 'data-ak-part': 'panel' },
    [head, body, (spec.actions || []).length || foot.childNodes.length ? foot : null]));
  document.body.appendChild(wearLook(node, document.activeElement));

  let closed = false;
  /** @param {string} [reason] */
  function close(reason) {
    if (closed) return;
    closed = true;
    const done = function () {
      if (node.open) node.close();
      if (node.parentNode) node.parentNode.removeChild(node);
      if (spec.onClose) spec.onClose(reason || 'close');
    };
    if (reducedMotion() || typeof node.animate !== 'function') return done();
    const span = parseFloat(getComputedStyle(node).getPropertyValue('--ak-motion')) || 200;
    const anim = node.animate(
      [{ opacity: 1, transform: 'none' }, { opacity: 0, transform: 'translateY(' + ENTER_FROM[from] + ')' }],
      { duration: span, easing: 'ease-in' },
    );
    anim.onfinish = done;
    // A dropped animation (a hidden tab) must never leave the dialog stuck open.
    anim.oncancel = done;
  }

  let pressedBackdrop = false;
  // The browser's own dismiss paths (Escape, the backdrop) route through the same close.
  node.addEventListener('cancel', function (ev) {
    pressedBackdrop = false;
    ev.preventDefault();
    if (dismissible) close('dismiss');
  });
  if (dismissible) {
    /** @param {MouseEvent} ev */
    const outside = function (ev) {
      const rect = node.getBoundingClientRect();
      return ev.clientX < rect.left || ev.clientX > rect.right
        || ev.clientY < rect.top || ev.clientY > rect.bottom;
    };
    // A selection drag can produce a click on the dialog even when it began in a field.
    // Capture the press before descendants can stop propagation; pointer events cover touch too.
    node.addEventListener('pointerdown', function (ev) {
      pressedBackdrop = ev.isPrimary && ev.button === 0 && ev.target === node && outside(ev);
    }, true);
    node.addEventListener('pointercancel', function () { pressedBackdrop = false; }, true);
    node.addEventListener('click', function (ev) {
      const startedOutside = pressedBackdrop;
      pressedBackdrop = false;
      // Keyboard and programmatic clicks do not complete a pointer press on the backdrop.
      if (startedOutside && ev.button === 0 && ev.detail > 0 && ev.target === node && outside(ev)) close('dismiss');
    }, true);
  }

  node.showModal();
  const first = spec.focus ? node.querySelector(spec.focus) : null;
  if (first) /** @type {HTMLElement} */ (first).focus();
  if (!reducedMotion() && typeof node.animate === 'function') {
    const span = parseFloat(getComputedStyle(node).getPropertyValue('--ak-motion')) || 200;
    const ease = (getComputedStyle(node).getPropertyValue('--ak-ease') || '').trim() || 'cubic-bezier(0.2, 0.7, 0.3, 1)';
    node.animate(
      [{ opacity: 0, transform: 'translateY(' + ENTER_FROM[from] + ')' }, { opacity: 1, transform: 'none' }],
      { duration: span * 1.2, easing: ease },
    );
  }

  return {
    el: node,
    close: close,
    destroy() { close('destroy'); },
  };
}

/**
 * THE ASK. One question, two answers, and a dismiss is always "no" — a person closing a box is
 * never agreement. `tone: 'danger'` colours the confirming button for a destructive answer.
 * It asks one person: when another one, or nobody, is signed in, it closes and the answer is "no". A guest who
 * signs in is still the one it asked.
 * @param {{ title: string, text?: string, confirmLabel?: string, cancelLabel?: string, tone?: 'primary'|'danger' }} spec
 * @returns {Promise<boolean>}
 */
export function confirm(spec) {
  return new Promise(function (resolve) {
    let answer = false;
    const handle = dialog({
      title: spec.title,
      text: spec.text,
      from: 'center',
      tone: spec.tone === 'danger' ? 'danger' : 'plain',
      actions: [
        { id: 'cancel', label: spec.cancelLabel || t('cancel'), tone: 'ghost', run: function () { handle.close('cancel'); } },
        {
          id: 'confirm', label: spec.confirmLabel || t('confirm'),
          tone: spec.tone === 'danger' ? 'danger' : 'primary',
          run: function () { answer = true; handle.close('confirm'); },
        },
      ],
      onClose: function () { off(); resolve(answer); },
    });
    const off = onPersonChange(function (_next, left) {
      if (!left) return;
      // Answered before the box has faded out, so a press on it meanwhile changes nothing.
      resolve(false);
      handle.close('person');
    });
    const go = handle.el.querySelector('[data-ak-action="confirm"]');
    if (go) /** @type {HTMLElement} */ (go).focus();
  });
}

/**
 * ONE VALUE, ASKED PROPERLY: a labelled field in a modal, Enter submits, dismiss answers null.
 * @param {{ title: string, label: string, text?: string, value?: string, placeholder?: string,
 *   submitLabel?: string, multiline?: boolean }} spec
 * @returns {Promise<string|null>}
 */
export function prompt(spec) {
  return new Promise(function (resolve) {
    let answer = null;
    /** @type {HTMLInputElement|HTMLTextAreaElement|null} */
    let field = null;
    const handle = dialog({
      title: spec.title,
      text: spec.text,
      from: 'center',
      body: function (host) {
        const id = 'ak-prompt-' + Math.random().toString(36).slice(2, 8);
        host.appendChild(el('label', { class: 'ak-form__label', for: id, text: spec.label }));
        field = /** @type {HTMLInputElement} */ (el(spec.multiline ? 'textarea' : 'input', {
          class: 'ak-input ak-dialog__field', id: id,
          ...(spec.placeholder ? { placeholder: spec.placeholder } : {}),
        }));
        if (spec.value != null) field.value = spec.value;
        if (!spec.multiline) {
          field.addEventListener('keydown', function (ev) {
            if (/** @type {KeyboardEvent} */ (ev).key === 'Enter') { ev.preventDefault(); submit(); }
          });
        }
        host.appendChild(field);
      },
      actions: [
        { id: 'cancel', label: t('cancel'), tone: 'ghost', run: function () { handle.close('cancel'); } },
        { id: 'submit', label: spec.submitLabel || t('confirm'), tone: 'primary', run: function () { submit(); } },
      ],
      onClose: function () { resolve(answer); },
    });
    function submit() {
      answer = field ? String(field.value) : null;
      handle.close('submit');
    }
    if (field) /** @type {HTMLElement} */ (field).focus();
  });
}

/**
 * The phone shape: the same modal arriving from the bottom edge, wide and thumb-reachable.
 * @param {Parameters<typeof dialog>[0]} spec
 * @returns {ReturnType<typeof dialog>}
 */
export function sheet(spec) {
  return dialog({ ...spec, from: 'bottom' });
}
