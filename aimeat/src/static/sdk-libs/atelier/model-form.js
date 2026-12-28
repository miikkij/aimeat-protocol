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
 *
 *   A FIELD THAT HOLDS FIELDS: an `object` is a group of its own fields ('cash', or one of them by 'cash.date'),
 *   and `lines` are rows with a form each, or cells of a table with `{ name: 'lines', edit: 'cells' }`.
 *
 *   A NEW RECORD OF A KIND IN SEVERAL WORKSPACES asks first which one it goes to, unless `values.workspace` says it.
 *
 *   TWO PEOPLE IN THE SAME FIELD. With tellWhatChanged(true), which Atelier 2 says, the second one is told what the
 *   first one wrote, and a second press puts their own in its place. Atelier 1 stores the later one, as before.
 *
 *   WHO A PERSON FIELD OFFERS. With offerMembers(true), which Atelier 2 says, the members of the project the record is
 *   in come first. In Atelier 1 the field offers the person's own contacts, as before, unless the app names an `org`.
 * @structure tellWhatChanged(on) · offerMembers(on) · boundForm(spec) · editRecord(col, rec, opts) · formDialog(spec) · FIELD mapping: spread(col, asked) · toControl(def) · fromControl(def, value, was) · fieldFor()
 * @usage
 *   boundForm({ target, from: loans, fields: ['thing', 'who', 'due'], values: { state: 'out' }, onSaved: close });
 * @version-history
 *   v0.86.3 — 2026-12-28 — offerMembers(): for Atelier 2, a person field offers the members of the record's project.
 *   v0.86.2 — 2026-12-28 — `onSubmit` gets what the person changed in the open form, so a step's dialog leaves the rest as it stands.
 *   v0.86.1 — 2026-12-28 — tellWhatChanged(): for Atelier 2, a value somebody else changed meanwhile is told, not replaced.
 *   v0.83.1 — 2026-12-26 — form({ from, id }) with an id the app gives to everybody stores the person's own record, and a
 *     form opened on somebody else's record is still refused (security review portion 56).
 *   v0.84.0 — 2026-12-26 — Texts in several languages, several choices, times, months, zones, local times, objects and
 *     lines of the model; the workspace of a new record; a refusal inside a line or an object stands at the field that shows it.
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
import { rowsControl, cellsControl } from './lines-control.js';
import { fieldAt, valueAt, withoutPaths } from '../data/model-fields.js';
import { langObject } from '../data/model-types.js';

/** The kit's field type and width for each type of the model. @type {Record<string, { type: string, width?: string }>} */
const CONTROL = {
  text: { type: 'text' }, longtext: { type: 'textarea' }, markdown: { type: 'textarea' }, number: { type: 'number', width: 'short' }, money: { type: 'number', width: 'short' },
  date: { type: 'date', width: 'date' }, datetime: { type: 'datetime-local', width: 'medium' }, yesno: { type: 'toggle' }, choice: { type: 'select', width: 'medium' },
  person: { type: 'person', width: 'medium' }, picture: { type: 'picture' }, email: { type: 'email', width: 'medium' }, url: { type: 'url', width: 'long' },
  phone: { type: 'tel', width: 'medium' }, list: { type: 'textarea' }, ref: { type: 'select', width: 'medium' },
  time: { type: 'time', width: 'date' }, month: { type: 'yearmonth', width: 'medium' }, monthday: { type: 'number', width: 'short' },
  zone: { type: 'zone', width: 'medium' }, localtime: { type: 'localtime', width: 'medium' }, lines: { type: 'lines' },
};

const isObject = (/** @type {any} */ v) => !!v && typeof v === 'object' && !Array.isArray(v);
/** The name of the object a field is in, with its dot: "cash." for "cash.date". @param {string} name */
const boxOf = (name) => name.slice(0, name.lastIndexOf('.') + 1);
const nameOf = (/** @type {any} */ asked) => (typeof asked === 'string' ? asked : asked.name);

/**
 * What the form asks, with every object as its own fields. Those of one object stand in a group; one that is
 * asked alone says the object's name with its own.
 * @param {any} col @param {any[]} asked @returns {any[]}
 */
