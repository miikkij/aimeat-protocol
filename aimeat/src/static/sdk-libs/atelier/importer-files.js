/**
 * @file atelier/importer-files.js
 * @description The files the importer reads, each as one table: named columns and rows with the line number
 *   the person sees. CSV and JSON are read by the datafile library; an Excel workbook (.xlsx, its first
 *   visible sheet) and contact cards (vCard 2.1, 3.0 and 4.0) are read here. Also writes vCard 3.0.
 *
 *   A FILE IS UNTRUSTED. Nothing in it is run or drawn as HTML. An XML document type is not read, so an
 *   entity cannot grow, and the parts of a workbook may unpack to 100 MB together and no more: a file of
 *   some kilobytes can else fill the memory. The unpacked size is counted while it is read, because the
 *   size a file states can be false.
 *
 *   A cell formatted as a date is a number in a workbook, so the formats are read too. A date is answered
 *   as "2026-12-24" or "2026-12-24T09:30", with no time zone, as the sheet shows it.
 * @structure MAX_BYTES · MAX_ROWS · FileRefused · readTable(input, takes) · readXlsx(bytes) · readVcards(text) · toVcards(cards)
 * @usage
 *   const table = await readTable({ file });
 *   table.columns[0].name; table.rows[0].line; table.rows[0].cells[0];
 * @version-history
 *   v0.83.0 — 2026-12-25 — Initial.
 */
import { decode, parse } from '../datafile/read.js';
import { csvRecords, stripBom } from '../_core/csv.js';

export const MAX_BYTES = 20e6;
export const MAX_ROWS = 10000;
const MAX_COLUMNS = 500;
const MAX_INFLATED = 100 * 1024 * 1024;
/** How many rows from the top may stand above the headings of a sheet. */
const LOOKED_FOR_HEADINGS = 10;

/**
 * @typedef {{ name: string, means?: string, nth?: number }} TableColumn  `means` is what a contact card calls it
 * @typedef {{ line: number, cells: any[], wrong?: string }} TableRow  `wrong` says why the row cannot be read
 * @typedef {{ kind: 'csv'|'json'|'xlsx'|'vcard', name: string, separator: string|null, columns: TableColumn[], rows: TableRow[] }} Table
 */

/** A file that is not read. `code` names the sentence in importer-i18n.js, and `vars` fills it. */
export class FileRefused extends Error {
  /** @param {string} code @param {Record<string, any>} [vars] */
  constructor(code, vars) { super(code); this.code = code; this.vars = vars || {}; }
}

const blank = (/** @type {any} */ v) => v === null || v === undefined || v === '';

/** The letters a spreadsheet gives a column: 0 is A, 26 is AA. @param {number} i @returns {string} */
function letters(i) {
  let out = '';
  for (let n = i + 1; n > 0; n = Math.floor((n - 1) / 26)) out = String.fromCharCode(65 + ((n - 1) % 26)) + out;
  return out;
}

/** Each heading once: a repeated one gets _2, as the CSV reader names it. @param {string[]} names */
function apart(names) {
  const seen = new Map();
  return names.map(function (name) {
    const n = (seen.get(name) || 0) + 1;
    seen.set(name, n);
    return n > 1 ? name + '_' + n : name;
  });
}

/* ── The zip a workbook is ───────────────────────────────────────────────────────────────── */

/** @param {Uint8Array} data @param {{ left: number }} budget  the bytes the whole file may still unpack to */
async function inflate(data, budget) {
  if (typeof DecompressionStream === 'undefined') throw new FileRefused('noUnzip');
  const stream = new Blob([/** @type {any} */ (data)]).stream().pipeThrough(new DecompressionStream('deflate-raw'));
  const reader = stream.getReader();
  const pieces = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.length;
    budget.left -= value.length;
    if (budget.left < 0) {
      reader.cancel().catch(function (e) { console.warn('[atelier] importer: the unpacking did not stop cleanly', e); });
      throw new FileRefused('tooLarge');
    }
    pieces.push(value);
  }
  const out = new Uint8Array(size);
  let at = 0;
  pieces.forEach(function (p) { out.set(p, at); at += p.length; });
  return out;
}

