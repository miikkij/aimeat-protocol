/**
 * @file data/model-fields.js
 * @description What one kind of record in an app's data model means, with no request in it: its
 *   fields resolved to the page's language, a stored record read through the fields' earlier names,
 *   the smallest patch between two versions of a record, one field as a person reads it, and what is
 *   wrong with a record before it is stored.
 *
 *   The node checks the same block on every draft write (src/services/app-model/data-model.ts), so this
 *   file reads it as declared and does not check its shape again.
 *
 *   A FIELD MAY HOLD FIELDS OF ITS OWN: an `object` holds one value of each, and `lines` is a list of
 *   things, each with its own id. Every function here goes into them the same way as into the record.
 * @structure readModelBlock() · words(text) · fieldsOf(raw) · toView(raw, fields) · toStored(view, fields) ·
 *   given(fields, was, rec) · fieldAt(fields, path) · innerOf(col, path) · patchBetween(before, after) · applyPatch(target, patch) · wholeMoney(fields, patch, whole) · plainText(field, value) ·
 *   problemOf(fields, rec) · orderOf(items, fields, sort)
 * @usage
 *   const fields = fieldsOf(block.kinds.loan.fields);
 *   plainText(fields.due, '2026-12-24');   // "24.12.2026"
 * @version-history
 *   v1.6.0 — 2026-12-28 — A datetime field takes "now+2h"; the words of a step that is not open.
 *   v1.5.0 — 2026-12-26 — Texts in several languages, several choices, times, months, days of the month, zones and
 *     local times (model-types.js); `lines` and `object`, the fields that hold fields. A day that the calendar does
 *     not have is refused.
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
import { holds, momentWord } from '../_core/condition.js';
import { id as newId } from '../_core/id.js';
import { langText, writeLang, manyOf, typeText, typeWrong, localAs, zoneHere, emptyValue, isDay } from './model-types.js';

/**
 * One field of a kind, in the page's language.
 * @typedef {object} ModelField
 * @property {string} name
 * @property {string} type  text, longtext, markdown, number, money, date, datetime, yesno, choice, person,
 *   picture, email, url, phone, list, ref, time, month, monthday, zone, localtime, lines or object
 * @property {string} label
 * @property {boolean} required
 * @property {boolean} readonly  set by the app's code: shown, never asked
 * @property {string[]} [languages]  a text the record keeps as one text per language
 * @property {Record<string, ModelField>} [fields]  the fields inside a `lines` or an `object` field
 * @property {string} [title]  the inner field that names one line
 * @property {boolean} [ids]  false: the lines are stored without an id of their own
 * @property {boolean} [many]  several choices; the record keeps a list of them, as numbers with `numbers`
 * @property {boolean} [numbers]  the values of the choice are numbers, not texts
 * @property {string} [zone]  the field that holds the time zone of a local time
 * @property {string} [allDay]  the yes-or-no field that makes a local time a whole day
 * @property {boolean} [dayAfter]  the end of a whole-day event is stored as the day after its last day
 * @property {{ value: any, label: string, tone?: string, off?: boolean, when?: any }[]} [options]  a choice's values; `tone` is the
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
  en: { yes: 'Yes', no: 'No', required: 'Fill in this field.', choice: 'Choose one of the options.', number: 'Write a number.', date: 'Give a date.', unset: 'Not given', other: 'Other', gone: 'This record was deleted elsewhere, so the change was not saved.', keeps: 'Records of this kind are not deleted here.', moved: 'This record was changed elsewhere meanwhile, so nothing was saved. Look at it as it is now and try again.', inUse: 'Other records still use this, so it cannot be deleted.', notYours: 'Only the person who added this can change it.', stepTaken: 'Somebody else was first, so nothing was saved. It is now: {now}.', notNow: 'This cannot be done now. It is: {now}.', wroteBy: '{who} changed this while you were writing. It now says: “{text}”. Take what you need from it. Save again to put your own text in its place.', wrote: 'Somebody changed this while you were writing. It now says: “{text}”. Take what you need from it. Save again to put your own text in its place.', notAdder: 'Only the one who added this can delete it.', offline: 'No connection. The change was not saved. Try again.',
    time: 'Give a time, such as 9:30.', month: 'Choose a month.', monthday: 'Write a day of the month, from 1 to 31.', zone: 'Choose a time zone from the list.', changed: 'Someone changed this while you were editing it, so your change was not saved. The newest version is now read. Check your change and save it again.', taken: 'There is already something with this name, so nothing was saved.', unread: 'The newest version could not be read, so nothing was saved. Try again.', notReady: 'The place where this is kept is not open, so nothing was saved.', which: 'Choose where this is kept.', stays: 'This cannot be moved to another place. Add it there and delete it here.' },
  fi: { yes: 'Kyllä', no: 'Ei', required: 'Täytä tämä kenttä.', choice: 'Valitse jokin vaihtoehdoista.', number: 'Kirjoita luku.', date: 'Anna päivämäärä.', unset: 'Ei annettu', other: 'Muut', gone: 'Tämä tieto on poistettu muualla, joten muutosta ei tallennettu.', keeps: 'Näitä tietoja ei voi poistaa täällä.', moved: 'Tätä tietoa muutettiin sillä välin muualla, joten mitään ei tallennettu. Katso tieto uudelleen ja yritä sitten.', inUse: 'Muut tiedot käyttävät tätä vielä, joten sitä ei voi poistaa.', notYours: 'Vain se, joka lisäsi tämän, voi muuttaa sitä.', stepTaken: 'Joku ehti ensin, joten mitään ei tallennettu. Nyt tilanne on: {now}.', notNow: 'Tätä ei voi tehdä nyt. Tilanne on: {now}.', wroteBy: '{who} muutti tätä, kun kirjoitit. Nyt siinä lukee: ”{text}”. Ota siitä, mitä tarvitset. Jos tallennat uudelleen, oma tekstisi tulee sen tilalle.', wrote: 'Joku muutti tätä, kun kirjoitit. Nyt siinä lukee: ”{text}”. Ota siitä, mitä tarvitset. Jos tallennat uudelleen, oma tekstisi tulee sen tilalle.', notAdder: 'Vain lisääjä voi poistaa tämän.', offline: 'Ei yhteyttä. Muutosta ei tallennettu. Yritä uudelleen.',
    time: 'Anna kellonaika, esimerkiksi 9.30.', month: 'Valitse kuukausi.', monthday: 'Kirjoita kuukauden päivä väliltä 1–31.', zone: 'Valitse aikavyöhyke luettelosta.', changed: 'Joku muutti tätä sillä välin kun muokkasit, joten muutostasi ei tallennettu. Uusin versio on nyt luettu. Tarkista muutoksesi ja tallenna uudelleen.', taken: 'Tällä nimellä on jo tieto, joten mitään ei tallennettu.', unread: 'Uusinta versiota ei saatu luettua, joten mitään ei tallennettu. Yritä uudelleen.', notReady: 'Paikka, jossa tätä säilytetään, ei ole auki, joten mitään ei tallennettu.', which: 'Valitse, missä tätä säilytetään.', stays: 'Tätä ei voi siirtää toiseen paikkaan. Lisää se sinne ja poista täältä.' },
  es: { yes: 'Sí', no: 'No', required: 'Completa este campo.', choice: 'Elige una de las opciones.', number: 'Escribe un número.', date: 'Indica una fecha.', unset: 'Sin dato', other: 'Otros', gone: 'Este registro se eliminó en otro lugar, así que el cambio no se guardó.', keeps: 'Los registros de este tipo no se eliminan aquí.', moved: 'Este registro se modificó en otro lugar mientras tanto, así que no se guardó nada. Míralo como está ahora e inténtalo de nuevo.', inUse: 'Otros registros todavía usan este, así que no se puede eliminar.', notYours: 'Solo puede cambiarlo quien lo añadió.', stepTaken: 'Alguien se adelantó, así que no se guardó nada. Ahora está así: {now}.', notNow: 'Esto no se puede hacer ahora. Está así: {now}.', wroteBy: '{who} cambió esto mientras escribías. Ahora dice: “{text}”. Toma lo que necesites. Si guardas de nuevo, tu texto queda en su lugar.', wrote: 'Alguien cambió esto mientras escribías. Ahora dice: “{text}”. Toma lo que necesites. Si guardas de nuevo, tu texto queda en su lugar.', notAdder: 'Solo quien lo agregó puede eliminarlo.', offline: 'Sin conexión. El cambio no se guardó. Inténtalo de nuevo.',
    time: 'Indica una hora, por ejemplo 9:30.', month: 'Elige un mes.', monthday: 'Escribe un día del mes, del 1 al 31.', zone: 'Elige una zona horaria de la lista.', changed: 'Alguien cambió esto mientras lo editabas, así que tu cambio no se guardó. Ya se ha leído la versión más reciente. Revisa tu cambio y guárdalo de nuevo.', taken: 'Ya hay un dato con este nombre, así que no se guardó nada.', unread: 'No se pudo leer la versión más reciente, así que no se guardó nada. Inténtalo de nuevo.', notReady: 'El lugar donde se guarda esto no está abierto, así que no se guardó nada.', which: 'Elige dónde se guarda esto.', stays: 'Esto no se puede mover a otro lugar. Añádelo allí y elimínalo aquí.' },
};

/** @param {keyof typeof WORDS.en} key @returns {string} */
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
      ? f.options.map(function (/** @type {any} */ v) { return isObject(v) ? Object.assign({}, v, { label: words(v.label) }) : { value: v, label: String(v) }; })
      : Object.keys(f.options || {}).map(function (key) {
        // The names of an object are texts, also when the record keeps numbers.
        const v = /** @type {any} */ (f.numbers === true ? Number(key) : key);
        // A value is its label, or `{ label, tone, off }`; a label is one text or one per language.
        const o = f.options[key];
        return isObject(o) && o.label !== undefined
          ? Object.assign({ value: v, label: words(o.label) }, o.tone ? { tone: o.tone } : {}, o.off ? { off: true } : {}, o.when ? { when: o.when } : {}) : { value: v, label: words(o) };
      });
  }
  if (f.many === true) out.many = true;
  if (f.numbers === true) out.numbers = true;
  if (Array.isArray(f.languages) && f.languages.length) out.languages = f.languages;
  if (f.type === 'lines' || f.type === 'object') {
    out.fields = fieldsOf(f.fields);
    if (f.type === 'lines') { out.title = f.title || Object.keys(out.fields)[0]; if (f.ids === false) out.ids = false; }
  }
  if (f.zone) out.zone = f.zone;
  if (f.allDay) out.allDay = f.allDay;
  if (f.dayAfter === true) out.dayAfter = true;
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

