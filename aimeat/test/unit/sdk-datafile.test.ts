/**
 * @file test/unit/sdk-datafile.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description aimeat-datafile (src/static/sdk-libs/datafile/): a person's data out as a JSON file
 *   or a CSV a spreadsheet opens right, and a file back in, read, checked and shown before it is
 *   saved. Each case below is one way the hand-written exports and imports of 2026-12-19 went wrong:
 *   a CSV with no byte-order mark (Excel showed ä wrong), a comma file in a decimal-comma region,
 *   a cell a spreadsheet runs as a formula, an Excel "CSV" in Windows-1252 read as UTF-8, a backup of
 *   another app taken in, and an import written over the data before anyone looked at it.
 * @usage cd aimeat && pnpm exec vitest run test/unit/sdk-datafile.test.ts
 * @version-history
 *   2026-12-24 — The default limit is 50 MB.
 *   v1.0.0 — 2026-12-20 — Initial (wish-kirjasto-tietojen-vientiin-ja-tuontiin-json-csv).
 */
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { installGlobals } from './phaser-stub.mjs';

/** The browser globals the stub DOM (installGlobals) puts in place; the test program has no DOM lib. */
declare const window: any;

// The library is plain JavaScript with no declaration files, so its modules are loaded by a path
// the compiler does not resolve.
const LIB = '../../src/static/sdk-libs/';

let restore: any;
let doc: any;
let W: any;
let R: any;
let V: any;
let P: any;
let parseTable: (text: string) => any[];

beforeAll(async () => {
  restore = installGlobals({ motion: 'less' });
  doc = restore.document;
  W = await import(LIB + 'datafile/write.js');
  R = await import(LIB + 'datafile/read.js');
  V = await import(LIB + 'datafile/values.js');
  P = await import(LIB + 'datafile/preview.js');
  await import(LIB + 'datapackage/index.js');
  parseTable = window.AIMEAT.datapackage.parseTable;
});
afterAll(() => restore());
afterEach(() => { vi.restoreAllMocks(); window.AIMEAT.auth = undefined; });

/** The person's region, as aimeat-auth reports it from their profile. */
function region(tag: string) {
  window.AIMEAT.auth = { displayPrefs: () => ({ region: tag, timezone: null }) };
}

/** Run a save with the browser's download replaced, and answer the text that would be downloaded. */
async function downloaded(run: () => any): Promise<{ text: string; type: string; name: string; answer: any }> {
  let blob: Blob | null = null;
  vi.spyOn(URL, 'createObjectURL').mockImplementation((b: any) => { blob = b; return 'blob:test'; });
  vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {});
  let name = '';
  const realCreate = doc.createElement.bind(doc);
  vi.spyOn(doc, 'createElement').mockImplementation((tag: any) => {
    const node = realCreate(tag);
    if (tag === 'a') node.click = function () { name = this.download; };
    return node;
  });
  const answer = run();
  const b = blob as unknown as Blob;
  const bytes = new Uint8Array(await b.arrayBuffer());
  return { text: new TextDecoder('utf-8', { ignoreBOM: true }).decode(bytes), type: b.type, name, answer };
}

