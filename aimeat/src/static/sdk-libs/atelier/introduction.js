/**
 * @file atelier/introduction.js
 * @description THE APP'S INTRODUCTION: what the app is, who it is for and what it is used for, on one
 *   page that opens over the app, and the short card a person meets on their first visit. A person
 *   who has never heard of the app reads it before they sign in: the shell puts "Read the
 *   introduction" on the sign-in card, and the header's help menu opens it later.
 *
 *   THE PAGE has the parts the app gives and no others: the title and the lead, how a thing moves
 *   through the app (`stages`), who it is for (`audiences`), what it suits (`goodFor`) and when
 *   another app is the better choice (`notFor`), sentences to copy to the person's own AI
 *   (`prompts`), and the way on.
 *
 *   THE FIRST-VISIT CARD (`welcome`) is shown once per browser and per `version`, never on a
 *   sign-in card, and never when the owner switched the app's invitation off (the same switch as the
 *   tour's). Its first button starts the app's tour when there is one.
 *
 *   EVERY WORD IN EVERY LANGUAGE. A text is a string, an object per language ({ en, fi, es }), or a
 *   function that returns the words of the moment. An open page is drawn again when the language
 *   changes.
 *
 *   WHAT FETCHES AND WHY. Nothing. The words are the app's; this browser remembers that the card was
 *   shown.
 * @parts introduction root · band · back · title · lead · section · stages · stage · audiences · audience · fits · prompts · prompt · actions · action
 * @slots introduction before() · after()
 * @tokens introduction --ak-introduction-band · --ak-introduction-band-ink · --ak-introduction-w
 * @fork introduction Write a page of your own; you give up the first-visit card, the entry in the help menu, the button on the sign-in card, the languages and the copied sentences.
 * @use introduction explain · open · copy
 * @structure introduction(spec) → { open, close, isOpen, welcome, set, attach, destroy }
 * @usage
 *   AIMEAT.atelier.app({ title: 'Errands', introduction: { title: 'One list for the whole home', lead: '…',
 *     audiences: [{ title: 'You run the home', text: '…' }], goodFor: ['…'], notFor: ['…'],
 *     prompts: ['Add milk to my list.'], welcome: { title: '…', text: '…', points: [{ who: 'For you', text: '…' }] } } });
 * @version-history
 *   v0.85.0 — 2026-12-27 — Initial (wish-sovelluksen-perusrunko-parempi-vasen-menu-ohje-yl-palkkiin-e).
 */
import { el, clear, uid, wearLook, reducedMotion } from './dom.js';
import { i18n, t } from './i18n.js';
import { wordsOf } from './handbook.js';
import { tourSeen, markTourSeen, ownerAllowsInvite } from './tour.js';
import { slotInto } from './parts-model.js';
import { icon } from './nav-icons.js';
import { copy, selectForHand } from './copy.js';

const STRINGS = {
  en: {
    label: 'Introduction', back: 'Back to the app', how: 'How it works', who: 'Who it is for', fits: 'A good fit',
    other: 'Choose another app', prompts: 'Start with your own AI',
    promptsText: 'Copy a sentence and paste it into a chat with your AI. It does the work here for you.',
    copy: 'Copy', copied: 'Copied', copyHand: 'Press Ctrl+C', show: 'Show how it works', openApp: 'Open the app',
    read: 'Read the introduction', start: 'Start now',
  },
  fi: {
    label: 'Esittely', back: 'Takaisin sovellukseen', how: 'Näin tämä toimii', who: 'Kenelle tämä on', fits: 'Sopii hyvin',
    other: 'Valitse muu sovellus', prompts: 'Aloita oman tekoälysi kanssa',
    promptsText: 'Kopioi lause ja liitä se keskusteluun tekoälysi kanssa. Se hoitaa asian täällä puolestasi.',
    copy: 'Kopioi', copied: 'Kopioitu', copyHand: 'Paina Ctrl+C', show: 'Näytä, miten tämä toimii', openApp: 'Avaa sovellus',
    read: 'Lue esittely', start: 'Aloita heti',
  },
  es: {
    label: 'Presentación', back: 'Volver a la aplicación', how: 'Cómo funciona', who: 'Para quién es', fits: 'Sirve para',
    other: 'Elige otra aplicación', prompts: 'Empieza con tu propia IA',
    promptsText: 'Copia una frase y pégala en una conversación con tu IA. Ella hace aquí el trabajo por ti.',
    copy: 'Copiar', copied: 'Copiado', copyHand: 'Presiona Ctrl+C', show: 'Muéstrame cómo funciona', openApp: 'Abrir la aplicación',
    read: 'Leer la presentación', start: 'Empezar ahora',
  },
};

