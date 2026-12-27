/**
 * @file atelier/help-menu.js
 * @description THE HELP BUTTON of the app's bar: one button that gathers everything that explains the
 *   app. Its menu has the introduction, the tour on the screen, the guide, what is new, and feedback
 *   to the author, and shows only what the app has. An app with a tour, a guide and an introduction
 *   would otherwise carry three buttons a person has to tell apart.
 *
 *   WHAT IS NEW (`news`) is a panel at the side with the app's own list, newest first.
 *
 *   FEEDBACK goes to the app's author through the node's own channel, and the entry is there only
 *   when the owner takes feedback. The panel sends it itself when the app was given the right to
 *   write messages for the person (scope social:write). Otherwise the node's feedback page opens in a
 *   new tab with the text already in it, so no app has to ask for a new permission for this.
 *
 *   WHAT FETCHES AND WHY. refresh() asks the node once whether this app takes feedback; the shell
 *   calls it when the app has started. Sending is one POST, on the person's press. Both go through the
 *   auth library's session (session-relay.js), so no token is read here; with nobody signed in the
 *   question is the same public read the layout uses (_core/public-fetch.js). Nothing else.
 * @parts helpMenu button · word · menu · news · entry · feedback
 * @tokens helpMenu --ak-help-w · --ak-help-panel-w
 * @fork helpMenu Put a button of your own in the bar with menu(); you give up the entries that follow what the app has, the panels, the feedback channel and the languages.
 * @use helpMenu explain · open · notify
 * @structure helpMenu(spec) → { button, open, close, news, feedback, refresh, set, destroy }
 * @usage  AIMEAT.atelier.app({ title: 'Errands', introduction: {…}, help: book, news: [{ date: '2026-12-20', title: '…', text: '…' }] });
 * @version-history
 *   v0.85.0 — 2026-12-27 — Initial (wish-sovelluksen-perusrunko-parempi-vasen-menu-ohje-yl-palkkiin-e).
 */
import { el, clear, uid } from './dom.js';
import { i18n } from './i18n.js';
import { wordsOf } from './handbook.js';
import { menu } from './menu.js';
import { drawer } from './disclose.js';
import { icon } from './nav-icons.js';
import { pageSession, sessionFetch } from './session-relay.js';
import { appRef } from '../_core/app-ref.js';
import { APEX_URL } from '../_core/config.js';
import { publicFetch } from '../_core/public-fetch.js';
import { date as dateWords } from '../_core/format.js';
import { onPersonChange } from '../_core/account-change.js';