function spread(col, asked) {
  return asked.flatMap(function (/** @type {any} */ f) {
    const name = nameOf(f);
    const def = fieldAt(col.fields, name);
    if (!def || def.type !== 'object') return [f];
    const extra = typeof f === 'string' ? {} : f;
    const inner = /** @type {Record<string, any>} */ (def.fields);
    const box = extra.groupLabel || (name.indexOf('.') > 0 ? labelOf(col, name) : def.label);
    return spread(col, (extra.fields || Object.keys(inner).filter(function (n) { return !inner[n].readonly; })).map(function (/** @type {any} */ one) {
      const path = name + '.' + nameOf(one);
      return Object.assign({ group: name, groupLabel: box }, typeof one === 'string' ? {} : one, { name: path }, extra.when ? { when: both(extra.when, one.when) } : {});
    }));
  });
}
/** Two conditions of the form's as one. @param {any} a @param {any} b */
const both = (a, b) => (b ? function (/** @type {any} */ values) { return holds(a, values) && holds(b, values); } : a);

/** A field inside an object with the names of what it is in: "Forecast, Realistic". @param {any} col @param {string} name */
function labelOf(col, name) {
  return name.split('.').map(function (_, i, all) { const f = fieldAt(col.fields, all.slice(0, i + 1).join('.')); return f ? f.label : ''; }).filter(Boolean).join(', ');
}

const two = (/** @type {number} */ n) => String(n).padStart(2, '0');

/** A stored value as the control holds it. @param {any} def @param {any} v */
function toControl(def, v) {
  // These controls take the value as the record keeps it.
  if (def.languages || def.many || def.type === 'lines') return v;
  if (v == null) return def.type === 'yesno' ? false : '';
  if (def.type === 'list') return Array.isArray(v) ? v.join('\n') : String(v);
  if (def.type === 'datetime') {
    const d = new Date(v);
    return Number.isNaN(d.getTime()) ? '' : d.getFullYear() + '-' + two(d.getMonth() + 1) + '-' + two(d.getDate()) + 'T' + two(d.getHours()) + ':' + two(d.getMinutes());
  }
  return v;
}

/** What the control holds as the model stores it; null for nothing. @param {any} def @param {any} v @param {any} [was]  what the record held */
function fromControl(def, v, was) {
  if (!def) return v === '' || v === undefined ? null : v;
  if (def.languages) {
    // Only the languages the person changed go to the record: an old plain text that nobody touched stays as it is.
    const before = langObject(def, was);
    /** @type {any} */
    const next = {};
    def.languages.forEach(function (/** @type {string} */ l) {
      const now = v && v[l] ? v[l] : '';
      if (now !== (before[l] || '')) next[l] = now.trim() || null;
    });
    return Object.keys(next).length ? next : was === undefined ? null : was;
  }
  if (def.many || def.type === 'lines') return v == null || v === '' ? null : v;
  if (def.type === 'choice' && def.numbers) return v == null || v === '' ? null : Number(v);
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
  const name = nameOf(asked);
  return fieldAt(col.fields, name) || (asked && asked.label && col.ownField ? col.ownField(name, Object.assign({ type: 'text' }, asked)) : null);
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
  // The field's own condition, and of a field in an object the object's: each reads the fields beside it.
  const owns = extra.name.split('.').map(function (/** @type {string} */ _, /** @type {number} */ i, /** @type {string[]} */ all) {
    const path = all.slice(0, i + 1).join('.');
    const def = fieldAt(col.fields, path);
    return { box: boxOf(path), when: def && def.when };
  }).filter(function (/** @type {any} */ one) { return one.when; });
  if (!owns.length && !extra.when) return undefined;
  const days = asked.filter(function (/** @type {any} */ f) { return isDays(col, f); });
  const names = asked.map(nameOf);
  return function (/** @type {any} */ values) {
    let all = Object.assign({}, rec, sure);
    names.forEach(function (/** @type {string} */ n) { all[n] = values[n]; });
    days.forEach(function (/** @type {any} */ f) {
      const span = splitDays(values[f.name]);
      all[f.name] = span.from;
      all[f.to] = span.to;
    });
    all = withoutPaths(all);
    return owns.every(function (/** @type {any} */ one) {
      const known = {};
      Object.keys(one.when).forEach(function (n) {
        const path = one.box + n;
        if (!sure || valueAt(sure, path) !== undefined || path in sure || names.indexOf(path) >= 0 || days.some(function (/** @type {any} */ f) { return f.to === path; })) known[n] = one.when[n];
      });
      return holds(known, one.box ? valueAt(all, one.box.slice(0, -1)) || {} : all);
    }) && holds(extra.when, all);
  };
}

