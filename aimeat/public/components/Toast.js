/**
 * @file Toast.js
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Canonical toast hook — floating auto-dismissing notification box
 *   rendered bottom-center. Styling lives in theme.css (.toast + .toast-success/
 *   -error/-info/-warn, drawn in the poster face).
 * @usage const { showToast, ToastContainer } = useToast();
 *   showToast(msg) / showToast(msg, true) / showToast(msg, 'error'|'info'|'warning')
 *   then render <${ToastContainer} /> at the view root (NOT inside any element
 *   with transform/filter — those trap the fixed-position pill).
 *   A view that hands showToast down to its parts keeps the state itself:
 *   const [toast, showToast] = useToastState();  <${ToastBox} toast=${toast} />
 *   A notice that stays until it is waved away, in the look it has (the admin pages' Alert):
 *   <${EdgeNotice}><${Alert} … onDismiss=${clear} /><//>
 * @version-history
 *   v1.7.0 — 2026-12-27 — EdgeNotice: the place of the toast for a notice that keeps its own look and
 *     stays until it is waved away (the admin pages' Toast; Jouni, 2026-12-27). Additive.
 *   v1.6.0 — 2026-12-22 — A new message is a new element (newToast's id is its key), so its time and its
 *     fade start again: a message within twelve seconds of a refusal was drawn at opacity 0. useToastState
 *     is the one state and timer (the Settings shell, the pop-out windows, the home); ToastContainer keeps
 *     its identity, so a page that draws again does not announce its message twice. A message longer than a
 *     glance stays six seconds.
 *   v1.5.0 — 2026-12-22 — Every toast has a role (alert for a failure, else status), and a failure longer than
 *     one short sentence stays twelve seconds (toastMs, .toast-read), so it can be read.
 *   v1.4.0 — 2026-09-27 — ToastBox `hold` (the six-second pill, .toast-hold) and `role`, so the home
 *     and the pop-out windows draw their toast with it and write no class (additive, page group G9).
 *   v1.3.0 — 2026-09-26 — ToastBox: the pill alone, for a view that keeps its own toast state (the
 *     Settings shell, views/profile.js); ToastContainer draws it. Additive, by page group G8.
 *   2026-09-14 — Header follows theme.css: the toast is drawn in the poster face, not as a coloured pill.
 *   v1.2.0 — 2026-09-13 — The pill shows above an open dialog (raiseAboveDialogs): a dialog is in
 *     the browser's top layer, and a toast raised from inside one sat under its dimmed backdrop.
 *   v1.1.0 — 2026-07-06 — Accept string kinds: call sites across the codebase pass
 *     'success'/'error'/'info'/'warning' as the second arg, which as a truthy value
 *     made every toast (including successes) render red. normalizeToastType() is
 *     exported and shared with the profile shell's toast pathway.
 *   v1.0.0 — prior — boolean isError only.
 */
import { h, render } from 'preact';
import { useState, useCallback, useRef, useLayoutEffect } from 'preact/hooks';
import htm from 'htm';
import { raiseAboveDialogs } from '/js/dialog.js';
const html = htm.bind(h);

/**
 * Normalize a showToast "kind" argument (legacy boolean isError OR a string
 * type) to one of the theme.css toast variants.
 * @param {boolean|string|undefined} kind
 * @returns {'success'|'error'|'info'|'warn'}
 */
export function normalizeToastType(kind) {
  if (kind === true || kind === 'error') return 'error';
  if (kind === 'warning' || kind === 'warn') return 'warn';
  if (kind === 'info') return 'info';
  return 'success';
}

/**
 * The toast pill itself, for a view that keeps its own toast state ({ msg, type } or null): drawn
 * above an open dialog. ToastContainer draws this.
 * `hold` (added by page group G9): the pill stays for six seconds before it fades (toast.css
 * .toast-hold: a failure line a person has to read, the home's). A screen reader hears every toast: a
 * failure as an alert, the rest as a status, unless the view passes a `role` of its own.
 * The box's key is the toast's `id` (newToast, or the view's own mark of the moment), so the next message
 * is a new element: the browser does not start an element's animation again when only its words, its class
 * or its times change, and the next message then stood in the box the last one had already faded.
 * @param {{ toast: { msg: any, type: string, id?: number } | null, hold?: boolean, role?: string }} props
 */
