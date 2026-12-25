/**
 * @file data/model-fields.js
 * @description What one kind of record in an app's data model means, with no request in it: its
 *   fields resolved to the page's language, a stored record read through the fields' earlier names,
 *   the smallest patch between two versions of a record, one field as a person reads it, and what is
 *   wrong with a record before it is stored.
 *
 *   The node checks the same block on every draft write (src/services/app/data-model.ts), so this
 *   file reads it as declared and does not check its shape again.
 * @structure readModelBlock() · words(text) · fieldsOf(raw) · toView(raw, fields) · toStored(view, fields) ·
 *   patchBetween(before, after) · applyPatch(target, patch) · wholeMoney(fields, patch, whole) · plainText(field, value) ·
 *   problemOf(fields, rec) · orderOf(items, fields, sort)
 * @usage
 *   const fields = fieldsOf(block.kinds.loan.fields);
 *   plainText(fields.due, '2026-12-24');   // "24.12.2026"
 * @version-history
 *   v1.4.0 — 2026-12-25 — `of` of a text field: it is put together from other fields, such as a name from its two parts,
 *     and `or` names the field to show when they are all empty.
 *   v1.3.0 — 2026-12-25 — `minor` of a money field: the record keeps `{ minor: 2400000, currency: 'EUR' }`, and
 *     everything that reads the model gets the plain number.
 *   v1.2.0 — 2026-12-25 — The sentence for a change to another person's public record (security review portion 56).
 *   v1.1.0 — 2026-12-25 — `when` of a field: while it does not hold, the field is not checked.
 *   v1.0.0 — 2026-12-24 — Initial (wish-atelier-taso-2-tietomalli-ensin-komponentit-siihen-kytkettyn).
 */
import { heldLang } from '../_core/lang.js';
import { calendar, dateTime, money, num } from '../_core/format.js';
import { holds } from '../_core/condition.js';

/**
 * One field of a kind, in the page's language.
 * @typedef {object} ModelField
 * @property {string} name
 * @property {string} type  text, longtext, markdown, number, money, date, datetime, yesno, choice, person,
 *   picture, email, url, phone, list or ref
 * @property {string} label
 * @property {boolean} required
 * @property {boolean} readonly  set by the app's code: shown, never asked
 * @property {{ value: string, label: string, tone?: string, off?: boolean, when?: any }[]} [options]  a choice's values; `tone` is the
 *   colour its badge takes, `off` an end outside the ordinary order, such as "Cancelled", and `when` the values of other fields it is offered with
 * @property {boolean} [open]  the app gives the choices while it runs, so a stored value outside them is kept
 * @property {string} [in]  the object of the record that holds the field
 * @property {string} [to]  the kind a ref points at
 * @property {string} [was]  the field's earlier name
 * @property {string[]} [of]  the fields a text is put together from; a value the record holds itself goes before them
 * @property {string} [or]  the field shown when those are all empty
 * @property {string} [currency]  a money field's ISO 4217 code
 * @property {boolean} [minor]  the record keeps the money as `{ minor, currency }`, `minor` in cents
 * @property {Record<string, any>} [when]  the field applies only while other fields hold these values (_core/condition.js)
 * @property {string} [hint]
 * @property {number} [min]
 * @property {number} [max]
 * @property {string} [unit]
 * @property {any} [default]  what a new record holds here when nobody gave it a value
 */