/** Which workspace a new record goes to, for a kind that lives in several. @param {any} col @param {any} rec @returns {any} */
function workspaceField(col, rec) {
  const all = col.workspaces.map(function (/** @type {any} */ w) { return { value: w.wsId, label: w.name || w.wsId }; });
  return { name: 'workspace', label: (col.place && col.place.label) || tb('whichPlace'), type: 'select', width: 'medium', required: true, value: rec.workspace || '', options: [{ value: '', label: tb('none') }].concat(all) };
}

/** The control of the lines inside a record, and the form of one line. @param {any} col @param {any} extra */
function linesOf(col, extra) {
  const inner = col.inner(extra.name);
  const add = typeof extra.add === 'string' ? { label: extra.add } : extra.add || {};
  return {
    inner: inner, control: extra.edit === 'cells' ? cellsControl : rowsControl, addLabel: add.label,
    open: function (/** @type {any} */ line, /** @type {(next: any) => void} */ done) {
      editRecord(inner, line, {
        title: line ? undefined : add.title, fields: extra.fields, values: add.values, submitLabel: line ? t('save') : tb('add'),
        onSubmit: function (/** @type {any} */ values) {
          const next = inner.changed(line || inner.fresh(add.values), values);
          const wrong = inner.check(next);
          if (wrong) throw Object.assign(new Error(wrong.message), { field: wrong.field, label: wrong.label });
          done(next);
        },
      });
    },
  };
}

/** One field for form(), from the model and what the app added to it. @param {any} col @param {any} asked @param {any} rec @param {() => string} [placed]  the workspace the form's record is in or goes to */
function fieldFor(col, asked, rec, placed) {
  const extra = typeof asked === 'string' ? { name: asked } : asked;
  const def = defOf(col, asked);
  if (isDays(col, extra)) return daysField(col, extra, rec);
  if (!def) {
    console.warn('aimeat-atelier: the form asks for "' + extra.name + '", which ' + col.name + ' does not have. It has: ' + Object.keys(col.fields).join(', '));
    return null;
  }
  // An amount in another currency than the field's is shown on the record and never asked as if it were this one.
  const held = valueAt(rec, extra.name);
  if (def.type === 'money' && held && typeof held === 'object') return null;
  const control = CONTROL[def.type] || CONTROL.text;
  const value = toControl(def, held === undefined ? null : held);
  const box = boxOf(extra.name);
  /** @type {any} */
  const out = { name: extra.name, label: box && !extra.group ? labelOf(col, extra.name) : def.label, type: control.type, width: control.width, value: value };
  // An off switch is an answer, so a yes-or-no field is never held back as missing.
  // A field in an object that may be left out is asked for by the model, once the object holds something.
  if (def.required && def.type !== 'yesno' && (!box || (fieldAt(col.fields, box.slice(0, -1)) || {}).required)) out.required = true;
  if (def.hint) out.hint = def.hint;
  if (def.min != null) out.min = def.min;
  if (def.max != null) out.max = def.max;
  if (def.type === 'money') { out.step = 0.01; out.label += ' (' + def.currency + ')'; }
  if (def.type === 'number' && def.unit) out.label += ' (' + def.unit + ')';
  if (def.type === 'monthday') Object.assign(out, { min: 1, max: 31, step: 1 });
  if (def.languages) Object.assign(out, { type: 'languages', languages: def.languages, multiline: def.type !== 'text' });
  if (def.type === 'localtime') Object.assign(out, { dayAfter: def.dayAfter, wholeBy: def.allDay && box + def.allDay, whole: !!(def.allDay && valueAt(rec, box + def.allDay)) });
  if (def.type === 'lines') Object.assign(out, linesOf(col, extra));
  if (def.type === 'list' && !out.hint) out.hint = tb('listHint');
  if (def.type === 'choice' || def.type === 'ref') {
    const options = def.type === 'ref' ? refOptions(col, def, value, extra.where) : def.options.filter(function (/** @type {any} */ o) { return !o.when || o.value === value || (def.many && [].concat(value || []).indexOf(/** @type {never} */ (o.value)) >= 0) || holds(o.when, rec); });
    // A value the choices no longer hold is offered as it reads, so a save of another field does not empty it.
    if (def.many) [].concat(value || []).forEach(function (/** @type {any} */ v) { if (!options.some(function (/** @type {any} */ o) { return o.value === v; })) options.push({ value: v, label: String(v) }); });
    else if (def.type === 'choice' && value !== '' && !options.some(function (/** @type {any} */ o) { return String(o.value) === String(value); })) options.push({ value: value, label: col.text(rec, extra.name) || String(value) });
    // A choice nobody has made says so, instead of the first option standing as if it were chosen.
    if (!def.many && (!def.required || value === '')) options.unshift({ value: '', label: tb('none') });
    out.options = options;
    if (def.many) Object.assign(out, { type: 'many', width: undefined });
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
    out.upload = function (/** @type {File} */ file) { return placed && placed() ? col.upload(file, placed()) : col.upload(file); };
    out.load = function (/** @type {any} */ v) { return col.pictureUrl(v); };
  }
  if (def.type === 'person' && members) out.org = function () { return organismOf(col, placed ? placed() : ''); };
  const own = Object.assign({}, extra);
  delete own.where;
  delete own.add;
  delete own.edit;
  delete own.fields;
  // The browser's own time and month inputs stay for a form that asks for them by type.
  if (own.type && CONTROL[own.type] && own.type !== 'time' && own.type !== 'month') delete own.type;
  // The choices of a field of the form's own come in the model's shape, and are listed above.
  if (def.type === 'choice' && !(Array.isArray(own.options) && own.options[0] && typeof own.options[0] === 'object')) delete own.options;
  if (!fieldAt(col.fields, extra.name)) { delete own.label; delete own.hint; }
  return Object.assign(out, own);
}

