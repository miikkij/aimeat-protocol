/**
 * @file atelier/lines-control.js
 * @description The form's control for a list of things inside a record: the events of a plan, the sources of a
 *   text, the rows of an order. The model says what one of them holds (`"type": "lines"`), so the labels, the
 *   controls and the rules come from there.
 *
 *   TWO WAYS TO EDIT. As rows, each with a form of its own, which takes every type of field; or in place
 *   as a table (`edit: 'cells'`, the part lineItems()), for a few short fields.
 *
 *   NOTHING IS STORED FROM HERE. The lines are a value of the form, saved with the record, and a removed
 *   line comes back with Undo until then.
 * @structure rowsControl(field, id, describedBy) · cellsControl(field, id, describedBy)
 * @usage
 *   // model-form.js gives the control: { name: 'events', edit: 'cells' } in the `fields` of form({ from })
 * @version-history
 *   v0.84.0 — 2026-12-26 — Initial.
 */
import { el, clear } from './dom.js';
import { toast } from './parts-ui.js';
import { tb } from './model-i18n.js';
import { tl } from './line-items-i18n.js';
import { lineItems } from './line-items.js';
import { groupOf } from './value-controls.js';
import { langText, writeLang } from '../data/model-types.js';

/** How many values of a line stand under its name. */
const SAID = 3;

/** The columns lineItems() has for the types of the model; any other type takes a form. @type {Record<string, string>} */
const COLUMN = { text: 'text', email: 'text', url: 'text', phone: 'text', longtext: 'longtext', markdown: 'longtext', number: 'number', money: 'money', choice: 'choice', yesno: 'yesno', date: 'date' };

/** @param {any} v @returns {any[]} */
const listOf = (v) => (Array.isArray(v) ? v.slice() : []);

/**
 * @param {any} field  `inner` is the collection of the lines' fields, `open(line, done)` opens the form of one
 * @param {string} id @param {string} describedBy @returns {import('./form-controls.js').Control}
 */
export function rowsControl(field, id, describedBy) {
  const inner = field.inner;
  let lines = listOf(field.value);
  /** @type {{ close: () => void }[]} */
  let toasts = [];
  const list = el('ul', { class: 'ak-lines__list', role: 'list' });
  const add = el('button', { type: 'button', class: 'ak-btn', 'data-ak-act': 'add-line', 'data-ak-noguard': true, on: { click: function () { field.open(null, function (/** @type {any} */ made) { put(lines.concat(made)); }); } } }, field.addLabel || tb('add'));
  const box = groupOf(field, describedBy, 'lines', [list, add], id);
  box.classList.add('ak-lines');

  /** @param {any[]} next */
  function put(next) {
    lines = next;
    paint();
    box.dispatchEvent(new Event('change'));
  }
  /** @param {any} line */
  const nameOf = function (line) { return inner.text(line, inner.title) || inner.label; };
  /** @param {any} line */
  const restOf = function (line) {
    const names = Object.keys(inner.fields).filter(function (n) { return n !== inner.title && inner.fields[n].type !== 'yesno'; });
    return names.map(function (n) { return inner.text(line, n); }).filter(Boolean).slice(0, SAID).join(' · ');
  };
  /** @param {string} act @param {string} sign @param {string} label @param {() => void} run @param {boolean} [off] */
  const button = function (act, sign, label, run, off) {
    return el('button', { type: 'button', class: 'ak-btn ak-btn--ghost ak-lines__act', 'data-ak-act': act, 'data-ak-noguard': true, 'aria-label': label, disabled: off ? true : null, on: { click: run } }, el('span', { 'aria-hidden': 'true' }, sign));
  };
  /** @param {any} line */
  function remove(line) {
    const at = lines.indexOf(line);
    put(lines.filter(function (l) { return l !== line; }));
    toasts.push(toast({ title: tb('removed'), sub: nameOf(line), action: { label: tl('undo'), onPick: function () { const back = lines.slice(); back.splice(Math.min(at, back.length), 0, line); put(back); } } }));
    add.focus();
  }
  /** @param {any} line @param {number} by */
  function move(line, by) {
    const at = lines.indexOf(line);
    const next = lines.filter(function (l) { return l !== line; });
    next.splice(at + by, 0, line);
    put(next);
    const row = list.children[at + by];
    const again = row && /** @type {HTMLElement|null} */ (row.querySelector('[data-ak-act="' + (by < 0 ? 'up' : 'down') + '"]:not([disabled]), [data-ak-act="edit-line"]'));
    if (again) again.focus();
  }
  function paint() {
    clear(list);
    list.hidden = !lines.length;
    lines.forEach(function (line, i) {
      const name = nameOf(line);
      const rest = restOf(line);
      const edit = function () { field.open(line, function (/** @type {any} */ next) { put(lines.map(function (l) { return l === line ? next : l; })); }); };
      list.appendChild(el('li', { class: 'ak-lines__row', 'data-ak-part': 'line' }, [
        el('button', { type: 'button', class: 'ak-lines__open', 'data-ak-act': 'edit-line', 'data-ak-noguard': true, 'aria-label': tb('editTitle', { what: name }), on: { click: edit } }, [el('span', { class: 'ak-lines__name' }, name), rest ? el('span', { class: 'ak-lines__rest' }, rest) : null]),
        button('up', '↑', tl('up', { n: i + 1 }), function () { move(line, -1); }, i === 0),
        button('down', '↓', tl('down', { n: i + 1 }), function () { move(line, 1); }, i === lines.length - 1),
        button('remove-line', '✕', tl('remove', { n: i + 1 }), function () { remove(line); }),
      ]));
    });
  }
  paint();
  return {
    input: box, body: box,
    read: function () { return lines.length ? lines : null; },
    write: function (v) { lines = listOf(v); paint(); },
    destroy: function () { toasts.forEach(function (one) { one.close(); }); toasts = []; },
  };
}

