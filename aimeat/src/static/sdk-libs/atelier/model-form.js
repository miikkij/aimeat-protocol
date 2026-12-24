/**
 * @file atelier/model-form.js
 * @description A form for one record of the app's data model. The app names the collection and, when it
 *   wants fewer than all, the fields; the model says what each field is, so the control, the label, the
 *   choices and the rules come from there, and the form stores the record itself.
 *
 *   form({ from: loans })            asks a new record
 *   form({ from: loans, rec })       changes one
 *
 *   A FIELD THAT POINTS AT ANOTHER KIND is a choice of its records with a button that makes a new one.
 *   In `fields` it takes `where(rec)` (which records are offered) and `add` (the options of the new
 *   record's form, or false for no button).
 *
 *   A field the app's code sets (`readonly` in the model) is not asked. `values` gives a new record what
 *   the form does not ask, and `prepare(values)` may change what is stored.
 * @structure boundForm(spec) · editRecord(col, rec, opts) · FIELD mapping: toControl(def) · fromControl(def, value)
 * @usage
 *   boundForm({ target, from: loans, fields: ['thing', 'who', 'due'], values: { state: 'out' }, onSaved: close });
 * @version-history
 *   v0.78.0 — 2026-12-24 — Initial (wish-atelier-taso-2-tietomalli-ensin-komponentit-siihen-kytkettyn).
 */
import { form } from './form.js';
import { dialog } from './dialog.js';
import { t } from './i18n.js';
import { tb } from './model-i18n.js';

/** The kit's field type and width for each type of the model. @type {Record<string, { type: string, width?: string }>} */
const CONTROL = {
  text: { type: 'text' }, longtext: { type: 'textarea' }, number: { type: 'number', width: 'short' }, money: { type: 'number', width: 'short' },
  date: { type: 'date', width: 'date' }, datetime: { type: 'datetime-local', width: 'medium' }, yesno: { type: 'toggle' }, choice: { type: 'select', width: 'medium' },
  person: { type: 'person', width: 'medium' }, picture: { type: 'picture' }, email: { type: 'email', width: 'medium' }, url: { type: 'url', width: 'long' },
  phone: { type: 'tel', width: 'medium' }, list: { type: 'textarea' }, ref: { type: 'select', width: 'medium' },
};

const two = (/** @type {number} */ n) => String(n).padStart(2, '0');

/** A stored value as the control holds it. @param {any} def @param {any} v */
function toControl(def, v) {
  if (v == null) return def.type === 'yesno' ? false : '';
  if (def.type === 'list') return Array.isArray(v) ? v.join('\n') : String(v);
  if (def.type === 'datetime') {
    const d = new Date(v);
    return Number.isNaN(d.getTime()) ? '' : d.getFullYear() + '-' + two(d.getMonth() + 1) + '-' + two(d.getDate()) + 'T' + two(d.getHours()) + ':' + two(d.getMinutes());
  }
  return v;
}

/** What the control holds as the model stores it; null for nothing. @param {any} def @param {any} v */
function fromControl(def, v) {
  if (def.type === 'yesno') return !!v;
  if (v == null || v === '') return null;
  if (def.type === 'list') {
    const rows = String(v).split('\n').map(function (s) { return s.trim(); }).filter(Boolean);
    return rows.length ? rows : null;
  }
  if (def.type === 'datetime') return new Date(v).toISOString();
  return typeof v === 'string' ? v.trim() || null : v;
}

/** The records a ref may name, by their own names; the one it holds stays whatever `where` says. @param {any} col @param {any} def @param {any} held @param {(rec: any) => boolean} [where] */
function refOptions(col, def, held, where) {
  const to = col.model[def.to];
  const may = function (/** @type {any} */ r) { return !where || String(r.id) === String(held) || where(r); };
  return to.items({ sort: to.title, where: may }).map(function (/** @type {any} */ r) { return { value: String(r.id), label: to.text(r, to.title) || String(r.id) }; });
}

