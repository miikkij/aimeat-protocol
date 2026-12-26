/**
 * @file atelier/importer-map.js
 * @description Between a table read from a file and the records it becomes: which kind it is, which column
 *   goes to which field, and what each row will do (a new record, a change, nothing, or a refusal with its
 *   reason). No request and no page in it; the only thing read is what the collections already hold.
 *
 *   ONE PASS PER QUESTION. The records that are there are put in a map by their key once, and each row looks
 *   itself up, so 10 000 rows against 10 000 records are 20 000 steps.
 *
 *   A CHANGE IS ONLY WHAT THE FILE HOLDS. An empty cell leaves what the record has, and a row that says what
 *   the record already says changes nothing.
 * @structure kindsOf(kinds) · guessKind(table, kinds) · guessMap(table, kind) · settingsFor(table, kind, map) ·
 *   readBy(kind, settings) · fieldReport(table, kind, field, column, by) · plan({ table, kind, map, settings }) → Plan
 * @usage
 *   const kind = kinds[guessKind(table, kinds)];
 *   const plan = plan({ table, kind, map: guessMap(table, kind), settings: { twice: 'skip' } });
 * @version-history
 *   v0.84.0 — 2026-12-26 — Texts in several languages are compared as they read; lines and objects are not in a table.
 *   v0.83.0 — 2026-12-25 — Initial.
 */
import { nameOnly } from '../data/model-rules.js';
import { problemOf, words } from '../data/model-fields.js';
import { backTo, langText } from '../data/model-types.js';
import { decimalComma } from '../datafile/write.js';
import { calendar } from '../_core/format.js';
import { evidence, readCell, currencyIn } from './importer-values.js';
import { tm } from './importer-i18n.js';

/**
 * @typedef {object} ImportKind  one kind of record a file may hold
 * @property {any} from  the collection
 * @property {string} [label]
 * @property {string[]} [fields]  those offered; without it every field but the ones the app sets and the pictures
 * @property {Record<string, string[]>} [aliases]  field → other headings it is known by
 * @property {string|string[]|((rec: any) => any)} [key]  what makes two records the same one
 * @property {string[]} [make]  ref fields whose missing records the import makes
 * @property {Record<string, string>} [otherwise]  choice field → what it gets when the file's word is none of its choices
 * @property {(rec: any, row: Record<string, any>) => any} [prepare]  the record before it is checked; `row` is the file's own values by heading
 * @property {(recs: any[], by: any) => Promise<any>} [save]  answers `{ created, updated, skipped, failed: [{ line, message }], undo }`;
 *   with `dryRun: true` also `skips: [{ line, message? }]`, the rows it would leave out, which the preview then names
 * @property {boolean} [check]  ask `save` with `dryRun: true` for the preview
 * @property {number} [size]  how many records go to `save` in one call; all of them without it
 * @property {boolean} [vcard]  contact cards are this kind
 *
 * @typedef {{ decimal?: ','|'.', dates?: 'dmy'|'mdy', currency?: string, twice?: 'skip'|'update'|'new' }} ImportSettings
 *   `currency` is a code, or `column` for the file's own currency column
 * @typedef {Record<string, number>} FieldMap  field → the number of its column, -1 for none
 * @typedef {{ line: number, state: 'new'|'update'|'skip'|'invalid', rec: any, id?: string, change?: any, before?: any, names: Record<string, string>, reason: string }} PlannedRow
 *   `rec` is the record as it will be, `change` what an update sends, `before` what those fields held, and `names`
 *   the records it points at that the import makes first
 * @typedef {{ rows: PlannedRow[], counts: { new: number, update: number, skip: number, invalid: number },
 *   missing: { field: string, label: string, name: string, rows: number }[], makes: { field: string, label: string, name: string }[] }} Plan
 */