const WORDS = {
  en: { yes: 'Yes', no: 'No', required: 'Fill in this field.', choice: 'Choose one of the options.', number: 'Write a number.', date: 'Give a date.', unset: 'Not given', other: 'Other', gone: 'This record was deleted elsewhere, so the change was not saved.', keeps: 'Records of this kind are not deleted here.', moved: 'This record was changed elsewhere meanwhile, so nothing was saved. Look at it as it is now and try again.', inUse: 'Other records still use this, so it cannot be deleted.', notYours: 'Only the person who added this can change it.', offline: 'No connection. The change was not saved. Try again.' },
  fi: { yes: 'Kyllä', no: 'Ei', required: 'Täytä tämä kenttä.', choice: 'Valitse jokin vaihtoehdoista.', number: 'Kirjoita luku.', date: 'Anna päivämäärä.', unset: 'Ei annettu', other: 'Muut', gone: 'Tämä tieto on poistettu muualla, joten muutosta ei tallennettu.', keeps: 'Näitä tietoja ei voi poistaa täällä.', moved: 'Tätä tietoa muutettiin sillä välin muualla, joten mitään ei tallennettu. Katso tieto uudelleen ja yritä sitten.', inUse: 'Muut tiedot käyttävät tätä vielä, joten sitä ei voi poistaa.', notYours: 'Vain se, joka lisäsi tämän, voi muuttaa sitä.', offline: 'Ei yhteyttä. Muutosta ei tallennettu. Yritä uudelleen.' },
  es: { yes: 'Sí', no: 'No', required: 'Completa este campo.', choice: 'Elige una de las opciones.', number: 'Escribe un número.', date: 'Indica una fecha.', unset: 'Sin dato', other: 'Otros', gone: 'Este registro se eliminó en otro lugar, así que el cambio no se guardó.', keeps: 'Los registros de este tipo no se eliminan aquí.', moved: 'Este registro se modificó en otro lugar mientras tanto, así que no se guardó nada. Míralo como está ahora e inténtalo de nuevo.', inUse: 'Otros registros todavía usan este, así que no se puede eliminar.', notYours: 'Solo puede cambiarlo quien lo añadió.', offline: 'Sin conexión. El cambio no se guardó. Inténtalo de nuevo.' },
};

/** @param {'yes'|'no'|'required'|'choice'|'number'|'date'|'unset'|'other'|'gone'|'keeps'|'moved'|'inUse'|'notYours'|'offline'} key @returns {string} */
export const say = (key) => (/** @type {any} */ (WORDS)[heldLang()] || WORDS.en)[key];

const isObject = (/** @type {any} */ v) => !!v && typeof v === 'object' && !Array.isArray(v);
const blank = (/** @type {any} */ v) => v === undefined || v === null || v === '' || (Array.isArray(v) && !v.length);

/** The model the page declares. Throws with what to do when the block is missing or not JSON. */
export function readModelBlock() {
  const node = typeof document !== 'undefined' ? document.getElementById('aimeat-model') : null;
  if (!node) throw new Error('AIMEAT.data.model(): the page has no <script type="application/json" id="aimeat-model"> block, which declares the data the app keeps.');
  try {
    return JSON.parse(node.textContent || '');
  } catch (e) {
    throw new Error('AIMEAT.data.model(): the aimeat-model block is not JSON: ' + /** @type {Error} */ (e).message, { cause: e });
  }
}

/** One text, or the page language's of several, then English, then the first. @param {any} text @returns {string} */
export function words(text) {
  if (!isObject(text)) return text == null ? '' : String(text);
  return text[heldLang()] || text.en || String(Object.values(text)[0] || '');
}

/** @param {string} name @param {any} f @returns {ModelField} */
function fieldOf(name, f) {
  /** @type {ModelField} */
  const out = { name: name, type: f.type, label: words(f.label), required: f.required === true, readonly: f.readonly === true };
  if (f.type === 'choice') {
    if (f.options === 'app' || f.open) out.open = true;
    out.options = f.options === 'app' ? [] : Array.isArray(f.options)
      ? f.options.map(function (/** @type {string} */ v) { return { value: v, label: v }; })
      : Object.keys(f.options || {}).map(function (v) {
        // A value is its label, or `{ label, tone, off }`; a label is one text or one per language.
        const o = f.options[v];
        return isObject(o) && o.label !== undefined
          ? Object.assign({ value: v, label: words(o.label) }, o.tone ? { tone: o.tone } : {}, o.off ? { off: true } : {}, o.when ? { when: o.when } : {}) : { value: v, label: words(o) };
      });
  }
  if (f.type === 'money') out.currency = f.currency || 'EUR';
  if (f.minor === true) out.minor = true;
  if (f.to) out.to = f.to;
  if (f.was) out.was = f.was;
  if (f.in) out.in = f.in;
  if (f.of) { out.of = f.of; out.readonly = true; if (f.or) out.or = f.or; }
  if (f.when) out.when = f.when;
  if (f.hint) out.hint = words(f.hint);
  if (f.unit) out.unit = words(f.unit);
  if (f.default !== undefined) out.default = f.default;
  if (typeof f.min === 'number') out.min = f.min;
  if (typeof f.max === 'number') out.max = f.max;
  return out;
}