/** The field a path names: `cash.amount` is a field inside `cash`. @param {Record<string, ModelField>} fields @param {string} path @returns {ModelField|null} */
export function fieldAt(fields, path) {
  const steps = String(path).split('.');
  /** @type {ModelField|undefined} */
  let f = fields[steps[0]];
  for (let i = 1; f && i < steps.length; i++) f = f.type === 'object' && f.fields ? f.fields[steps[i]] : undefined;
  return f || null;
}

/** The value a path names in a record. @param {any} rec @param {string} path */
export function valueAt(rec, path) {
  return String(path).split('.').reduce(function (/** @type {any} */ v, k) { return v == null ? undefined : v[k]; }, rec);
}

/** A change as an object the record has: `{ 'cash.amount': 5 }` is `{ cash: { amount: 5 } }`. @param {any} rec */
export function withoutPaths(rec) {
  if (!Object.keys(rec).some(function (k) { return k.indexOf('.') > 0; })) return rec;
  /** @type {any} */
  const out = {};
  Object.keys(rec).forEach(function (k) {
    const steps = k.split('.');
    if (steps.length === 1) { out[k] = isObject(rec[k]) && isObject(out[k]) ? Object.assign({}, rec[k], out[k]) : rec[k]; return; }
    let at = out;
    steps.slice(0, -1).forEach(function (s) { at[s] = isObject(at[s]) ? Object.assign({}, at[s]) : {}; at = at[s]; });
    at[steps[steps.length - 1]] = rec[k];
  });
  return out;
}