/** More steps than this and an app's rule is asked at the save alone: it reads every record for each row. */
const RULE_STEPS = 200000;
/** The words a column of a type is known by in the three languages, whatever the field is called. */
const TYPE_WORDS = {
  email: ['email', 'emailaddress', 'mail', 'sahkoposti', 'sahkopostiosoite', 'correo', 'correoelectronico'],
  phone: ['phone', 'phonenumber', 'telephone', 'tel', 'mobile', 'gsm', 'puhelin', 'puhelinnumero', 'matkapuhelin', 'telefono', 'movil'],
  url: ['website', 'web', 'url', 'homepage', 'www', 'verkkosivu', 'verkkosivusto', 'kotisivu', 'sitioweb'],
};
/** What a contact card's own column goes to beside the type: words a field for it is called by. */
const CARD_WORDS = {
  org: ['org', 'organization', 'organisation', 'company', 'employer', 'customer', 'account', 'yritys', 'organisaatio', 'asiakas', 'empresa', 'organizacion'],
  title: ['title', 'jobtitle', 'role', 'position', 'titteli', 'tehtava', 'rooli', 'cargo'],
  note: ['note', 'notes', 'comment', 'comments', 'description', 'muistiinpano', 'muistiinpanot', 'lisatiedot', 'huomautus', 'nota', 'notas'],
  given: ['firstname', 'givenname', 'etunimi', 'nombre'], family: ['lastname', 'surname', 'familyname', 'sukunimi', 'apellido', 'apellidos'],
  address: ['address', 'osoite', 'direccion'], birthday: ['birthday', 'dateofbirth', 'born', 'syntymaaika', 'syntymapaiva', 'nacimiento'], categories: ['tags', 'groups', 'tunnisteet', 'ryhmat', 'etiquetas'],
};
const CURRENCY_WORDS = ['currency', 'currencycode', 'valuutta', 'moneda', 'divisa'];
/** A match by the name, a label or an alias; by the type; and the least a part of a word gives. */
const SAME = 200;
const LIKELY = 100;
const PART = 10;

const blank = (/** @type {any} */ v) => v === null || v === undefined || (typeof v === 'string' && !v.trim()) || (Array.isArray(v) && !v.length);

/** A heading without case, accents, spaces and marks: "E-mail address" is "emailaddress". @param {any} s */
const bare = (s) => String(s).normalize('NFKD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');

/** @param {any} kinds  a collection, a kind, or a list of them @returns {ImportKind[]} */
export function kindsOf(kinds) {
  return [].concat(kinds || []).map(function (/** @type {any} */ k) { return k.from ? k : { from: k }; });
}

/** @param {ImportKind} kind */
export const labelOf = (kind) => words(kind.label) || kind.from.label || kind.from.name;

/** What one cell cannot hold: a stored file, a list and an object. */
const NO_CELL = ['picture', 'lines', 'object'];

/** The fields an import may fill. @param {ImportKind} kind @returns {string[]} */
export function fieldsOf(kind) {
  const all = kind.from.fields;
  if (!kind.fields) return Object.keys(all).filter(function (n) { return !all[n].readonly && NO_CELL.indexOf(all[n].type) < 0; });
  return kind.fields.filter(function (n) {
    if (all[n] && NO_CELL.indexOf(all[n].type) < 0) return true;
    console.warn('aimeat-atelier: the importer cannot fill "' + n + '": ' + (all[n] ? 'a ' + all[n].type + ' is not in a table' : kind.from.name + ' has no such field'));
    return false;
  });
}

/** Every text of a label that is one text or one per language. @param {any} label @returns {string[]} */
const everyLanguage = (label) => (label && typeof label === 'object' ? Object.values(label).filter(function (v) { return typeof v === 'string'; }) : label ? [String(label)] : []);

/** What each field may be called, once per kind. @param {ImportKind} kind */
function callsOf(kind) {
  const raw = kind.from.raw.fields;
  return fieldsOf(kind).map(function (name) {
    const own = kind.aliases && Object.hasOwn(kind.aliases, name) ? kind.aliases[name] : [];
    const said = [name, raw[name].was].concat(everyLanguage(raw[name].label), own).filter(Boolean).map(bare).filter(Boolean);
    return { name: name, type: raw[name].type, title: name === kind.from.title, said: said };
  });
}

/** How well a column fits a field, 0 for not at all. @param {import('./importer-files.js').TableColumn} column @param {ReturnType<typeof callsOf>[0]} f */
function fit(column, f) {
  const is = bare(column.name);
  const first = !column.nth || column.nth === 1 ? 1 : 0;
  if (is && f.said.indexOf(is) >= 0) return SAME;
  if (column.means) {
    if (column.means === f.type) return LIKELY + first;
    if (column.means === 'name') return f.title ? LIKELY : 0;
    const known = /** @type {any} */ (CARD_WORDS)[column.means];
    return known && f.said.some(function (s) { return known.indexOf(s) >= 0; }) ? LIKELY : 0;
  }
  const typed = /** @type {any} */ (TYPE_WORDS)[f.type];
  if (typed && typed.indexOf(is) >= 0) return LIKELY;
  // A longer common part is a better sign: "Company name" is the company before it is the name.
  return f.said.reduce(function (most, s) {
    const short = s.length < is.length ? s : is;
    const long = s.length < is.length ? is : s;
    return short.length >= 4 && long.indexOf(short) >= 0 ? Math.max(most, PART + Math.min(short.length, 50)) : most;
  }, 0);
}

