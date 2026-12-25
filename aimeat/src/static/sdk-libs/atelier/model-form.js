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
 *   A FIELD WITH `when`, in the model or in `fields`, is asked only while it holds. A field it names that
 *   this form does not ask is read from the record, and a field left out is stored empty.
 *
 *   A field the app's code sets (`readonly` in the model) is not asked. `values` gives a new record what
 *   the form does not ask, and `prepare(values)` may change what is stored.
 *
 *   formDialog() is a form in a dialog that runs the app's own step instead of storing a record: what a
 *   button asks when it stands on no row.
 *   A NEW RECORD STARTS WITH THE MODEL'S `default` values, so the person sees them and may change them.
 *
 *   A FIELD THAT POINTS AT MANY RECORDS (more than forty) is found by typing (pick-control.js).
 * @structure boundForm(spec) · editRecord(col, rec, opts) · formDialog(spec) · FIELD mapping: toControl(def) · fromControl(def, value)
 * @usage
 *   boundForm({ target, from: loans, fields: ['thing', 'who', 'due'], values: { state: 'out' }, onSaved: close });
 * @version-history
 *   v0.83.0 — 2026-12-25 — editRecord() hands over values() and setValues(), so one field can fill others.
 *   v0.83.0 — 2026-12-25 — A refusal that names the fields it needs (`ask`) adds them to the form. A choice offers only the
 *     options whose `when` holds with what the form holds. A stored choice that is no longer offered stays as it is.
 *   v0.82.0 — 2026-12-25 — A field's `default`, and a choice among many records is found by typing.
 *   v0.79.0 — 2026-12-25 — `when` of a field, in the model or in `fields`.
 *   v0.78.0 — 2026-12-24 — Initial (wish-atelier-taso-2-tietomalli-ensin-komponentit-siihen-kytkettyn).
 */
import { form } from './form.js';
import { dialog } from './dialog.js';
import { toast } from './parts-ui.js';
import { splitDays, joinDays } from './days-control.js';
import { t } from './i18n.js';
import { tb } from './model-i18n.js';
import { holds } from '../_core/condition.js';
import { MANY } from './pick-control.js';