describe('a CSV a spreadsheet opens right', () => {
  it('starts with a byte-order mark, so Excel reads ä and ö as UTF-8', async () => {
    region('en-US');
    const d = await downloaded(() => W.saveCsv([{ nimi: 'Äänekoski', määrä: 2 }], { name: 'kunnat' }));
    expect(d.text.charCodeAt(0)).toBe(0xFEFF);
    expect(d.text.slice(1)).toBe('nimi,määrä\r\nÄänekoski,2\r\n');
    expect(d.name).toBe('kunnat.csv');
    expect(d.type).toBe('text/csv;charset=utf-8');
    expect(d.answer).toMatchObject({ name: 'kunnat.csv', rows: 1, columns: 2, separator: ',' });
  });

  it('uses a semicolon and a decimal comma where the person\'s region writes 1,5', async () => {
    region('fi-FI');
    const d = await downloaded(() => W.saveCsv([{ item: 'Kahvi', price: 1.5 }, { item: 'Tee, vihreä', price: 2 }]));
    expect(d.text.slice(1)).toBe('item;price\r\nKahvi;1,5\r\nTee, vihreä;2\r\n');
    expect(d.answer.separator).toBe(';');
  });

  it('quotes a field with the separator, a quote or a line break, and doubles the quote', () => {
    const csv = W.toCsv([{ a: 'x,y', b: 'say "hi"', c: 'two\nlines', d: ' padded ' }], { separator: ',' });
    expect(csv).toBe('a,b,c,d\r\n"x,y","say ""hi""","two\nlines"," padded "\r\n');
  });

  it('puts an apostrophe before text a spreadsheet would run as a formula, and keeps a number as it is', () => {
    const csv = W.toCsv([{ a: '=HYPERLINK("x")', b: '@SUM(1)', c: '-5', d: -5, e: '+1 more' }], { separator: ',' });
    expect(csv.split('\r\n')[1]).toBe('"\'=HYPERLINK(""x"")",\'@SUM(1),-5,-5,\'+1 more');
    const raw = W.toCsv([{ a: '=1+1' }], { separator: ',', safe: false });
    expect(raw.split('\r\n')[1]).toBe('=1+1');
  });

  it('takes named columns with labels and a computed value, and writes a list as JSON and a moment as ISO', () => {
    const rows = [{ qty: 2, price: 3, tags: ['a', 'b'], at: new Date('2026-12-20T08:00:00Z') }];
    const csv = W.toCsv(rows, { separator: ';', columns: [{ key: 'qty', label: 'Määrä' }, { label: 'Yhteensä', value: (r: any) => r.qty * r.price * 1.25 }, 'tags', 'at'] });
    expect(csv).toBe('Määrä;Yhteensä;tags;at\r\n2;7,5;"[""a"",""b""]";2026-12-20T08:00:00.000Z\r\n');
  });

  it('names the file after the page and today when no name is given, and takes out what no file system accepts', () => {
    doc.title = 'Kulut: joulukuu';
    expect(W.fileName(undefined, 'csv')).toMatch(/^Kulut- joulukuu-\d{4}-\d{2}-\d{2}\.csv$/);
    expect(W.fileName('raportti.CSV', 'csv')).toBe('raportti.CSV');
  });
});

describe('a JSON backup an app reads back', () => {
  it('goes inside an envelope that names the app and the version, and comes back unwrapped', () => {
    const text = W.toJson({ items: [1, 2] }, { app: 'expenses', version: 2 });
    const r = R.parse(text, { app: 'expenses', version: 2 });
    expect(r.ok).toBe(true);
    expect(r.data).toEqual({ items: [1, 2] });
    expect(r.meta).toMatchObject({ app: 'expenses', version: 2 });
  });

  it('refuses a backup of another app, and one from a newer version, in the person\'s language', () => {
    const other = R.parse(W.toJson([], { app: 'notes' }), { app: 'expenses', lang: 'fi' });
    expect(other.ok).toBe(false);
    expect(other.errors[0]).toMatchObject({ row: 0, code: 'wrongApp' });
    expect(other.errors[0].message).toBe('Tämän tiedoston on tallentanut notes, ei expenses.');
    const newer = R.parse(W.toJson([], { app: 'expenses', version: 3 }), { app: 'expenses', version: 2 });
    expect(newer.errors[0].code).toBe('newerVersion');
  });

  it('answers a file that is not JSON with the reason, and never throws', () => {
    const r = R.parse('{ "a": ', { kind: 'json' });
    expect(r.ok).toBe(false);
    expect(r.errors[0].code).toBe('notJson');
    expect(R.parse('', {}).errors[0].code).toBe('empty');
  });

  it('checks a JSON list of rows like a CSV, numbering the first item 1', () => {
    const r = R.parse(JSON.stringify([{ name: 'a', n: '3' }, { name: '', n: 'x' }]), { columns: { n: 'integer' }, required: ['name'] });
    expect(r.rows[0].n).toBe(3);
    expect(r.errors.map((e: any) => [e.row, e.code])).toEqual([[2, 'integer'], [2, 'required']]);
    expect(r.good).toEqual([{ name: 'a', n: 3 }]);
  });
});

