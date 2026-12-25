/**
 * @file test/unit/atelier-importer.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Records in from a file and out to a file: the readers (CSV, Excel, JSON, contact cards), the
 *   guess of the columns, how each type of field is read, the preview's counts and reasons, the storing with
 *   its stop and its undo, the flow a person goes through, and the export.
 * @version-history
 *   v1.0.0 — 2026-12-25 — Initial.
 */
import { deflateRawSync } from 'node:zlib';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { installGlobals } from './phaser-stub.mjs';

declare const document: any;

let restore: () => void;
let files: any, map: any, values: any, run: any, ui: any, out: any, i18n: any, appModel: any;
let rows: Record<string, any[]>;
let saved: any[];
let removed: string[];
let broken: ((kind: string, rec: any) => any) | null;

const BLOCK = { app: 'crm', what: 'x', usedFor: 'y', kinds: {
  company: { label: 'Company', store: 'app', why: 'x', title: 'name', fields: { name: { type: 'text', label: 'Name', required: true } } },
  person: { label: { en: 'Person', fi: 'Henkilö' }, store: 'app', why: 'x', title: 'name', fields: {
    name: { type: 'text', label: { en: 'Full name', fi: 'Nimi' }, required: true },
    email: { type: 'email', label: { en: 'Email', fi: 'Sähköposti' } },
    phone: { type: 'phone', label: 'Phone' },
    company: { type: 'ref', to: 'company', label: { en: 'Company', fi: 'Yritys' } },
    state: { type: 'choice', label: 'State', options: { new: { en: 'New', fi: 'Uusi' }, old: { en: 'Old', fi: 'Vanha' } } },
    value: { type: 'money', label: 'Value', currency: 'EUR' },
    fee: { type: 'money', label: 'Fee', currency: 'EUR', minor: true },
    met: { type: 'date', label: 'Met' },
    at: { type: 'datetime', label: 'Call time' },
    tags: { type: 'list', label: 'Tags' },
    active: { type: 'yesno', label: 'Active' },
    site: { type: 'url', label: 'Site' },
    made: { type: 'text', label: 'Made', readonly: true },
  } },
} };

const all = (root: any): any[] => [root, ...(root.children || []).flatMap(all)];
const find = (root: any, attr: string, value: string) => all(root).find((n) => n.attrs && n.attrs[attr] === value);
const settle = async () => { for (let i = 0; i < 30; i++) await new Promise((r) => setTimeout(r, 0)); };
const press = async (root: any, name: string) => { find(root, 'data-ak-act', name).click(); await settle(); };
const pick = (root: any, key: string, value: string) => { const s = find(root, 'data-ak-key', key); s.value = value; s.dispatchEvent({ type: 'change', bubbles: true }); };
const counts = (root: any) => Object.fromEntries(all(root).filter((n) => n.attrs && n.attrs['data-ak-count']).map((n) => [n.attrs['data-ak-count'], n.children[1].textContent]));

const model = async () => {
  let n = 0;
  const m = appModel({}, {
    load: async () => structuredClone(rows),
    save: async (kind: string, rec: any) => {
      const refused = broken && broken(kind, rec);
      if (refused) throw refused;
      const one = { ...rec, id: rec.id || 'made-' + ++n };
      rows[kind] = rows[kind].filter((r) => r.id !== one.id).concat([one]);
      saved.push([kind, one]);
      return one;
    },
    remove: async (kind: string, rec: any) => { rows[kind] = rows[kind].filter((r) => r.id !== rec.id); removed.push(rec.id); },
  });
  await Promise.all([m.company.load(), m.person.load()]);
  return m;
};
/** The plan of a CSV text with the guessed columns. */
const planOf = async (text: string, kind: any, settings = {}) => {
  const table = await files.readTable({ text });
  const k = map.kindsOf(kind)[0];
  const m = map.guessMap(table, k);
  const ask = map.settingsFor(table, k, m);
  return map.plan({ table, kind: k, map: m, settings: { decimal: ask.decimal.value, dates: ask.dates.value, currency: ask.currency.value, twice: 'skip', ...settings } });
};

