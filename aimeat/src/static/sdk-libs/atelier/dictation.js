/**
 * @file atelier/dictation.js
 * @description Speaking into a text field: a button under the field starts the speech library's
 *   listening, the words appear at the end of what the field already holds, and the same button
 *   stops it. What the person types meanwhile stays. One field listens at a time, and the
 *   microphone closes when the field leaves the page, so a closed dialog never keeps it open.
 *
 *   The button exists only when the page loads aimeat-speech and the browser (or a provider the
 *   app set with AIMEAT.speech.use) can turn speech into text.
 * @structure STRINGS (en/fi/es) · dictationLang() · canDictate() · dictateInto(input, opts)
 * @usage
 *   form({ fields: [{ name: 'text', label: 'Notes', type: 'textarea', dictate: true }] });
 *   const d = dictateInto(textarea);      // null without speech input
 *   if (d) row.appendChild(d.el);
 * @version-history
 *   v0.83.0 — 2026-12-25 — Initial.
 */
import { el } from './dom.js';
import { i18n } from './i18n.js';

/** @type {Record<string, Record<string, string>>} */
const STRINGS = {
  en: {
    start: 'Dictate', stop: 'Stop dictating', on: 'Listening. Speak now.',
    denied: 'The browser does not let this page use the microphone. Allow it in the browser\'s site settings.',
    failed: 'Dictation stopped: {why}',
  },
  fi: {
    start: 'Sanele', stop: 'Lopeta sanelu', on: 'Kuuntelen. Voit puhua.',
    denied: 'Selain ei anna sivun käyttää mikrofonia. Salli se selaimen sivustoasetuksissa.',
    failed: 'Sanelu keskeytyi: {why}',
  },
  es: {
    start: 'Dictar', stop: 'Detener el dictado', on: 'Escuchando. Ya puedes hablar.',
    denied: 'El navegador no permite que esta página use el micrófono. Permítelo en la configuración del sitio.',
    failed: 'El dictado se detuvo: {why}',
  },
};
const REGION = /** @type {Record<string, string>} */ ({ en: 'en-US', fi: 'fi-FI', es: 'es-ES' });
/** The errors after which the speech library does not listen again by itself. */
const REFUSED = ['not-allowed', 'service-not-allowed'];
const LAST = REFUSED.concat('audio-capture');
/** How often an open microphone checks that its field is still on the page, in ms. */
const CHECK_MS = 500;

/** @param {string} key @returns {string} */
function word(key) { return (STRINGS[i18n.lang()] || STRINGS.en)[key]; }

/** @returns {any} */
function speech() {
  const ns = /** @type {any} */ (globalThis).AIMEAT;
  return ns && ns.speech && typeof ns.speech.listen === 'function' ? ns.speech : null;
}

/** The language to listen in: the page's, with the region the browser is set to. @returns {string} */
export function dictationLang() {
  const lang = i18n.lang();
  const nav = typeof navigator === 'undefined' ? null : navigator;
  const own = (nav && nav.languages ? Array.from(nav.languages) : []).find(function (l) { return l.toLowerCase().indexOf(lang + '-') === 0; });
  return own || REGION[lang] || lang;
}

/** Whether a dictation button would work on this page. @returns {boolean} */
export function canDictate() {
  const s = speech();
  return !!(s && s.supported && s.supported.stt);
}

/** @typedef {{ heard: (e: any) => void, failed: (e: any) => void, began: () => void, stop: () => void }} Dictation */
/** The field that last asked to listen; a provider answers after the stop, so it stays set until then. @type {Dictation|null} */
let current = null;
/** The speech library this module listens to; a page has one, a test makes several. @type {any} */
let heardFrom = null;

function subscribe() {
  const s = speech();
  if (heardFrom === s) return;
  heardFrom = s;
  s.on('result', function (/** @type {any} */ e) { if (current) current.heard(e); });
  s.on('error', function (/** @type {any} */ e) { if (current) current.failed(e); });
  s.on('listening', function () { if (current) current.began(); });
}

