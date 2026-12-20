/**
 * @file datafile/preview.js
 * @description The check before an import is saved: what read() found, drawn for the person. How
 *   many rows and columns came from which file, every problem with its row, the first rows as a
 *   table with the wrong rows and cells marked, and Save and Cancel. Save is held while a problem
 *   stands, unless the page lets the person save the rows that have none.
 *
 *   IT SAVES NOTHING ITSELF. Save calls the page's onSave with the rows to keep; the page writes
 *   them where its data lives (AIMEAT.data, its app space, a workspace). A promise from onSave
 *   holds the button busy and its refusal is said under it.
 *
 *   Built with the shared element builder (_core/dom.js) and textContent only: a cell from a file
 *   is someone else's text and never becomes markup.
 * @structure preview(target, result, opts)
 * @usage AIMEAT.datafile.preview('#import', result, { onSave: rows => save(rows), onCancel: close });
 * @version-history
 *   v1.0.0 — 2026-12-20 — Initial (wish-kirjasto-tietojen-vientiin-ja-tuontiin-json-csv).
 */
import { el } from '../_core/dom.js';
import { num, calendar } from '../_core/format.js';
import { say } from './words.js';
import css from './preview.css';

/** How many problems the list names before it says how many more there are. */
const PROBLEMS_SHOWN = 10;

function addStyle() {
  if (document.querySelector('style[data-aimeat-datafile]')) return;
  const style = document.createElement('style');
  style.setAttribute('data-aimeat-datafile', '');
  // The bundle imports the stylesheet as text; a test runner that does not may give nothing.
  style.textContent = typeof css === 'string' ? css : '';
  document.head.appendChild(style);
}

/**
 * @param {string|Element} target
 * @returns {Element}
 */
function resolve(target) {
  const host = typeof target === 'string' ? document.querySelector(target) : target;
  if (!host) throw new Error('AIMEAT.datafile.preview: no element ' + String(target));
  return host;
}

/** A typed date cell as read() answers it: the day, with no time. */
const DAY = /^\d{4}-\d{2}-\d{2}$/;

/**
 * A cell as text for the table, the way this reader writes it: a number and a day through the SDK's
 * one formatter (_core/format.js), nothing as an empty cell, an object as JSON. The saved row keeps
 * the value as read; only what the person looks at is written their way.
 * @param {unknown} v
 * @returns {string}
 */
function shown(v) {
  if (v == null) return '';
  if (typeof v === 'number') return num(v);
  if (typeof v === 'string' && DAY.test(v)) return calendar(v);
  if (typeof v === 'object') return JSON.stringify(v);
  return String(v);
}

/**
 * Draw the check for one read result.
 * @param {string|Element} target
 * @param {import('./read.js').FileResult} result
 * @param {{ limit?: number, title?: string, partial?: boolean, lang?: string,
 *   onSave?: (rows: Array<Record<string, unknown>>, result: import('./read.js').FileResult) => unknown,
 *   onCancel?: () => void }} [opts]
 * @returns {{ el: HTMLElement, destroy: () => void }}
 */
export function preview(target, result, opts) {
  const o = opts || {};
  const lang = o.lang;
  addStyle();
  const host = resolve(target);
  const rows = Array.isArray(result && result.rows) ? result.rows : [];
  const columns = Array.isArray(result && result.columns) ? result.columns : [];
  const errors = Array.isArray(result && result.errors) ? result.errors : [];
  const limit = typeof o.limit === 'number' && o.limit > 0 ? Math.floor(o.limit) : 20;
  const title = o.title || say('title', {}, lang);

  const root = el('section', { class: 'adf-preview', 'aria-label': title });
  root.appendChild(el('h3', { text: title }));
  root.appendChild(el('p', { class: 'adf-summary', text: say('summary', { rows: rows.length, columns: columns.length, name: (result && result.name) || '—' }, lang) }));

  if (errors.length) {
    const list = el('ul');
    errors.slice(0, PROBLEMS_SHOWN).forEach(e => list.appendChild(el('li', { text: e.message })));
    if (errors.length > PROBLEMS_SHOWN) list.appendChild(el('li', { text: say('more', { n: errors.length - PROBLEMS_SHOWN }, lang) }));
    root.appendChild(el('div', { class: 'adf-problems', role: 'alert' }, [el('p', { text: say('problems', {}, lang) }), list]));
  }

  if (rows.length && columns.length) {
    // The row numbers the person sees, as read() counted them (a CSV's header is row 1, and an
    // empty line keeps its number); counted here only for a result built without them.
    const numbers = Array.isArray(result && result.rowNumbers) ? result.rowNumbers : [];
    const first = result && result.kind === 'csv' ? 2 : 1;
    const badRows = new Map();
    for (const e of errors) {
      if (!badRows.has(e.row)) badRows.set(e.row, new Set());
      if (e.column) badRows.get(e.row).add(e.column);
    }
    const head = el('tr', null, [el('th', { class: 'adf-n', scope: 'col', text: say('row', {}, lang) }), ...columns.map(c => el('th', { scope: 'col', text: c }))]);
    const body = el('tbody');
    rows.slice(0, limit).forEach((r, i) => {
      const n = typeof numbers[i] === 'number' ? numbers[i] : first + i;
      const bad = badRows.get(n);
      body.appendChild(el('tr', { class: bad ? 'adf-bad' : null }, [
        el('td', { class: 'adf-n', text: String(n) }),
        ...columns.map(c => el('td', { 'aria-invalid': bad && bad.has(c) ? 'true' : null, text: shown(r[c]) })),
      ]));
    });
    root.appendChild(el('div', { class: 'adf-scroll' }, [el('table', { class: 'adf-table' }, [el('thead', null, [head]), body])]));
    if (rows.length > limit) root.appendChild(el('p', { class: 'adf-note', text: say('shown', { n: limit }, lang) }));
  }

  const status = el('p', { class: 'adf-status', 'aria-live': 'polite' });
  const good = Array.isArray(result && result.good) ? result.good : [];
  const keep = errors.length ? (o.partial ? good : null) : rows;
  const save = /** @type {HTMLButtonElement} */ (el('button', { type: 'button', class: 'adf-save',
    text: errors.length && o.partial ? say('saveGood', { n: good.length }, lang) : say('save', {}, lang) }));
  save.disabled = !keep || !keep.length || typeof o.onSave !== 'function';
  const cancel = /** @type {HTMLButtonElement} */ (el('button', { type: 'button', class: 'adf-cancel', text: say('cancel', {}, lang) }));

  save.addEventListener('click', () => {
    if (!keep || typeof o.onSave !== 'function') return;
    const label = save.textContent;
    save.disabled = true; cancel.disabled = true;
    save.textContent = say('saving', {}, lang);
    Promise.resolve().then(() => /** @type {Function} */ (o.onSave)(keep, result)).then(() => {
      save.textContent = label;
      status.textContent = say('saved', {}, lang);
    }, (e) => {
      save.textContent = label;
      save.disabled = false; cancel.disabled = false;
      status.textContent = say('failed', { reason: String((e && e.message) || e) }, lang);
    });
  });
  cancel.addEventListener('click', () => {
    if (typeof o.onCancel === 'function') o.onCancel();
    root.remove();
  });
  root.appendChild(el('div', { class: 'adf-actions' }, [save, cancel]));
  root.appendChild(status);

  host.appendChild(root);
  return { el: root, destroy() { root.remove(); } };
}