const CRC = 0;
/** A zip with its parts deflated, as Excel writes one. */
const zip = (parts: Record<string, string | Buffer>) => {
  const body: Buffer[] = [];
  const dir: Buffer[] = [];
  let at = 0;
  for (const [name, text] of Object.entries(parts)) {
    const raw = Buffer.from(text as any);
    const data = deflateRawSync(raw);
    const n = Buffer.from(name);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0); local.writeUInt16LE(8, 8); local.writeUInt32LE(CRC, 14); local.writeUInt32LE(data.length, 18); local.writeUInt16LE(n.length, 26);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0); central.writeUInt16LE(8, 10); central.writeUInt32LE(data.length, 20); central.writeUInt16LE(n.length, 28); central.writeUInt32LE(at, 42);
    body.push(local, n, data);
    dir.push(central, n);
    at += 30 + n.length + data.length;
  }
  const d = Buffer.concat(dir);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(Object.keys(parts).length, 10); end.writeUInt32LE(d.length, 12); end.writeUInt32LE(at, 16);
  return Buffer.concat([...body, d, end]);
};
const BOOK = {
  'xl/workbook.xml': '<?xml version="1.0"?><workbook xmlns:r="x"><sheets><sheet name="Notes" sheetId="1" state="hidden" r:id="rId1"/><sheet name="People" sheetId="2" r:id="rId2"/></sheets></workbook>',
  'xl/_rels/workbook.xml.rels': '<Relationships><Relationship Id="rId1" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Target="/xl/worksheets/sheet2.xml"/></Relationships>',
  'xl/worksheets/sheet1.xml': '<worksheet><sheetData/></worksheet>',
  'xl/sharedStrings.xml': '<sst><si><t>Full name</t></si><si><r><t>Ali</t></r><r><t>ce &amp; co</t></r><rPh sb="0"><t>no</t></rPh></si></sst>',
  'xl/styles.xml': '<styleSheet><numFmts><numFmt numFmtId="164" formatCode="d\\.m\\.yyyy h:mm"/><numFmt numFmtId="165" formatCode="#,##0.00\\ &quot;days&quot;"/></numFmts><cellStyleXfs><xf numFmtId="14"/></cellStyleXfs><cellXfs><xf numFmtId="0"/><xf numFmtId="14"/><xf numFmtId="164"/><xf numFmtId="165"/></cellXfs></styleSheet>',
  'xl/worksheets/sheet2.xml': '<worksheet><sheetData><row r="1"><c r="A1" t="inlineStr"><is><t>People 2026</t></is></c></row>'
    + '<row r="3"><c r="A3" t="s"><v>0</v></c><c r="B3" t="inlineStr"><is><t>Met</t></is></c><c r="C3" t="str"><v>Call time</v></c><c r="D3" t="str"><v>Value</v></c><c r="F3" t="str"><v>Active</v></c></row>'
    + '<row r="4"><c r="A4" t="s"><v>1</v></c><c r="B4" s="1"><v>46380</v></c><c r="C4" s="2"><v>46380.395833333336</v></c><c r="D4" s="3"><v>0.30000000000000004</v></c><c r="E4"/><c r="F4" t="b"><v>1</v></c></row>'
    + '<row r="5"/><row r="7"><c r="A7" t="str"><v>Bob</v></c></row></sheetData></worksheet>',
};
const asFile = (data: any, name: string) => new File([data], name);

beforeAll(async () => {
  restore = installGlobals({ motion: 'less' });
  const byId = document.getElementById?.bind(document);
  document.getElementById = (id: string) => (id === 'aimeat-model' ? { textContent: JSON.stringify(BLOCK) } : byId?.(id) ?? null);
  const base = '../../src/static/sdk-libs/';
  files = await import(base + 'atelier/importer-files.js');
  map = await import(base + 'atelier/importer-map.js');
  values = await import(base + 'atelier/importer-values.js');
  run = await import(base + 'atelier/importer-run.js');
  ui = await import(base + 'atelier/importer.js');
  out = await import(base + 'atelier/export-records.js');
  i18n = (await import(base + 'atelier/i18n.js')).i18n;
});
afterAll(() => restore());
beforeEach(async () => {
  saved = []; removed = []; broken = null;
  rows = { company: [{ id: 'c1', name: 'Mill Oy' }], person: [{ id: 'p1', name: 'Alice', email: 'alice@example.com', company: 'c1', state: 'old' }] };
  vi.resetModules();
  appModel = (await import('../../src/static/sdk-libs/data/' + 'model.js')).appModel;
});