/** How long a copy button says what happened. */
const COPIED_MS = 1800;

/**
 * A word of the introduction: the host's own `introduction.<key>` first, then the kit's language.
 * @param {string} key
 * @returns {string}
 */
export function introductionWord(key) {
  const hosted = i18n.t('introduction.' + key);
  if (hosted !== 'introduction.' + key) return hosted;
  const table = /** @type {Record<string, string>} */ (STRINGS[/** @type {'en'|'fi'|'es'} */ (i18n.lang())] || STRINGS.en);
  return table[key] || STRINGS.en[key] || key;
}
const w = introductionWord;

/** The app's words in the language in force: a string, an object per language, or a function. */
function say(v) { return wordsOf(typeof v === 'function' ? v() : v); }

/** A list the app gave, or a function that answers one. @returns {any[]} */
function listOf(v) { const got = typeof v === 'function' ? v() : v; return Array.isArray(got) ? got.filter(Boolean) : []; }

/**
 * What the introduction needs of the app around it. The shell gives it; without one the page has
 * only the way back.
 * @typedef {{ tour?: { start: () => any }|null, ready?: () => boolean, signIn?: (() => void)|null, from?: Element|null }} IntroductionHost
 */

/**
 * The introduction.
 * @param {{
 *   title: any, lead?: any, version?: number,
 *   stagesTitle?: any, stages?: Array<{ title: any, text?: any, colour?: string }>,
 *   audiences?: Array<{ title: any, text: any }>, goodFor?: any[], notFor?: any[],
 *   prompts?: any[], promptsText?: any, openLabel?: any, onOpenApp?: () => void,
 *   welcome?: { title?: any, text?: any, points?: Array<{ who?: any, text: any }> }|false, parts?: any,
 * }} spec
 *   `stages` is how one thing moves through the app, in order; `colour` is any CSS colour, the app's own
 *   token included. `openLabel` names the last button by what it opens ("Open the wishes") and
 *   `onOpenApp` runs when it is pressed. `version` is raised to show the first-visit card again.
 * @returns {{ open: () => void, close: () => void, isOpen: () => boolean, welcome: (force?: boolean) => boolean,
 *   welcomeDue: () => boolean, set: (patch: any) => void, attach: (host: IntroductionHost) => void, destroy: () => void }}
 */