/** One field for form(), from the model and what the app added to it. @param {any} col @param {any} asked @param {any} rec */
function fieldFor(col, asked, rec) {
  const extra = typeof asked === 'string' ? { name: asked } : asked;
  const def = col.fields[extra.name];
  if (!def) {
    console.warn('aimeat-atelier: the form asks for "' + extra.name + '", which ' + col.name + ' does not have. It has: ' + Object.keys(col.fields).join(', '));
    return null;
  }
  const control = CONTROL[def.type] || CONTROL.text;
  const value = toControl(def, rec[def.name] === undefined ? null : rec[def.name]);
  /** @type {any} */
  const out = { name: def.name, label: def.label, type: control.type, width: control.width, value: value };
  // An off switch is an answer, so a yes-or-no field is never held back as missing.
  if (def.required && def.type !== 'yesno') out.required = true;
  if (def.hint) out.hint = def.hint;
  if (def.min != null) out.min = def.min;
  if (def.max != null) out.max = def.max;
  if (def.type === 'money') { out.step = 0.01; out.label = def.label + ' (' + def.currency + ')'; }
  if (def.type === 'number' && def.unit) out.label = def.label + ' (' + def.unit + ')';
  if (def.type === 'list' && !out.hint) out.hint = tb('listHint');
  if (def.type === 'choice' || def.type === 'ref') {
    const options = def.type === 'ref' ? refOptions(col, def, value, extra.where) : def.options.slice();
    // A choice nobody has made says so, instead of the first option standing as if it were chosen.
    if (!def.required || value === '') options.unshift({ value: '', label: tb('none') });
    out.options = options;
  }
  // The thing that is not in the list yet is made here, without leaving the form.
  if (def.type === 'ref' && extra.add !== false) {
    const to = col.model[def.to];
    out.action = { label: tb('addTitle', { what: to.label }), run: function (/** @type {(v: any) => void} */ choose) {
      editRecord(to, null, Object.assign({}, extra.add, { onSaved: function (/** @type {any} */ made) { choose(String(made.id)); } }));
    } };
  }
  if (def.type === 'picture') {
    out.upload = function (/** @type {File} */ file) { return col.upload(file); };
    out.load = function (/** @type {any} */ v) { return col.pictureUrl(v); };
  }
  const own = Object.assign({}, extra);
  delete own.where;
  delete own.add;
  if (own.type && !CONTROL[own.type]) own.type = extra.type;
  return Object.assign(out, own);
}

/**
 * @param {any} spec  form()'s own spec, with `from` (the collection), `rec` or `id` (the record to change),
 *   `fields` (names, or `{ name, …form field }`), `values` (what a new record also gets), `prepare(values, rec)`
 *   and `onSaved(rec)`. `onSubmit(values, rec)` replaces the storing.
 */
export function boundForm(spec) {
  const col = spec.from;
  const id = spec.rec ? spec.rec.id : spec.id;
  /** What the app gives a new record, with "today" written out so its control shows the day. */
  const given = function () { return col.dated ? col.dated(spec.values || {}) : spec.values || {}; };
  const held = function () { return (id && col.get(id)) || spec.rec || given(); };
  const asked = spec.fields || Object.keys(col.fields).filter(function (n) { return !col.fields[n].readonly; });
  const fieldsNow = function () { const rec = held(); return asked.map(function (/** @type {any} */ f) { return fieldFor(col, f, rec); }).filter(Boolean); };

  let fields = fieldsNow();
  const handle = form(Object.assign({}, spec, {
    fields: fields, schema: spec.schema,
    submitLabel: spec.submitLabel || (id ? t('save') : tb('add')),
    onSubmit: async function (/** @type {any} */ raw) {
      /** @type {any} */
      let next = {};
      Object.keys(raw).forEach(function (n) { next[n] = fromControl(col.fields[n], raw[n]); });
      if (!id) next = Object.assign({}, given(), next);
      if (spec.prepare) next = (await spec.prepare(next, held())) || next;
      if (id) next.id = id;
      const saved = spec.onSubmit ? await spec.onSubmit(next, held()) : await col.save(next);
      if (saved === false) return;
      if (!id) { fields = fieldsNow(); handle.set({ fields: fields }); }
      if (spec.onSaved) spec.onSaved(saved || next);
    },
  }));

  // A ref's choices are another collection's records: when they arrive or change, the list is drawn
  // again and what the person has filled in stays.
  const refs = fields.map(function (/** @type {any} */ f) { return col.fields[f.name]; }).filter(function (/** @type {any} */ d) { return d.type === 'ref'; });
  const offs = refs.map(function (/** @type {any} */ def) {
    return col.model[def.to].on(function () {
      const next = fieldsNow();
      if (JSON.stringify(next.map(function (f) { return f.options; })) === JSON.stringify(fields.map(function (f) { return f.options; }))) return;
      const typed = handle.values();
      fields = next;
      handle.set({ fields: next });
      handle.setValues(typed);
    });
  });
  return Object.assign({}, handle, { destroy: function () { offs.forEach(function (off) { off(); }); handle.destroy(); } });
}

/**
 * The form in a dialog: a new record, or a change to one.
 * @param {any} col @param {any} rec  null for a new one
 * @param {{ title?: string, fields?: any[], values?: any, prepare?: any, onSaved?: (rec: any) => void, onSubmit?: any, submitLabel?: string }} [opts]
 */
export function editRecord(col, rec, opts) {
  const o = opts || {};
  /** @type {any} */
  let drawn = null;
  const box = dialog({
    title: o.title || tb(rec ? 'editTitle' : 'addTitle', { what: rec ? col.text(rec, col.title) || col.label : col.label }),
    size: 'roomy',
    body: function (host) {
      drawn = boundForm({
        target: host, from: col, rec: rec || undefined, fields: o.fields, values: o.values, prepare: o.prepare, onSubmit: o.onSubmit, submitLabel: o.submitLabel,
        cancel: { onClick: function () { box.close('cancel'); } },
        onSaved: function (/** @type {any} */ saved) { box.close('saved'); if (o.onSaved) o.onSaved(saved); },
      });
    },
    onClose: function () { if (drawn) drawn.destroy(); },
  });
  return box;
}