describe('the files', () => {
  it('reads the first visible sheet of a workbook: dates by their format, texts, booleans, a title above the headings', async () => {
    const t = await files.readTable({ file: asFile(zip(BOOK), 'people.xlsx') });
    expect(t.columns.map((c: any) => c.name)).toEqual(['Full name', 'Met', 'Call time', 'Value', 'Active']);
    expect(t.rows).toEqual([
      { line: 4, cells: ['Alice & co', '2026-12-24', '2026-12-24T09:30', 0.3, true] },
      { line: 7, cells: ['Bob', null, null, null, null] },
    ]);
  });

  it('refuses in words: an old Excel file, a broken one, one that unpacks past 100 MB, too many rows, nothing in it', async () => {
    const code = (p: Promise<any>) => p.then(() => 'read', (e: any) => e.code);
    expect(await code(files.readTable({ file: asFile(Buffer.from([0xD0, 0xCF, 0x11, 0xE0, 1]), 'a.xls') }))).toBe('oldExcel');
    expect(await code(files.readTable({ file: asFile('<html><table>', 'a.xls') }))).toBe('oldExcel');
    expect(await code(files.readTable({ file: asFile(zip(BOOK).subarray(0, 300), 'a.xlsx') }))).toBe('badXlsx');
    expect(await code(files.readTable({ file: asFile(zip({ 'a.txt': 'x' }), 'a.xlsx') }))).toBe('badXlsx');
    const bomb = zip({ ...BOOK, 'xl/worksheets/sheet2.xml': Buffer.alloc(101 * 1024 * 1024, 32) });
    expect(bomb.length).toBeLessThan(200000);
    expect(await code(files.readTable({ file: asFile(bomb, 'a.xlsx') }))).toBe('tooLarge');
    expect(await code(files.readTable({ text: 'Name\n' + 'x\n'.repeat(10001) }))).toBe('tooMany');
    expect((await files.readTable({ text: 'Name\n' + 'x\n'.repeat(10000) })).rows).toHaveLength(10000);
    expect(await code(files.readTable({ text: 'Name;Email\n;\n' }))).toBe('noRows');
    expect(await code(files.readTable({ file: { size: 21e6, name: 'a.csv' } }))).toBe('tooBig');
    expect(await code(files.readTable({ file: asFile('[{"a":1}]', 'a.json') }, ['csv']))).toBe('notTaken');
  });

  it('reads CSV, tabs, Excel\'s sep= line and JSON with the lines a person sees', async () => {
    const line = async (text: string) => { const t = await files.readTable({ text }); return [t.columns.map((c: any) => c.name), t.rows.map((r: any) => [r.line, ...r.cells])]; };
    expect(await line('Name;Phone\n\n"Bob; jr";1\n')).toEqual([['Name', 'Phone'], [[3, 'Bob; jr', '1']]]);
    expect(await line('Name\tPhone\nBob\t1')).toEqual([['Name', 'Phone'], [[2, 'Bob', '1']]]);
    expect(await line('sep=;\r\nName;Phone\r\nBob;1')).toEqual([['Name', 'Phone'], [[3, 'Bob', '1']]]);
    expect(await line('{"people":[{"name":"Bob"},{"name":"Carol"}]}')).toEqual([['name'], [[1, 'Bob'], [2, 'Carol']]]);
  });

  it('a heading such as __proto__ does no harm', async () => {
    const csv = await files.readTable({ text: '__proto__,constructor,Name\nx,y,Bob' });
    expect(csv.columns.map((c: any) => c.name)).toEqual(['constructor', 'Name']);
    const json = await files.readTable({ text: '[{"__proto__":{"polluted":1},"name":"Bob"}]' });
    expect(json.rows[0].cells).toEqual(['Bob']);
    expect(({} as any).polluted).toBeUndefined();
    const m = await model();
    let given: any;
    const p = await planOf('__proto__,constructor,Full name\nx,y,Bob', { from: m.person, prepare: (_r: any, row: any) => { given = row; } });
    expect([p.counts.new, given.constructor, Object.getPrototypeOf(given)]).toEqual([1, 'y', null]);
  });

  it('reads contact cards: folded lines, escapes, groups, quoted-printable, a company with no person', () => {
    const t = files.readVcards('BEGIN:VCARD\r\nVERSION:4.0\r\nFN:Alice\\, the\r\n  Baker\r\nitem1.EMAIL;TYPE=work:alice@example.com\r\nEMAIL:a2@example.com\r\nTEL;VALUE=uri:tel:+358-40-1\r\nBDAY:19850412\r\nORG:Mill Oy;Sales\r\nNOTE:one\\ntwo\r\nEND:VCARD\r\n'
      + 'BEGIN:VCARD\nVERSION:2.1\nN;CHARSET=UTF-8;ENCODING=QUOTED-PRINTABLE:M=C3=A4ki;Bo=\nb\nTEL;CELL:040\nEND:VCARD\nBEGIN:VCARD\nVERSION:3.0\nORG:Mill Oy\nEND:VCARD');
    const cell = (r: number, name: string) => t.rows[r].cells[t.columns.findIndex((c: any) => c.name === name)];
    expect(['Name', 'Email', 'Email 2', 'Phone', 'Birthday', 'Organization', 'Note'].map((n) => cell(0, n)))
      .toEqual(['Alice, the Baker', 'alice@example.com', 'a2@example.com', '+358-40-1', '1985-04-12', 'Mill Oy, Sales', 'one\ntwo']);
    expect([cell(1, 'Name'), cell(1, 'Phone'), cell(2, 'Name')]).toEqual(['Bob Mäki', '040', 'Mill Oy']);
  });

  it('writes cards that read back the same, folded at 75 bytes, with no way to add a line', () => {
    const name = 'Ääkkönen'.repeat(12) + ' Smith';
    const text = files.toVcards([{ name, org: 'Mill; Oy', emails: ['a@example.com'], phones: ['1', '2'], note: 'x\r\nEND:VCARD' }]);
    expect(text.split('\r\n').every((l: string) => Buffer.byteLength(l) <= 75)).toBe(true);
    const back = files.readVcards(text);
    expect(back.rows).toHaveLength(1);
    expect(back.rows[0].cells).toEqual([name, 'Ääkkönen'.repeat(12), 'Smith', 'Mill; Oy', 'a@example.com', '1', '2', 'x\nEND:VCARD']);
  });
});

