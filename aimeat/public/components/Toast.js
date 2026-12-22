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
 * @version-history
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
import { h } from 'preact';
import { useState, useCallback, useRef } from 'preact/hooks';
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
