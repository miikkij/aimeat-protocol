/**
 * @file parties/link-confirm.js
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The press that opens a mailed sign-in link of an app's own users. Anybody can ask for a
 *   link to an address of their own and send it to another person, whose page would then sign in as the
 *   sender and keep what that person writes in the sender's records. So the step names the app and the
 *   address first, says when this tab is signed in as somebody else, and opens the link at the press.
 *   The node's own sign-in link has the same step (auth/modal-link-confirm.js).
 *
 *   Every colour, face and corner is a variable of the app theme (/lib/aimeat-theme.css) with a
 *   fallback, so the dialog follows the app's look. Text is set with textContent, never as markup.
 * @structure linkDialog({ info, current, open }) → { done, close }
 * @usage const dialog = linkDialog({ info, current: '', open: openLink }); await dialog.done;
 * @version-history
 *   v1.0.0 — 2026-12-25 — Initial (security review portion 56, F-3c5988a471).
 */
import { pageLang } from '../_core/lang.js';

const STYLE_ID = 'aimeat-party-link-style';

/** The words, in the reader's language (_core/lang.js). */
const STRINGS = {
  en: {
    title: 'Sign in to {app}',
    who: 'This link signs you in as {email}. If this is not your address, close this window.',
    unknown: 'We could not check whose link this is. Continue only if you asked for it yourself.',
    current: 'You are now signed in here as {current}. If you continue, that sign-in ends in this window.',
    go: 'Sign in', no: 'Not now', working: 'Signing in...',
    used: 'This link has been used or has expired. Ask for a new one.',
    failed: 'The sign-in did not work. Try again in a moment.',
  },
  fi: {
    title: 'Kirjaudu sovellukseen {app}',
    who: 'Tämä linkki kirjaa sinut osoitteella {email}. Jos osoite ei ole sinun, sulje tämä ikkuna.',
    unknown: 'Emme voineet tarkistaa, kenen linkki tämä on. Jatka vain, jos pyysit linkin itse.',
    current: 'Olet nyt kirjautunut tässä osoitteella {current}. Jos jatkat, se kirjautuminen päättyy tässä ikkunassa.',
    go: 'Kirjaudu sisään', no: 'Ei nyt', working: 'Kirjaudutaan...',
    used: 'Linkki on jo käytetty tai vanhentunut. Pyydä uusi linkki.',
    failed: 'Kirjautuminen ei onnistunut. Yritä hetken päästä uudelleen.',
  },
  es: {
    title: 'Inicia sesión en {app}',
    who: 'Este enlace inicia tu sesión con la dirección {email}. Si esa dirección no es tuya, cierra esta ventana.',
    unknown: 'No pudimos comprobar de quién es este enlace. Continúa solo si lo pediste tú.',
    current: 'Ahora tienes aquí la sesión iniciada como {current}. Si continúas, esa sesión se cierra en esta ventana.',
    go: 'Iniciar sesión', no: 'Ahora no', working: 'Iniciando sesión...',
    used: 'Este enlace ya se usó o venció. Pide uno nuevo.',
    failed: 'No se pudo iniciar la sesión. Vuelve a intentarlo en un momento.',
  },
};

