/**
 * @file atelier/mosaic-reader.js
 * @description What a mosaic block shows in the reader's language: its words and a figure's number.
 *
 *   A BLOCK'S WORDS MAY BE A LANGUAGE MAP. A layout the app gives the mosaic (`layout`, `fallback`,
 *   `set()`) may write a block's title, heading, caption, sub, hint, emptyTitle, emptyHint or intro as
 *   `{ fi: 'Tilaukset', en: 'Orders' }`. inLanguage() hands the components the text for the page's
 *   language (i18n.lang()), then its base language, then English, then the first one written, and
 *   mosaic.js draws the screen again when the language changes. A plain string stays exactly as it
 *   was, and a layout without a map is returned as the same object.
 *
 *   A FIGURE'S NUMBER. figure() writes String(Math.round(n)), so 40000 reads as 40000. A bound
 *   figure's record or its block may name `format`: a function (n) => string is used as it is, and
 *   the word 'number' writes the rounded number the way the reader writes numbers (_core/format.js
 *   num, "40 000" in Finnish). Without either the figure is as it was.
 *
 *   (appdev pitfall atelier/mosaic-two-language-headings)
 * @structure WORD_PROPS · isWordMap(v) · wordIn(v, lang) · inLanguage(layout, lang) · hasWords(layout) ·
 *   figureFormat(...candidates)
 * @usage  import { inLanguage, hasWords, figureFormat } from './mosaic-reader.js';
 * @version-history
 *   v0.88.0 — 2026-12-30 — `heading`, the title a table or timeline block draws above itself, is one of the words.
 *   v0.87.0 — 2026-12-29 — Initial.
 */
import { i18n } from './i18n.js';
import { num } from '../_core/format.js';

/** The block props that carry words a reader reads. */
export const WORD_PROPS = ['title', 'heading', 'caption', 'sub', 'hint', 'emptyTitle', 'emptyHint', 'intro'];

const LANG_CODE = /^[a-z]{2,3}(-[a-z0-9]{2,8})*$/i;

/**
 * Whether a value is a language map: a plain object of one or more language codes, each with a string.
 * @param {any} v
 * @returns {boolean}
 */
export function isWordMap(v) {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return false;
  const keys = Object.keys(v);
  return keys.length > 0 && keys.every(function (k) { return LANG_CODE.test(k) && typeof v[k] === 'string'; });
}

/**
 * The text of a language map for one language; any other value is returned as it is.
 * @param {any} v
 * @param {string} [lang]  default: the page's language
 * @returns {any}
 */
export function wordIn(v, lang) {
  if (!isWordMap(v)) return v;
  const want = String(lang || i18n.lang() || 'en');
  const base = want.split('-')[0];
  if (v[want] !== undefined) return v[want];
  if (v[base] !== undefined) return v[base];
  if (v.en !== undefined) return v.en;
  return v[Object.keys(v)[0]];
}

/** @param {any} block */
function blockHasWords(block) {
  const p = block && block.props;
  return !!p && WORD_PROPS.some(function (name) { return isWordMap(p[name]); });
}

/**
 * Whether any block of a layout writes its words as a language map.
 * @param {any} layout
 * @returns {boolean}
 */
export function hasWords(layout) {
  return !!layout && Array.isArray(layout.blocks) && layout.blocks.some(blockHasWords);
}

/**
 * The layout with every language map among its blocks' words replaced by the text for `lang`. The
 * same object when there is none; otherwise a copy, so the layout the app gave is never changed.
 * @param {any} layout
 * @param {string} [lang]
 * @returns {any}
 */
export function inLanguage(layout, lang) {
  if (!hasWords(layout)) return layout;
  return Object.assign({}, layout, {
    blocks: layout.blocks.map(function (block) {
      if (!blockHasWords(block)) return block;
      const props = Object.assign({}, block.props);
      for (const name of WORD_PROPS) props[name] = wordIn(props[name], lang);
      return Object.assign({}, block, { props: props });
    }),
  });
}

/**
 * The format a bound figure uses: the first function among the candidates, or for the word 'number'
 * the rounded number as the reader writes numbers; undefined (figure()'s own) otherwise.
 * @param {...any} candidates  the record's `format`, then the block's
 * @returns {((n: number) => string)|undefined}
 */
export function figureFormat(...candidates) {
  for (const c of candidates) {
    if (typeof c === 'function') return c;
    if (c === 'number') return function (n) { return num(Math.round(n)); };
  }
  return undefined;
}
