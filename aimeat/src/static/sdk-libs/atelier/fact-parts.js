/**
 * @file atelier/fact-parts.js
 * @description Two pieces every view of one record draws: a field's label with its value, and the
 *   button that runs one of the record's actions with its question, its waiting and its refusal.
 *   detail(), facts(), actionBar() and the checklist share them. With them the button that adds a record.
 * @structure factLine(label, own, spec, args, opts) · factNode(col, rec, name, spec) · mainAt(actions, rec) · actButton(a, rec, opts) · addButton(col, add, opts)
 * @usage list.appendChild(factNode(col, rec, 'due', spec));
 * @version-history
 *   v0.84.0 — 2026-12-26 — A list of lines is drawn as a list and an object as its own facts; one field of an object goes by `cash.date`.
 *   v0.83.0 — 2026-12-25 — sortHead(): a heading of a table that orders the records.
 *   v0.82.0 — 2026-12-25 — mainAt(): a step that goes back is never the main button.
 *   v0.81.0 — 2026-12-25 — A `markdown` field is drawn as formatted text (load aimeat-markdown.js).
 *   v0.80.0 — 2026-12-25 — Moved out of detail.js, unchanged (wish-atelier-taso-2-loputkin-komponentit-lukevat-tietomallia-1-9-).
 */
import { el, whileBusy } from './dom.js';
import { confirm } from './dialog.js';
import { partEl, slotInto } from './parts-model.js';
import { tr, actionFault } from './records-i18n.js';
import { editRecord } from './model-form.js';
import { tb } from './model-i18n.js';
import { drawText } from './ai-task.js';
import { fieldAt, valueAt } from '../data/model-fields.js';

/** @param {any} v @param {any} rec */
const say = (v, rec) => (typeof v === 'function' ? String(v(rec)) : v == null ? '' : String(v));

/** One line of facts: the label, and the value with its slot. @param {string} label @param {any} own @param {any} spec @param {any[]} args @param {{ name?: string, long?: boolean }} [opts] */
export function factLine(label, own, spec, args, opts) {
  const o = opts || {};
  const row = partEl('div', 'ak-detail__fact', 'fact', { 'data-ak-field': o.name || null });
  row.appendChild(partEl('dt', 'ak-detail__label', 'label')).textContent = label;
  slotInto(row, spec, 'value', own, { tag: 'dd', cls: 'ak-detail__value' + (o.long ? ' ak-detail__value--long' : ''), args: args });
  return row;
}

/** The values of an object as facts of their own, or null when it holds none. @param {any} col @param {any} rec @param {string[]} names */
function innerFacts(col, rec, names) {
  const rows = names.map(function (n) { return factNode(col, rec, n, {}); }).filter(Boolean);
  return rows.length ? el('dl', { class: 'ak-detail__inner' }, rows) : null;
}

/** The lines inside a record: each by its name, with its other values under it. @param {any} col @param {any} lines @param {string} name */
function lineList(col, lines, name) {
  if (!Array.isArray(lines) || !lines.length || typeof col.inner !== 'function') return null;
  const inner = col.inner(name);
  const others = Object.keys(inner.fields).filter(function (n) { return n !== inner.title; });
  return el('ul', { class: 'ak-detail__lines', role: 'list' }, lines.map(function (line) {
    const title = inner.text(line, inner.title);
    return el('li', { 'data-ak-part': 'line' }, [title ? el('span', { class: 'ak-detail__line' }, title) : null, innerFacts(inner, line, others)]);
  }));
}

/** One field of a record with its label, or null when it holds nothing. @param {any} col @param {any} rec @param {string} name @param {any} spec */
export function factNode(col, rec, name, spec) {
  const def = /** @type {any} */ (fieldAt(col.fields, name));
  const text = def.fields ? '' : col.text(rec, name);
  if (def.fields) {
    const own = def.type === 'object' ? innerFacts(col, rec, Object.keys(def.fields).map(function (n) { return name + '.' + n; })) : lineList(col, valueAt(rec, name), name);
    return own && factLine(def.label, own, spec, [rec, name], { name: name });
  }
  if (!text) return null;
  if (def.type === 'markdown') {
    const box = el('div', {});
    drawText(text, box);
    return factLine(def.label, box, spec, [rec, name], { name: name, long: true });
  }
  const own = def.type === 'url' && /^https?:\/\//i.test(text) ? el('a', { href: text, target: '_blank', rel: 'noopener noreferrer' }, text)
    : def.type === 'email' ? el('a', { href: 'mailto:' + text }, text)
      : def.type === 'phone' ? el('a', { href: 'tel:' + text.replace(/[^\d+]/g, '') }, text) : text;
  return factLine(def.label, own, spec, [rec, name], { name: name, long: def.type === 'longtext' });
}