/** The kit's field type and width for each type of the model. @type {Record<string, { type: string, width?: string }>} */
const CONTROL = {
  text: { type: 'text' }, longtext: { type: 'textarea' }, markdown: { type: 'textarea' }, number: { type: 'number', width: 'short' }, money: { type: 'number', width: 'short' },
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
  if (!def) return v === '' || v === undefined ? null : v;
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

/** What a field is: the model's own, or one the form alone asks, which says its label and type itself. @param {any} col @param {any} asked */
function defOf(col, asked) {
  const name = typeof asked === 'string' ? asked : asked.name;
  return col.fields[name] || (asked && asked.label && col.ownField ? col.ownField(name, Object.assign({ type: 'text' }, asked)) : null);
}

/** Whether the app asks two of the kind's date fields as one choice of days. @param {any} col @param {any} asked */
function isDays(col, asked) { return !!(asked && asked.to && col.fields[asked.name] && col.fields[asked.to] && col.fields[asked.name].type === 'date'); }

/**
 * Two date fields as one choice of days: `{ name: 'start', to: 'due', taken: (l, values) => … }`. `taken`
 * says which records hold their days; the one that is changed holds none against itself.
 * @param {any} col @param {any} extra @param {any} rec
 */
function daysField(col, extra, rec) {
  const first = col.fields[extra.name];
  const last = col.fields[extra.to];
  const own = Object.assign({}, extra);
  delete own.to;
  return Object.assign({ label: first.label + ' – ' + last.label, required: first.required || last.required }, own, {
    type: 'days', value: joinDays(rec[extra.name], rec[extra.to]),
    taken: !extra.taken ? null : function (/** @type {any} */ values) {
      return col.items({ where: function (/** @type {any} */ r) { return String(r.id) !== String(rec.id) && extra.taken(r, values); } })
        .map(function (/** @type {any} */ r) { return { from: r[extra.name], to: r[extra.to] }; }).filter(function (/** @type {any} */ s) { return s.from; });
    },
  });
}

/**
 * The conditions of one field as one function of the form's values. A field that a condition names and
 * the form does not ask is read from `rec`. A step of the app's own (`sure` names what is known of the
 * record after it) may change such a field itself, so there the condition does not hide what the app asked.
 * @param {any} col @param {any[]} asked @param {any} extra @param {any} rec @param {any} sure
 */
function whenOf(col, asked, extra, rec, sure) {
  const def = col.fields[extra.name];
  const own = def && def.when;
  if (!own && !extra.when) return undefined;
  const days = asked.filter(function (/** @type {any} */ f) { return isDays(col, f); });
  const names = asked.map(function (/** @type {any} */ f) { return f.name || f; });
  return function (/** @type {any} */ values) {
    const all = Object.assign({}, rec, sure);
    names.forEach(function (/** @type {string} */ n) { all[n] = values[n]; });
    days.forEach(function (/** @type {any} */ f) {
      const span = splitDays(values[f.name]);
      all[f.name] = span.from;
      all[f.to] = span.to;
    });
    const known = {};
    Object.keys(own || {}).forEach(function (n) {
      if (!sure || n in sure || names.indexOf(n) >= 0 || days.some(function (/** @type {any} */ f) { return f.to === n; })) known[n] = own[n];
    });
    return holds(known, all) && holds(extra.when, all);
  };
}

/** One field for form(), from the model and what the app added to it. @param {any} col @param {any} asked @param {any} rec */
function fieldFor(col, asked, rec) {
  const extra = typeof asked === 'string' ? { name: asked } : asked;
  const def = defOf(col, asked);
  if (isDays(col, extra)) return daysField(col, extra, rec);
  if (!def) {
    console.warn('aimeat-atelier: the form asks for "' + extra.name + '", which ' + col.name + ' does not have. It has: ' + Object.keys(col.fields).join(', '));
    return null;
  }
  // An amount in another currency than the field's is shown on the record and never asked as if it were this one.
  if (def.type === 'money' && rec[def.name] && typeof rec[def.name] === 'object') return null;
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
    const options = def.type === 'ref' ? refOptions(col, def, value, extra.where) : def.options.filter(function (/** @type {any} */ o) { return !o.when || o.value === value || holds(o.when, rec); });
    // A value the choices no longer hold is offered as it reads, so a save of another field does not empty it.
    if (def.type === 'choice' && value !== '' && !options.some(function (/** @type {any} */ o) { return String(o.value) === String(value); })) options.push({ value: value, label: col.text(rec, def.name) || String(value) });
    // A choice nobody has made says so, instead of the first option standing as if it were chosen.
    if (!def.required || value === '') options.unshift({ value: '', label: tb('none') });
    out.options = options;
    if (def.type === 'ref' && options.length > MANY) out.type = 'pick';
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
  if (own.type && CONTROL[own.type]) delete own.type;
  // The choices of a field of the form's own come in the model's shape, and are listed above.
  if (def.type === 'choice' && !(Array.isArray(own.options) && own.options[0] && typeof own.options[0] === 'object')) delete own.options;
  if (!col.fields[def.name]) { delete own.label; delete own.hint; }
  return Object.assign(out, own);
}

/**
 * @param {any} spec  form()'s own spec, with `from` (the collection), `rec` or `id` (the record to change),
 *   `fields` (names, or `{ name, …form field }`; without them what `model.<kind>.form([…])` said), `values` (what a new record also gets), `prepare(values, rec)`
 *   and `onSaved(rec)`. `onSubmit(values, rec)` replaces the storing, and `sets` is what is known of the
 *   record after a step of the app's own (whenOf).
 */
export function boundForm(spec) {
  const col = spec.from;
  const id = spec.rec ? spec.rec.id : spec.id;
  /** What the app gives a new record, with "today" written out so its control shows the day. */
  const given = function () { return col.dated ? col.dated(spec.values || {}) : spec.values || {}; };
  const held = function () { return (id && col.get(id)) || spec.rec || (col.fresh ? col.fresh(given()) : given()); };
  let asked = spec.fields || col.formFields || Object.keys(col.fields).filter(function (n) { return !col.fields[n].readonly; });
  const fieldsNow = function (/** @type {any} */ typed) {
    const rec = Object.assign({}, held(), typed);
    return asked.map(function (/** @type {any} */ f) {
      const one = fieldFor(col, f, rec);
      if (one) one.when = whenOf(col, asked, typeof f === 'string' ? { name: f } : f, rec, spec.sets);
      return one;
    }).filter(Boolean);
  };

  /** The record as the form was drawn with it: what differs from it at the end is what the person changed. */
  const drawnFrom = function () { const rec = id && col.get(id); return rec ? Object.assign({}, rec) : null; };
  let opened = drawnFrom();
  const same = function (/** @type {any} */ a, /** @type {any} */ b) { return JSON.stringify(a == null || a === '' ? null : a) === JSON.stringify(b == null || b === '' ? null : b); };

  let fields = fieldsNow();
  const handle = form(Object.assign({}, spec, {
    fields: fields, schema: spec.schema,
    submitLabel: spec.submitLabel || (id ? t('save') : tb('add')),
    onSubmit: async function (/** @type {any} */ raw) {
      /** @type {any} */
      let next = {};
      fields.forEach(function (/** @type {any} */ field) {
        const n = field.name;
        const given = asked.find(function (/** @type {any} */ f) { return (f.name || f) === n; });
        if (!(n in raw)) {
          // Left out by its `when`: the record holds nothing there, whatever it held before.
          next[n] = null;
          if (isDays(col, given)) next[given.to] = null;
        } else if (isDays(col, given)) {
          const days = splitDays(raw[n]);
          next[n] = days.from || null;
          next[given.to] = days.to || null;
        } else next[n] = fromControl(defOf(col, given), raw[n]);
      });
      if (!id) next = Object.assign({}, given(), next);
      if (spec.prepare) next = (await spec.prepare(next, held())) || next;
      if (opened && !spec.onSubmit && col.get(id)) {
        // A field left as it was is not sent: another device may have changed it while the form was open.
        const was = opened;
        Object.keys(next).forEach(function (n) { if (same(next[n], was[n])) delete next[n]; });
      }
      if (id) next.id = id;
      /** @type {any} */
      let saved;
      try { saved = spec.onSubmit ? await spec.onSubmit(next, held()) : await col.save(next); } catch (e) {
        // The server needs more than the form asked: the fields it names are added and what is filled in stays.
        const names = asked.map(function (/** @type {any} */ f) { return f.name || f; });
        const more = (/** @type {any} */ (e).ask || []).filter(function (/** @type {string} */ n) { return col.fields[n] && names.indexOf(n) < 0; });
        if (more.length) { asked = asked.concat(more); redraw(fieldsNow()); }
        throw e;
      }
      if (saved === false) return;
      opened = drawnFrom();
      if (!id) { fields = fieldsNow(); handle.set({ fields: fields }); }
      if (spec.onSaved) spec.onSaved(saved || next);
    },
  }));

  /** Draw the fields again; what the person has filled in stays. @param {any[]} next */
  function redraw(next) {
    const typed = handle.values({ hidden: true });
    fields = next;
    handle.set({ fields: next });
    handle.setValues(typed);
  }
  const choices = function (/** @type {any[]} */ list) { return JSON.stringify(list.map(function (f) { return f.options; })); };
  // A choice whose options follow another field, such as the stages of the pipeline chosen above it.
  if (asked.some(function (/** @type {any} */ f) { const d = defOf(col, f); return d && (d.options || []).some(function (/** @type {any} */ o) { return o.when; }); })) {
    handle.el.addEventListener('change', function () {
      const typed = handle.values({ hidden: true });
      const next = fieldsNow(typed);
      if (choices(next) !== choices(fields)) redraw(next);
    });
  }

  // A ref's choices are another collection's records: when they arrive or change, the list is drawn
  // again and what the person has filled in stays.
  const refs = asked.map(function (/** @type {any} */ f) { return defOf(col, f); }).filter(function (/** @type {any} */ d) { return d && d.type === 'ref'; });
  // The days that are taken are records of this kind, so its own changes count for a choice of days.
  const others = refs.map(function (/** @type {any} */ def) { return col.model[def.to]; }).concat(asked.some(function (/** @type {any} */ f) { return isDays(col, f); }) ? [col] : []);
  const offs = others.map(function (/** @type {any} */ other) {
    return other.on(function () {
      handle.refresh();
      const next = fieldsNow();
      if (choices(next) !== choices(fields)) redraw(next);
    });
  });
  return Object.assign({}, handle, { destroy: function () { offs.forEach(function (off) { off(); }); handle.destroy(); } });
}

/**
 * The form in a dialog: a new record, or a change to one.
 * @param {any} col @param {any} rec  null for a new one
 * @param {{ title?: string, text?: string, fields?: any[], values?: any, prepare?: any, onSaved?: (rec: any) => void, onSubmit?: any, submitLabel?: string, sets?: any, onClosed?: (saved: boolean) => void }} [opts]
 * @returns {{ el: HTMLElement, close: (reason?: string) => void, destroy: () => void, values: () => any, setValues: (values: any) => void }}
 *   with `onChange` of a field, setValues() fills the others: a chosen company brings its address
 */
export function editRecord(col, rec, opts) {
  const o = opts || {};
  /** @type {any} */
  let drawn = null;
  let stored = false;
  const box = dialog({
    title: o.title || tb(rec ? 'editTitle' : 'addTitle', { what: rec ? col.text(rec, col.title) || col.label : col.label }),
    text: o.text || undefined, size: 'roomy',
    body: function (host) {
      drawn = boundForm({
        target: host, from: col, rec: rec || undefined, fields: o.fields, values: o.values, prepare: o.prepare, onSubmit: o.onSubmit, submitLabel: o.submitLabel, sets: o.sets,
        cancel: { onClick: function () { box.close('cancel'); } },
        onSaved: function (/** @type {any} */ saved) { stored = true; box.close('saved'); if (o.onSaved) o.onSaved(saved); },
      });
    },
    onClose: function () { if (drawn) drawn.destroy(); if (o.onClosed) o.onClosed(stored); },
  });
  return Object.assign(box, {
    values: function () { return drawn ? drawn.values() : {}; },
    setValues: function (/** @type {any} */ values) { if (drawn) drawn.setValues(values); },
  });
}

/**
 * A form in a dialog that runs a step of your own: what a button asks when it stands on no row, such as
 * "Ask for these days". An answer runs `run(values)`; a refusal stands at its field and the dialog stays
 * open; when the step is done the dialog closes and `done` is said.
 * @param {{
 *   title: string, text?: string, fields: any[], submitLabel?: string, done?: string, from?: any, values?: any,
 *   run: (values: Record<string, any>) => any,
 * }} spec  `fields` are form()'s own. With `from`, a collection of AIMEAT.data.model(), a field of that kind is
 *   named by its name alone, the server's refusals come in the words the model gives them, and its records
 *   are read again after the step. `values` is what those fields hold at first
 * @returns {Promise<any>}  what `run` answered (true for nothing), or null when the person closed the dialog
 */
export function formDialog(spec) {
  const col = spec.from;
  return new Promise(function (resolve) {
    /** @type {any} */
    let drawn = null;
    /** @type {any} */
    let result = null;
    const step = async function (/** @type {any} */ values) {
      const went = function () { return spec.run(values); };
      const said = await (col && typeof col.run === 'function' ? col.run(went) : went());
      result = said === undefined || said === null ? true : said;
    };
    const finish = function () {
      box.close('done');
      if (spec.done) toast({ title: spec.done, tone: 'ok' });
    };
    const box = dialog({
      title: spec.title, text: spec.text || undefined, size: 'roomy',
      body: function (host) {
        const base = { target: host, fields: spec.fields, submitLabel: spec.submitLabel || t('save'), cancel: { onClick: function () { box.close('cancel'); } } };
        drawn = col ? boundForm(Object.assign(base, { from: col, values: spec.values, sets: spec.values || {}, onSubmit: step, onSaved: finish }))
          : form(Object.assign(base, { onSubmit: async function (/** @type {any} */ values) { await step(values); finish(); } }));
      },
      onClose: function () { if (drawn) drawn.destroy(); resolve(result); },
    });
  });
}