/** Whether a field holds nothing. @param {ModelField|undefined} f @param {any} v */
export const holdsNothing = (f, v) => emptyValue(f, v);

/**
 * What a change makes of the fields that hold more than one value: one language of a text, one value of an
 * object, the lines with an id each. Every other field is taken as given.
 * @param {Record<string, ModelField>} fields @param {any} was  the record before, as the model reads it, or null
 * @param {any} rec  the change @returns {any}
 */
export function given(fields, was, rec) {
  const out = withoutPaths(rec);
  const before = was || {};
  /** @type {any} */
  let copy = null;
  Object.keys(out).forEach(function (n) {
    const f = fields[n];
    if (!f || !(f.languages || f.many || f.numbers || f.fields)) return;
    const v = out[n];
    // The same value given back is no change: an old plain text stays as it is stored.
    const next = JSON.stringify(v ?? null) === JSON.stringify(before[n] ?? null) ? v : partsOf(f, before[n], v);
    if (next !== v) { copy = copy || Object.assign({}, out); copy[n] = next; }
  });
  // A moment becomes a day when the change makes the whole day of it.
  Object.keys(fields).forEach(function (n) {
    const f = fields[n];
    if (f.type !== 'localtime' || !f.allDay || !(n in out || f.allDay in out)) return;
    const view = Object.assign({}, before, copy || out);
    const next = localAs(f, view[n], view);
    if (next !== view[n]) { copy = copy || Object.assign({}, out); copy[n] = next; }
  });
  return copy || out;
}

