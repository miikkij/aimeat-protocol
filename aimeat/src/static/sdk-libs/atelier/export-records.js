/**
 * @file atelier/export-records.js
 * @description Records out to a file the person keeps: a CSV a spreadsheet opens right, JSON, or contact
 *   cards. The headings are the fields' labels, and a record that another one points at is written by its name.
 *
 *   A FILE COMES BACK. The id is the last column of a CSV, so importer() finds the same records again in a
 *   file that was edited in a spreadsheet.
 *
 *   A TEXT IS NEVER A FORMULA. The datafile library puts an apostrophe before a text that begins with an
 *   equals, plus, minus or at sign, and the importer takes it away again. A plain number such as +358401234567 gets none.
 * @structure exportRecords(spec) → Promise<{ name, bytes, rows }>
 * @usage
 *   await AIMEAT.atelier.exportRecords({ from: seen, format: 'csv', fields: ['name', 'company', 'value'] });
 * @version-history
 *   v0.84.0 — 2026-12-26 — The newer types of field: a time, a month and a local time are written as they are stored, so the importer reads them.
 *   v0.83.0 — 2026-12-25 — Initial.
 */
import { saveCsv, saveJson, download, fileName, decimalComma } from '../datafile/write.js';
import { dayNow, toView } from '../data/model-fields.js';
import { toVcards } from './importer-files.js';

const two = (/** @type {number} */ n) => String(n).padStart(2, '0');

/** A moment on the person's own clock, in the form every spreadsheet reads as a date. @param {any} v */
function clock(v) {
  const d = new Date(v);
  if (Number.isNaN(d.getTime())) return String(v);
  return d.getFullYear() + '-' + two(d.getMonth() + 1) + '-' + two(d.getDate()) + ' ' + two(d.getHours()) + ':' + two(d.getMinutes()) + (d.getSeconds() ? ':' + two(d.getSeconds()) : '');
}

/** One field as a cell. @param {any} col @param {any} rec @param {string} name */
function cellOf(col, rec, name) {
  const f = col.fields[name];
  const v = rec[name];
  if (v === null || v === undefined || v === '') return null;
  if (f.type === 'number') return v;
  if (f.type === 'money') {
    if (typeof v !== 'object') return v;
    // An amount in another currency than the field's keeps its currency, or it would read as the field's.
    const n = toView({ v: v }, /** @type {any} */ ({ v: { type: 'money', currency: v.currency } })).v;
    return (decimalComma() ? String(n).replace('.', ',') : String(n)) + ' ' + v.currency;
  }
  if (f.type === 'date') return String(v).slice(0, 10);
  if (f.type === 'datetime') return clock(v);
  if (f.type === 'list') return [].concat(v).map(String).join('; ');
  if (f.type === 'localtime') return String(v).replace('T', ' ');
  if (f.many) return [].concat(v).map(function (one) { return col.text({ [name]: [one] }, name); }).join('; ');
  if (['picture', 'time', 'month', 'monthday', 'zone'].indexOf(f.type) >= 0) return String(v);
  return col.text(rec, name);
}

/** The texts of the fields a card names. @param {any} col @param {any} rec @param {any} names @returns {string[]} */
function texts(col, rec, names) {
  return [].concat(names || []).filter(function (n) { return col.fields[n]; }).flatMap(function (n) { return Array.isArray(rec[n]) ? rec[n].map(String) : [col.text(rec, n)]; })
    .map(function (/** @type {string} */ s) { return s.trim(); }).filter(Boolean);
}

/** The fields of a card when the app names none: by their types. @param {any} col */
function cardFields(col) {
  const of = function (/** @type {string} */ type) { return Object.keys(col.fields).filter(function (n) { return col.fields[n].type === type; }); };
  return { name: col.title, org: undefined, emails: of('email'), phones: of('phone'), note: undefined };
}

/**
 * Hand the person a file of the records.
 * @param {{
 *   from: any, format?: 'csv'|'json'|'vcard', fields?: string[], where?: any, sort?: any, name?: string,
 *   vcard?: { name: string|string[], org?: string, emails?: string|string[], phones?: string|string[], note?: string },
 * }} spec  `from` is a collection or a view of one, so what a filter leaves is what goes out. `where` and `sort`
 *   are as items() takes them. `fields` without a value are all but the pictures. `vcard` names the field, or
 *   several (first and last name), for each part of a card
 * @returns {Promise<{ name: string, bytes: number, rows: number }>}
 */
export async function exportRecords(spec) {
  const col = spec.from;
  const format = spec.format || 'csv';
  if (['csv', 'json', 'vcard'].indexOf(format) < 0) throw new Error('exportRecords: there is no format "' + format + '". It has csv, json and vcard.');
  const unknown = (spec.fields || []).filter(function (n) { return !col.fields[n]; });
  if (unknown.length) throw new Error('exportRecords: ' + col.name + ' has no field ' + unknown.join(', ') + '. It has: ' + Object.keys(col.fields).join(', '));
  const names = spec.fields || Object.keys(col.fields).filter(function (n) { return col.fields[n].type !== 'picture'; });
  // Without the records a ref points at, its column would be empty in the file with nothing to show why.
  const cols = [col].concat(Object.keys(col.fields).filter(function (n) { return col.fields[n].type === 'ref'; }).map(function (n) { return col.model[col.fields[n].to]; }));
  const late = cols.filter(function (c) { return c.state !== 'ready'; });
  if (late.length) await Promise.all(late.map(function (c) { return c.load(); }));
  const unread = late.find(function (c) { return c.state !== 'ready'; });
  if (unread) throw unread.error || new Error('exportRecords: the records of "' + unread.name + '" could not be read.');

  const recs = col.items({ where: spec.where, sort: spec.sort });
  const name = spec.name || (col.label || col.name) + '-' + dayNow();
  if (format === 'json') {
    const out = saveJson(recs.map(function (/** @type {any} */ r) {
      /** @type {any} */
      const one = { id: r.id };
      names.forEach(function (n) { if (r[n] !== undefined && r[n] !== null) one[n] = r[n]; });
      return one;
    }), { name: name });
    return { name: out.name, bytes: out.bytes, rows: recs.length };
  }
  if (format === 'vcard') {
    const by = Object.assign(cardFields(col), spec.vcard);
    const file = fileName(name, 'vcf');
    const bytes = download(toVcards(recs.map(function (/** @type {any} */ r) {
      return { name: texts(col, r, by.name).join(' '), org: texts(col, r, by.org).join(', '), emails: texts(col, r, by.emails), phones: texts(col, r, by.phones), note: texts(col, r, by.note).join('\n') };
    })), file, 'text/vcard;charset=utf-8');
    return { name: file, bytes: bytes, rows: recs.length };
  }
  const out = saveCsv(recs, {
    name: name,
    columns: names.map(function (n) { return { key: n, label: col.fields[n].label || n, value: function (/** @type {any} */ r) { return cellOf(col, r, n); } }; })
      .concat([{ key: 'id', label: 'id', value: function (/** @type {any} */ r) { return String(r.id); } }]),
  });
  return { name: out.name, bytes: out.bytes, rows: out.rows };
}