/** The fields of a kind, by name, in the order declared. @param {Record<string, any>} raw @returns {Record<string, ModelField>} */
export function fieldsOf(raw) {
  /** @type {Record<string, ModelField>} */
  const out = {};
  Object.keys(raw || {}).forEach(function (name) { out[name] = fieldOf(name, raw[name]); });
  return out;
}

/**
 * What a new record starts with: the `default` of every field `rec` says nothing about. An emptied field
 * (null) stays empty, and a field whose `when` does not hold gets nothing.
 * @param {Record<string, ModelField>} fields @param {any} rec @returns {any} the record with its defaults
 */
export function withDefaults(fields, rec) {
  const out = Object.assign({}, rec);
  const open = Object.keys(fields).filter(function (n) { return fields[n].default !== undefined && out[n] === undefined; });
  // The ones without a condition first: a condition may read them.
  open.filter(function (n) { return !fields[n].when; }).concat(open.filter(function (n) { return !!fields[n].when; })).forEach(function (n) {
    if (holds(fields[n].when, out)) Object.assign(out, datedValues(fields, { [n]: fields[n].default }));
  });
  return out;
}

/** The day on this device, as a date field stores it: YYYY-MM-DD. @returns {string} */
export function dayNow() {
  const d = new Date();
  const two = (/** @type {number} */ n) => String(n).padStart(2, '0');
  return d.getFullYear() + '-' + two(d.getMonth() + 1) + '-' + two(d.getDate());
}

/**
 * The values with "today" in a date field and "now" in a datetime field written out, so an action
 * or a new record can say when it happened as data. @param {Record<string, ModelField>} fields @param {any} rec
 */
export function datedValues(fields, rec) {
  const out = Object.assign({}, rec);
  Object.keys(out).forEach(function (n) {
    const type = fields[n] && fields[n].type;
    if (type === 'date' && out[n] === 'today') out[n] = dayNow();
    else if (type === 'datetime' && out[n] === 'now') out[n] = new Date().toISOString();
  });
  return out;
}

/** How many of a currency's smallest units make one: 100 for the euro, 1 for the yen. @param {string} currency */
function unitsOf(currency) {
  // Any three letters are a currency to Intl; anything else would throw, and is counted in hundredths.
  if (!/^[a-z]{3}$/i.test(currency)) return 100;
  // eslint-disable-next-line aimeat/no-raw-locale-format -- reads how many decimals the currency has; no reader sees a text from it
  return Math.pow(10, new Intl.NumberFormat('en', { style: 'currency', currency: currency }).resolvedOptions().maximumFractionDigits ?? 2);
}

/** An amount as a record keeps it for another program: `{ minor, currency }`. @param {any} v */
const isMinor = (v) => isObject(v) && Number.isFinite(v.minor);

/** A text put together from other fields of the record. @param {ModelField} f @param {any} rec @returns {string} */
const madeOf = (f, rec) => /** @type {string[]} */ (f.of).map(function (n) { return String(rec[n] == null ? '' : rec[n]).trim(); }).filter(Boolean).join(' ') || (f.or ? String(rec[f.or] == null ? '' : rec[f.or]) : '');

/**
 * The texts put together from other fields, again after a change. One the record holds in words of its own stays.
 * @param {Record<string, ModelField>} fields @param {any} rec @param {any} before  the record before the change, or null
 */
export function madeAgain(fields, rec, before) {
  Object.keys(fields).forEach(function (name) {
    const f = fields[name];
    if (f.of && (blank(rec[name]) || (before && rec[name] === before[name] && madeOf(f, before) === before[name]))) rec[name] = madeOf(f, rec);
  });
  return rec;
}