export function ToastBox({ toast, hold = false, role }) {
  if (!toast) return null;
  const type = normalizeToastType(toast.type);
  const ms = toastMs(toast.msg, type, hold);
  const stay = ms === READ_MS ? ' toast-read' : ms === HOLD_MS ? ' toast-hold' : '';
  return html`<div key=${toast.id ?? `${type}:${toast.msg}`} class=${`toast toast-${type}${stay}`} role=${role || (type === 'error' ? 'alert' : 'status')} ref=${raiseAboveDialogs}>${toast.msg}</div>`;
}

/** A message longer than this many characters is a whole sentence, so it is held to be read. */
const SENTENCE = 60;
/** How long it is held (toast.css .toast-hold fades it at the end of the same time). */
const HOLD_MS = 6_000;
/** A failure longer than this many characters says what to do about it, so it stays up to be read. */
const LONG = 90;
/** How long such a failure stays (toast.css .toast-read fades it at the end of the same time). */
const READ_MS = 12_000;

/**
 * How long a toast stays up: three seconds, six for a whole sentence or a view that holds it, twelve for
 * a failure of more than one short sentence.
 * @param {any} msg
 * @param {boolean|string|undefined} kind
 * @param {boolean} [hold]
 */
export function toastMs(msg, kind, hold = false) {
  const length = typeof msg === 'string' ? msg.length : 0;
  if (normalizeToastType(kind) === 'error' && length > LONG) return READ_MS;
  return hold || length > SENTENCE ? HOLD_MS : 3000;
}

let shown = 0;
/**
 * One showing of a message. Two showings of the same words are two toasts: the second starts its own time.
 * @param {any} msg
 * @param {boolean|string|undefined} kind
 * @returns {{ msg: any, type: string, id: number }}
 */
export function newToast(msg, kind) {
  shown += 1;
  return { msg, type: normalizeToastType(kind), id: shown };
}

/**
 * The toast a view shows now and the call that shows the next one: a new message ends the last one's time
 * and starts its own. `hold` as on ToastBox.
 * @param {{ hold?: boolean }} [opts]
 * @returns {[{ msg: any, type: string, id: number } | null, (msg: any, kind?: boolean|string) => void]}
 */
export function useToastState({ hold = false } = {}) {
  const [toast, setToast] = useState(null);
  const timer = useRef(null);
  const showToast = useCallback((msg, kind = false) => {
    if (timer.current) clearTimeout(timer.current);
    setToast(newToast(msg, kind));
    timer.current = setTimeout(() => setToast(null), toastMs(msg, kind, hold));
  }, [hold]);
  return [toast, showToast];
}

/**
 * useToast — hook that provides showToast() + a ToastContainer component. The component is the same one
 * for the page's whole life: a new one on every render took the box out and put it back, which started
 * its time again and announced it again.
 * @returns {{ showToast: (msg: string, kind?: boolean|string) => void, ToastContainer: Function }}
 */
export function useToast() {
  const [toast, showToast] = useToastState();
  const now = useRef(toast);
  now.current = toast;
  const ToastContainer = useCallback(() => html`<${ToastBox} toast=${now.current} />`, []);
  return { showToast, ToastContainer };
}

/** What a notice must not stand over: what a person can press or write in, and the page's title. */
const CONTROLS = 'a[href], button, input, select, textarea, summary, [role="button"], [tabindex="0"], h1';
/** The lowest place, in pixels from the top of the window, that still counts as its top edge. */
const TOP_EDGE = 160;
/** The control a person pressed last, with the pointer or the keyboard. */
let pressed = null;
if (typeof document !== 'undefined') {
  document.addEventListener('click', (e) => { pressed = /** @type {Element | null} */ (e.target)?.closest?.(CONTROLS) ?? null; }, true);
}