/** The best pairs first, each column and each field once. @param {import('./importer-files.js').Table} table @param {ImportKind} kind */
function pairs(table, kind) {
  /** @type {{ field: string, column: number, fits: number }[]} */
  const all = [];
  callsOf(kind).forEach(function (f) { table.columns.forEach(function (c, i) { const fits = fit(c, f); if (fits) all.push({ field: f.name, column: i, fits: fits }); }); });
  const fields = new Set();
  const columns = new Set();
  return all.sort(function (a, b) { return b.fits - a.fits; }).filter(function (p) {
    if (fields.has(p.field) || columns.has(p.column)) return false;
    fields.add(p.field);
    columns.add(p.column);
    return true;
  });
}

/** Whether a kind can take contact cards. @param {ImportKind} kind @param {ImportKind[]} kinds */
export function takesCards(kind, kinds) {
  if (kinds.some(function (k) { return k.vcard; })) return !!kind.vcard;
  return Object.values(kind.from.fields).some(function (/** @type {any} */ f) { return f.type === 'email' || f.type === 'phone'; });
}

/** The number of the kind the headings fit best. @param {import('./importer-files.js').Table} table @param {ImportKind[]} kinds @returns {number} */
export function guessKind(table, kinds) {
  let best = 0;
  let most = -Infinity;
  kinds.forEach(function (kind, i) {
    const found = pairs(table, kind);
    const has = new Set(found.map(function (p) { return p.field; }));
    const lacks = fieldsOf(kind).filter(function (n) { return kind.from.fields[n].required && !has.has(n); }).length;
    const points = found.reduce(function (sum, p) { return sum + p.fits; }, 0) - lacks * SAME + (table.kind === 'vcard' && takesCards(kind, kinds) ? 1e6 : 0);
    if (points > most) { most = points; best = i; }
  });
  return best;
}

/** @param {import('./importer-files.js').Table} table @param {ImportKind} kind @returns {FieldMap} */
export function guessMap(table, kind) {
  /** @type {FieldMap} */
  const out = {};
  fieldsOf(kind).forEach(function (n) { out[n] = -1; });
  pairs(table, kind).forEach(function (p) { out[p.field] = p.column; });
  return out;
}

/** The column with the ids an export wrote, or -1. @param {import('./importer-files.js').Table} table */
const idColumn = (table) => table.columns.findIndex(function (c) { return bare(c.name) === 'id'; });

/** The currency column when no field uses it, or -1. @param {import('./importer-files.js').Table} table @param {FieldMap} map */
function currencyColumn(table, map) {
  const used = new Set(Object.values(map));
  return table.columns.findIndex(function (c, i) { return !used.has(i) && CURRENCY_WORDS.indexOf(bare(c.name)) >= 0; });
}

/**
 * What the values do not settle by themselves, so the person is asked, and what stands until they answer.
 * @param {import('./importer-files.js').Table} table @param {ImportKind} kind @param {FieldMap} map @param {string} [currency]
 */
export function settingsFor(table, kind, map, currency) {
  const fields = kind.from.fields;
  const mapped = Object.keys(map).filter(function (n) { return map[n] >= 0; });
  const valuesOf = function (/** @type {string[]} */ types) {
    return mapped.filter(function (n) { return types.indexOf(fields[n].type) >= 0; }).flatMap(function (n) { return table.rows.map(function (r) { return r.cells[map[n]]; }); });
  };
  const amounts = valuesOf(['money']);
  const seen = evidence(amounts.concat(valuesOf(['number'])), valuesOf(['date', 'datetime']), table.separator);
  const monies = mapped.filter(function (n) { return fields[n].type === 'money'; });
  const own = monies.length ? fields[monies[0]].currency : '';
  const column = monies.length ? currencyColumn(table, map) : -1;
  const without = amounts.some(function (v) { return !blank(v) && (typeof v === 'number' || currencyIn(String(v), [own]) === ''); });
  // A person who writes 24.12. or 24/12 reads the day first; the one place that shows it is how they write a date.
  const dayFirst = !/^12/.test(calendar('2026-12-24'));
  return {
    decimal: { asks: seen.decimal.asks, value: seen.decimal.says || /** @type {','|'.'} */ (decimalComma() ? ',' : '.') },
    dates: { asks: seen.dates.asks, value: seen.dates.says || /** @type {'dmy'|'mdy'} */ (dayFirst ? 'dmy' : 'mdy') },
    currency: {
      asks: without && (column >= 0 || monies.some(function (n) { return fields[n].minor; })),
      value: column >= 0 ? 'column' : currency || own, column: column >= 0, own: own,
    },
    twice: { asks: !!kind.key || idColumn(table) >= 0, value: /** @type {'skip'} */ ('skip') },
  };
}