let members = false;
/** Whether a person field offers the members of the workspace the record is in. @param {boolean} on */
export function offerMembers(on) { members = on; }

/** The organism of the workspace a record is in or goes to, '' when it is in none. @param {any} col @param {string} at  the workspace's id, '' for the open one */
function organismOf(col, at) {
  const one = at && (col.workspaces || []).find(function (/** @type {any} */ w) { return w.wsId === at; });
  if (one) return String(one.orgId);
  const files = col.store && col.store.files ? col.store.files() : {};
  return String(files.workspaceRef || '').split('/')[0];
}

let tells = false;
/** Whether a form says what somebody else wrote in a field while it was open. @param {boolean} on */
export function tellWhatChanged(on) { tells = on; }

/**
 * @param {any} spec  form()'s own spec, with `from` (the collection), `rec` or `id` (the record to change),
 *   `fields` (names, or `{ name, …form field }`; without them what `model.<kind>.form([…])` said; an object's
 *   field is 'cash.date'; `edit: 'cells'` edits lines in place, `all: true` opens every language of a text), `values` (what a new record also gets), `prepare(values, rec)`
 *   and `onSaved(rec)`. `onSubmit(values, rec, how)` replaces the storing: `how.changed` is what the person changed of `values`, and `how.seen` the record as they saw it (Atelier 2); and `sets` is what is known of the
 *   record after a step of the app's own (whenOf).
 */
