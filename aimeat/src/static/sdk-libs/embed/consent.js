/**
 * @file embed/consent.js
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The host bridge's two dialogs in the host page: "sign in first" and "allow". The
 *   allow dialog shows the application's address first and large, because the host set it and the
 *   browser checked it; the application's title and maker follow only as "the application says",
 *   because nobody checked them; then what it asks, and two buttons, Allow and Not now. One dialog
 *   is open at a time on the page: a second ask waits for the first to close. All text comes from
 *   the `embed` block of the locales (strings.js), in the reader's language (_core/lang.js); every
 *   colour, face and corner is a variable of the app theme (/lib/aimeat-theme.css) with a fallback,
 *   so the dialog wears the host page's look. Text is set with textContent, never as markup.
 *
 *   THE PRIMARY BUTTON WAITS A MOMENT. The application chooses when a dialog opens, so a press that
 *   was meant for it can land on Allow. For PRESS_PAUSE_MS after the dialog opens the primary button
 *   is shown as not ready (aria-disabled, so it keeps its place in the tab order) and takes no pointer
 *   press; a press in that time starts the pause again. The keyboard and "Not now" work at once.
 * @structure askConsent({ origin, title, maker, caps }, turn) · askSignIn(origin, signIn, turn) ·
 *   EMBED_CSS · Turn (typedef: the ask's abort signal, and an answer that needs no dialog)
 * @usage import { askConsent } from './consent.js';  if (await askConsent({ origin, caps: ['data'] }, { signal })) …
 * @version-history
 *   v1.1.1 - 2026-12-25 - The question about identity also names the lasting identifier, on a line of its
 *     own (security review portion 57, decisions).
 *   v1.1.0 - 2026-12-25 - An ask can be withdrawn, and one that waited its turn asks first whether it is
 *     still needed; the primary button's short pause (security review portion 57).
 *   v1.0.0 - 2026-12-15 - Initial: the host side of msc-host/1.
 */
import { readLang } from '../_core/lang.js';
import { pick, LANGS } from './strings.js';

const STYLE_ID = 'aimeat-embed-style';

/** The dialog's stylesheet: app theme variables first, fallbacks after. */
export const EMBED_CSS = [
  '.aimeat-embed-frame{display:block;width:100%;border:0}',
  '.aimeat-embed-scrim{position:fixed;inset:0;z-index:2147483000;display:flex;align-items:center;justify-content:center;',
  'padding:16px;background:color-mix(in srgb,var(--color-base-content,#1A1A2E) 45%,transparent)}',
  '.aimeat-embed-dialog{box-sizing:border-box;width:100%;max-width:440px;max-height:100%;overflow:auto;padding:24px;',
  'background:var(--color-base-100,#FFFDF8);color:var(--color-base-content,#1A1A2E);',
  'border:var(--border-w,2px) solid var(--color-base-300,#E5E7EB);border-radius:var(--radius-box,12px);',
  "font-family:var(--font-body,'Archivo',system-ui,sans-serif);font-size:16px;line-height:1.45}",
  ".aimeat-embed-title{margin:0 0 16px;font-family:var(--font-display,var(--font-body,'Archivo',system-ui,sans-serif));font-size:20px;line-height:1.25}",
  '.aimeat-embed-label{margin:0;font-size:13px;opacity:.75}',
  '.aimeat-embed-origin{margin:2px 0 16px;font-size:18px;font-weight:700;overflow-wrap:anywhere}',
  '.aimeat-embed-says{margin:0 0 8px;font-size:14px;overflow-wrap:anywhere}',
  '.aimeat-embed-lead{margin:16px 0 6px}',
  '.aimeat-embed-list{margin:0 0 20px;padding-left:20px}',
  '.aimeat-embed-actions{display:flex;flex-wrap:wrap;gap:10px;justify-content:flex-end;margin-top:20px}',
  '.aimeat-embed-btn{font:inherit;cursor:pointer;padding:10px 18px;border-radius:var(--radius-field,8px);',
  'border:var(--border-w,2px) solid var(--color-base-300,#E5E7EB);background:transparent;color:inherit}',
  '.aimeat-embed-btn.is-primary{background:var(--color-primary,#E8564A);color:var(--color-primary-content,#FFFFFF);border-color:var(--color-primary,#E8564A)}',
  '.aimeat-embed-btn[aria-disabled="true"]{opacity:.5;cursor:default}',
  '.aimeat-embed-btn:focus-visible{outline:3px solid var(--color-primary,#E8564A);outline-offset:2px}',
].join('');