/** Whether the kind lets the import make the records a ref field names. @param {ImportKind} kind @param {string} field */
const makes = (kind, field) => (kind.make || []).some(function (m) { return m === field || m === kind.from.fields[field].to; });

/** What the names in the cells mean, read once for the file. @param {ImportKind} kind @param {ImportSettings} settings @returns {import('./importer-values.js').ReadBy} */
export function readBy(kind, settings) {
  const col = kind.from;
  /** @type {Record<string, Map<string, string>>} */
  const options = {};
  /** @type {Record<string, Map<string, string>>} */
  const refs = {};
  fieldsOf(kind).forEach(function (n) {
    const f = col.fields[n];
    if (f.type === 'choice') {
      const raw = col.raw.fields[n].options;
      const map = options[n] = new Map();
      const put = function (/** @type {any} */ word, /** @type {string} */ value) { const w = nameOnly(word); if (w && !map.has(w)) map.set(w, value); };
      f.options.forEach(function (/** @type {any} */ o) { put(o.value, o.value); });
      f.options.forEach(function (/** @type {any} */ o) {
        const own = Array.isArray(raw) ? raw.find(function (/** @type {any} */ r) { return r && typeof r === 'object' && String(r.value) === String(o.value); })
          : raw && typeof raw === 'object' && Object.hasOwn(raw, o.value) ? raw[o.value] : null;
        [o.label].concat(everyLanguage(own && own.label !== undefined ? own.label : own)).forEach(function (w) { put(w, o.value); });
      });
    }
    if (f.type === 'ref') {
      const to = col.model[f.to];
      const map = refs[n] = new Map();
      to.items().forEach(function (/** @type {any} */ r) {
        const name = nameOnly(to.text(r, to.title));
        map.set(String(r.id), String(r.id));
        if (name && !map.has(name)) map.set(name, String(r.id));
      });
    }
  });
  return { decimal: settings.decimal || '.', dates: settings.dates || 'dmy', currency: settings.currency === 'column' ? undefined : settings.currency, options: options, refs: refs };
}

/** A cell as its field stores it, with the kind's own answer for a word that is no choice. @param {ImportKind} kind @param {string} field @param {any} raw @param {import('./importer-values.js').ReadBy} by @returns {import('./importer-values.js').Cell} */
function cellOf(kind, field, raw, by) {
  const cell = readCell(kind.from.fields[field], raw, by);
  return cell.error === 'choice' && kind.otherwise && Object.hasOwn(kind.otherwise, field) ? { value: kind.otherwise[field] } : cell;
}

/** Why a cell was not read, for a person. @param {import('./importer-values.js').Cell} cell @param {string} label */
export const cellSays = (cell, label) => label + ': ' + tm('cell.' + cell.error, cell.vars);

/**
 * How one column reads as one field: the first value as it stands, as it is read, and how many do not fit.
 * @param {import('./importer-files.js').Table} table @param {ImportKind} kind @param {string} field @param {number} column
 * @param {import('./importer-values.js').ReadBy} by
 */
export function fieldReport(table, kind, field, column, by) {
  const out = { filled: 0, bad: 0, example: '', shown: '', says: '' };
  if (column < 0) return out;
  table.rows.forEach(function (row) {
    const raw = row.cells[column];
    if (blank(raw)) return;
    out.filled++;
    const cell = cellOf(kind, field, raw, by);
    if (cell.error) { out.bad++; if (!out.says) out.says = tm('cell.' + cell.error, cell.vars); return; }
    if (out.example) return;
    out.example = typeof raw === 'object' ? [].concat(raw).map(String).join(', ') : String(raw);
    out.shown = cell.unknown !== undefined ? cell.unknown : kind.from.text({ [field]: cell.value }, field);
  });
  return out;
}