describe('the columns', () => {
  it('are guessed by the name, the label in any language, an alias and the type, and the kind with them', async () => {
    const m = await model();
    const kinds = map.kindsOf([m.company, { from: m.person, aliases: { value: ['Deal size'] } }]);
    const t = await files.readTable({ text: 'Nimi,E-mail address,Yritys,deal SIZE,Matkapuhelin,Else\nBob,b@example.com,Mill Oy,1,040123,z' });
    expect(map.guessKind(t, kinds)).toBe(1);
    expect(map.guessMap(t, kinds[1])).toMatchObject({ name: 0, email: 1, company: 2, value: 3, phone: 4, state: -1 });
    expect('made' in map.guessMap(t, kinds[1])).toBe(false);
    expect(map.guessKind(await files.readTable({ text: 'Name\nMill Oy' }), kinds)).toBe(0);
  });

  it('asks only for what the values do not settle', async () => {
    const m = await model();
    const k = map.kindsOf(m.person)[0];
    const asks = async (text: string) => { const t = await files.readTable({ text }); const a = map.settingsFor(t, k, map.guessMap(t, k)); return [a.decimal.asks, a.decimal.value, a.dates.asks, a.dates.value]; };
    expect(await asks('Name,Value,Met\na,"1,234",3/4/2026')).toMatchObject([true, expect.anything(), true, expect.anything()]);
    expect(await asks('Name,Value,Met\na,"1,234",3/4/2026\nb,"12,50",24/12/2026')).toEqual([false, ',', false, 'dmy']);
    expect(await asks('Name,Value,Met\na,"1,234",3/4/2026\nb,12.50,12/24/2026')).toEqual([false, '.', false, 'mdy']);
  });
});

describe('the values', () => {
  const read = (type: string, raw: any, by = {}, more = {}) => values.readCell({ name: 'f', type, label: 'F', currency: 'EUR', ...more }, raw, { decimal: '.', dates: 'dmy', ...by });

  it('numbers and amounts, with a currency only where the field can hold it', () => {
    expect(read('number', '1,234').value).toBe(1234);
    expect(read('number', '1,234', { decimal: ',' }).value).toBe(1.234);
    expect(read('number', '-1.234,5').value).toBe(-1234.5);
    expect(read('number', '12 kg', {}, { unit: 'kg' }).value).toBe(12);
    expect(read('number', 'Room 12').error).toBe('number');
    expect(read('money', '1 234,50 €').value).toBe(1234.5);
    expect(read('money', 'USD 12').error).toBe('currency');
    expect(read('money', 'USD 12', {}, { minor: true }).value).toEqual({ minor: 1200, currency: 'USD' });
    expect(read('money', 12, { currency: 'SEK' }, { minor: true }).value).toEqual({ minor: 1200, currency: 'SEK' });
    expect(read('money', '12 apples').error).toBe('money');
  });

  it('days and moments', () => {
    expect(['24.12.2026', '2026-12-24', '24/12/2026', '24.12.26 klo 9.30', '20261224', '2026/12/24'].map((d) => read('date', d).value)).toEqual(Array(6).fill('2026-12-24'));
    expect(read('date', '12/24/2026', { dates: 'mdy' }).value).toBe('2026-12-24');
    expect(['31.2.2026', '12/24/2026', 'soon', 46380].map((d) => read('date', d).error)).toEqual(Array(4).fill('date'));
    expect(read('datetime', '12/24/2026 3:05 pm', { dates: 'mdy' }).value).toBe(new Date(2026, 11, 24, 15, 5).toISOString());
    expect(read('datetime', '2026-12-24T09:30:00Z').value).toBe('2026-12-24T09:30:00.000Z');
  });

  it('phones, addresses, yes or no, lists', () => {
    expect(read('phone', '3.58E+11').error).toBe('phoneShort');
    expect(read('phone', '\'+358 40 123').value).toBe('+358 40 123');
    expect(read('phone', 358401234567).value).toBe('358401234567');
    expect(read('email', 'Bob <bob@example.com>').value).toBe('bob@example.com');
    expect(read('email', 'bob at home').error).toBe('email');
    expect(read('url', 'example.com/a').value).toBe('https://example.com/a');
    expect(read('url', 'javascript:alert(1)').error).toBe('url');
    expect([read('yesno', 'Kyllä').value, read('yesno', 'no').value, read('yesno', false).value, read('yesno', 'maybe').error]).toEqual([true, false, false, 'yesno']);
    expect([read('list', 'a, b').value, read('list', 'a, b; c').value, read('list', ['x', 1]).value]).toEqual([['a', 'b'], ['a, b', 'c'], ['x', '1']]);
    expect(read('text', { a: 1 }).error).toBe('shape');
  });
});