/**
 * A record as it is stored, from one the model reads: an amount goes back to its smallest units.
 * @param {any} view @param {Record<string, ModelField>} fields
 */
export function toStored(view, fields) {
  const out = Object.assign({}, view);
  Object.keys(fields).forEach(function (name) {
    const f = fields[name];
    // A text made of the other fields is made again at every read, so the record keeps only one that differs.
    if (f.of && (blank(out[name]) || out[name] === madeOf(f, out))) delete out[name];
    if (f.minor && typeof out[name] === 'number') out[name] = { minor: Math.round(out[name] * unitsOf(/** @type {string} */ (f.currency))), currency: f.currency };
  });
  Object.keys(fields).forEach(function (name) {
    const at = fields[name].in;
    if (!at || !(name in out)) return;
    const box = Object.assign({}, isObject(out[at]) ? out[at] : {});
    if (blank(out[name])) delete box[name]; else box[name] = out[name];
    delete out[name];
    if (Object.keys(box).length || isObject(out[at])) out[at] = box;
  });
  return out;
}

/**
 * A stored record as the model names it: a field that was renamed is read from its earlier name, and an
 * amount in smallest units as a number. An amount in another currency than the field's stays as it is
 * stored: it is shown in its own currency and is in no sum.
 */
export function toView(/** @type {any} */ raw, /** @type {Record<string, ModelField>} */ fields) {
  const out = Object.assign({}, raw);
  Object.keys(fields).forEach(function (name) {
    const was = fields[name].was;
    if (!was || !(was in out)) return;
    if (out[name] === undefined) out[name] = out[was];
    delete out[was];
  });
  Object.keys(fields).forEach(function (name) {
    const at = fields[name].in;
    if (at && out[name] === undefined && isObject(out[at]) && out[at][name] !== undefined) out[name] = out[at][name];
  });
  Object.keys(fields).forEach(function (name) {
    const f = fields[name];
    const v = out[name];
    if (f.type === 'money' && isMinor(v) && (v.currency || f.currency) === f.currency) out[name] = v.minor / unitsOf(/** @type {string} */ (f.currency));
  });
  return madeAgain(fields, out, null);
}

/**
 * The JSON Merge Patch that turns one record into the other: only what differs, null for what is
 * gone. Two people who change different fields of one record therefore both keep their change.
 * @param {any} before @param {any} after @returns {Record<string, any>}
 */
export function patchBetween(before, after) {
  /** @type {Record<string, any>} */
  const out = {};
  const was = isObject(before) ? before : {};
  Object.keys(was).forEach(function (k) { if (after[k] === undefined || after[k] === null) { if (was[k] !== null) out[k] = null; } });
  Object.keys(after).forEach(function (k) {
    const a = after[k];
    if (a === undefined || a === null) return;
    if (isObject(a) && isObject(was[k])) {
      const inner = patchBetween(was[k], a);
      if (Object.keys(inner).length) out[k] = inner;
    } else if (JSON.stringify(a) !== JSON.stringify(was[k])) out[k] = a;
  });
  return out;
}

/**
 * The patch with every changed sum whole: server code that takes `{ minor, currency }` as one value refuses a sum without its currency.
 * @param {Record<string, ModelField>} fields @param {any} patch @param {any} whole  the record after the patch @returns {any}
 */
export function wholeMoney(fields, patch, whole) {
  const out = Object.assign({}, patch);
  Object.keys(fields).forEach(function (n) {
    const f = fields[n];
    if (!f.minor) return;
    if (!f.in) { if (isObject(out[n])) out[n] = whole[n]; } else if (isObject(out[f.in]) && isObject(out[f.in][n])) out[f.in] = Object.assign({}, out[f.in], { [n]: whole[f.in][n] });
  });
  return out;
}

