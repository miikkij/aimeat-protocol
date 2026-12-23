/**
 * @file editor/toolbar-words.js
 * @description The words of the aimeat-editor toolbar in English, Finnish and Spanish: each
 *   button's label (the short mark on the button) and its title (the tooltip and the accessible
 *   name). The language is the page's (_core/lang.js pageLang: the languages the page declares,
 *   then the person's stored choice, the node's language and the browser's), and
 *   toolbar(adapter, { lang }) can name one. A language the toolbar does not carry falls back to
 *   English.
 * @structure BUTTON_ORDER · LABELS · TITLES · EDITOR_TEXTS · toolbarLang(lang?) · toolbarWords(lang?)
 * @usage import { toolbarWords } from './toolbar-words.js';  const w = toolbarWords('fi');  w.bold.title
 * @version-history
 *   v1.1.0 — 2026-12-23 — EDITOR_TEXTS: the loading note, the placeholder and the link text.
 *   v1.0.0 — 2026-12-20 — Initial (wish-aimeat-markdown-and-aimeat-editor-serve-their-libraries-from).
 */
import { pageLang } from '../_core/lang.js';

/** The languages the toolbar carries; the first is the fallback. */
export const TOOLBAR_LANGS = ['en', 'fi', 'es'];

/**
 * The buttons in the order the toolbar shows them; '|' is a separator. pageLink is shown only when
 * the app gives a page picker.
 * @type {string[]}
 */
export const BUTTON_ORDER = [
  'bold', 'italic', 'strike', '|',
  'h1', 'h2', 'h3', '|',
  'bullet', 'numbered', 'todo', 'quote', '|',
  'code', 'mermaid', 'liveData', 'pageLink', 'link', 'divider',
];

/** @param {number} cp  a code point  @returns {string} */
function ch(cp) { return String.fromCodePoint(cp); }

/**
 * The marks on the buttons. They are symbols, the same in every language; the ones outside ASCII
 * are written as code points so the source stays plain ASCII.
 * @type {Record<string, string>}
 */
export const LABELS = {
  bold: 'B',
  italic: 'I',
  strike: 'S' + ch(0x0336),
  h1: 'H1',
  h2: 'H2',
  h3: 'H3',
  bullet: ch(0x2022),
  numbered: '1.',
  todo: ch(0x2610),
  quote: ch(0x275D),
  code: '</>',
  mermaid: ch(0x1F9DC),
  liveData: ch(0x1F9E9),
  pageLink: '[[ ]]',
  link: ch(0x1F517),
  divider: ch(0x2015),
};

/** @type {Record<string, Record<string, string>>} */
export const TITLES = {
  en: {
    bold: 'Bold',
    italic: 'Italic',
    strike: 'Strikethrough',
    h1: 'Heading 1',
    h2: 'Heading 2',
    h3: 'Heading 3',
    bullet: 'Bullet list',
    numbered: 'Numbered list',
    todo: 'Todo',
    quote: 'Quote',
    code: 'Code block',
    mermaid: 'Mermaid diagram',
    liveData: 'Live data (aimeat-memory block)',
    liveDataPick: 'Live data: choose a key',
    pageLink: 'Link to a page',
    link: 'Link',
    divider: 'Divider',
  },
  fi: {
    bold: 'Lihavointi',
    italic: 'Kursiivi',
    strike: 'Yliviivaus',
    h1: 'Otsikko 1',
    h2: 'Otsikko 2',
    h3: 'Otsikko 3',
    bullet: 'Luettelo',
    numbered: 'Numeroitu luettelo',
    todo: 'Tehtävä',
    quote: 'Lainaus',
    code: 'Koodilohko',
    mermaid: 'Mermaid-kaavio',
    liveData: 'Ajantasainen tieto (aimeat-memory-lohko)',
    liveDataPick: 'Ajantasainen tieto: valitse avain',
    pageLink: 'Linkki sivulle',
    link: 'Linkki',
    divider: 'Erotinviiva',
  },
  es: {
    bold: 'Negrita',
    italic: 'Cursiva',
    strike: 'Tachado',
    h1: 'Encabezado 1',
    h2: 'Encabezado 2',
    h3: 'Encabezado 3',
    bullet: 'Lista con viñetas',
    numbered: 'Lista numerada',
    todo: 'Tarea',
    quote: 'Cita',
    code: 'Bloque de código',
    mermaid: 'Diagrama Mermaid',
    liveData: 'Datos en vivo (bloque aimeat-memory)',
    liveDataPick: 'Datos en vivo: elige una clave',
    pageLink: 'Enlace a una página',
    link: 'Enlace',
    divider: 'Separador',
  },
};

/**
 * The words of the editor itself: the note while it loads, the placeholder of the plain text field
 * and the text the link button puts between the brackets.
 * @type {Record<string, { loading: string, placeholder: string, linkText: string }>}
 */
export const EDITOR_TEXTS = {
  en: { loading: 'Loading editor…', placeholder: 'Write in markdown…', linkText: 'link text' },
  fi: { loading: 'Ladataan editoria…', placeholder: 'Kirjoita markdownia…', linkText: 'linkin teksti' },
  es: { loading: 'Cargando el editor…', placeholder: 'Escribe en markdown…', linkText: 'texto del enlace' },
};

/**
 * The toolbar's language: the one named when the toolbar carries it, else the page's, else English.
 * @param {string} [lang]
 * @returns {string}
 */
export function toolbarLang(lang) {
  var named = String(lang || '').slice(0, 2).toLowerCase();
  if (TOOLBAR_LANGS.indexOf(named) >= 0) return named;
  // pageLang() reads the page and the browser with its own guards and does not throw.
  var page = String(pageLang() || '').slice(0, 2).toLowerCase();
  return TOOLBAR_LANGS.indexOf(page) >= 0 ? page : TOOLBAR_LANGS[0];
}

/**
 * @typedef {object} ToolbarWord
 * @property {string} label  the mark on the button
 * @property {string} title  the tooltip and the accessible name
 */

/**
 * Every button's label and title in one language. liveDataPick is the title of the live-data button
 * when it opens the app's key picker.
 * @param {string} [lang]  a two-letter code; left out, the page's language
 * @returns {Record<string, ToolbarWord>}
 */
export function toolbarWords(lang) {
  var l = toolbarLang(lang);
  var titles = TITLES[l];
  /** @type {Record<string, ToolbarWord>} */
  var out = {};
  Object.keys(TITLES.en).forEach(function (k) {
    var base = k === 'liveDataPick' ? 'liveData' : k;
    out[k] = { label: LABELS[base], title: titles[k] || TITLES.en[k] };
  });
  return out;
}
