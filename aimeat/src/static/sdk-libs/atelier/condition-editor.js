/**
 * @file atelier/condition-editor.js
 * @description Conditions a person builds: rows of a field, a comparison and a value, joined by "and" or by
 *   "or". The result is plain JSON (_core/rule-set.js) that a view, a notice or server code can read.
 *
 *   THE MODEL SAYS WHAT CAN BE ASKED. With `from` the fields, their labels, the choices, the records a ref
 *   may name and the currency come from the collection. `fields` narrows them, and adds what the app counts
 *   itself, with `valueOf(rec)`.
 *
 *   ONE JOIN FOR ALL ROWS. "A and B or C" reads two ways, so the choice between the rows is one and the same.
 *
 *   A CONDITION WHOSE FIELD IS GONE STAYS IN SIGHT and says so. Leaving it out would change what the person
 *   had asked without a word.
 * @parts conditionEditor root · label · rows · row · join · field · op · value · day · choices · choice · unit · problem · remove · add · none
 * @variants conditionEditor dense · plain
 * @tokens conditionEditor --ak-cond-gap
 * @use conditionEditor edit · search
 * @fork conditionEditor Do not fork it for another look: give `fields` and `allow`. Of your own, build a set of the same shape and read it with matches().
 * @structure ruleFields(from, fields) · readerOf(known) · conditionEditor(spec) → { el, value, check, set, destroy }
 * @usage
 *   const editor = conditionEditor({ target, from: model.loan, value: null, onChange: (set) => {} });
 *   if (!editor.check()) use(editor.value());
 * @version-history
 *   v0.84.0 — 2026-12-26 — Texts in several languages are asked about as they read, a month and a local time as a day, and lines and objects by their words.
 *   v0.83.0 — 2026-12-25 — Initial.
 */
import { el, clear, keepFocus, resolve, uid } from './dom.js';
import { partEl, applyVariant } from './parts-model.js';
import { follow } from './model-bind.js';
import { pickControl, MANY } from './pick-control.js';
import { i18n } from './i18n.js';
import { tc } from './condition-editor-i18n.js';
import { needsValue, operatorsFor, problemOf, UNKNOWN_FIELD } from '../_core/rule-set.js';

/** Up to this many choices stand open as buttons; more are added from a list one by one. */
const OPEN_AT_MOST = 8;

/**
 * @typedef {object} RuleField  a field conditions may ask about
 * @property {string} name
 * @property {string} label
 * @property {string} type  as in the data model
 * @property {{ value: string, label: string }[]} [options]
 * @property {string} [to]
 * @property {string} [currency]
 * @property {string} [unit]
 * @property {string} [group]  the heading it stands under in the list of fields
 */

/** What a field of the newer types is asked about as. @type {Record<string, string>} */
const ASKED_AS = { month: 'date', localtime: 'date', monthday: 'number', time: 'text', zone: 'text', lines: 'text', object: 'text' };

/** A field of the kind as a condition reads it. @param {any} from @param {any} def */
function askable(from, def) {
  const type = ASKED_AS[def.type];
  if (def.options && (def.many || def.numbers)) return Object.assign({}, def, { options: optionsOf(def.options) });
  if (!type && !def.languages) return def;
  return Object.assign({}, def, { type: type || def.type }, type === 'number' ? {} : { valueOf: function (/** @type {any} */ rec) {
    const v = rec[def.name];
    if (v == null || v === '') return undefined;
    return type === 'date' ? (def.type === 'month' ? v + '-01' : String(v).slice(0, 10)) : from.text(rec, def.name);
  } });
}

/** @param {any} raw  texts, `{ value, label }`, or labels by value */
function optionsOf(raw) {
  if (Array.isArray(raw)) return raw.map(function (o) { return o && typeof o === 'object' ? { value: String(o.value), label: String(o.label == null ? o.value : o.label) } : { value: String(o), label: String(o) }; });
  return Object.keys(raw || {}).map(function (v) { return { value: v, label: String(raw[v]) }; });
}

/**
 * The fields conditions may ask about. `offered` are listed for the person; `known` has also the fields of
 * the kind that the app does not offer, because a kept condition may name one.
 * @param {any} from  a collection or a view, or null
 * @param {(string|(Partial<RuleField> & { name: string, valueOf?: (rec: any) => any }))[]} [fields]
 * @returns {{ offered: RuleField[], known: Map<string, RuleField> }}
 */