/** The parts of a zip by name in small letters, read from its directory. @param {Uint8Array} bytes */
function openZip(bytes) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let end = bytes.length - 22;
  const stop = Math.max(0, end - 65535);
  while (end >= stop && view.getUint32(end, true) !== 0x06054b50) end--;
  if (end < stop) throw new FileRefused('badXlsx');
  /** @type {Map<string, { at: number, size: number, method: number, locked: boolean }>} */
  const parts = new Map();
  let at = view.getUint32(end + 16, true);
  for (let n = view.getUint16(end + 10, true); n > 0 && view.getUint32(at, true) === 0x02014b50; n--) {
    const long = view.getUint16(at + 28, true);
    const name = new TextDecoder().decode(bytes.subarray(at + 46, at + 46 + long));
    parts.set(name.toLowerCase(), {
      at: view.getUint32(at + 42, true), size: view.getUint32(at + 20, true), method: view.getUint16(at + 10, true), locked: !!(view.getUint16(at + 8, true) & 1),
    });
    at += 46 + long + view.getUint16(at + 30, true) + view.getUint16(at + 32, true);
  }
  const budget = { left: MAX_INFLATED };
  /** The text of one part, or null when the zip has none of that name. @param {string} name @returns {Promise<string|null>} */
  return async function (name) {
    const part = parts.get(name.toLowerCase());
    if (!part) return null;
    if (part.locked || (part.method !== 0 && part.method !== 8)) throw new FileRefused('badXlsx');
    const from = part.at + 30 + view.getUint16(part.at + 26, true) + view.getUint16(part.at + 28, true);
    const data = bytes.subarray(from, from + part.size);
    return decode(part.method === 0 ? data : await inflate(data, budget)).text;
  };
}

/* ── The XML in it ───────────────────────────────────────────────────────────────────────── */

const NAMED = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };

/** @param {string} s */
function plain(s) {
  if (s.indexOf('&') < 0) return s;
  return s.replace(/&(#x[0-9a-f]{1,6}|#\d{1,7}|[a-z]{2,4});/gi, function (whole, what) {
    if (what.charAt(0) !== '#') return Object.hasOwn(NAMED, what) ? /** @type {any} */ (NAMED)[what] : whole;
    const code = /^#x/i.test(what) ? parseInt(what.slice(2), 16) : parseInt(what.slice(1), 10);
    return code <= 0x10FFFF ? String.fromCodePoint(code) : '';
  });
}