describe('a CSV read back in', () => {
  it('finds the separator, drops the byte-order mark, and reads a quoted line break', () => {
    const r = R.parse('\uFEFFnimi;muistiinpano\r\nAino;"kaksi\nriviä"\r\n', {});
    expect(r).toMatchObject({ ok: true, kind: 'csv', separator: ';', columns: ['nimi', 'muistiinpano'] });
    expect(r.rows).toEqual([{ nimi: 'Aino', muistiinpano: 'kaksi\nriviä' }]);
  });

  it('types each column, reads a decimal comma in a semicolon file, and names each wrong cell with its row', () => {
    const csv = 'item;price;due;paid\nKahvi;1,5;31.12.2026;kyllä\nTee;1 234,50;2026-02-30;ei\nKeksi;abc;1.1.2027;ehkä\n';
    const r = R.parse(csv, { columns: { price: 'number', due: 'date', paid: 'boolean' }, lang: 'en' });
    expect(r.rows[0]).toEqual({ item: 'Kahvi', price: 1.5, due: '2026-12-31', paid: true });
    expect(r.rows[1].price).toBe(1234.5);
    expect(r.errors.map((e: any) => [e.row, e.column, e.code])).toEqual([[3, 'due', 'date'], [4, 'price', 'number'], [4, 'paid', 'boolean']]);
    expect(r.errors[0].message).toBe('Row 3: due is not a date (2026-02-30). Write it as 2026-12-31 or 31.12.2026.');
    expect(r.good.map((x: any) => x.item)).toEqual(['Kahvi']);
  });

  it('refuses an amount nobody can read for sure rather than guessing it', () => {
    const r = R.parse('a,b\n"1,000",x\n', { columns: { a: 'number' } });
    expect(r.errors[0]).toMatchObject({ row: 2, column: 'a', code: 'number' });
  });

  it('keeps the row numbers a spreadsheet shows when a line is empty, and names a row with the wrong number of fields', () => {
    const r = R.parse('a,b\n1,2\n\n3\n', {});
    expect(r.rowNumbers).toEqual([2, 4]);
    expect(r.errors[0]).toMatchObject({ row: 4, code: 'fieldCount' });
    expect(r.rows[1]).toEqual({ a: '3', b: null });
  });

  it('names a column the app needs and the file does not have, and runs the app\'s own check', () => {
    const r = R.parse('name\nAino\nBo\n', { required: ['email'], check: (row: any) => (row.name.length < 3 ? 'the name is too short' : null) });
    expect(r.errors.map((e: any) => [e.row, e.code])).toEqual([[1, 'missingColumn'], [3, 'check']]);
  });

  it('reads the same records as the data package library, which shares the reader', () => {
    const text = '\uFEFFname,qty\n"Smith, J",001000\n';
    expect(parseTable(text)).toEqual([{ name: 'Smith, J', qty: '001000' }]);
    expect(R.parse(text, {}).rows).toEqual(parseTable(text));
  });

  it('round-trips its own export, numbers included, in a decimal-comma region', async () => {
    region('fi-FI');
    const rows = [{ item: 'Kahvi; tumma', price: 1.5, count: 2 }];
    const d = await downloaded(() => W.saveCsv(rows));
    const r = R.parse(d.text, { columns: { price: 'number', count: 'integer' } });
    expect(r.ok).toBe(true);
    expect(r.rows).toEqual(rows);
  });
});

describe('the encoding of a file is found, not assumed', () => {
  it('reads an Excel "CSV" written in Windows-1252 with ä intact', () => {
    const bytes = new Uint8Array([0x6E, 0x69, 0x6D, 0x69, 0x0A, 0xC4, 0xE4, 0x6E, 0x65, 0x0A]);   // "nimi\nÄäne\n"
    expect(R.decode(bytes)).toEqual({ text: 'nimi\nÄäne\n', encoding: 'windows-1252' });
  });

  it('reads UTF-8 with and without a byte-order mark, and UTF-16 with one', () => {
    expect(R.decode(new TextEncoder().encode('ä')).encoding).toBe('utf-8');
    expect(R.decode(new Uint8Array([0xEF, 0xBB, 0xBF, 0xC3, 0xA4]))).toEqual({ text: 'ä', encoding: 'utf-8' });
    expect(R.decode(new Uint8Array([0xFF, 0xFE, 0xE4, 0x00]))).toEqual({ text: 'ä', encoding: 'utf-16le' });
    // A UTF-8 file that itself holds a replacement character is still UTF-8.
    expect(R.decode(new Uint8Array([0x61, 0xEF, 0xBF, 0xBD, 0xC3, 0xA4])).encoding).toBe('utf-8');
  });

  it('reads a file through read(), and refuses one over the size limit before reading it', async () => {
    const ok = await R.read(new File([new Uint8Array([0x61, 0x0A, 0xE4, 0x0A])], 'x.csv'), {});
    expect(ok).toMatchObject({ ok: true, name: 'x.csv', encoding: 'windows-1252', rows: [{ a: 'ä' }] });
    const big = await R.read(new File(['a\n' + 'x'.repeat(2048)], 'big.csv'), { maxBytes: 1024, lang: 'fi' });
    expect(big.errors[0]).toMatchObject({ code: 'tooBig' });
    expect(big.errors[0].message).toBe('Tiedosto on 3 kt, ja raja on 1 kt.');
    const huge = await R.read({ size: 62.5 * 1024 * 1024, name: 'huge.csv', arrayBuffer: async () => new ArrayBuffer(0) }, { lang: 'fi' });
    expect(huge.errors[0].message).toBe('Tiedosto on 62,5 Mt, ja raja on 50 Mt.');
    await expect(R.read(null, {})).rejects.toThrow(/needs a File/);
  });
});