export function boundForm(spec) {
  const col = spec.from;
  const id = spec.rec ? spec.rec.id : spec.id;
  /** What the app gives a new record, with "today" written out so its control shows the day. */
  const given = function () { return col.dated ? col.dated(spec.values || {}) : spec.values || {}; };
  const isMine = function (/** @type {any} */ rec) { return !col.owns || col.owns(rec); };
  /** The record the id names. An id the app gives to everybody (a poll) may find the answer of somebody else: that one is not what the form fills in. */
  const there = function () { const rec = id && col.get(id); return rec && (String(rec.id) === String(id) || isMine(rec)) ? rec : null; };
  const held = function () { return there() || spec.rec || (col.fresh ? col.fresh(given()) : given()); };
  let asked = spec.fields || col.formFields || Object.keys(col.fields).filter(function (n) { return !col.fields[n].readonly; });
  /** The workspace the record is in or goes to, '' while nobody has said it. @type {any} */
  let drawn = null;
  const placed = function () { return String((id ? held().workspace : (drawn && drawn.values().workspace) || given().workspace) || ''); };
  const asksPlace = function () { return !id && !spec.onSubmit && (col.workspaces || []).length > 1 && !given().workspace; };
  const fieldsNow = function (/** @type {any} */ typed) {
    const rec = withoutPaths(Object.assign({}, held(), typed));
    const all = spread(col, asked);
    return (asksPlace() ? [workspaceField(col, rec)] : []).concat(all.map(function (/** @type {any} */ f) {
      const one = fieldFor(col, f, rec, placed);
      if (one) one.when = whenOf(col, all, typeof f === 'string' ? { name: f } : f, rec, spec.sets);
      return one;
    }).filter(Boolean));
  };

  /** The record as the form was drawn with it: what differs from it at the end is what the person changed. */
  const drawnFrom = function () { const rec = there(); return rec && isMine(rec) ? Object.assign({}, rec) : null; };
  let opened = drawnFrom();
  const same = function (/** @type {any} */ a, /** @type {any} */ b) { return JSON.stringify(a == null || a === '' ? null : a) === JSON.stringify(b == null || b === '' ? null : b); };

  /**
   * A change without what is as it was when the form was drawn: another device may have changed that meanwhile.
   * Of an object only the values that differ stay.
   * @param {Record<string, any>} defs @param {any} next @param {any} was
   */
  const changedOnly = function (defs, next, was) {
    const out = Object.assign({}, next);
    Object.keys(out).forEach(function (n) {
      if (same(out[n], was[n])) { delete out[n]; return; }
      const def = defs[n];
      if (!def || def.type !== 'object' || !isObject(out[n]) || !isObject(was[n])) return;
      out[n] = changedOnly(def.fields, out[n], was[n]);
      if (!Object.keys(out[n]).length) delete out[n];
    });
    return out;
  };
  /** The refusal at the field that shows what it is about: a line's own field is inside the control of the lines. @param {any} e */
  const atField = function (e) {
    const names = fields.map(function (/** @type {any} */ f) { return f.name; });
    if (!e || !e.field || names.indexOf(e.field) >= 0) return e;
    const steps = String(e.field).split('.');
    let at = '';
    for (let i = steps.length - 1; i > 0 && !at; i--) { const path = steps.slice(0, i).join('.'); if (names.indexOf(path) >= 0) at = path; }
    if (!at) at = names.find(function (/** @type {string} */ n) { return n.indexOf(e.field + '.') === 0; }) || '';
    return at ? Object.assign(new Error((e.label ? e.label + ': ' : '') + e.message, { cause: e }), { code: e.code, field: at }) : e;
  };

  let fields = fieldsNow();
  const handle = form(Object.assign({}, spec, {
    fields: fields, schema: spec.schema,
    submitLabel: spec.submitLabel || (id ? t('save') : tb('add')),
    onSubmit: async function (/** @type {any} */ raw) {
      /** @type {any} */
      let next = {};
      const rec = held();
      const all = spread(col, asked);
      fields.forEach(function (/** @type {any} */ field) {
        const n = field.name;
        const given = all.find(function (/** @type {any} */ f) { return nameOf(f) === n; });
        if (!given) { next[n] = fromControl(null, raw[n]); return; }
        if (!(n in raw)) {
          // Left out by its `when`: the record holds nothing there, whatever it held before.
          next[n] = null;
          if (isDays(col, given)) next[given.to] = null;
        } else if (isDays(col, given)) {
          const days = splitDays(raw[n]);
          next[n] = days.from || null;
          next[given.to] = days.to || null;
        } else next[n] = fromControl(defOf(col, given), raw[n], valueAt(rec, n));
      });
      next = withoutPaths(id ? next : Object.assign({}, given(), next));
      if (spec.prepare) next = (await spec.prepare(next, held())) || next;
      // A field left as it was is not sent: another device may have changed it while the form was open.
      const changed = opened && col.get(id) ? changedOnly(col.fields, next, opened) : next;
      if (!spec.onSubmit) next = changed;
      const seen = tells && opened ? { seen: opened } : null;
      if (id) next.id = id;
      /** @type {any} */
      let saved;
      // A form opened on a record changes that one, and nobody else's becomes the person's own.
      try { saved = spec.onSubmit ? await spec.onSubmit(next, held(), Object.assign({ changed: changed }, seen)) : await col.save(next, Object.assign({}, spec.rec ? { change: true } : null, seen)); } catch (e) {
        // The person has now read what stands there, so the next press replaces it.
        if (/** @type {any} */ (e).code === 'FIELD_CHANGED') opened = /** @type {any} */ (e).seen;
        // The server needs more than the form asked: the fields it names are added and what is filled in stays.
        const names = asked.map(function (/** @type {any} */ f) { return f.name || f; });
        const more = (/** @type {any} */ (e).ask || []).filter(function (/** @type {string} */ n) { return col.fields[n] && names.indexOf(n) < 0; });
        if (more.length) { asked = asked.concat(more); redraw(fieldsNow()); }
        throw atField(e);
      }
      if (saved === false) return;
      opened = drawnFrom();
      if (!id) { fields = fieldsNow(); handle.set({ fields: fields }); }
      if (spec.onSaved) spec.onSaved(saved || next);
    },
  }));

  drawn = handle;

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
  const others = refs.map(function (/** @type {any} */ def) { return col.model[def.to]; }).concat((!id && col.place && col.place.many) || asked.some(function (/** @type {any} */ f) { return isDays(col, f); }) ? [col] : []);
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