describe('what each row will do', () => {
  it('new, there already, twice in the file, and wrong with the line and the reason', async () => {
    const m = await model();
    const p = await planOf('Full name,Email,State,Met\nBob,bob@example.com,Uusi,\nALICE 2,Alice@Example.com,,\nBobby,BOB@example.com,,\n,carol@example.com,,\nDan,dan@example.com,strange,32.1.2026', { from: m.person, key: 'email' });
    expect(p.counts).toEqual({ new: 1, update: 0, skip: 2, invalid: 2 });
    expect(p.rows.map((r: any) => [r.line, r.state])).toEqual([[2, 'new'], [3, 'skip'], [4, 'skip'], [5, 'invalid'], [6, 'invalid']]);
    expect(p.rows[0].rec).toMatchObject({ name: 'Bob', state: 'new' });
    expect(p.rows[2].reason).toContain('2');
    expect(p.rows[3].reason).toBe('Full name: Fill in this field.');
    expect(p.rows[4].reason).toMatch(/strange.*32\.1\.2026/);
  });

  it('a word that is no choice takes what the kind gives for it', async () => {
    const m = await model();
    const p = await planOf('Full name,State\nDan,strange\nEve,Uusi', { from: m.person, otherwise: { state: 'old' } });
    expect(p.rows.map((r: any) => [r.state, r.rec.state])).toEqual([['new', 'old'], ['new', 'new']]);
  });
  it('a row whose first of the same key is wrong takes its place', async () => {
    const m = await model();
    const p = await planOf('Full name,Email\n,bob@example.com\nBob,bob@example.com', { from: m.person, key: 'email' });
    expect(p.rows.map((r: any) => r.state)).toEqual(['invalid', 'new']);
  });

  it('an update changes only what the file holds, and nothing when it is the same', async () => {
    const m = await model();
    const csv = 'Full name,Email,State,Phone\nAlice B,alice@example.com,,040123';
    const p = await planOf(csv, { from: m.person, key: 'email' }, { twice: 'update' });
    expect(p.rows[0]).toMatchObject({ state: 'update', id: 'p1', change: { name: 'Alice B', phone: '040123' }, before: { name: 'Alice', phone: null } });
    expect((await planOf('Full name,Email\nAlice,alice@example.com', { from: m.person, key: 'email' }, { twice: 'update' })).counts).toMatchObject({ update: 0, skip: 1 });
    expect((await planOf(csv, { from: m.person, key: 'email' }, { twice: 'new' })).counts.new).toBe(1);
  });

  it('finds another record by its name, says one that is not there, and makes it when the kind lets it', async () => {
    const m = await model();
    const csv = 'Full name,Company\nBob,mill oy\nCarol,New Oy\nDan,NEW OY';
    const p = await planOf(csv, m.person);
    expect(p.rows.map((r: any) => r.rec.company)).toEqual(['c1', undefined, undefined]);
    expect(p.missing).toEqual([{ field: 'company', label: 'Company', name: 'New Oy', rows: 2 }]);
    const q = await planOf(csv, { from: m.person, make: ['company'] });
    expect([q.missing, q.makes]).toEqual([[], [{ field: 'company', label: 'Company', name: 'New Oy' }]]);
  });

  it('a row with more values than headings is refused, one that ends early is not', async () => {
    const m = await model();
    const p = await planOf('Full name,Email\nBob\nCarol,c@example.com,extra', m.person);
    expect(p.rows.map((r: any) => r.state)).toEqual(['new', 'invalid']);
  });

  it('takes the currency from its own column', async () => {
    const m = await model();
    const p = await planOf('Full name,Fee,Currency\nBob,12,USD\nCarol,12,', m.person);
    expect(p.rows.map((r: any) => r.rec.fee)).toEqual([{ minor: 1200, currency: 'USD' }, 12]);
  });

  it('10 000 rows against 5 000 records with a rule are planned in one pass', async () => {
    rows.person = Array.from({ length: 5000 }, (_, i) => ({ id: 'x' + i, name: 'N' + i, email: i + '@example.com' }));
    const m = await model();
    let asked = 0;
    m.person.rule(() => { asked++; return null; });
    const p = await planOf('Full name,Email\n' + Array.from({ length: 10000 }, (_, i) => `N${i},${i}@example.com`).join('\n'), { from: m.person, key: 'email' });
    expect([p.counts, asked]).toEqual([{ new: 5000, update: 0, skip: 5000, invalid: 0 }, 0]);
  });
});