/** @param {string} text  what stands in a tag after its name @returns {Record<string, string>} */
function attributes(text) {
  /** @type {Record<string, string>} */
  const out = Object.create(null);
  for (const m of text.slice(0, 4000).matchAll(/([\w.-]{1,60})=(?:"([^"]*)"|'([^']*)')/g)) out[m[1]] = plain(m[2] === undefined ? m[3] : m[2]);
  return out;
}

/**
 * Every tag and text of an XML part in order, without building a tree: a sheet of 10 000 rows is one pass.
 * A name comes without its namespace. `open` may answer true to stop.
 * @param {string} xml
 * @param {{ open?: (name: string, attrs: () => Record<string, string>) => any, close?: (name: string) => void, text?: (s: string) => void }} on
 */
function walk(xml, on) {
  let at = 0;
  while (at < xml.length) {
    const lt = xml.indexOf('<', at);
    if (lt < 0) return;
    if (lt > at && on.text) on.text(plain(xml.slice(at, lt)));
    const next = xml.charAt(lt + 1);
    if (next === '!' || next === '?') {
      const wide = xml.startsWith('<!--', lt) ? '-->' : xml.startsWith('<![CDATA[', lt) ? ']]>' : '>';
      const over = xml.indexOf(wide, lt);
      if (over < 0) return;
      if (wide === ']]>' && on.text) on.text(xml.slice(lt + 9, over));
      at = over + wide.length;
      continue;
    }
    let gt = lt + 1;
    for (let quote = ''; gt < xml.length; gt++) {
      const ch = xml.charAt(gt);
      if (quote) { if (ch === quote) quote = ''; } else if (ch === '"' || ch === "'") quote = ch; else if (ch === '>') break;
    }
    if (gt >= xml.length) return;
    const closing = next === '/';
    const alone = xml.charAt(gt - 1) === '/';
    const inner = xml.slice(lt + (closing ? 2 : 1), alone ? gt - 1 : gt);
    const cut = inner.search(/\s/);
    const name = (cut < 0 ? inner : inner.slice(0, cut)).replace(/^.*:/, '');
    if (!closing && on.open && on.open(name, function () { return cut < 0 ? {} : attributes(inner.slice(cut)); }) === true) return;
    if ((closing || alone) && on.close) on.close(name);
    at = gt + 1;
  }
}

/** The texts of the workbook that its cells name by number. @param {string|null} xml @returns {string[]} */
function sharedTexts(xml) {
  /** @type {string[]} */
  const out = [];
  let held = '';
  let reading = false;
  let sound = false;
  if (xml) walk(xml, {
    open: function (n) { if (n === 'si') held = ''; else if (n === 'rPh') sound = true; else if (n === 't') reading = !sound; },
    text: function (s) { if (reading) held += s; },
    close: function (n) { if (n === 't') reading = false; else if (n === 'rPh') sound = false; else if (n === 'si') out.push(tidy(held)); },
  });
  return out;
}

/** Excel writes a control character in a text as _x000D_. @param {string} s */
function tidy(s) {
  return s.replace(/_x([0-9A-Fa-f]{4})_/g, function (_w, hex) { return String.fromCharCode(parseInt(hex, 16)); }).replace(/\r\n?/g, '\n');
}

/** Whether a number format shows a day, a time or both. @param {number} id @param {string} [code] @returns {'date'|'time'|'datetime'|null} */
function dateFormat(id, code) {
  if (code === undefined) {
    if (id === 22) return 'datetime';
    if ((id >= 14 && id <= 17) || (id >= 27 && id <= 31) || id === 36 || (id >= 50 && id <= 58)) return 'date';
    return (id >= 18 && id <= 21) || (id >= 32 && id <= 35) || (id >= 45 && id <= 47) ? 'time' : null;
  }
  const bare = code.replace(/"[^"]*"/g, '').replace(/[\\_*]./g, '').replace(/\[(?![hms]+\])[^\]]*\]/gi, '').split(';')[0];
  if (/general/i.test(bare)) return null;
  const day = /[yd]/i.test(bare) || (/m/i.test(bare) && !/[hs]/i.test(bare));
  const time = /[hs]/i.test(bare);
  return day && time ? 'datetime' : day ? 'date' : time ? 'time' : null;
}

/** What the style of each number shows: the position is the `s` of a cell. @param {string|null} xml */
function dateStyles(xml) {
  /** @type {Map<number, string>} */
  const own = new Map();
  /** @type {('date'|'time'|'datetime'|null)[]} */
  const out = [];
  let inside = false;
  if (xml) walk(xml, {
    open: function (n, attrs) {
      if (n === 'numFmt') { const a = attrs(); own.set(Number(a.numFmtId), a.formatCode || ''); }
      else if (n === 'cellXfs') inside = true;
      else if (n === 'xf' && inside) { const id = Number(attrs().numFmtId || 0); out.push(dateFormat(id, own.get(id))); }
    },
    close: function (n) { if (n === 'cellXfs') inside = false; },
  });
  return out;
}

const two = (/** @type {number} */ n) => String(n).padStart(2, '0');

/** A day number of a sheet as the sheet shows it. @param {number} n @param {'date'|'time'|'datetime'} shows @param {boolean} from1904 @returns {string|number} */
function dayText(n, shows, from1904) {
  let day = Math.floor(n);
  let secs = Math.round((n - day) * 86400);
  if (secs === 86400) { day += 1; secs = 0; }
  const time = two(Math.floor(secs / 3600)) + ':' + two(Math.floor(secs / 60) % 60) + (secs % 60 ? ':' + two(secs % 60) : '');
  if (shows === 'time' && day === 0) return time;
  // Excel counts a 29 February 1900 that never was, so the days before it are one off.
  const from = Date.UTC(1899, 11, 30) + (from1904 ? day + 1462 : day < 60 ? day + 1 : day) * 86400000;
  if (n < 0 || from > Date.UTC(9999, 11, 31)) return n;
  const date = new Date(from).toISOString().slice(0, 10);
  return shows === 'date' ? date : date + 'T' + time;
}

/**
 * The first visible sheet of a workbook. The headings are the first row that has two values or more, so a
 * title above the table is passed over.
 * @param {Uint8Array} bytes @returns {Promise<{ columns: TableColumn[], rows: TableRow[] }>}
 */
export async function readXlsx(bytes) {
  const part = openZip(bytes);
  const book = await part('xl/workbook.xml');
  if (!book) throw new FileRefused('badXlsx');
  /** @type {string|null} */
  let link = null;
  let from1904 = false;
  walk(book, { open: function (n, attrs) {
    if (n === 'workbookPr') from1904 = /^(1|true)$/.test(attrs().date1904 || '');
    if (n === 'sheet' && link === null) { const a = attrs(); if (!/hidden/i.test(a.state || '')) link = a.id || ''; }
  } });
  let path = 'xl/worksheets/sheet1.xml';
  walk(await part('xl/_rels/workbook.xml.rels') || '', { open: function (n, attrs) {
    if (n !== 'Relationship') return;
    const a = attrs();
    if (a.Id === link && a.Target) path = a.Target.charAt(0) === '/' ? a.Target.slice(1) : 'xl/' + a.Target;
  } });
  const sheet = await part(path);
  if (sheet === null) throw new FileRefused('badXlsx');
  const texts = sharedTexts(await part('xl/sharedStrings.xml'));
  const styles = dateStyles(await part('xl/styles.xml'));

  /** @type {TableRow[]} */
  const rows = [];
  let line = 0;
  let col = -1;
  /** @type {any[]} */
  let cells = [];
  let type = '';
  let style = 0;
  let held = '';
  let reading = false;
  let sound = false;
  const value = function () {
    if (type === 's') return texts[Number(held)] ?? null;
    if (held === '') return null;
    if (type === 'b') return held === '1';
    if (type === 'str' || type === 'inlineStr') return tidy(held);
    if (type === 'e' || type === 'd') return held;
    const n = Number(held);
    if (!Number.isFinite(n)) return held;
    // A sheet stores 0.1 + 0.2 with all its digits, and shows fifteen.
    return styles[style] ? dayText(n, /** @type {any} */ (styles[style]), from1904) : Number(n.toPrecision(15));
  };
  walk(sheet, {
    open: function (n, attrs) {
      if (n === 'row') {
        line = Number(attrs().r) || line + 1;
        col = -1;
        cells = [];
        return rows.length > MAX_ROWS + LOOKED_FOR_HEADINGS;
      }
      if (n === 'c') {
        const a = attrs();
        const ref = /^([A-Z]{1,3})\d/.exec(a.r || '');
        col = ref ? ref[1].split('').reduce(function (sum, ch) { return sum * 26 + ch.charCodeAt(0) - 64; }, 0) - 1 : col + 1;
        type = a.t || '';
        style = Number(a.s) || 0;
        held = '';
      } else if (n === 'rPh') sound = true;
      else if (n === 'v' || n === 't') reading = !sound;
      return false;
    },
    text: function (s) { if (reading) held += s; },
    close: function (n) {
      if (n === 'v' || n === 't') reading = false;
      else if (n === 'rPh') sound = false;
      else if (n === 'c') { const v = value(); if (!blank(v)) cells[col] = v; }
      else if (n === 'row' && cells.length) rows.push({ line: line, cells: cells });
    },
  });
  if (!rows.length) return { columns: [], rows: [] };
  const filled = function (/** @type {TableRow} */ r) { return Object.keys(r.cells).length; };
  const at = Math.max(0, rows.slice(0, LOOKED_FOR_HEADINGS).findIndex(function (r) { return filled(r) > 1; }));
  const head = rows[at].cells;
  const data = rows.slice(at + 1);
  /** The columns that hold anything: a row may have one value in the column XFD. @type {Set<number>} */
  const used = new Set();
  [rows[at]].concat(data).forEach(function (r) { Object.keys(r.cells).forEach(function (k) { used.add(Number(k)); }); });
  if (used.size > MAX_COLUMNS) throw new FileRefused('tooWide');
  const order = Array.from(used).sort(function (a, b) { return a - b; });
  const names = apart(order.map(function (i) { return blank(head[i]) ? letters(i) : String(head[i]).trim() || letters(i); }));
  return {
    columns: names.map(function (name) { return { name: name }; }),
    rows: data.map(function (r) { return { line: r.line, cells: order.map(function (i) { return r.cells[i] ?? null; }) }; }),
  };
}

/* ── Contact cards ───────────────────────────────────────────────────────────────────────── */

/** @param {string} s @param {string} [charset] */
function quotedPrintable(s, charset) {
  /** @type {number[]} */
  const bytes = [];
  for (let i = 0; i < s.length; i++) {
    const hex = s.charAt(i) === '=' ? /^[0-9a-f]{2}$/i.exec(s.slice(i + 1, i + 3)) : null;
    if (hex) { bytes.push(parseInt(hex[0], 16)); i += 2; } else bytes.push(...new TextEncoder().encode(s.charAt(i)));
  }
  try { return new TextDecoder(charset || 'utf-8').decode(new Uint8Array(bytes)); } catch (e) {
    console.warn('[atelier] importer: the card names a character set this browser does not know, so UTF-8 is used', e);
    return new TextDecoder().decode(new Uint8Array(bytes));
  }
}

/** The parts of a value at an unescaped mark, each with its escapes read. @param {string} s @param {string} [mark] @returns {string[]} */
function pieces(s, mark) {
  const out = [''];
  for (let i = 0; i < s.length; i++) {
    const ch = s.charAt(i);
    if (ch === '\\' && i + 1 < s.length) { const n = s.charAt(++i); out[out.length - 1] += n === 'n' || n === 'N' ? '\n' : n; }
    else if (ch === mark) out.push('');
    else out[out.length - 1] += ch;
  }
  return out.map(function (p) { return p.trim(); });
}

/** The lines of a card file with the folded ones joined. @param {string} text @returns {string[]} */
function unfolded(text) {
  /** @type {string[][]} */
  const out = [];
  let quoted = false;
  text.split(/\r\n|\n|\r/).forEach(function (line) {
    const last = out[out.length - 1];
    if (quoted && last && last[last.length - 1].endsWith('=')) { last[last.length - 1] = last[last.length - 1].slice(0, -1); last.push(line); return; }
    if (last && /^[ \t]/.test(line)) { last.push(line.slice(1)); return; }
    out.push([line]);
    quoted = /^[^:]*QUOTED-PRINTABLE[^:]*:/i.test(line.slice(0, 300));
  });
  return out.map(function (p) { return p.join(''); });
}

/** What a card calls each thing, and the heading it gets in the table. */
const CARD = { name: 'Name', given: 'First name', family: 'Last name', org: 'Organization', title: 'Title', email: 'Email', phone: 'Phone', url: 'Website', address: 'Address', birthday: 'Birthday', categories: 'Categories', note: 'Note' };
/** A person with more addresses or numbers than this has the first ones. */
const EACH_AT_MOST = 5;

/** The cards of a file as a table; a card's number stands for its line. @param {string} text @returns {{ columns: TableColumn[], rows: TableRow[] }} */
export function readVcards(text) {
  /** @type {Record<string, string[]>[]} */
  const cards = [];
  /** @type {Record<string, string[]>|null} */
  let card = null;
  unfolded(text).forEach(function (line) {
    let cut = 0;
    for (let quote = false; cut < line.length; cut++) {
      const ch = line.charAt(cut);
      if (ch === '"') quote = !quote; else if (ch === ':' && !quote) break;
    }
    if (cut >= line.length) return;
    const params = line.slice(0, cut).split(';');
    const name = params[0].replace(/^.*\./, '').trim().toUpperCase();
    let value = line.slice(cut + 1);
    if (name === 'BEGIN') { card = /^vcard$/i.test(value.trim()) ? {} : card; if (card && cards[cards.length - 1] !== card) cards.push(card); return; }
    if (name === 'END') { card = null; return; }
    if (!card) return;
    if (params.some(function (p) { return /QUOTED-PRINTABLE$/i.test(p); })) {
      const set = params.find(function (p) { return /^CHARSET=/i.test(p); });
      value = quotedPrintable(value, set && set.slice(8));
    }
    const mine = card;
    const put = function (/** @type {string} */ what, /** @type {string} */ v) { if (v) (mine[what] = mine[what] || []).push(v); };
    const whole = function () { return pieces(value)[0]; };
    if (name === 'FN') put('name', whole());
    else if (name === 'N') { const n = pieces(value, ';'); put('family', n[0]); put('given', n[1] || ''); }
    else if (name === 'ORG') put('org', pieces(value, ';').filter(Boolean).join(', '));
    else if (name === 'TITLE') put('title', whole());
    else if (name === 'EMAIL') put('email', whole().replace(/^mailto:/i, ''));
    else if (name === 'TEL') put('phone', whole().replace(/^tel:/i, ''));
    else if (name === 'URL') put('url', whole());
    else if (name === 'NOTE') put('note', whole());
    else if (name === 'CATEGORIES') put('categories', pieces(value, ',').filter(Boolean).join('; '));
    else if (name === 'BDAY') put('birthday', whole().replace(/^(\d{4})(\d{2})(\d{2})(?=$|T)/, '$1-$2-$3').slice(0, 10));
    else if (name === 'ADR') { const a = pieces(value, ';'); put('address', [a[2], [a[5], a[3]].filter(Boolean).join(' '), a[4], a[6]].filter(Boolean).join(', ')); }
  });
  /** @type {TableColumn[]} */
  const columns = [];
  Object.keys(CARD).forEach(function (what) {
    const most = Math.min(EACH_AT_MOST, cards.reduce(function (n, c) { return Math.max(n, (c[what] || []).length); }, what === 'name' ? 1 : 0));
    for (let n = 1; n <= (what === 'email' || what === 'phone' ? most : Math.min(most, 1)); n++) columns.push({ name: /** @type {any} */ (CARD)[what] + (n > 1 ? ' ' + n : ''), means: what, nth: n });
  });
  return {
    columns: columns,
    rows: cards.map(function (c, i) {
      // A card may hold the name in parts alone, or be a company's.
      if (!c.name) c.name = [[(c.given || [])[0], (c.family || [])[0]].filter(Boolean).join(' ') || (c.org || [])[0] || (c.email || [])[0] || ''];
      return { line: i + 1, cells: columns.map(function (k) { return (c[/** @type {string} */ (k.means)] || [])[/** @type {number} */ (k.nth) - 1] || null; }) };
    }),
  };
}

const escaped = (/** @type {any} */ s) => String(s).replace(/\\/g, '\\\\').replace(/\r\n?|\n/g, '\\n').replace(/([;,])/g, '\\$1');

/** One line, folded at 75 bytes and never inside a character. @param {string} line */
function folded(line) {
  const count = new TextEncoder();
  const out = [''];
  let room = 75;
  for (const ch of line) {
    const size = count.encode(ch).length;
    if (size > room) { out.push(' '); room = 74; }
    out[out.length - 1] += ch;
    room -= size;
  }
  return out.join('\r\n');
}

/**
 * Contact cards as vCard 3.0, which every phone and mail program reads.
 * @param {{ name: string, org?: string, emails?: string[], phones?: string[], note?: string }[]} cards @returns {string}
 */
export function toVcards(cards) {
  return cards.map(function (c) {
    const words = String(c.name || '').trim().split(/\s+/);
    const family = words.length > 1 ? words.pop() : '';
    return ['BEGIN:VCARD', 'VERSION:3.0', 'FN:' + escaped(c.name || ''), 'N:' + escaped(family) + ';' + escaped(words.join(' ')) + ';;;']
      .concat(c.org ? ['ORG:' + escaped(c.org)] : [], (c.emails || []).map(function (e) { return 'EMAIL;TYPE=INTERNET:' + escaped(e); }),
        (c.phones || []).map(function (p) { return 'TEL;TYPE=VOICE:' + escaped(p); }), c.note ? ['NOTE:' + escaped(c.note)] : [], ['END:VCARD'])
      .map(folded).join('\r\n') + '\r\n';
  }).join('');
}

/* ── One table from any of them ──────────────────────────────────────────────────────────── */

/** The rows of a JSON value: a list, the longest list inside an object, or the one object. @param {any} data @returns {any[]} */
function listIn(data) {
  if (!data || typeof data !== 'object' || Array.isArray(data)) return [];
  const lists = Object.keys(data).map(function (k) { return data[k]; }).filter(function (v) { return Array.isArray(v) && v.length && v.every(function (r) { return r && typeof r === 'object' && !Array.isArray(r); }); });
  return lists.length ? lists.sort(function (a, b) { return b.length - a.length; })[0] : [data];
}

/** CSV and JSON, by the datafile library. @param {string} text @param {string} name @returns {Table} */
function readText(text, name) {
  // Excel may write the separator on a line of its own above the headings.
  const said = /^sep=(.)\r?\n/i.exec(text);
  const own = said ? text.slice(said[0].length) : text;
  let r = parse(own, Object.assign({ name: name }, said ? { separator: said[1], kind: /** @type {'csv'} */ ('csv') } : {}));
  if (r.kind === 'json' && !r.rows && r.data != null) r = parse(JSON.stringify(listIn(r.data)), { kind: 'json' });
  // datafile says it in the page's language.
  if (!r.rows) throw new FileRefused('words', { message: r.errors[0] ? r.errors[0].message : '' });
  const names = r.columns.filter(function (c) { return c !== '__proto__'; });
  if (names.length > MAX_COLUMNS) throw new FileRefused('tooWide');
  /** @type {Map<number, string>} */
  const wrong = new Map();
  const ragged = r.errors.filter(function (e) { return e.code === 'fieldCount'; });
  if (ragged.length) {
    // A row that ends early only lacks its last values. One with more values than headings has them in wrong columns.
    const records = csvRecords(own, r.separator || ',');
    ragged.forEach(function (e) { if ((records[e.row - 1] || []).slice(r.columns.length).some(function (v) { return v.trim() !== ''; })) wrong.set(e.row, e.message); });
  }
  return {
    kind: /** @type {'csv'|'json'} */ (r.kind), name: name, separator: r.separator,
    columns: names.map(function (n) { return { name: n }; }),
    rows: r.rows.map(function (row, i) {
      /** @type {TableRow} */
      const out = { line: r.rowNumbers[i] + (said ? 1 : 0), cells: names.map(function (n) { return Object.hasOwn(row, n) ? row[n] : null; }) };
      if (wrong.has(r.rowNumbers[i])) out.wrong = wrong.get(r.rowNumbers[i]);
      return out;
    }),
  };
}

/**
 * A file or a pasted text as a table, or a FileRefused that says why not.
 * @param {{ file?: File|Blob, text?: string }} input @param {string[]} [takes]  the kinds the app takes; all without it
 * @returns {Promise<Table>}
 */
export async function readTable(input, takes) {
  const file = input.file;
  const name = file ? String(/** @type {File} */ (file).name || '') : '';
  if ((file ? file.size : String(input.text || '').length) > MAX_BYTES) throw new FileRefused('tooBig');
  const bytes = file ? new Uint8Array(await file.arrayBuffer()) : null;
  const begins = function (/** @type {number[]} */ mark) { return !!bytes && mark.every(function (b, i) { return bytes[i] === b; }); };
  /** @type {Table} */
  let table;
  const allow = function (/** @type {string} */ kind) { if (takes && takes.indexOf(kind) < 0) throw new FileRefused('notTaken'); };
  if (begins([0xD0, 0xCF, 0x11, 0xE0])) throw new FileRefused('oldExcel');
  if (begins([0x50, 0x4B])) {
    allow('xlsx');
    try {
      table = Object.assign({ kind: /** @type {'xlsx'} */ ('xlsx'), name: name, separator: null }, await readXlsx(/** @type {Uint8Array} */ (bytes)));
    } catch (e) {
      if (e instanceof FileRefused) throw e;
      // A file that is cut short or broken ends in a range or a stream error, which says nothing to a person.
      console.warn('[atelier] importer: the workbook could not be read', e);
      throw Object.assign(new FileRefused('badXlsx'), { cause: e });
    }
  } else {
    const text = stripBom(bytes ? decode(bytes).text : String(input.text));
    if (text.slice(0, 2000).indexOf('\u0000') >= 0) throw new FileRefused('notTaken');
    // Many programs call a web page .xls.
    if (/\.xls$/i.test(name) && /^\s*</.test(text)) throw new FileRefused('oldExcel');
    if (/^\s*BEGIN:VCARD/i.test(text)) {
      allow('vcard');
      table = Object.assign({ kind: /** @type {'vcard'} */ ('vcard'), name: name, separator: null }, readVcards(text));
    } else {
      table = readText(text, name);
      if (file) allow(table.kind);
    }
  }
  table.rows = table.rows.filter(function (r) { return r.cells.some(function (v) { return typeof v === 'string' ? v.trim() !== '' : !blank(v); }); });
  if (!table.rows.length || !table.columns.length) throw new FileRefused('noRows');
  if (table.rows.length > MAX_ROWS) throw new FileRefused('tooMany');
  return table;
}