const STRINGS = {
  en: {
    button: 'Help', open: 'Help', introduction: 'Introduction', introductionSub: 'What this is and who it is for',
    tour: 'Show how it works', tourSub: '{n} places on the screen, one at a time', toursSub: 'Choose what you want to see',
    guide: 'Guide', guideSub: 'Search, or read by topic', news: 'What is new', newsSub: 'The latest changes',
    feedback: 'Give feedback', feedbackSub: 'Say what works and what does not', feedbackAsk: 'What do you want to say?',
    feedbackTo: 'Your feedback goes to the author of the app, with the page you are on now.', send: 'Send feedback',
    feedbackEmpty: 'Write your feedback first.', sent: 'Thank you. Your feedback was sent.', failed: 'The feedback was not sent. Try again.',
    page: 'Go on to send', pageHint: 'The feedback page opens in a new tab with your text in it. You send it there.', noNews: 'Nothing new yet.',
  },
  fi: {
    button: 'Ohje', open: 'Ohje', introduction: 'Esittely', introductionSub: 'Mikä tämä on ja kenelle se on tehty',
    tour: 'Näytä, miten tämä toimii', tourSub: '{n} kohtaa näytöllä, yksi kerrallaan', toursSub: 'Valitse, mitä haluat nähdä',
    guide: 'Ohjekirja', guideSub: 'Hae ohje tai lue aiheittain', news: 'Mitä uutta', newsSub: 'Viimeisimmät muutokset',
    feedback: 'Anna palautetta', feedbackSub: 'Kerro, mikä toimii ja mikä ei', feedbackAsk: 'Mitä haluat kertoa?',
    feedbackTo: 'Palaute menee sovelluksen tekijälle. Mukana menee sivu, jolla olet nyt.', send: 'Lähetä palaute',
    feedbackEmpty: 'Kirjoita ensin palaute.', sent: 'Kiitos, palautteesi on lähetetty.', failed: 'Palautetta ei lähetetty. Yritä uudelleen.',
    page: 'Jatka lähettämiseen', pageHint: 'Palautesivu avautuu uuteen välilehteen, ja tekstisi on siellä valmiina. Lähetät sen siellä.', noNews: 'Ei vielä muutoksia.',
  },
  es: {
    button: 'Ayuda', open: 'Ayuda', introduction: 'Presentación', introductionSub: 'Qué es y para quién está hecha',
    tour: 'Muéstrame cómo funciona', tourSub: '{n} lugares en la pantalla, uno por uno', toursSub: 'Elige lo que quieres ver',
    guide: 'Guía', guideSub: 'Busca o lee por tema', news: 'Novedades', newsSub: 'Los últimos cambios',
    feedback: 'Enviar comentarios', feedbackSub: 'Cuenta qué funciona y qué no', feedbackAsk: '¿Qué quieres contar?',
    feedbackTo: 'Tus comentarios llegan a quien hizo la aplicación, con la página en la que estás ahora.', send: 'Enviar comentarios',
    feedbackEmpty: 'Escribe primero tus comentarios.', sent: 'Gracias, tus comentarios se enviaron.', failed: 'Tus comentarios no se enviaron. Inténtalo de nuevo.',
    page: 'Continuar para enviar', pageHint: 'La página de comentarios se abre en otra pestaña con tu texto. Desde ahí lo envías.', noNews: 'Todavía no hay novedades.',
  },
};

/** The longest feedback the node takes. */
const TEXT_MAX = 4000;
/** The width where the bar keeps only the button's icon (help.css has the same number). */
const NARROW = '(max-width: 760px)';

/** A word of the help menu: the host's own `help.<key>` first, then the kit's language. */
function w(key, vars) {
  const hosted = i18n.t('help.' + key, vars);
  if (hosted !== 'help.' + key) return hosted;
  const table = /** @type {Record<string, string>} */ (STRINGS[/** @type {'en'|'fi'|'es'} */ (i18n.lang())] || STRINGS.en);
  let s = table[key] || STRINGS.en[key] || key;
  for (const k in vars || {}) s = s.split('{' + k + '}').join(String(vars[k]));
  return s;
}
function say(v) { return wordsOf(typeof v === 'function' ? v() : v); }

/** Whether the app asked for the right to write messages in the person's name. */
function maySend() {
  const m = document.querySelector('meta[name="aimeat-scopes"]');
  return /(^|\s)social:(write|\*)(\s|$)/.test((m && m.getAttribute('content')) || '');
}

/** A news entry's date in the language in force; words that are not a date stay as they are. */
function newsDate(v) { return /^\d{4}-\d{2}-\d{2}/.test(String(v || '')) ? dateWords(v) : say(v); }

/**
 * The help button and its menu.
 * @param {{
 *   introduction?: { open: () => void }|null, tour?: { start: (which?: any) => any, list?: () => any[] }|null,
 *   guide?: { open: () => void }|null, news?: Array<{ date?: any, title: any, text?: any }>|(() => any[]),
 *   feedback?: boolean, items?: Array<{ id: string, label: any, sub?: any, icon?: string, whenReady?: boolean, run: () => void }>,
 *   narrowItems?: Array<{ id: string, label: any, sub?: any, icon?: any, run: () => void }>, ready?: () => boolean,
 * }} spec
 *   `items` are the app's own entries, after the kit's; one with `whenReady` is there only when the app has started. `narrowItems` come last on a phone only: what the bar has
 *   no room for there. `feedback: false` leaves feedback out. `ready`
 *   answers whether the app has started: before that there is no tour to show and nobody to send as.
 */