/** Whether a field already holds the value. A time in a file has no milliseconds. @param {any} f @param {any} a @param {any} b */
function same(f, a, b) {
  // What another language stands in for is no value of its own, so a file with it changes nothing.
  if (f.languages && typeof a === 'string') return a === langText(f, b);
  if (f.type === 'datetime' && a && b) return Math.floor(new Date(a).getTime() / 1000) === Math.floor(new Date(b).getTime() / 1000);
  return JSON.stringify(blank(a) ? null : a) === JSON.stringify(blank(b) ? null : b);
}

/** The key of a record as one text, or '' when it has none. @param {ImportKind} kind @returns {(rec: any) => string} */
function keyOf(kind) {
  const key = kind.key;
  if (!key) return function () { return ''; };
  if (typeof key === 'function') return function (rec) { const k = key(rec); return blank(k) ? '' : nameOnly(k); };
  const names = /** @type {string[]} */ ([]).concat(key);
  return function (rec) {
    const parts = names.map(function (n) { const f = kind.from.fields[n]; return nameOnly(f && f.languages ? langText(f, rec[n]) : rec[n]); });
    return parts.some(Boolean) ? parts.join('\n') : '';
  };
}

/** The file's own values by heading. It has no prototype, so a heading such as "constructor" is only a name. @param {import('./importer-files.js').Table} table @param {any[]} cells */
function rowOf(table, cells) {
  const out = Object.create(null);
  table.columns.forEach(function (c, i) { out[c.name] = cells[i]; });
  return out;
}

/**
 * What every row of the file will do. The collections it reads must be ready.
 * @param {{ table: import('./importer-files.js').Table, kind: ImportKind, map: FieldMap, settings: ImportSettings }} spec
 * @returns {Plan}
 */