/**
 * The button that speaks into a text field.
 * @param {HTMLInputElement|HTMLTextAreaElement} input
 * @param {{ onChange?: (value: string) => void, class?: string }} [opts]
 * @returns {{ el: HTMLElement, stop: () => void, readonly listening: boolean, destroy: () => void }|null}
 */
export function dictateInto(input, opts) {
  if (!canDictate()) return null;
  const o = opts || {};
  let on = false;
  /** What the field held before the words that are still changing. */
  let base = '';
  /** What this module wrote last; anything else in the field is the person's own typing. */
  let wrote = '';
  /** @type {any} */
  let timer = null;
  const note = el('span', { class: 'ak-form__hint', 'data-ak-part': 'dictation-note', role: 'status' });
  const button = el('button', {
    type: 'button', class: o.class || 'ak-btn ak-btn--ghost ak-form__action', 'data-ak-part': 'dictate', 'aria-pressed': 'false',
    on: { click: function () { if (on) stop(); else start(); } },
  }, word('start'));
  const root = el('span', { class: 'ak-dictation', 'data-ak-part': 'dictation' }, [button, note]);

  /** @param {string} said @param {boolean} final */
  function write(said, final) {
    if (input.value !== wrote) base = input.value;
    const max = Number(input.getAttribute('maxlength')) || 0;
    let next = base + (base && said && !/\s$/.test(base) ? ' ' : '') + said;
    if (max > 0) next = next.slice(0, max);
    input.value = next;
    wrote = input.value;
    if (final) base = wrote;
    input.dispatchEvent(new Event('input', { bubbles: true }));
    if (o.onChange) o.onChange(next);
  }

  function draw() {
    button.textContent = word(on ? 'stop' : 'start');
    button.setAttribute('aria-pressed', String(on));
    root.classList.toggle('ak-dictation--on', on);
  }

  /** The end as the person sees it. The library may still answer with the last words. */
  function off() {
    on = false;
    if (timer) clearInterval(timer);
    timer = null;
    note.textContent = '';
    draw();
  }

  /** @param {string} why */
  function broken(why) {
    off();
    note.textContent = REFUSED.indexOf(why) >= 0 ? word('denied') : word('failed').replace('{why}', why);
  }

  /** @type {Dictation} */
  const self = {
    heard: function (e) {
      const said = String((e && e.text) || '').trim();
      if (said) write(said, !!e.final);
      if (!on && e && e.final && current === self) current = null;
    },
    // The library listens again by itself after silence and after a lost connection, so only an error
    // that ends its listening ends the dictation.
    failed: function (e) { if (on && LAST.indexOf(e && e.error) >= 0) broken(e.error); },
    // Listening that this field did not ask for belongs to somebody else on the page.
    began: function () { if (!on && current === self) current = null; },
    stop: stop,
  };

  function start() {
    if (current && current !== self) current.stop();
    subscribe();
    current = self;
    on = true;
    base = wrote = input.value;
    draw();
    note.textContent = word('on');
    timer = setInterval(function () { if (!input.isConnected) stop(); }, CHECK_MS);
    // The words come as events. The promise is refused when listening cannot begin, and when a
    // provider could not turn the recording into text, which happens after the stop.
    speech().listen({ lang: dictationLang(), continuous: true }).catch(function (/** @type {any} */ e) {
      if (current === self) broken(e && e.name === 'NotAllowedError' ? 'not-allowed' : (e && e.message) || String(e));
    });
  }

  function stop() {
    if (!on) return;
    off();
    speech().stopListening();
  }

  return {
    el: root,
    stop: stop,
    get listening() { return on; },
    destroy: function () { stop(); if (current === self) current = null; if (root.parentNode) root.parentNode.removeChild(root); },
  };
}