export function ruleFields(from, fields) {
  /** @type {Record<string, any>} */
  const own = {};
  Object.keys(from ? from.fields : {}).forEach(function (n) { own[n] = askable(from, from.fields[n]); });
  /** @type {Map<string, any>} */
  const known = new Map(Object.keys(own).map(function (n) { return [n, own[n]]; }));
  let narrowed = false;
  /** @type {string[]} */
  const names = [];
  (fields || []).forEach(function (f) {
    const more = /** @type {any} */ (typeof f === 'string' ? { name: f } : f);
    const def = Object.prototype.hasOwnProperty.call(own, more.name) ? own[more.name] : null;
    if (!def && (typeof f === 'string' || !more.type)) {
      console.warn('aimeat-atelier: conditions cannot ask about "' + more.name + '": ' + (from ? from.name + ' has no such field' : 'it says no type'));
      return;
    }
    if (def) narrowed = true;
    known.set(more.name, Object.assign({ label: more.name }, def, more, def ? { type: def.type } : null, more.options ? { options: optionsOf(more.options) } : null));
    names.push(more.name);
  });
  // Only fields of the app's own: they come beside the kind's, which nobody narrowed.
  const offered = narrowed || !from ? names : Object.keys(own).concat(names);
  return { offered: offered.map(function (n) { return known.get(n); }).filter(function (f) { return operatorsFor(f.type).length > 0; }), known: known };
}

/** Reads a record for matches(). @param {Map<string, any>} known @returns {(rec: any) => (field: string) => any} */
export function readerOf(known) {
  return function (rec) {
    return function (name) {
      const f = known.get(name);
      if (!f) return UNKNOWN_FIELD;
      // Every object has a valueOf of its own from JavaScript, so only one that was given counts.
      return Object.prototype.hasOwnProperty.call(f, 'valueOf') ? f.valueOf(rec) : rec[name];
    };
  };
}

const isDate = (/** @type {any} */ f) => f.type === 'date' || f.type === 'datetime';
const isChoice = (/** @type {any} */ f) => f.type === 'choice' || f.type === 'ref' || f.type === 'person';
const counts = (/** @type {string} */ op) => op === 'next' || op === 'last';
/** Typed text as a number, or as it is when it is none, which check() then names. @param {string} text */
const numberIn = (text) => (text.trim() === '' ? undefined : Number.isFinite(Number(text)) ? Number(text) : text);

/** How a kept day was given, and its number of days. @param {any} value @returns {{ kind: string, n: string }} */
function dayParts(value) {
  const m = /^today(?:([+-])(.*))?$/.exec(String(value == null ? '' : value));
  if (!m) return { kind: 'date', n: '' };
  return m[1] ? { kind: m[1] === '-' ? 'ago' : 'ahead', n: m[2] } : { kind: 'today', n: '' };
}

/**
 * @param {{
 *   target?: string|Element, from?: any, fields?: Parameters<typeof ruleFields>[1],
 *   value?: import('../_core/rule-set.js').RuleSet|null, label?: string|false,
 *   onChange?: (set: import('../_core/rule-set.js').RuleSet, problem: { index: number, message: string }|null) => void,
 *   allow?: string[]|Record<string, string[]>, variant?: 'dense'|'plain', look?: string,
 * }} spec  `from` is a collection or a view of one. `fields` are names of its fields and fields of the app's
 *   own, `{ name, label, type, options, group, valueOf(rec) }`; naming none of the collection's keeps them
 *   all. `allow` names the comparisons offered, for all fields or by field. `onChange` also gets a set that
 *   is not finished, with what is missing
 * @returns {{ el: HTMLElement, value: () => import('../_core/rule-set.js').RuleSet, check: () => ({ index: number, message: string }|null), set: (patch: Record<string, any>) => void, destroy: () => void }}
 */