describe('a cell turned into its column\'s type', () => {
  it('reads yes and no in three languages, and a whole number only when it is one', () => {
    expect(V.toValue('Kyllä', 'boolean')).toEqual({ value: true });
    expect(V.toValue('no', 'boolean')).toEqual({ value: false });
    expect(V.toValue('2.5', 'integer')).toEqual({ error: 'integer' });
    expect(V.toValue('', 'number')).toEqual({ value: null });
    expect(V.toValue('31.12.2026 9.30', 'date')).toEqual({ value: '2026-12-31T09:30' });
  });
});

describe('the check before an import is saved', () => {
  function host(): any { const n = doc.createElement('div'); doc.body.appendChild(n); return n; }

  it('names every problem, marks the wrong cell, and holds Save while a problem stands', () => {
    const r = R.parse('name;n\nAino;1\nBo;x\n', { columns: { n: 'number' }, lang: 'en' });
    const h = host();
    const onSave = vi.fn();
    P.preview(h, r, { onSave, lang: 'en' });
    expect(h.querySelector('.adf-problems li').textContent).toBe('Row 3: n is not a number (x).');
    expect(h.querySelectorAll('tr.adf-bad').length).toBe(1);
    expect(h.querySelector('tr.adf-bad td').textContent).toBe('3');
    // A number is shown the way this reader writes it; the row keeps the number.
    region('fi-FI');
    const h2 = host();
    P.preview(h2, R.parse('name;n\nAino;1,5\n', { columns: { n: 'number' } }), { onSave, lang: 'en' });
    expect(h2.querySelectorAll('tbody td')[2].textContent).toBe('1,5');
    const save = h.querySelector('.adf-save');
    expect(save.disabled).toBe(true);
    save.click();
    expect(onSave).not.toHaveBeenCalled();
  });

  it('with partial, saves the rows that have no problem, and says it is saved', async () => {
    const r = R.parse('name;n\nAino;1\nBo;x\n', { columns: { n: 'number' } });
    const h = host();
    const onSave = vi.fn(async () => {});
    P.preview(h, r, { onSave, partial: true, lang: 'fi' });
    const save = h.querySelector('.adf-save');
    expect(save.textContent).toBe('Tallenna 1 kunnossa olevaa riviä');
    save.click();
    await new Promise((ok) => setTimeout(ok, 0));
    expect(onSave).toHaveBeenCalledWith([{ name: 'Aino', n: 1 }], r);
    expect(h.querySelector('.adf-status').textContent).toBe('Tallennettu.');
  });

  it('says a refused save under the button and lets the person try again', async () => {
    const r = R.parse('name\nAino\n', {});
    const h = host();
    P.preview(h, r, { onSave: () => Promise.reject(new Error('quota')), lang: 'en' });
    h.querySelector('.adf-save').click();
    await new Promise((ok) => setTimeout(ok, 0));
    expect(h.querySelector('.adf-status').textContent).toBe('Saving failed: quota');
    expect(h.querySelector('.adf-save').disabled).toBe(false);
  });

  it('Cancel takes the check away and tells the page', () => {
    const r = R.parse('name\nAino\n', {});
    const h = host();
    const onCancel = vi.fn();
    P.preview(h, r, { onSave: () => {}, onCancel });
    h.querySelector('.adf-cancel').click();
    expect(onCancel).toHaveBeenCalled();
    expect(h.querySelector('.adf-preview')).toBe(null);
  });
});