/** Put the stylesheet in the page once. */
export function ensureStyle() {
  if (document.getElementById(STYLE_ID)) return;
  const style = document.createElement('style');
  style.id = STYLE_ID;
  style.textContent = EMBED_CSS;
  document.head.appendChild(style);
}

/**
 * An element with a class and, when given, its text.
 * @param {string} tag
 * @param {string} cls
 * @param {string} [text]
 * @returns {HTMLElement}
 */
function el(tag, cls, text) {
  const e = document.createElement(tag);
  e.className = cls;
  if (text !== undefined) e.textContent = text;
  return e;
}

/** How long the primary button takes no pointer press after a dialog opens, in ms. */
const PRESS_PAUSE_MS = 500;

/**
 * What an ask is held to while it waits its turn and while its dialog is open.
 * @typedef {Object} Turn
 * @property {AbortSignal} signal                 Aborted: no dialog opens, an open one closes, the answer is false.
 * @property {() => boolean|undefined} [known]    Read when the turn comes: the answer that needs no
 *   dialog any more, or undefined to ask the person.
 */

/** The open dialog's turn: the next ask waits for this promise. */
/** @type {Promise<unknown>} */
let turn = Promise.resolve();

/**
 * Run `ask` when no other dialog is open, unless it was withdrawn or answered while it waited.
 * @param {Turn} held
 * @param {() => Promise<boolean>} ask
 * @returns {Promise<boolean>}
 */
function inTurn(held, ask) {
  const show = async () => {
    if (held.signal.aborted) return false;
    const known = held.known ? held.known() : undefined;
    return known === undefined ? ask() : known;
  };
  const mine = turn.then(show, show);
  // The queue only waits for the dialog to close: it settles with the outcome either way, and the
  // failure itself reaches the caller through `mine`.
  turn = new Promise((settled) => { mine.then(settled, settled); });
  return mine;
}

/**
 * Open one dialog and resolve true for the primary button, false for Not now, Escape or an aborted
 * signal. `onPrimary` runs inside the click, so a sign-in popup opens; its answer decides the result.
 * @param {{ titleKey: string, body: HTMLElement[], primaryKey: string, primaryId: string,
 *   secondaryKey: string, signal: AbortSignal, onPrimary?: () => Promise<boolean> }} spec
 * @returns {Promise<boolean>}
 */