/** @param {any} field  `inner`, as above @param {string} id @param {string} describedBy @returns {import('./form-controls.js').Control} */
export function cellsControl(field, id, describedBy) {
  const inner = field.inner;
  const names = Object.keys(inner.fields).filter(function (n) { return !inner.fields[n].readonly; });
  const shown = names.filter(function (n) { return COLUMN[inner.fields[n].type] && !inner.fields[n].many; });
  if (shown.length < names.length) console.warn('aimeat-atelier: ' + inner.name + ' as cells leaves out ' + names.filter(function (n) { return shown.indexOf(n) < 0; }).join(', ') + ': these need the form of a row, so leave `edit` out');
  const box = groupOf(field, describedBy, 'lines', [], id);
  /** @type {ReturnType<typeof lineItems>|null} */
  let table = null;
  /** The line each row was made of, under a key no field can have. */
  const FROM = '~line';

  /** A line as cells: a text in several languages is the words the page shows. @param {any} line */
  const toRow = function (line) {
    const out = Object.assign({ [FROM]: line }, line);
    shown.forEach(function (n) { const f = inner.fields[n]; if (f.languages) out[n] = langText(f, line[n]); });
    return out;
  };
  /** @param {any} row */
  const toLine = function (row) {
    const from = row[FROM] || {};
    /** @type {any} */
    const out = Object.assign({}, from);
    shown.forEach(function (n) {
      const f = inner.fields[n];
      const v = typeof row[n] === 'string' ? row[n].trim() : row[n];
      // A stand-in from another language that was left as it is stays that language's.
      if (f.languages) { if (v !== langText(f, from[n]).trim()) out[n] = writeLang(f, from[n], v); } else if (f.type === 'choice' && f.numbers && v) out[n] = Number(v); else out[n] = v;
      if (out[n] === null || out[n] === undefined || out[n] === '') delete out[n];
    });
    return out;
  };
  /** @param {any} v */
  const write = function (v) {
    if (table) table.destroy();
    table = lineItems({
      target: box, label: field.label, items: listOf(v).map(toRow), add: field.addLabel || undefined, variant: field.variant, layout: field.layout,
      columns: shown.map(function (n) {
        const f = inner.fields[n];
        return /** @type {any} */ ({ name: n, label: f.label, type: COLUMN[f.type], required: f.required, min: f.min, max: f.max, currency: f.currency,
          options: f.options && f.options.map(function (/** @type {any} */ o) { return { value: String(o.value), label: o.label }; }) });
      }),
      onChange: function () { box.dispatchEvent(new Event('input')); },
    });
  };
  write(field.value);
  return {
    input: box, body: box, write: write,
    read: function () { const rows = table ? table.rows().map(toLine) : []; return rows.length ? rows : null; },
    // A number that cannot be read is empty in what rows() gives, so the form is not sent over it.
    settled: function () {
      const wrong = /** @type {HTMLElement|null} */ (box.querySelector('[aria-invalid="true"]'));
      return wrong ? Promise.reject(Object.assign(new Error(tb('linesWrong')), { field: field.name })) : Promise.resolve();
    },
    destroy: function () { if (table) table.destroy(); },
  };
}