export function plan(spec) {
  const { table, kind, map, settings } = spec;
  const col = kind.from;
  const fields = col.fields;
  const mapped = fieldsOf(kind).filter(function (n) { return map[n] >= 0; });
  const by = readBy(kind, settings);
  const id = idColumn(table);
  const currency = settings.currency === 'column' ? currencyColumn(table, map) : -1;
  const key = keyOf(kind);
  const twice = settings.twice || 'skip';

  // Other people's records of a public kind are listed too, and are not this person's to change.
  const there = col.items().filter(function (/** @type {any} */ r) { return col.owns(r); });
  const byKey = new Map();
  const byId = new Map();
  there.forEach(function (/** @type {any} */ r) {
    byId.set(String(r.id), r);
    const k = key(r);
    if (k && !byKey.has(k)) byKey.set(k, r);
  });
  const light = !!col.asks && there.length * table.rows.length > RULE_STEPS;
  /** @type {(rec: any) => any} */
  const check = function (rec) { return light ? problemOf(fields, rec) : col.check(rec); };

  /** The first line of each record of the file. @type {Map<string, number>} */
  const lines = new Map();
  /** @type {Map<string, any>} */
  const missing = new Map();
  /** @type {Map<string, { field: string, label: string, name: string, wrong: string }>} */
  const made = new Map();

  /** @param {string} field @param {string} name  the reason it cannot be made, or '' */
  const toMake = function (field, name) {
    const to = col.model[fields[field].to];
    const at = to.name + '\n' + nameOnly(name);
    if (!made.has(at)) {
      const wrong = to.check(to.fresh({ [to.title]: name }));
      made.set(at, { field: field, label: to.label, name: name, wrong: wrong ? tm('makeFails', { what: to.label, name: name, why: wrong.label + ': ' + wrong.message }) : '' });
    }
    return /** @type {{ wrong: string }} */ (made.get(at)).wrong;
  };

  const rows = table.rows.map(function (row) {
    /** @type {string[]} */
    const wrong = row.wrong ? [row.wrong] : [];
    /** @type {any} */
    let rec = {};
    /** @type {Record<string, string>} */
    const names = {};
    const own = currency >= 0 && !blank(row.cells[currency]) ? Object.assign({}, by, { currency: String(row.cells[currency]).trim().toUpperCase() }) : by;
    mapped.forEach(function (n) {
      const cell = cellOf(kind, n, row.cells[map[n]], own);
      if (cell.error) wrong.push(cellSays(cell, fields[n].label));
      else if (cell.unknown !== undefined) {
        if (makes(kind, n)) {
          const why = toMake(n, cell.unknown);
          if (why) wrong.push(why);
          // Stands for the record that is not made yet, so two rows of one new company have one key.
          rec[n] = 'new:' + nameOnly(cell.unknown);
          names[n] = cell.unknown;
        } else {
          const at = n + '\n' + nameOnly(cell.unknown);
          const known = missing.get(at) || { field: n, label: fields[n].label, name: cell.unknown, rows: 0 };
          known.rows++;
          missing.set(at, known);
          if (fields[n].required) wrong.push(fields[n].label + ': ' + tm('noSuch', { name: cell.unknown }));
        }
      } else if (!blank(cell.value)) rec[n] = cell.value;
    });
    /** @type {PlannedRow} */
    const out = { line: row.line, state: 'invalid', rec: rec, names: names, reason: '' };
    if (kind.prepare && !wrong.length) {
      try { rec = out.rec = kind.prepare(rec, rowOf(table, row.cells)) || rec; } catch (e) { wrong.push(/** @type {Error} */ (e).message || String(e)); }
    }
    if (wrong.length) { out.reason = wrong.join(' '); return out; }

    const k = key(rec);
    const old = (id >= 0 && !blank(row.cells[id]) && byId.get(String(row.cells[id]).trim())) || (k && byKey.get(k)) || null;
    const marks = [k && 'key\n' + k, old && 'id\n' + old.id].filter(Boolean);
    const before = marks.map(function (m) { return lines.get(m); }).find(function (l) { return l !== undefined; });
    if (before !== undefined) { out.state = 'skip'; out.reason = tm('sameLine', { line: before }); return out; }
    const mark = function () { marks.forEach(function (m) { lines.set(m, row.line); }); };
    if (old && twice === 'skip') { mark(); out.state = 'skip'; out.id = String(old.id); out.reason = tm('isThere'); return out; }
    if (old && twice === 'update') {
      const change = {};
      const held = {};
      Object.keys(rec).forEach(function (n) {
        if (n === 'id' || (fields[n] ? same(fields[n], rec[n], old[n]) : JSON.stringify(rec[n]) === JSON.stringify(old[n]))) return;
        change[n] = rec[n];
        held[n] = backTo(fields[n], old[n]);
      });
      out.id = String(old.id);
      if (!Object.keys(change).length) { mark(); out.state = 'skip'; out.reason = tm('noChange'); return out; }
      out.rec = Object.assign({}, old, rec, { id: old.id });
      out.change = change;
      out.before = held;
    } else out.rec = col.fresh(rec);
    const bad = check(out.rec);
    if (bad) { out.id = undefined; out.reason = (bad.label ? bad.label + ': ' : '') + bad.message; return out; }
    // Only a row that will be stored counts as the first one: after an invalid row the next takes its place.
    mark();
    out.state = out.change ? 'update' : 'new';
    return out;
  });

  const counts = { new: 0, update: 0, skip: 0, invalid: 0 };
  rows.forEach(function (r) { counts[r.state]++; });
  return {
    rows: rows, counts: counts, missing: Array.from(missing.values()),
    makes: neededMakes(col, rows, Array.from(made.values()).map(function (m) { return { field: m.field, label: m.label, name: m.name }; })),
  };
}

/** Of the records an import would make first, those that a row that goes in points at. @param {any} col @param {PlannedRow[]} rows @param {Plan['makes']} list @returns {Plan['makes']} */
export function neededMakes(col, rows, list) {
  const at = function (/** @type {string} */ field, /** @type {string} */ name) { return col.fields[field].to + '\n' + nameOnly(name); };
  const used = new Set();
  rows.forEach(function (r) {
    if (r.state === 'new' || r.state === 'update') Object.keys(r.names).forEach(function (n) { used.add(at(n, r.names[n])); });
  });
  return list.filter(function (m) { return used.has(at(m.field, m.name)); });
}

/** One field of a planned row as a person reads it; a record that is made first has its name already. @param {ImportKind} kind @param {PlannedRow} row @param {string} field @returns {string} */
export function plannedText(kind, row, field) {
  return Object.hasOwn(row.names, field) ? row.names[field] : kind.from.text(row.rec, field);
}