describe('the storing', () => {
  const csv = 'Full name,Email,Company\nBob,bob@example.com,New Oy\nCarol,carol@example.com,New Oy\nAlice B,alice@example.com,';

  it('stores one by one, makes a company once, and undo takes all of it back', async () => {
    const before = structuredClone(rows);
    const m = await model();
    const kind = { from: m.person, key: 'email', make: ['company'] };
    const p = await planOf(csv, kind, { twice: 'update' });
    const r = await run.store(run.newRun(), { kind, rows: p.rows, twice: 'update' });
    expect([r.created, r.updated, r.failed]).toEqual([2, 1, []]);
    expect(rows.company).toHaveLength(2);
    const made = rows.company[1].id;
    expect(rows.person.map((x) => [x.name, x.company])).toEqual([['Bob', made], ['Carol', made], ['Alice B', 'c1']]);
    expect(await run.undo(r)).toEqual({ undone: 3, kept: 0, failed: [] });
    expect(r.canUndo).toBe(false);
    expect(rows.company).toEqual(before.company);
    expect(rows.person).toEqual(before.person);
  });

  it('undo keeps a made company that another record uses, and does not bring a deleted record back', async () => {
    const m = await model();
    const kind = { from: m.person, key: 'email', make: ['company'] };
    const p = await planOf(csv, kind, { twice: 'update' });
    const r = await run.store(run.newRun(), { kind, rows: p.rows, twice: 'update' });
    await m.person.save({ name: 'Dan', company: rows.company[1].id });
    await m.person.remove('p1');
    expect(await run.undo(r)).toEqual({ undone: 2, kept: 1, failed: [] });
    expect(rows.person.map((x) => x.name)).toEqual(['Dan']);
  });

  it('a lost connection stops it, and the rest goes on from there', async () => {
    const m = await model();
    const kind = { from: m.person, key: 'email', make: ['company'] };
    const p = await planOf(csv, kind, { twice: 'update' });
    broken = (_k, rec) => (rec.name === 'Carol' ? new TypeError('Failed to fetch') : null);
    const r = await run.store(run.newRun(), { kind, rows: p.rows, twice: 'update' });
    expect([r.stopped, r.created, r.rest.length, r.failed]).toEqual(['offline', 1, 2, []]);
    broken = null;
    await run.store(r, { kind, rows: r.rest, twice: 'update' });
    expect([r.stopped, r.created, r.updated, rows.company.length]).toEqual([null, 2, 1, 2]);
  });

  it('one refused row is a failure with its line, and a right that ended stops after five', async () => {
    const m = await model();
    const p = await planOf('Full name\n' + 'x\n'.repeat(20), m.person);
    broken = (_k, rec) => (rec.name === 'x' && saved.length === 1 ? Object.assign(new Error('No.'), { code: 'FORBIDDEN' }) : null);
    const r = await run.store(run.newRun(), { kind: { from: m.person }, rows: p.rows, twice: 'skip' });
    expect([r.stopped, r.why, r.created]).toEqual(['refused', 'No.', 1]);
    expect(r.failed.map((f: any) => f.line)).toEqual([3, 4, 5, 6, 7]);
    expect(r.rest).toHaveLength(14);
  });

  it('the kind\'s own save gets the records in parts, with their lines, and its undo is used', async () => {
    const m = await model();
    const calls: any[] = [];
    const undone: number[] = [];
    const kind = { from: m.person, size: 2, save: async (recs: any[], by: any) => { calls.push([recs.map((r) => r.name), by.lines, by.dryRun, by.onDuplicate]); const n = calls.length; return { created: recs.length, updated: 0, skipped: 0, failed: [], undo: async () => { undone.push(n); } }; } };
    const p = await planOf('Full name\na\nb\nc', kind);
    const r = await run.store(run.newRun(), { kind, rows: p.rows, twice: 'skip' });
    expect(calls).toEqual([[['a', 'b'], [2, 3], false, 'skip'], [['c'], [4], false, 'skip']]);
    expect([r.created, r.canUndo]).toEqual([3, true]);
    expect((await run.undo(r)).undone).toBe(3);
    expect(undone).toEqual([2, 1]);
  });
});