/**
 * Where the tray stands: at the foot of the window, or at its top when that covers fewer controls. The
 * control pressed last counts for more than all the others together.
 * @param {HTMLElement} tray
 */
function place(tray) {
  const box = tray.getBoundingClientRect();
  const root = tray.parentElement.localName === 'dialog' ? tray.parentElement : document;
  const controls = [];
  for (const el of root.querySelectorAll(CONTROLS)) {
    const r = el.getBoundingClientRect();
    const seen = r.width > 0 && r.bottom > 0 && r.top < window.innerHeight && r.right > box.left && r.left < box.right;
    if (seen && !tray.contains(el) && (!el.checkVisibility || el.checkVisibility({ visibilityProperty: true }))) controls.push([r, el === pressed ? 1000 : 1]);
  }
  // Four pixels of air: a control's frame or shadow does not touch the notice.
  const covered = (top) => controls.reduce((n, [r, weight]) => n + (r.bottom + 4 > top && r.top - 4 < top + box.height ? weight : 0), 0);
  // The gap under it is toast.css's own: 16 px, and less in a low window.
  const gap = Math.min(16, window.innerHeight * 0.02);
  let best = { edge: 'bottom', top: 0, n: covered(window.innerHeight - gap - box.height) };
  for (let top = 8; best.n > 0 && top <= TOP_EDGE; top += 8) {
    const n = covered(top);
    if (n < best.n) best = { edge: 'top', top, n };
  }
  tray.setAttribute('data-edge', best.edge);
  tray.style.setProperty('--toast-tray-top', `${best.top}px`);
  // The end of the page can be scrolled clear of a notice at the foot of the window (toast.css).
  document.documentElement.style.setProperty('--toast-tray-room', `${Math.ceil(box.height) + 32}px`);
}

/** The tray of the notices of one place: the open dialog, or the page when none is open. */
function trayOf(root) {
  const there = [...root.children].find(el => el.className === 'toast-tray');
  if (there) return there;
  const tray = document.createElement('div');
  tray.className = 'toast-tray';
  root.appendChild(tray);
  raiseAboveDialogs(tray);
  // When its dialog closes, the notices that are still up move to what is under it.
  if (root.localName === 'dialog') {
    root.addEventListener('close', () => { for (const box of [...tray.children]) { stand(box); place(box.parentElement); } }, { once: true });
  }
  return tray;
}

/**
 * Put one notice's box where a person can see it, press it and hear it. While a modal dialog is open the
 * browser closes everything outside it to a press and to a screen reader, so the box goes inside that dialog.
 */
function stand(box) {
  const open = [...document.querySelectorAll('dialog[open]')];
  const old = box.parentNode;
  const tray = trayOf(open[open.length - 1] ?? document.body);
  if (old !== tray) tray.appendChild(box);
  if (old && old !== tray && !old.firstChild) old.remove();
}

/**
 * A notice at the edge of the window, over the page and over an open dialog, wherever the page is scrolled.
 * It is for a notice that has a look of its own and stays until it is waved away: this part gives the place
 * alone, and what it holds says its own role. Several stand one above the other. The notice is drawn outside
 * the page's own elements, so it moves nothing on the page.
 * @param {{ children: any }} props
 */
export function EdgeNotice({ children }) {
  const box = useRef(null);
  const told = useRef('');
  useLayoutEffect(() => {
    box.current = document.createElement('div');
    box.current.className = 'toast-tray-item';
    stand(box.current);
    const again = () => { if (box.current.parentNode) place(box.current.parentNode); };
    window.addEventListener('resize', again);
    return () => {
      window.removeEventListener('resize', again);
      const tray = box.current.parentNode;
      render(null, box.current);
      box.current.remove();
      if (tray && !tray.firstChild) tray.remove();
      else if (tray) place(tray);
    };
  }, []);
  useLayoutEffect(() => {
    render(children, box.current);
    // A page that draws again leaves the notice where it is; a new message finds its place again.
    const words = box.current.textContent;
    if (words !== told.current) { told.current = words; stand(box.current); place(box.current.parentNode); }
  });
  return null;
}