/**
 * Which of a record's actions is the main one: the first that does not take the record back to a value that
 * stands earlier among the choices. -1 when all of them do.
 * @param {any[]} actions @param {any} rec
 */
export function mainAt(actions, rec) {
  return actions.findIndex(function (a) { return !(a.back && a.back(rec)); });
}

/**
 * The button of one action.
 * @param {any} a  a bound action (model-bind.js) @param {any} rec
 * @param {{ first?: boolean, part: string, fault: HTMLElement }} opts  `first` is the main one; a refusal is written into `fault`
 */
export function actButton(a, rec, opts) {
  const tone = a.tone || (opts.first ? 'main' : 'quiet');
  const b = el('button', { type: 'button', class: 'ak-btn' + (tone === 'main' ? ' ak-btn--primary' : tone === 'danger' ? ' ak-btn--danger' : ''), 'data-ak-act': a.id, 'data-ak-noguard': true }, say(a.label, rec));
  b.addEventListener('click', async function () {
    if (a.feel === 'ask') {
      const question = a.ask ? say(a.ask, rec) : tr('ask', { label: say(a.label, rec) });
      if (!await confirm({ title: question, confirmLabel: say(a.label, rec), tone: a.tone === 'danger' ? 'danger' : 'primary' })) return;
    }
    opts.fault.textContent = '';
    Promise.resolve(whileBusy(b, Promise.resolve().then(function () { return a.run(rec); }))).catch(function (e) {
      opts.fault.textContent = actionFault(opts.part, a.id, e);
    });
  });
  return b;
}

/**
 * The button that asks a new record.
 * @param {any} col
 * @param {any} add  true, the button's words, or `{ label, title, fields, values, prepare, onSaved }` as editRecord() takes them
 * @param {{ cls?: string, values?: () => any, saved?: (made: any) => void }} [opts]  `values` is read at the press, `saved` hears of the new record first
 */
export function addButton(col, add, opts) {
  const o = opts || {};
  const own = add === true ? {} : typeof add === 'string' ? { label: add } : add;
  return el('button', {
    type: 'button', class: 'ak-btn' + (o.cls ? ' ' + o.cls : ''), 'data-ak-act': 'add', 'data-ak-noguard': true,
    on: { click: function () {
      editRecord(col, null, Object.assign({ title: own.label }, own, {
        values: Object.assign({}, o.values && o.values(), own.values),
        onSaved: function (/** @type {any} */ made) { if (o.saved) o.saved(made); if (own.onSaved) own.onSaved(made); },
      }));
    } },
  }, own.label || tb('add'));
}

/**
 * A heading of a table. Over a view it is a button that orders the records by its field, and the second
 * press turns the order round; anywhere else, and for a place that shows several fields, it is text.
 * @param {any} col @param {any} field @param {string} text @param {(name: string) => void} onPress
 * @returns {HTMLElement}
 */
export function sortHead(col, field, text, onPress) {
  const from = field && field.from, name = typeof field === 'string' ? field : Array.isArray(from) ? (from.length === 1 ? from[0] : '') : from;
  const cell = el('span', { role: 'columnheader' });
  if (!col || typeof col.order !== 'function' || typeof name !== 'string' || !fieldAt(col.fields, name)) { cell.textContent = text; return cell; }
  const now = col.sorted === name ? 'ascending' : col.sorted === '-' + name ? 'descending' : 'none';
  cell.setAttribute('aria-sort', now);
  cell.append(el('button', { type: 'button', class: 'ak-records__sort', 'data-ak-sort': name, 'data-ak-noguard': true,
    on: { click: function () { onPress(name); col.order(now === 'ascending' ? '-' + name : name); } } },
  [text, el('span', { class: 'ak-records__arrow', 'aria-hidden': 'true' }, now === 'ascending' ? ' ↑' : now === 'descending' ? ' ↓' : '')]));
  return cell;
}
