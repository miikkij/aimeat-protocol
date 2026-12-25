/**
 * @file atelier/composer-links.js
 * @description The links of a message: rows of a label and an address. An address is http(s) or mailto and
 *   nothing else, because the reader of the message presses it. A row with another address says so when the
 *   person leaves it, is never in values(), and holds back the buttons of the message until it is right.
 * @structure linkRows(spec) → { el, values, raw, set, check, refuse, words, destroy } · linkAddress(text)
 * @usage const links = linkRows({ onChange: edited }); links.set([{ label: 'Offer', url: 'https://example.org' }]);
 * @version-history
 *   v0.83.0 — 2026-12-25 — Initial.
 */
import { el, clear, uid } from './dom.js';
import { partEl } from './parts-model.js';
import { sanitizeHref } from '../_core/safe-href.js';
import { tm } from './composer-i18n.js';

/** A whole address with a host or a mailbox. A relative one says nothing in somebody's mail. */
const WHOLE = /^(https?:\/\/[^\s/?#]|mailto:[^\s@?]+@[^\s@?])\S*$/i;
const WEB = /^https?:/i;

/** The address as it can be used, or null. @param {any} text @returns {string|null} */
export function linkAddress(text) {
  const url = sanitizeHref(String(text == null ? '' : text));
  return url && WHOLE.test(url) ? url : null;
}

/** @param {{ onChange: () => void, web?: () => boolean }} spec  `web`: whether only http(s) will do */
export function linkRows(spec) {
  const root = partEl('div', 'ak-composer__links', 'links', { role: 'group' });
  const title = el('p', { class: 'ak-form__label ak-composer__linkstitle' });
  const list = el('div', { class: 'ak-composer__linklist' });
  const add = el('button', { type: 'button', class: 'ak-btn ak-btn--ghost', 'data-ak-part': 'link-add', 'data-ak-noguard': true, on: { click: function () { rows.push(rowOf({})); place(); rows[rows.length - 1].label.focus(); spec.onChange(); } } });
  root.append(title, list, add);
  const usable = function (/** @type {any} */ text) { const url = linkAddress(text); return url && spec.web && spec.web() && !WEB.test(url) ? null : url; };
  /** What the app gave with a link beside its label and address, its id for one, stays with the link. @typedef {{ given: any, node: HTMLElement, label: HTMLInputElement, url: HTMLInputElement, error: HTMLElement }} Row */
  /** @type {Row[]} */
  let rows = [];

  const blank = function (/** @type {Row} */ r) { return !r.label.value.trim() && !r.url.value.trim(); };
  const wrong = function (/** @type {Row} */ r) { return !blank(r) && !usable(r.url.value); };

  function mark(/** @type {Row} */ r, /** @type {string} */ message) {
    r.error.textContent = message;
    r.error.hidden = !message;
    r.node.classList.toggle('ak-form__field--invalid', !!message);
    if (message) r.url.setAttribute('aria-invalid', 'true'); else r.url.removeAttribute('aria-invalid');
  }

  /** @param {any} given @returns {Row} */
  function rowOf(given) {
    const id = uid('ak-link');
    const input = function (/** @type {string} */ name, /** @type {any} */ v) {
      const node = /** @type {HTMLInputElement} */ (el('input', { id: id + '-' + name, type: name === 'url' ? 'url' : 'text', class: 'ak-input', 'data-ak-part': 'link-' + name, autocomplete: 'off', 'aria-describedby': name === 'url' ? id + '-err' : null }));
      node.value = v == null ? '' : String(v);
      return node;
    };
    const error = el('p', { class: 'ak-form__error ak-composer__linkerror', id: id + '-err', role: 'alert', 'data-ak-part': 'link-error' });
    error.hidden = true;
    /** @type {Row} */
    const row = { given: given, node: partEl('div', 'ak-composer__link', 'link'), label: input('label', given.label), url: input('url', given.url), error: error };
    const remove = el('button', { type: 'button', class: 'ak-btn ak-btn--ghost ak-composer__linkoff', 'data-ak-part': 'link-remove', 'data-ak-noguard': true, 'aria-label': tm('linkRemove'), on: { click: function () {
      const at = rows.indexOf(row);
      rows.splice(at, 1);
      place();
      (rows[at] ? rows[at].label : add).focus();
      spec.onChange();
    } } }, '✕');
    row.node.append(
      el('div', { class: 'ak-form__field' }, [el('label', { class: 'ak-form__label', for: id + '-label' }, tm('linkLabel')), row.label]),
      el('div', { class: 'ak-form__field' }, [el('label', { class: 'ak-form__label', for: id + '-url' }, tm('linkUrl')), row.url]), remove, error);
    const typed = function () { if (!row.error.hidden && !wrong(row)) mark(row, ''); spec.onChange(); };
    row.label.addEventListener('input', typed);
    row.url.addEventListener('input', typed);
    row.url.addEventListener('change', function () { mark(row, wrong(row) ? tm(spec.web && spec.web() ? 'linkWrongWeb' : 'linkWrong') : ''); });
    return row;
  }

  function place() {
    clear(list);
    rows.forEach(function (r) { list.appendChild(r.node); });
  }

  const handle = {
    el: root,
    /** The links that can be used; one without a label is called by its address. */
    values() {
      return rows.map(function (r) { return { given: r.given, label: r.label.value.trim(), url: usable(r.url.value) || '' }; }).filter(function (l) { return l.url; })
        .map(function (l) { return Object.assign({}, l.given, { label: l.label || l.url, url: l.url }); });
    },
    /** The rows as they are typed, for the draft. */
    raw() { return rows.filter(function (r) { return !blank(r); }).map(function (r) { return Object.assign({}, r.given, { label: r.label.value, url: r.url.value }); }); },
    /** @param {{ label?: any, url?: any }[]} [next] */
    set(next) { rows = (next || []).map(rowOf); place(); },
    /** Whether every row is right; the first that is not gets the focus. */
    check() {
      const bad = rows.filter(wrong);
      bad.forEach(function (r) { mark(r, tm(spec.web && spec.web() ? 'linkWrongWeb' : 'linkWrong')); });
      if (bad.length) bad[0].url.focus();
      return !bad.length;
    },
    /** A refusal of the app's own at a row. Answers false when there is no such row. @param {string} message @param {any} [line] */
    refuse(message, line) {
      const row = rows[Number(line) || 0];
      if (!row) return false;
      mark(row, message);
      row.url.focus();
      return true;
    },
    /** The words again, in the language now. */
    words() {
      title.textContent = tm('links');
      root.setAttribute('aria-label', tm('links'));
      add.textContent = tm('linkAdd');
      handle.set(handle.raw());
    },
    destroy() { rows = []; root.remove(); },
  };
  handle.words();
  return handle;
}