function openDialog(spec) {
  ensureStyle();
  const lang = /** @type {string} */ (readLang(LANGS));
  return new Promise((resolve) => {
    const scrim = el('div', 'aimeat-embed-scrim');
    const box = el('div', 'aimeat-embed-dialog');
    box.setAttribute('role', 'dialog');
    box.setAttribute('aria-modal', 'true');
    box.setAttribute('aria-labelledby', 'aimeat-embed-title');
    box.setAttribute('lang', lang);
    const title = el('h2', 'aimeat-embed-title', pick(spec.titleKey, lang));
    title.id = 'aimeat-embed-title';
    box.appendChild(title);
    for (const part of spec.body) box.appendChild(part);
    const actions = el('div', 'aimeat-embed-actions');
    const no = el('button', 'aimeat-embed-btn', pick(spec.secondaryKey, lang));
    no.setAttribute('type', 'button');
    no.setAttribute('data-embed', 'not-now');
    const yes = el('button', 'aimeat-embed-btn is-primary', pick(spec.primaryKey, lang));
    yes.setAttribute('type', 'button');
    yes.setAttribute('data-embed', spec.primaryId);
    actions.appendChild(no);
    actions.appendChild(yes);
    box.appendChild(actions);
    scrim.appendChild(box);
    let done = false;
    /** @type {ReturnType<typeof setTimeout>|undefined} */
    let pause;
    const withdraw = () => finish(false);
    /** @param {boolean} answer */
    const finish = (answer) => {
      if (done) return;
      done = true;
      clearTimeout(pause);
      spec.signal.removeEventListener('abort', withdraw);
      scrim.remove();
      resolve(answer);
    };
    /** Show the primary button as not ready, and as ready after the pause. */
    const startPause = () => {
      clearTimeout(pause);
      yes.setAttribute('aria-disabled', 'true');
      pause = setTimeout(() => yes.setAttribute('aria-disabled', 'false'), PRESS_PAUSE_MS);
    };
    startPause();
    spec.signal.addEventListener('abort', withdraw);
    no.addEventListener('click', () => finish(false));
    yes.addEventListener('click', (/** @type {MouseEvent} */ e) => {
      // `detail` counts the clicks of a pointer; the keyboard and a screen reader give 0.
      if (e.detail > 0 && yes.getAttribute('aria-disabled') === 'true') { startPause(); return; }
      if (!spec.onPrimary) { finish(true); return; }
      const asked = spec.onPrimary();
      asked.then((ok) => finish(!!ok), () => finish(false));
    });
    scrim.addEventListener('keydown', (/** @type {KeyboardEvent} */ e) => { if (e.key === 'Escape') finish(false); });
    document.body.appendChild(scrim);
    no.focus();
  });
}

/**
 * Ask the person to allow an application the capabilities `caps`. The address is shown first; the
 * title and the maker, when given, only as what the application says.
 * @param {{ origin: string, title?: string, maker?: string, caps: string[] }} ask
 * @param {Turn} held
 * @returns {Promise<boolean>}
 */
export function askConsent(ask, held) {
  return inTurn(held, () => {
    const lang = /** @type {string} */ (readLang(LANGS));
    /** @type {HTMLElement[]} */
    const body = [el('p', 'aimeat-embed-label', pick('consent.address', lang)), el('p', 'aimeat-embed-origin', ask.origin)];
    if (ask.title) body.push(el('p', 'aimeat-embed-says', pick('consent.saysTitle', lang, { title: ask.title })));
    if (ask.maker) body.push(el('p', 'aimeat-embed-says', pick('consent.saysMaker', lang, { maker: ask.maker })));
    body.push(el('p', 'aimeat-embed-lead', pick('consent.asks', lang)));
    const list = el('ul', 'aimeat-embed-list');
    for (const cap of ask.caps) {
      list.appendChild(el('li', 'aimeat-embed-item', pick('consent.' + cap, lang)));
      // The application gets more than a name: the identifier lets it know the person again.
      if (cap === 'identity') list.appendChild(el('li', 'aimeat-embed-item', pick('consent.identityLasting', lang)));
    }
    body.push(list);
    return openDialog({ titleKey: 'consent.title', body, primaryKey: 'consent.allow', primaryId: 'allow', secondaryKey: 'consent.notNow', signal: held.signal });
  });
}

/**
 * Ask the person to sign in first. `signIn` is the host's own sign-in (AIMEAT.auth.signIn), run
 * inside the click; true when a session came back.
 * @param {string} origin
 * @param {() => Promise<boolean>} signIn
 * @param {Turn} held
 * @returns {Promise<boolean>}
 */
export function askSignIn(origin, signIn, held) {
  return inTurn(held, () => {
    const lang = /** @type {string} */ (readLang(LANGS));
    const body = [el('p', 'aimeat-embed-origin', origin), el('p', 'aimeat-embed-lead', pick('signIn.lead', lang))];
    return openDialog({ titleKey: 'signIn.title', body, primaryKey: 'signIn.button', primaryId: 'sign-in', secondaryKey: 'signIn.notNow', signal: held.signal, onPrimary: signIn });
  });
}