/** A merge patch applied to a copy. @param {any} target @param {any} patch @returns {any} */
export function applyPatch(target, patch) {
  const out = Object.assign({}, isObject(target) ? target : {});
  Object.keys(patch).forEach(function (k) {
    if (patch[k] === null) delete out[k];
    else out[k] = isObject(patch[k]) ? applyPatch(out[k], patch[k]) : patch[k];
  });
  return out;
}

/** A time that a person gave holds no seconds, so none are written. */
const TO_THE_MINUTE = { year: 'numeric', month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' };

/** One value as a person reads it. A ref is the collection's to name, not this function's. @param {ModelField} f @param {any} v @returns {string} */
export function plainText(f, v) {
  if (blank(v)) return '';
  switch (f.type) {
    case 'date': return calendar(v);
    case 'datetime': return dateTime(v, TO_THE_MINUTE);
    case 'money': return typeof v === 'number' ? money(v, f.currency) : isMinor(v) ? money(v.minor / unitsOf(v.currency), v.currency) : String(v);
    case 'number': return typeof v === 'number' ? num(v) + (f.unit ? ' ' + f.unit : '') : String(v);
    case 'yesno': return say(v ? 'yes' : 'no');
    case 'choice': {
      const o = (f.options || []).find(function (x) { return x.value === v; });
      return o ? o.label : String(v);
    }
    case 'list': return Array.isArray(v) ? v.map(String).join(', ') : String(v);
    default: return typeof v === 'object' ? '' : String(v);
  }
}

/** The first thing wrong with a record, in the shape the kit's form places at its field, or null. */
export function problemOf(/** @type {Record<string, ModelField>} */ fields, /** @type {any} */ rec) {
  for (const name of Object.keys(fields)) {
    const f = fields[name];
    if (!holds(f.when, rec)) continue;
    const v = rec[name];
    /** @type {'required'|'choice'|'number'|'date'|null} */
    let wrong = null;
    if (blank(v)) wrong = f.required ? 'required' : null;
    else if (f.type === 'choice' && !f.open && !(f.options || []).some(function (o) { return o.value === v; })) wrong = 'choice';
    else if ((f.type === 'number' || f.type === 'money') && !(typeof v === 'number' && Number.isFinite(v)) && !(f.type === 'money' && isMinor(v))) wrong = 'number';
    else if ((f.type === 'date' || f.type === 'datetime') && Number.isNaN(new Date(v).getTime())) wrong = 'date';
    if (wrong) return { field: name, label: f.label, message: say(wrong) };
  }
  return null;
}

/**
 * The records in the order asked: a field's name, "-name" for the other way round, or a compare
 * function. A record with no value in the field comes last either way.
 * A ref is ordered by the name of the record it points at, which `nameOf` answers.
 * @param {any[]} items @param {Record<string, ModelField>} fields @param {string|((a: any, b: any) => number)} sort
 * @param {(rec: any, name: string) => string} [nameOf]
 */
export function orderOf(items, fields, sort, nameOf) {
  if (typeof sort === 'function') return items.slice().sort(sort);
  const back = sort.charAt(0) === '-';
  const name = back ? sort.slice(1) : sort;
  if (!fields[name] && name !== 'id') throw new Error('The records cannot be sorted by "' + name + '": the model has no such field. It has: ' + Object.keys(fields).join(', '));
  const type = fields[name] && fields[name].type;
  const named = nameOf && type === 'ref';
  // A day and a moment are written so that their text is already in order.
  const plain = type === 'date' || type === 'datetime';
  const words = new Intl.Collator(heldLang() || undefined, { numeric: true });
  // Each record is read once: a sort compares every one of thousands more than ten times.
  return items.map(function (rec) { return { rec: rec, v: named ? nameOf(rec, name) : rec[name] }; }).sort(function (a, b) {
    const x = a.v;
    const y = b.v;
    if (blank(x) || blank(y)) return (blank(x) ? 1 : 0) - (blank(y) ? 1 : 0);
    const n = typeof x === 'number' && typeof y === 'number' ? x - y
      : plain ? (String(x) < String(y) ? -1 : String(x) > String(y) ? 1 : 0) : words.compare(String(x), String(y));
    return back ? -n : n;
  }).map(function (one) { return one.rec; });
}