export function introduction(spec) {
  let s = Object.assign({}, spec);
  /** @type {IntroductionHost} */
  let host = {};
  /** @type {HTMLDialogElement|null} */
  let page = null;
  /** @type {HTMLDialogElement|null} */
  let card = null;
  let destroyed = false;

  const ready = function () { return !host.ready || host.ready(); };
  const seenAs = function () { return { id: 'ak-introduction', version: Number(s.version) || 1, steps: [] }; };

  /** @param {HTMLDialogElement} node */
  function drop(node) {
    if (node.open) node.close();
    if (node.parentNode) node.parentNode.removeChild(node);
  }
  function showOver(node) {
    document.body.appendChild(wearLook(node, host.from || document.activeElement));
    node.showModal();
    if (reducedMotion() || typeof node.animate !== 'function') return;
    node.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 160, easing: 'ease-out' });
  }
  function startTour() {
    const guide = host.tour;
    close(); closeCard();
    if (guide) guide.start();
  }

  function heading(words) { return el('h2', { class: 'ak-introduction__h2', text: words }); }
  function block(cls, kids) { return el('section', { class: 'ak-introduction__section' + (cls ? ' ' + cls : ''), 'data-ak-part': 'section' }, kids); }

  function stages() {
    const list = listOf(s.stages);
    if (!list.length) return null;
    return block('', [heading(say(s.stagesTitle) || w('how')),
      el('ol', { class: 'ak-introduction__stages', 'data-ak-part': 'stages', vars: { '--ak-introduction-n': list.length } }, list.map(function (x) {
        return el('li', { class: 'ak-introduction__stage', 'data-ak-part': 'stage', vars: x.colour ? { '--ak-introduction-stage': x.colour } : {} }, [
          el('span', { class: 'ak-introduction__ring', 'aria-hidden': 'true' }),
          el('span', { class: 'ak-introduction__stagewords' }, [
            el('b', { text: say(x.title) }), x.text != null ? el('span', { text: say(x.text) }) : null]),
        ]);
      }))]);
  }
  function audiences() {
    const list = listOf(s.audiences);
    if (!list.length) return null;
    return block('', [heading(w('who')), el('div', { class: 'ak-introduction__audiences', 'data-ak-part': 'audiences' }, list.map(function (x) {
      return el('div', { 'data-ak-part': 'audience' }, [el('h3', { text: say(x.title) }), el('p', { text: say(x.text) })]);
    }))]);
  }
  function fits() {
    const pair = [['fits', 'check', listOf(s.goodFor)], ['other', 'cross', listOf(s.notFor)]].filter(function (p) { return p[2].length; });
    if (!pair.length) return null;
    return block('ak-introduction__fits', pair.map(function (p) {
      return el('div', { class: 'ak-introduction__fit--' + p[1], 'data-ak-part': 'fits' }, [heading(w(/** @type {string} */ (p[0]))),
        el('ul', {}, /** @type {any[]} */ (p[2]).map(function (x) { return el('li', {}, [icon(/** @type {string} */ (p[1]), 22), el('span', { text: say(x) })]); }))]);
    }));
  }
  function prompts() {
    const list = listOf(s.prompts);
    if (!list.length) return null;
    return block('', [heading(w('prompts')), el('p', { class: 'ak-introduction__text', text: say(s.promptsText) || w('promptsText') }),
      el('ul', { class: 'ak-introduction__prompts', 'data-ak-part': 'prompts' }, list.map(function (x) {
        const words = el('span', { text: say(x) });
        const btn = el('button', { type: 'button', class: 'ak-btn', 'aria-live': 'polite', on: { click: async function () {
          const ok = await copy(say(x));
          if (!ok) selectForHand(words);
          btn.textContent = ok ? w('copied') : w('copyHand');
          setTimeout(function () { btn.textContent = w('copy'); }, COPIED_MS);
        } } }, w('copy'));
        return el('li', { 'data-ak-part': 'prompt' }, [words, btn]);
      }))]);
  }
  function actions() {
    const inApp = ready();
    const first = inApp && host.tour ? { label: w('show'), run: startTour }
      : !inApp && host.signIn ? { label: t('signInAction'), run: function () { const go = host.signIn; close(); if (go) go(); } } : null;
    const openApp = { label: inApp ? (say(s.openLabel) || w('openApp')) : w('back'), run: function () { close(); if (inApp && s.onOpenApp) s.onOpenApp(); } };
    return el('div', { class: 'ak-introduction__actions', 'data-ak-part': 'actions' }, [first, openApp].filter(Boolean).map(function (a, i, all) {
      const it = /** @type {{ label: string, run: () => void }} */ (a);
      return el('button', { type: 'button', class: 'ak-btn' + (i === 0 && all.length > 1 ? ' ak-btn--primary' : ''), 'data-ak-part': 'action', on: { click: it.run } }, it.label);
    }));
  }

  function draw() {
    if (!page) return;
    const at = page.scrollTop;
    clear(page);
    page.setAttribute('aria-label', w('label'));
    page.appendChild(el('header', { class: 'ak-introduction__band', 'data-ak-part': 'band' }, el('div', { class: 'ak-introduction__in' }, [
      el('button', { type: 'button', class: 'ak-introduction__back', 'data-ak-part': 'back', 'data-ak-noguard': true, on: { click: function () { close(); } } },
        [icon('back', 18), el('span', { text: w('back') })]),
      el('h1', { class: 'ak-introduction__title', 'data-ak-part': 'title', text: say(s.title) }),
      s.lead != null ? el('p', { class: 'ak-introduction__lead', 'data-ak-part': 'lead', text: say(s.lead) }) : null,
    ])));
    const body = el('div', { class: 'ak-introduction__in ak-introduction__body' });
    slotInto(body, s, 'before', null, { tag: 'div' });
    [stages(), audiences(), fits(), prompts()].forEach(function (n) { if (n) body.appendChild(n); });
    slotInto(body, s, 'after', null, { tag: 'div' });
    body.appendChild(actions());
    page.appendChild(body);
    page.scrollTop = at;
  }

  function open() {
    if (page || destroyed) return;
    closeCard();
    page = /** @type {HTMLDialogElement} */ (el('dialog', { class: 'ak-root ak-introduction', 'data-ak-part': 'root' }));
    page.addEventListener('cancel', function (ev) { ev.preventDefault(); close(); });
    draw();
    showOver(page);
    page.scrollTop = 0;
  }
  function close() {
    if (!page) return;
    const gone = page;
    page = null;
    drop(gone);
  }

  /** Whether the card is on its way: the shell then holds the tour's own invitation back. */
  function welcomeDue() {
    return !!s.welcome && ownerAllowsInvite() && !tourSeen(seenAs());
  }
  /** The first-visit card. `force` shows it again. @param {boolean} [force] @returns {boolean} whether it was shown */
  function welcome(force) {
    if (destroyed || page || card || !s.welcome || (!force && !welcomeDue())) return false;
    // Seen once shown, so a reload does not show it again.
    markTourSeen(seenAs());
    card = /** @type {HTMLDialogElement} */ (el('dialog', { class: 'ak-root ak-welcome', 'data-ak-part': 'welcome' }));
    card.addEventListener('cancel', function (ev) { ev.preventDefault(); closeCard(); });
    drawCard();
    showOver(card);
    const h = /** @type {HTMLElement|null} */ (card.querySelector('h2'));
    if (h) h.focus();
    return true;
  }
  function drawCard() {
    if (!card || !s.welcome) return;
    clear(card);
    const id = uid('ak-welcome');
    card.setAttribute('aria-labelledby', id);
    const points = listOf(s.welcome.points);
    card.appendChild(el('div', { class: 'ak-welcome__panel' }, [
      el('h2', { class: 'ak-welcome__title', id: id, tabindex: '-1', text: say(s.welcome.title) || say(s.title) }),
      s.welcome.text != null ? el('p', { class: 'ak-welcome__text', text: say(s.welcome.text) }) : null,
      points.length ? el('ul', { class: 'ak-welcome__points' }, points.map(function (x) {
        return el('li', {}, [icon('check', 22), el('span', {}, [x.who != null ? el('b', { text: say(x.who) + ':' }) : null, (x.who != null ? ' ' : '') + say(x.text)])]);
      })) : null,
      el('div', { class: 'ak-welcome__actions' }, [
        host.tour ? el('button', { type: 'button', class: 'ak-btn ak-btn--primary', on: { click: startTour } }, w('show')) : null,
        el('button', { type: 'button', class: 'ak-btn' + (host.tour ? '' : ' ak-btn--primary'), on: { click: open } }, w('read')),
        el('button', { type: 'button', class: 'ak-welcome__start', on: { click: closeCard } }, w('start')),
      ]),
    ]));
  }
  function closeCard() {
    if (!card) return;
    const gone = card;
    card = null;
    drop(gone);
  }

  const stopLang = i18n.onChange(function () { draw(); drawCard(); });

  return {
    open: open,
    close: close,
    isOpen: function () { return !!page; },
    welcome: welcome,
    welcomeDue: welcomeDue,
    set: function (patch) { s = Object.assign({}, s, patch); draw(); drawCard(); },
    attach: function (to) { host = to || {}; draw(); },
    destroy: function () { destroyed = true; close(); closeCard(); if (typeof stopLang === 'function') stopLang(); },
  };
}