export function helpMenu(spec) {
  let s = Object.assign({}, spec);
  /** @type {{ page: string, version?: number }|null} */
  let channel = null;
  /** @type {ReturnType<typeof menu>|null} */
  let list = null;
  /** @type {ReturnType<typeof drawer>|null} */
  let panel = null;
  const word = el('span', { class: 'ak-help__word', 'data-ak-part': 'word' });
  const button = el('button', { type: 'button', class: 'ak-help__button', 'data-ak-part': 'button', 'data-ak-noguard': true }, [icon('question'), word]);

  const narrow = typeof window.matchMedia === 'function' ? window.matchMedia(NARROW) : null;
  const ready = function () { return !s.ready || s.ready(); };

  function entries() {
    /** @type {any[]} */
    const first = [];
    /** @type {any[]} */
    const second = [];
    if (s.introduction) first.push({ id: 'introduction', icon: 'info', label: w('introduction'), sub: w('introductionSub'), run: s.introduction.open });
    const tours = s.tour && ready() ? (s.tour.list ? s.tour.list() : [{ steps: 0 }]) : [];
    if (tours.length) {
      const guide = /** @type {any} */ (s.tour);
      first.push({ id: 'tour', icon: 'tour', label: w('tour'), run: function () { if (tours.length > 1 && guide.choose) guide.choose(button); else guide.start(); },
        sub: tours.length > 1 ? w('toursSub') : tours[0].steps ? w('tourSub', { n: tours[0].steps }) : undefined });
    }
    if (s.guide) first.push({ id: 'guide', icon: 'book', label: w('guide'), sub: w('guideSub'), run: s.guide.open });
    if (s.news) second.push({ id: 'news', icon: 'news', label: w('news'), sub: w('newsSub'), run: news });
    if (channel && s.feedback !== false && ready()) second.push({ id: 'feedback', icon: 'feedback', label: w('feedback'), sub: w('feedbackSub'), run: feedback });
    (s.items || []).filter(function (it) { return !it.whenReady || ready(); }).concat(narrow && narrow.matches ? s.narrowItems || [] : []).forEach(function (it) { second.push(Object.assign({}, it, { label: say(it.label), sub: it.sub != null ? say(it.sub) : undefined })); });
    return first.length && second.length ? first.concat(['-'], second) : first.concat(second);
  }

  function paint() {
    word.textContent = w('button');
    button.setAttribute('aria-label', w('open'));
    button.setAttribute('title', w('open'));
    const now = entries();
    button.hidden = !now.length;
    if (list) list.set({ items: now });
    else list = menu({ anchor: button, items: now, align: 'end', label: w('open'), variant: 'roomy' });
  }

  function closePanel() { if (panel) panel.close(); }
  /** @param {string} title @param {(host: HTMLElement) => void} body */
  function openPanel(title, body) {
    closePanel();
    const mine = drawer({ side: 'right', title: title, body: body, onClose: function () {
      if (panel === mine) panel = null;
      // The drawer keeps its node for another opening; this one is made again from what is new then.
      setTimeout(function () { mine.destroy(); }, 0);
    } });
    mine.el.classList.add('ak-help__panel');
    panel = mine;
    mine.open();
  }

  /** What is new, newest first as the app gave it. */
  function news() {
    openPanel(w('news'), function (host) {
      const all = (typeof s.news === 'function' ? s.news() : s.news) || [];
      if (!all.length) { host.appendChild(el('p', { text: w('noNews') })); return; }
      host.appendChild(el('ul', { class: 'ak-help__news', 'data-ak-part': 'news' }, all.map(function (n) {
        return el('li', { 'data-ak-part': 'entry' }, [
          n.date != null ? el('span', { class: 'ak-help__date', text: newsDate(n.date) }) : null,
          el('h3', { text: say(n.title) }), n.text != null ? el('p', { text: say(n.text) }) : null]);
      })));
    });
  }

  /** The feedback panel: sends itself, or hands the text to the node's feedback page. */
  function feedback() {
    const to = channel;
    if (!to) return;
    openPanel(w('feedback'), function (host) {
      const id = uid('ak-help-feedback');
      const here = maySend() && !!pageSession();
      const view = (location.pathname + location.search + location.hash).slice(0, 300);
      const text = /** @type {HTMLTextAreaElement} */ (el('textarea', { class: 'ak-input ak-help__text', id: id, maxlength: TEXT_MAX, rows: '7' }));
      const said = el('p', { class: 'ak-help__said', role: 'alert' });
      const hint = el('p', { class: 'ak-help__hint', text: here ? w('feedbackTo') : w('feedbackTo') + ' ' + w('pageHint') });
      const send = el('button', { type: 'button', class: 'ak-btn ak-btn--primary' }, here ? w('send') : w('page'));
      const toPage = function (words) {
        const url = new URL(to.page);
        url.searchParams.set('from', view);
        // After the #, so the words are in no request and no log on the way.
        url.hash = 'text=' + encodeURIComponent(words);
        window.open(url.toString(), '_blank', 'noopener');
      };
      send.addEventListener('click', async function () {
        const words = text.value.trim();
        said.textContent = '';
        if (!words) { said.textContent = w('feedbackEmpty'); text.focus(); return; }
        if (!here) { toPage(words); closePanel(); return; }
        const ref = appRef();
        if (!ref) return;
        send.setAttribute('disabled', '');
        try {
          const answer = await sessionFetch(pageSession(), pathOf(ref), { method: 'POST', headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ text: words, context: Object.assign({ view: view, lang: i18n.lang() }, to.version ? { version: to.version } : {}) }) });
          // The relay resolves a refusal too: only an answer that says ok was a feedback sent.
          if (!answer || answer.ok !== true) throw new Error((answer && answer.error && answer.error.code) || 'no answer');
          clear(host);
          host.appendChild(el('p', { role: 'status', text: w('sent') }));
        } catch (err) {
          console.warn('aimeat-atelier: the feedback was not sent', err);
          said.textContent = w('failed');
          send.removeAttribute('disabled');
        }
      });
      host.appendChild(el('div', { class: 'ak-help__feedback', 'data-ak-part': 'feedback' }, [el('label', { for: id, text: w('feedbackAsk') }), text, hint, said, send]));
    });
  }
  /** @param {{ owner: string, filename: string }} ref */
  function pathOf(ref) { return '/v1/apps/' + encodeURIComponent(ref.owner) + '/' + encodeURIComponent(ref.filename) + '/feedback'; }

  /** Ask the node whether this app takes feedback, and draw the entry when it does. */
  async function refresh() {
    paint();
    const ref = appRef();
    if (!ref || s.feedback === false) return;
    try {
      const session = pageSession();
      const path = pathOf(ref) + '?mine=1';
      const answer = session ? await sessionFetch(session, path) : await (await publicFetch((APEX_URL || '') + path)).json();
      const got = (answer && answer.ok === true && answer.data) || {};
      channel = got.takes_feedback && got.feedback_page ? { page: got.feedback_page, version: got.app_version } : null;
    } catch (err) {
      // No answer means no entry: the rest of the menu works without it.
      console.debug('aimeat-atelier: the app\'s feedback channel could not be read', err);
      channel = null;
    }
    paint();
  }

  const stopLang = i18n.onChange(function () { closePanel(); paint(); });
  // The words of the person before do not stay on the screen for the next one.
  const stopPerson = onPersonChange(function () { closePanel(); });
  if (narrow && narrow.addEventListener) narrow.addEventListener('change', paint);
  paint();

  return {
    button: function () { return button; },
    open: function () { if (list) list.open(); },
    close: function () { if (list) list.close(); closePanel(); },
    news: news,
    feedback: feedback,
    refresh: refresh,
    /** @param {any} patch */
    set: function (patch) { s = Object.assign({}, s, patch); paint(); },
    destroy: function () {
      if (typeof stopLang === 'function') stopLang();
      if (typeof stopPerson === 'function') stopPerson();
      if (narrow && narrow.removeEventListener) narrow.removeEventListener('change', paint);
      closePanel();
      if (list) list.destroy();
      if (button.parentNode) button.parentNode.removeChild(button);
    },
  };
}