describe('the flow', () => {
  const host = () => { const h = document.createElement('div'); document.body.appendChild(h); return h; };

  it('goes from the pasted text to the result and back out with undo', async () => {
    const m = await model();
    const done: any[] = [];
    const h = host();
    const f = ui.importer({ target: h, kinds: [m.company, { from: m.person, key: 'email' }], onDone: (r: any) => done.push(r) });
    expect(f.step()).toBe('choose');
    await press(h, 'paste');
    expect(find(h, 'data-ak-part', 'said').textContent).toBe('Paste the rows first.');
    const area = find(h, 'data-ak-part', 'paste');
    area.value = 'Full name,Email,Other\nBob,bob@example.com,<img src=x onerror=alert(1)>\n,x@example.com,\nAlice,alice@example.com,';
    await press(h, 'paste');
    expect(f.step()).toBe('map');
    expect(find(h, 'data-ak-key', 'kind').value).toBe('1');
    expect(find(h, 'data-ak-key', 'field-email').value).toBe('1');
    expect(h.textContent).toContain('Not imported: Other');

    pick(h, 'field-name', '-1');
    await press(h, 'next');
    expect([f.step(), find(h, 'data-ak-part', 'said').textContent]).toEqual(['map', 'Choose a column for: Full name']);
    pick(h, 'field-name', '0');
    await press(h, 'next');
    expect(f.step()).toBe('preview');
    expect(counts(h)).toEqual({ new: '1', update: '0', skip: '1', invalid: '1' });
    expect(find(h, 'data-ak-list', 'invalid').textContent).toContain('Full name: Fill in this field.');
    expect(saved).toEqual([]);

    await press(h, 'back');
    pick(h, 'set-twice', 'update');
    pick(h, 'field-phone', '2');
    expect(find(h, 'data-ak-field', 'phone').textContent).toContain('1 of 1 values do not fit');
    pick(h, 'field-phone', '-1');
    await press(h, 'next');
    // Another page: the element leaves and comes back, and the flow stands where it was.
    f.el.remove();
    h.appendChild(f.el);
    expect(find(h, 'data-ak-act', 'go').textContent).toBe('Import 1');
    await press(h, 'go');
    expect(f.step()).toBe('result');
    expect(counts(h)).toEqual({ created: '1', updated: '0', skip: '1', invalid: '1', failed: '0' });
    expect(done).toMatchObject([{ created: 1, skipped: 1, invalid: 1, stopped: null }]);
    await press(h, 'undo');
    expect(find(h, 'data-ak-part', 'note').textContent).toBe('The import was undone.');
    expect(rows.person.map((x) => x.id)).toEqual(['p1']);
    await press(h, 'another');
    expect(f.step()).toBe('choose');
    f.destroy();
    expect(h.children).toHaveLength(0);
  });

  it('reads a dropped file, and says a refusal where the person is', async () => {
    const m = await model();
    const h = host();
    const f = ui.importer({ target: h, kinds: m.person, sources: ['xlsx', 'csv'] });
    expect(find(h, 'data-ak-part', 'paste')).toBeUndefined();
    const zone = all(h).find((n) => n.className && n.className.includes('ak-dropzone') && n.attrs.role === 'button');
    zone.dispatchEvent({ type: 'drop', preventDefault() {}, dataTransfer: { files: [asFile(Buffer.from([0xD0, 0xCF, 0x11, 0xE0]), 'old.xls')] } });
    await settle();
    expect([f.step(), find(h, 'data-ak-part', 'said').textContent]).toEqual(['choose', expect.stringContaining('.xlsx')]);
    zone.dispatchEvent({ type: 'drop', preventDefault() {}, dataTransfer: { files: [asFile(zip(BOOK), 'people.xlsx')] } });
    await vi.waitFor(() => expect(f.step()).toBe('map'));
    expect(h.textContent).toContain('2 rows from people.xlsx');
    f.destroy();
  });

  it('asks the app\'s own save before the preview, and shows what it refuses', async () => {
    const m = await model();
    const h = host();
    const save = vi.fn(async (recs: any[], by: any) => ({ created: recs.length - 1, updated: 0, skipped: 0, failed: [{ line: 3, message: 'Not allowed.' }], undo: by.dryRun ? undefined : async () => {} }));
    const f = ui.importer({ target: h, kinds: { from: m.person, save, check: true } });
    await f.read('Full name\nBob\nCarol');
    await press(h, 'next');
    expect(save.mock.calls[0][1]).toMatchObject({ dryRun: true, lines: [2, 3] });
    expect(counts(h)).toMatchObject({ new: '1', invalid: '1' });
    expect(find(h, 'data-ak-list', 'invalid').textContent).toContain('Not allowed.');
    await press(h, 'go');
    expect(save.mock.calls[1][0].map((r: any) => r.name)).toEqual(['Bob']);
    f.destroy();
  });

  it('shows the rows the app\'s own save would leave out, and counts each of them once', async () => {
    const m = await model();
    const h = host();
    const done = vi.fn();
    // Bob is left out by name, Carol only as a number: an older save names no rows.
    const save = vi.fn(async (recs: any[], by: any) => {
      const bob = recs.some((r) => r.name === 'Bob');
      return { created: 1, updated: 0, skipped: bob ? 2 : 1, failed: [], ...(by.dryRun ? { skips: [{ line: 2, message: 'Same phone as Bobby.' }] } : {}) };
    });
    const f = ui.importer({ target: h, kinds: { from: m.person, save, check: true }, onDone: done });
    await f.read('Full name\nBob\nCarol\nDan');
    await press(h, 'next');
    expect(counts(h)).toMatchObject({ new: '1', skip: '2' });
    expect(find(h, 'data-ak-list', 'skipped').textContent).toContain('Same phone as Bobby.');
    await press(h, 'go');
    expect(save.mock.calls[1][0].map((r: any) => r.name)).toEqual(['Carol', 'Dan']);
    expect(counts(h)).toMatchObject({ created: '1', skip: '2' });
    expect(done.mock.calls[0][0]).toMatchObject({ created: 1, skipped: 2 });
    f.destroy();
  });

  it('makes no company for a row the app\'s own save leaves out', async () => {
    const m = await model();
    const h = host();
    const save = vi.fn(async (recs: any[], by: any) => ({ created: 1, updated: 0, skipped: by.dryRun ? 1 : 0, failed: [], skips: by.dryRun ? [{ line: 2 }] : [] }));
    const f = ui.importer({ target: h, kinds: { from: m.person, make: ['company'], save, check: true } });
    await f.read('Full name,Company\nBob,Newco\nCarol,Otherco');
    await press(h, 'next');
    expect(find(h, 'data-ak-list', 'makes').textContent).toContain('Otherco');
    expect(find(h, 'data-ak-list', 'makes').textContent).not.toContain('Newco');
    f.destroy();
  });

  it('says how many are in when the connection goes, and stops when the part is destroyed', async () => {
    const m = await model();
    const h = host();
    const f = ui.importer({ target: h, kinds: m.person });
    await f.read('Full name\nBob\nCarol\nDan');
    await press(h, 'next');
    broken = (_k, rec) => (rec.name === 'Carol' ? new TypeError('Failed to fetch') : null);
    await press(h, 'go');
    expect(find(h, 'data-ak-part', 'note').textContent).toBe('The connection was lost. 1 of 3 rows are in.');
    broken = null;
    find(h, 'data-ak-act', 'rest').click();
    f.destroy();
    await settle();
    expect(rows.person.length).toBeLessThanOrEqual(3);
  });

  it('speaks Finnish and Spanish with every word it has in English', async () => {
    const m = await model();
    const h = host();
    const f = ui.importer({ target: h, kinds: m.person });
    try {
      i18n.setLang('fi');
      expect(find(h, 'data-ak-part', 'step').textContent).toBe('Vaihe 1/4: Valitse tiedosto');
      i18n.setLang('es');
      expect(find(h, 'data-ak-part', 'step').textContent).toBe('Paso 1 de 4: Elige el archivo');
    } finally { i18n.setLang('en'); f.destroy(); }
    const { readFileSync } = await import('node:fs');
    const text = readFileSync('src/static/sdk-libs/atelier/importer-i18n.js', 'utf8');
    const keys = ['en', 'fi', 'es'].map((l) => { const at = text.indexOf(`  ${l}: {`); return [...text.slice(at, text.indexOf('\n  },', at)).matchAll(/'([\w.]+)': '/g)].map((x) => x[1]); });
    expect(keys[0].length).toBeGreaterThan(100);
    expect(keys[1]).toEqual(keys[0]);
    expect(keys[2]).toEqual(keys[0]);
  });
});

describe('the export', () => {
  /** What the browser would save. */
  const taken = async (work: () => Promise<any>) => {
    const make = URL.createObjectURL;
    let blob: any;
    URL.createObjectURL = (b: any) => { blob = b; return 'blob:x'; };
    try { const r = await work(); return { ...r, text: Buffer.from(await blob.arrayBuffer()).toString('utf8') }; } finally { URL.createObjectURL = make; }
  };

  it('writes labels, names, numbers and the id last, a text that looks like a formula made safe, and reads back as the same', async () => {
    rows.person = [
      { id: 'p1', name: '=1+1', email: 'alice@example.com', phone: '+358 40', company: 'c1', state: 'new', value: 1234.5, fee: { minor: 1200, currency: 'USD' }, met: '2026-12-24', at: '2026-12-24T09:30:12.345Z', tags: ['a', 'b, c'], active: false },
      { id: 'p2', name: 'Bob' },
    ];
    const m = await model();
    const r = await taken(() => out.exportRecords({ from: m.person, sort: '-name' }));
    expect(r.rows).toBe(2);
    const text = r.text.replace(/^\uFEFF/, '');
    const head = text.split('\r\n')[0].split(/[,;]/);
    expect([head[0], head[head.length - 1]]).toEqual(['Full name', 'id']);
    const table = await files.readTable({ text });
    const cell = (name: string) => table.rows.find((x: any) => x.cells.at(-1) === 'p1').cells[table.columns.findIndex((c: any) => c.name === name)];
    expect(['Full name', 'Phone', 'Company', 'State', 'Fee', 'Met', 'Tags'].map(cell)).toEqual(['\'=1+1', '\'+358 40', 'Mill Oy', 'New', '12 USD', '2026-12-24', 'a; b, c']);
    const back = await planOf(text, m.person, { twice: 'update' });
    expect(back.rows.map((x: any) => [x.state, x.change])).toEqual([['skip', undefined], ['skip', undefined]]);
  });

  it('writes JSON with the ids and contact cards by the types of the fields, of what is asked', async () => {
    rows.person.push({ id: 'p2', name: 'Bob', phone: '040', company: 'c1' });
    const m = await model();
    const json = await taken(() => out.exportRecords({ from: m.person, format: 'json', fields: ['name', 'company'], where: { name: 'Bob' }, name: 'bobs' }));
    expect([json.name, JSON.parse(json.text)]).toEqual(['bobs.json', [{ id: 'p2', name: 'Bob', company: 'c1' }]]);
    const cards = await taken(() => out.exportRecords({ from: m.person, format: 'vcard', vcard: { org: 'company' } }));
    expect(cards.text).toContain('ORG:Mill Oy\r\nEMAIL;TYPE=INTERNET:alice@example.com');
    expect(cards.text).toContain('FN:Bob');
    await expect(out.exportRecords({ from: m.person, fields: ['nope'] })).rejects.toThrow(/nope/);
  });
});