/** @param {ModelField} f @param {any} was @param {any} v */
function partsOf(f, was, v) {
  if (f.languages) return writeLang(f, was, v);
  if (f.many) { const all = manyOf(f, v); return all.length ? all : null; }
  if (f.numbers) return blank(v) || !Number.isFinite(Number(v)) ? v : Number(v);
  const inner = /** @type {Record<string, ModelField>} */ (f.fields);
  if (f.type === 'object') {
    if (!isObject(v)) return blank(v) ? null : v;
    const old = isObject(was) ? was : {};
    const next = Object.assign({}, old, given(inner, old, v));
    Object.keys(next).forEach(function (k) { if (next[k] == null) delete next[k]; });
    return emptyValue(f, next) && !Object.keys(next).some(function (k) { return !inner[k]; }) ? null : next;
  }
  if (!Array.isArray(v)) return blank(v) ? null : v;
  const lines = Array.isArray(was) ? was : [];
  return v.map(function (line, i) {
    if (!isObject(line)) return line;
    const old = f.ids === false ? lines[i] : lines.find(function (/** @type {any} */ l) { return isObject(l) && l.id != null && l.id === line.id; });
    const from = isObject(old) ? old : null;
    const next = given(inner, from, from ? line : withDefaults(inner, line));
    // A key the model does not name belongs to somebody else, so a line that is saved without it keeps it.
    Object.keys(from || {}).forEach(function (k) { if (!inner[k] && !(k in next)) next[k] = from[k]; });
    Object.keys(next).forEach(function (k) { if (next[k] == null) delete next[k]; });
    return f.ids === false || next.id != null ? next : Object.assign({ id: newId() }, next);
  });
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
  Object.keys(fields).forEach(function (n) {
    const f = fields[n];
    if (f.type !== 'object' || !f.fields || out[n] === null || !holds(f.when, out)) return;
    const inner = withDefaults(f.fields, out[n]);
    if (Object.keys(inner).length) out[n] = inner;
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
 * The values with "today" in a date field and "now" or "now+2h" in a datetime field written out, so an action
 * or a new record can say when it happened as data. @param {Record<string, ModelField>} fields @param {any} rec
 */
export function datedValues(fields, rec) {
  const out = Object.assign({}, rec);
  Object.keys(out).forEach(function (n) {
    const type = fields[n] && fields[n].type;
    if (type === 'date' && out[n] === 'today') out[n] = dayNow();
    else if (type === 'datetime') out[n] = momentWord(out[n]);
    else if (type === 'zone' && out[n] === 'here') out[n] = zoneHere();
    else if (type === 'month' && out[n] === 'today') out[n] = dayNow().slice(0, 7);
    else if (type === 'localtime' && out[n] === 'today') out[n] = dayNow();
    else if (type === 'object' && isObject(out[n])) out[n] = datedValues(/** @type {any} */ (fields[n].fields), out[n]);
    else if (type === 'lines' && Array.isArray(out[n])) out[n] = out[n].map(function (/** @type {any} */ l) { return isObject(l) ? datedValues(/** @type {any} */ (fields[n].fields), l) : l; });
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
    if (f.fields && out[name] !== undefined) out[name] = inside(f, out[name], toStored);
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

/** The values inside an object, or of each line, taken through `change`. @param {ModelField} f @param {any} v @param {(rec: any, fields: any) => any} change */
function inside(f, v, change) {
  if (f.type === 'object') return isObject(v) ? change(v, f.fields) : v;
  return Array.isArray(v) ? v.map(function (l) { return isObject(l) ? change(l, f.fields) : l; }) : v;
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
    if (f.fields && out[name] !== undefined) out[name] = inside(f, out[name], toView);
    // A choice of one that became a choice of several is read as a list of one.
    if (f.many && !blank(out[name]) && !Array.isArray(out[name])) out[name] = [out[name]];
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

const same = (/** @type {any} */ a, /** @type {any} */ b) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);

/**
 * What a person changed, to be put on the newest record: a form gives back every field it shows, and the ones
 * they left alone may have been changed on another device. The same holds for the parts of one field: one
 * language of a text, one value of an object, one key of a value the model does not declare. `lines` and
 * every other value go whole.
 * @param {Record<string, ModelField>} fields @param {any} shown  the record the person changed @param {any} rec  what they gave
 * @param {any} newest  the record as it is now @returns {any}
 */
export function changedOnly(fields, shown, rec, newest) {
  /** @type {any} */
  const out = {};
  Object.keys(rec).forEach(function (k) { if (!same(rec[k], shown[k])) out[k] = partsChanged(fields[k], shown[k], rec[k], newest[k]); });
  return out;
}

/** @param {ModelField|undefined} f @param {any} shown @param {any} v @param {any} newest */
function partsChanged(f, shown, v, newest) {
  if (!isObject(shown) || !isObject(v) || !isObject(newest)) return v;
  // given() puts these on the newest, and a part that is not named there stays.
  if (f && f.languages) return changedOnly({}, shown, v, newest);
  if (f) return f.type === 'object' ? changedOnly(/** @type {any} */ (f.fields), shown, v, newest) : v;
  const out = Object.assign({}, newest, changedOnly({}, shown, v, newest));
  Object.keys(shown).forEach(function (k) { if (v[k] == null) delete out[k]; });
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
    if (f.type === 'object' && isObject(out[n]) && isObject(whole[n])) out[n] = wholeMoney(/** @type {any} */ (f.fields), out[n], whole[n]);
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
  if (f.languages) return langText(f, v);
  if (f.many) {
    return manyOf(f, v).map(function (one) { const o = (f.options || []).find(function (x) { return x.value === one; }); return o ? o.label : String(one); }).join(', ');
  }
  const own = typeText(f, v);
  if (own !== null) return own;
  switch (f.type) {
    case 'object': return innerTexts(/** @type {any} */ (f.fields), v).join(', ');
    case 'lines': {
      const title = /** @type {any} */ (f.fields)[f.title || ''];
      return Array.isArray(v) ? v.map(function (l) { return isObject(l) && title ? plainText(title, l[title.name]) : ''; }).filter(Boolean).join(', ') : '';
    }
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
    // An agent is stored with whose it is, and read as "claude (alice)".
    case 'person': return String(v).split('@')[0].replace(/^([^#]+)#(.+)$/, '$1 ($2)');
    default: return typeof v === 'object' ? '' : String(v);
  }
}

/** The values of an object as texts, in the order of its fields; a yes or no is said with its name. @param {Record<string, ModelField>} fields @param {any} v */
function innerTexts(fields, v) {
  return Object.keys(fields).map(function (n) {
    const f = fields[n];
    if (!isObject(v) || !holds(f.when, v)) return '';
    if (f.type === 'yesno') return v[n] ? f.label : '';
    return plainText(f, v[n]);
  }).filter(Boolean);
}

/** What one inner field is called where the whole path is said: "Events 3, Date". @param {string} at @param {string} label */
const under = (at, label) => (label ? at + ', ' + label : at);

/** What is wrong inside an object or a line, at its path. @param {ModelField} f @param {any} v @returns {{ field: string, label: string, message: string }|null} */
function problemInside(f, v) {
  const inner = /** @type {any} */ (f.fields);
  if (f.type === 'object') {
    const wrong = isObject(v) ? problemOf(inner, v) : { field: '', label: '', message: say('required') };
    return wrong && { field: f.name + (wrong.field ? '.' + wrong.field : ''), label: under(f.label, wrong.label), message: wrong.message };
  }
  const lines = Array.isArray(v) ? v : [v];
  for (let i = 0; i < lines.length; i++) {
    const wrong = isObject(lines[i]) ? problemOf(inner, lines[i]) : { field: '', label: '', message: say('required') };
    if (wrong) return { field: f.name + '.' + i + (wrong.field ? '.' + wrong.field : ''), label: under(f.label + ' ' + (i + 1), wrong.label), message: wrong.message };
  }
  return null;
}

/** A day the calendar does not have, such as 2027-02-31, which a Date turns into the 3rd of March. @param {any} v */
const noSuchDay = (v) => typeof v === 'string' && /^\d{4}-\d{2}-\d{2}/.test(v) && !isDay(v.slice(0, 10));

/** The first thing wrong with a record, in the shape the kit's form places at its field, or null. */
export function problemOf(/** @type {Record<string, ModelField>} */ fields, /** @type {any} */ rec) {
  for (const name of Object.keys(fields)) {
    const f = fields[name];
    if (!holds(f.when, rec)) continue;
    const v = rec[name];
    /** @type {'required'|'choice'|'number'|'date'|'time'|'month'|'monthday'|'zone'|null} */
    let wrong = null;
    if (emptyValue(f, v)) wrong = f.required ? 'required' : null;
    else if (f.fields) {
      const inner = problemInside(f, v);
      if (inner) return inner;
    } else if (f.many) wrong = f.open || manyOf(f, v).every(function (x) { return (f.options || []).some(function (o) { return o.value === x; }); }) ? null : 'choice';
    else if (f.type === 'choice' && !f.open && !(f.options || []).some(function (o) { return o.value === v; })) wrong = 'choice';
    else if ((f.type === 'number' || f.type === 'money') && !(typeof v === 'number' && Number.isFinite(v)) && !(f.type === 'money' && isMinor(v))) wrong = 'number';
    else if ((f.type === 'date' || f.type === 'datetime') && (Number.isNaN(new Date(v).getTime()) || noSuchDay(v))) wrong = 'date';
    else wrong = typeWrong(f, v, rec);
    if (wrong) return { field: name, label: f.label, message: say(wrong) };
  }
  return null;
}

/**
 * The records in the order asked: a field's name, "-name" for the other way round, or a compare
 * function. A record with no value in the field comes last either way.
 * A ref is ordered by the name of the record it points at, which `nameOf` answers; a text in several
 * languages, several choices, lines and an object by what is shown of them.
 * @param {any[]} items @param {Record<string, ModelField>} fields @param {string|((a: any, b: any) => number)} sort
 * @param {(rec: any, name: string) => string} [nameOf]
 */
export function orderOf(items, fields, sort, nameOf) {
  if (typeof sort === 'function') return items.slice().sort(sort);
  const back = sort.charAt(0) === '-';
  const name = back ? sort.slice(1) : sort;
  const own = fieldAt(fields, name);
  if (!own && name !== 'id') throw new Error('The records cannot be sorted by "' + name + '": the model has no such field. It has: ' + Object.keys(fields).join(', '));
  const type = own && own.type;
  const named = nameOf && !!own && (type === 'ref' || !!own.languages || !!own.many || !!own.fields);
  // A day and a moment are written so that their text is already in order.
  const plain = type === 'date' || type === 'datetime' || type === 'localtime' || type === 'time' || type === 'month';
  const words = new Intl.Collator(heldLang() || undefined, { numeric: true });
  // Each record is read once: a sort compares every one of thousands more than ten times.
  return items.map(function (rec) { return { rec: rec, v: named ? nameOf(rec, name) : valueAt(rec, name) }; }).sort(function (a, b) {
    const x = a.v;
    const y = b.v;
    if (blank(x) || blank(y)) return (blank(x) ? 1 : 0) - (blank(y) ? 1 : 0);
    const n = typeof x === 'number' && typeof y === 'number' ? x - y
      : plain ? (String(x) < String(y) ? -1 : String(x) > String(y) ? 1 : 0) : words.compare(String(x), String(y));
    return back ? -n : n;
  }).map(function (one) { return one.rec; });
}