const CSS = [
  '.aimeat-pl{box-sizing:border-box;width:calc(100% - 32px);max-width:440px;max-height:calc(100dvh - 32px);overflow:auto;margin:auto;padding:24px;',
  'background:var(--color-base-100,#FFFDF8);color:var(--color-base-content,#1A1A2E);',
  'border:var(--border-w,2px) solid var(--color-base-300,#E5E7EB);border-radius:var(--radius-box,12px);',
  "font-family:var(--font-body,'Archivo',system-ui,sans-serif);font-size:16px;line-height:1.45}",
  '.aimeat-pl::backdrop{background:rgba(9,11,16,.6)}',
  ".aimeat-pl h2{margin:0 0 12px;font-family:var(--font-display,var(--font-body,'Archivo',system-ui,sans-serif));font-size:20px;line-height:1.25;overflow-wrap:anywhere}",
  '.aimeat-pl p{margin:0 0 12px;overflow-wrap:anywhere}',
  '.aimeat-pl-actions{display:flex;flex-wrap:wrap;gap:10px;justify-content:flex-end;margin-top:20px}',
  '.aimeat-pl button{font:inherit;cursor:pointer;padding:10px 18px;border-radius:var(--radius-field,8px);',
  'border:var(--border-w,2px) solid var(--color-base-300,#E5E7EB);background:transparent;color:inherit}',
  '.aimeat-pl button.is-primary{background:var(--color-primary,#E8564A);color:var(--color-primary-content,#FFFFFF);border-color:var(--color-primary,#E8564A)}',
  '.aimeat-pl button[disabled]{opacity:.5;cursor:default}',
  '.aimeat-pl button:focus-visible{outline:3px solid var(--color-primary,#E8564A);outline-offset:2px}',
].join('');

/** @param {string} tag @param {string} [text] @returns {HTMLElement} */
function el(tag, text) {
  const e = document.createElement(tag);
  if (text !== undefined) e.textContent = text;
  return e;
}

/**
 * Show the step. `done` resolves when the person has answered: signed in, or closed it.
 * @param {{ info: { app: string, party: { email: string|null } }|null, app: string, current: string,
 *   open: () => Promise<unknown> }} ask
 *   info: what the node said of the link, null when it could not be asked; app: the app's name when
 *   info is null; current: who is signed in in this tab, '' for nobody; open: opens the link.
 * @returns {{ done: Promise<void>, close: () => void }}
 */
export function linkDialog(ask) {
  /** @type {Record<string, string>} */
  const s = STRINGS[/** @type {'en'} */ (pageLang())] || STRINGS.en;
  /** A value is put in with split and join: an address or a name may hold the signs replace() reads. */
  const say = (/** @type {string} */ text, /** @type {string} */ key, /** @type {string} */ value) => text.split('{' + key + '}').join(value);
  if (!document.getElementById(STYLE_ID)) {
    const style = el('style', CSS);
    style.id = STYLE_ID;
    document.head.appendChild(style);
  }
  const email = ask.info && ask.info.party.email;
  const box = /** @type {HTMLDialogElement} */ (el('dialog'));
  box.className = 'aimeat-pl';
  box.setAttribute('aria-labelledby', 'aimeat-pl-title');
  const title = el('h2', say(s.title, 'app', (ask.info && ask.info.app) || ask.app));
  title.id = 'aimeat-pl-title';
  const problem = el('p');
  problem.setAttribute('role', 'alert');
  problem.hidden = true;
  const actions = el('div');
  actions.className = 'aimeat-pl-actions';
  const no = /** @type {HTMLButtonElement} */ (el('button', s.no));
  const go = /** @type {HTMLButtonElement} */ (el('button', s.go));
  no.type = go.type = 'button';
  no.setAttribute('data-party-link', 'not-now');
  go.setAttribute('data-party-link', 'sign-in');
  go.className = 'is-primary';
  actions.append(no, go);
  box.append(title, el('p', email ? say(s.who, 'email', email) : s.unknown));
  if (ask.current) box.append(el('p', say(s.current, 'current', ask.current)));
  box.append(problem, actions);

  let close = () => {};
  /** @type {Promise<void>} */
  const done = new Promise((resolve) => { close = () => { box.remove(); resolve(); }; });
  no.addEventListener('click', () => close());
  box.addEventListener('cancel', () => close()); // Escape
  go.addEventListener('click', async () => {
    go.disabled = true;
    go.textContent = s.working;
    problem.hidden = true;
    try {
      await ask.open();
      close();
    } catch (e) {
      const gone = /** @type {{ code?: string }} */ (e).code === 'LINK_INVALID';
      problem.textContent = gone ? s.used : s.failed;
      problem.hidden = false;
      go.textContent = s.go;
      go.disabled = gone;
    }
  });
  document.body.appendChild(box);
  box.showModal();
  go.focus();
  return { done, close };
}