export function conditionEditor(spec) {
  const conf = /** @type {any} */ (Object.assign({}, spec));
  const root = partEl('div', 'ak-root ak-cond', 'root', { role: 'group' });
  if (conf.look) root.setAttribute('data-ak-look', conf.look);
  applyVariant(root, conf, ['dense', 'plain']);
  const head = partEl('p', 'ak-cond__label', 'label', { id: uid('ak-cond') });
  root.setAttribute('aria-labelledby', head.id);
  const list = partEl('div', 'ak-cond__rows', 'rows');
  const none = partEl('p', 'ak-form__hint', 'none');
  const add = partEl('button', 'ak-btn ak-cond__add', 'add', { type: 'button', 'data-ak-noguard': true, 'data-ak-key': 'add' });
  root.append(head, list, none, add);
  if (conf.target) resolve(conf.target).appendChild(root);

  /** @type {{ field: string, op: string, value?: any, kind?: string, wrong?: string|null }[]} */
  let rows = [];
  /** @type {'and'|'or'} */
  let join = 'and';
  let fields = ruleFields(conf.from, conf.fields);
  let drawn = '';

  /** @param {any} set */
  function take(set) {
    join = set && set.join === 'or' ? 'or' : 'and';
    rows = (set && Array.isArray(set.rules) ? set.rules : []).filter(Boolean).map(function (/** @type {any} */ r) { return { field: r.field, op: r.op, value: r.value }; });
  }

  function value() {
    return { join: join, rules: rows.map(function (r) { return needsValue(r.op) && r.value !== undefined ? { field: r.field, op: r.op, value: r.value } : { field: r.field, op: r.op }; }) };
  }
  /** @param {string} key @param {any} row */
  const wrongText = function (key, row) { return tc('wrong.' + key, { name: row.field }); };
  function changed() {
    if (!conf.onChange) return;
    const p = problemOf(value(), fields.known);
    conf.onChange(value(), p ? { index: p.index, message: wrongText(p.message, rows[p.index]) } : null);
  }

  /** @param {any} def @returns {string[]} */
  function opsOf(def) {
    const may = Array.isArray(conf.allow) ? conf.allow : conf.allow && conf.allow[def.name];
    const all = operatorsFor(def.type);
    const some = may ? all.filter(function (op) { return may.indexOf(op) >= 0; }) : all;
    return some.length ? some : all;
  }

  /** What a condition may name: the choices, the records a ref points at, or the people the records hold. @param {any} def */
  function choicesOf(def) {
    if (def.options) return def.options;
    if (def.type === 'ref') {
      const to = conf.from && conf.from.model[def.to];
      return to ? to.items({ sort: to.title }).map(function (/** @type {any} */ r) { return { value: String(r.id), label: to.text(r, to.title) || String(r.id) }; }) : [];
    }
    const read = readerOf(fields.known);
    const all = !conf.from ? [] : typeof conf.from.every === 'function' ? conf.from.every() : conf.from.items();
    const held = new Set(all.map(function (/** @type {any} */ r) { return read(r)(def.name); }).filter(function (/** @type {any} */ v) { return typeof v === 'string' && v; }));
    return Array.from(held).sort().map(function (v) { return { value: v, label: v }; });
  }

  /** A change that needs other controls is drawn again; the keyboard stays where it was. @param {any} [row] */
  function redraw(row) {
    if (row) row.wrong = null;
    keepFocus(root, paint);
    changed();
  }
  /** A typed value changes no control, so the field the person types in is left alone. @param {any} row @param {any} next */
  function typed(row, next) {
    row.value = next;
    if (row.wrong) {
      row.wrong = null;
      const line = list.children[rows.indexOf(row)];
      const said = line && line.querySelector('[data-ak-part="problem"]');
      if (said) /** @type {HTMLElement} */ (said).hidden = true;
      if (line) line.querySelectorAll('[aria-invalid]').forEach(function (n) { n.removeAttribute('aria-invalid'); });
    }
    changed();
  }

  /** The row for another field: the comparison and the value stay when the new field has them too. @param {any} row @param {string} name */
  function moveTo(row, name) {
    const def = /** @type {any} */ (fields.known.get(name));
    const ops = opsOf(def);
    row.field = name;
    row.kind = undefined;
    if (ops.indexOf(row.op) < 0) row.op = ops[0];
    let v = row.value;
    if (isChoice(def)) {
      const there = new Set(choicesOf(def).map(function (/** @type {any} */ o) { return o.value; }));
      const kept = [].concat(v == null ? [] : v).map(String).filter(function (x) { return there.has(x); });
      v = kept.length ? kept : undefined;
    } else if (v !== undefined && problemOf({ join: 'and', rules: [{ field: name, op: row.op, value: v }] }, fields.known)) v = undefined;
    row.value = v === undefined && def.type === 'yesno' ? true : v;
  }

  /** @param {string} part @param {string} label @param {string} key @param {{ value: string, label: string, group?: string }[]} options @param {string} now @param {(v: string) => void} onPick */
  function select(part, label, key, options, now, onPick) {
    const s = /** @type {HTMLSelectElement} */ (partEl('select', 'ak-input ak-cond__control', part, { 'aria-label': label, 'data-ak-key': key }));
    /** @type {Map<string, HTMLElement>} */
    const groups = new Map();
    options.forEach(function (o) {
      let to = /** @type {HTMLElement} */ (s);
      if (o.group) {
        to = groups.get(o.group) || el('optgroup', { label: o.group });
        if (!groups.has(o.group)) { groups.set(o.group, to); s.appendChild(to); }
      }
      to.appendChild(el('option', { value: o.value, selected: o.value === now }, o.label));
    });
    s.value = now;
    s.addEventListener('change', function () { onPick(s.value); });
    return s;
  }

  /** @param {any} row @param {string} key @param {any} attrs @param {any} now @param {(text: string) => any} read */
  function input(row, key, attrs, now, read) {
    const box = /** @type {HTMLInputElement} */ (partEl('input', 'ak-input ak-cond__control', 'value', Object.assign({ 'aria-label': tc('value'), 'data-ak-key': key, autocomplete: 'off' }, attrs)));
    box.value = now == null ? '' : String(now);
    box.addEventListener('input', function () { typed(row, read(box.value)); });
    return box;
  }

  /** @param {any} row @param {any} def @param {string} key @param {string} said */
  function choiceControl(row, def, key, said) {
    const options = choicesOf(def);
    const chosen = (row.value == null ? [] : [].concat(row.value)).map(String);
    if (!options.length && def.type === 'person') return [input(row, key, { type: 'text' }, chosen.join(', '), function (text) { return text.trim() || undefined; })];
    const byValue = new Map(options.map(function (/** @type {any} */ o) { return [o.value, o.label]; }));
    const to = def.type === 'ref' && conf.from ? conf.from.model[def.to] : null;
    // A choice that is gone is still what the condition says, so it is shown and can be taken away.
    const nameOf = function (/** @type {string} */ v) { return byValue.get(v) || (to && to.state !== 'ready' ? '…' : def.type === 'person' ? v : tc('missing', { name: v })); };
    const put = function (/** @type {string[]} */ next) { row.value = next.length ? next : undefined; redraw(row); };
    const chip = function (/** @type {string} */ v, /** @type {boolean} */ on, /** @type {boolean} */ open) {
      const name = nameOf(v);
      return partEl('button', 'ak-facets__chip ak-cond__choice', 'choice', {
        type: 'button', 'data-ak-noguard': true, 'data-ak-key': key + ' ' + v, 'aria-pressed': open ? String(on) : null, 'aria-label': open ? null : tc('unpick', { what: name }),
        text: open ? name : name + ' ✗', on: { click: function () { put(on ? chosen.filter(function (x) { return x !== v; }) : chosen.concat(v)); } },
      });
    };
    const box = partEl('div', 'ak-cond__choices', 'choices', { role: 'group', 'aria-label': tc('value'), 'aria-describedby': said });
    if (options.length <= OPEN_AT_MOST) {
      options.map(function (/** @type {any} */ o) { return o.value; }).concat(chosen.filter(function (v) { return !byValue.has(v); }))
        .forEach(function (/** @type {string} */ v) { box.appendChild(chip(v, chosen.indexOf(v) >= 0, true)); });
      if (!box.firstChild) box.appendChild(el('span', { class: 'ak-form__hint' }, tc('noChoices')));
      return [box];
    }
    chosen.forEach(function (v) { box.appendChild(chip(v, true, false)); });
    const left = options.filter(function (/** @type {any} */ o) { return chosen.indexOf(o.value) < 0; });
    if (left.length <= MANY) {
      box.appendChild(select('value', tc('pick'), key, [{ value: '', label: tc('pick') }].concat(left), '', function (v) { if (v) put(chosen.concat(v)); }));
      return [box];
    }
    const pick = pickControl({ name: def.name, label: def.label, value: '', options: left }, uid('ak-cond-pick'), said);
    pick.input.setAttribute('aria-label', tc('pick'));
    pick.input.setAttribute('data-ak-key', key);
    pick.input.addEventListener('change', function () { const v = pick.read(); if (v) put(chosen.concat(v)); });
    box.appendChild(pick.body);
    return [box];
  }

  /** The controls of one row's value. @param {any} row @param {any} def @param {string} key @param {string} said */
  function valueControls(row, def, key, said) {
    if (!needsValue(row.op)) return [];
    const unit = function (/** @type {string} */ text) { return text ? [partEl('span', 'ak-cond__unit', 'unit', { text: text })] : []; };
    if (isChoice(def)) return choiceControl(row, def, key, said);
    if (def.type === 'yesno') {
      return [select('value', tc('value'), key, [{ value: 'yes', label: tc('yes') }, { value: 'no', label: tc('no') }], row.value === false ? 'no' : 'yes', function (v) { typed(row, v === 'yes'); })];
    }
    if (counts(row.op)) return [/** @type {HTMLElement} */ (input(row, key, { type: 'number', min: 0, step: 1, inputmode: 'numeric' }, row.value, numberIn))].concat(unit(tc('days')));
    if (isDate(def)) {
      const day = dayParts(row.value);
      const kind = row.kind || day.kind;
      const how = select('day', tc('dayKind'), key + ' day', ['date', 'today', 'ahead', 'ago'].map(function (k) { return { value: k, label: tc('day.' + k) }; }), kind, function (k) {
        row.kind = k;
        row.value = k === 'today' ? 'today' : undefined;
        redraw(row);
      });
      if (kind === 'today') return [how];
      if (kind === 'date') return [how, input(row, key, { type: 'date' }, row.value == null ? '' : String(row.value).slice(0, 10), function (text) { return text || undefined; })];
      return [how, input(row, key, { type: 'number', min: 0, step: 1, inputmode: 'numeric', 'aria-label': tc('day.' + kind) }, day.n, function (text) { return text.trim() === '' ? undefined : 'today' + (kind === 'ago' ? '-' : '+') + text.trim(); })];
    }
    if (def.type === 'number' || def.type === 'money') {
      return [/** @type {HTMLElement} */ (input(row, key, { type: 'number', step: 'any', inputmode: 'decimal' }, row.value, numberIn))].concat(unit(def.type === 'money' ? def.currency : def.unit));
    }
    return [input(row, key, { type: 'text' }, row.value, function (text) { return text.trim() || undefined; })];
  }

  /** @param {any} row @param {number} i */
  function rowEl(row, i) {
    const n = i + 1;
    const def = /** @type {any} */ (fields.known.get(row.field));
    const said = uid('ak-cond-said');
    const line = partEl('div', 'ak-cond__row', 'row', { role: 'group', 'aria-label': tc('row', { n: n }), 'data-ak-field': row.field });

    const lead = partEl('div', 'ak-cond__join', 'join');
    if (i === 1) lead.appendChild(select('join-choice', tc('join'), 'join', [{ value: 'and', label: tc('and') }, { value: 'or', label: tc('or') }], join, function (v) { join = v === 'or' ? 'or' : 'and'; redraw(); }));
    else if (i > 1) lead.textContent = tc(join);

    const offered = fields.offered.map(function (f) { return { value: f.name, label: f.label, group: f.group }; });
    if (!fields.offered.some(function (f) { return f.name === row.field; })) offered.unshift({ value: row.field, label: def ? def.label : tc('missing', { name: String(row.field) }), group: undefined });
    const which = select('field', tc('field'), i + ' field', offered, row.field, function (v) { moveTo(row, v); redraw(row); });
    line.append(lead, which);

    if (def) {
      const ops = opsOf(def);
      const known = operatorsFor(def.type).indexOf(row.op) >= 0;
      if (known && ops.indexOf(row.op) < 0) ops.push(row.op);
      const options = ops.map(function (op) { return { value: op, label: tc('op.' + op) }; });
      if (!known) options.unshift({ value: String(row.op), label: '…' });
      line.appendChild(select('op', tc('op'), i + ' op', options, String(row.op), function (v) {
        // A number of days is no day and a day is no number, so the value goes when the kind of value does.
        if (counts(v) !== counts(row.op) && isDate(def)) { row.value = undefined; row.kind = undefined; }
        row.op = v;
        redraw(row);
      }));
      const controls = known ? valueControls(row, def, i + ' value', said) : [];
      if (controls.length) line.appendChild(el('div', { class: 'ak-cond__value' }, controls));
    }

    line.appendChild(partEl('button', 'ak-btn ak-btn--ghost ak-cond__remove', 'remove', {
      type: 'button', 'data-ak-noguard': true, 'aria-label': tc('remove', { n: n }), text: '✗', 'data-ak-key': i + ' remove',
      on: { click: function () {
        rows.splice(i, 1);
        paint();
        // The pressed button is gone: the next row's takes the keyboard, or the button that adds one.
        const next = list.children[Math.min(i, rows.length - 1)];
        const to = /** @type {HTMLElement} */ ((next && next.querySelector('[data-ak-part="remove"]')) || add);
        to.focus();
        changed();
      } },
    }));

    const wrong = def ? row.wrong : 'unknownField';
    const problem = partEl('p', 'ak-form__error ak-cond__problem', 'problem', { id: said, text: wrong ? wrongText(wrong, row) : '' });
    problem.hidden = !wrong;
    line.appendChild(problem);
    if (wrong) line.setAttribute('data-ak-wrong', '');
    line.querySelectorAll('[data-ak-part="value"], [data-ak-part="field"]').forEach(function (c) {
      c.setAttribute('aria-describedby', said);
      if (wrong && (def ? c !== which : c === which)) c.setAttribute('aria-invalid', 'true');
    });
    return line;
  }

  function paint() {
    clear(list);
    rows.forEach(function (row, i) { list.appendChild(rowEl(row, i)); });
    head.textContent = conf.label === false ? '' : conf.label || tc('where');
    head.hidden = conf.label === false;
    none.textContent = tc('none');
    none.hidden = rows.length > 0;
    add.textContent = tc('add');
    /** @type {HTMLButtonElement} */ (add).disabled = !fields.offered.length;
    drawn = signature();
  }

  /** What the rows are drawn from, so a change of the records that changes no choice leaves a half-typed value alone. */
  function signature() {
    return JSON.stringify([i18n.lang(), fields.offered, rows.map(function (r) {
      const def = fields.known.get(r.field);
      return def && isChoice(def) ? choicesOf(def) : !!def;
    })]);
  }
  function refresh() {
    fields = ruleFields(conf.from, conf.fields);
    if (signature() !== drawn) keepFocus(root, paint);
  }

  add.addEventListener('click', function () {
    const def = fields.offered[0];
    if (!def) return;
    const row = { field: '', op: '' };
    moveTo(row, def.name);
    rows.push(row);
    paint();
    const which = list.children[rows.length - 1].querySelector('[data-ak-part="field"]');
    if (which) /** @type {HTMLElement} */ (which).focus();
    changed();
  });

  const listen = function () { return conf.from ? follow(conf.from, refresh) : i18n.onChange(refresh); };
  take(conf.value);
  let off = listen();
  paint();

  return {
    el: root,
    /** The conditions as they stand, unfinished ones too: cleaned() leaves those out. */
    value: value,
    /** Say at its row what the first unfinished condition needs, or answer null. */
    check: function () {
      const p = problemOf(value(), fields.known);
      rows.forEach(function (r, i) { r.wrong = p && p.index === i ? p.message : null; });
      paint();
      if (!p) return null;
      const line = list.children[p.index];
      const at = /** @type {HTMLElement|null} */ (line.querySelector('[aria-invalid]') || line.querySelector('.ak-cond__choices button, [data-ak-part="op"]'));
      if (at) at.focus();
      return { index: p.index, message: wrongText(p.message, rows[p.index]) };
    },
    /** Any part of the spec. @param {Record<string, any>} patch */
    set: function (patch) {
      Object.assign(conf, patch || {});
      if (patch && 'value' in patch) take(patch.value);
      if (patch && 'from' in patch) { off(); off = listen(); }
      fields = ruleFields(conf.from, conf.fields);
      keepFocus(root, paint);
    },
    destroy: function () {
      off();
      root.remove();
    },
  };
}
