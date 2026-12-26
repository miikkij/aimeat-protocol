/**
 * @file test/unit/atelier-sheet-grid.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The editable grid (atelier/sheet-grid.js): numbers, days and months as a person or Excel writes
 *   them, a block of cells pasted and filled, Undo over rows that came from the store meanwhile, texts in several
 *   languages, the marks of wrong cells, and the menu that gives the keyboard back.
 *   What needs a layout (the choice by mouse, scrolling, the narrow view) is not here: the stub has none.
 * @version-history
 *   v1.0.0 — 2026-12-26 — Initial.
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { installGlobals } from './phaser-stub.mjs';

declare const document: any;

let restore: () => void;
let sheetGrid: any, values: any, i18n: any, menu: any;
let open: any[] = [];
let heard: any[] = [];

const all = (root: any): any[] => [root, ...(root.children || []).flatMap(all)];
const parts = (root: any, name: string) => all(root).filter((n) => n.attrs?.['data-ak-part'] === name);
const cell = (g: any, row: number, col: number) => parts(parts(g.el, 'row')[row], 'cell')[col];
const table = (g: any) => parts(g.el, 'table')[0];
const key = (n: any, k: string, more = {}) => n.dispatchEvent({ type: 'keydown', key: k, bubbles: true, preventDefault() {}, stopPropagation() {}, getModifierState: () => false, ...more });
const editor = (g: any) => parts(g.el, 'editor')[0];
const write = (g: any, text: string) => { key(table(g), text[0]); editor(g).value = text; key(editor(g), 'Enter'); };
const pasteText = (text: string) => document.dispatchEvent({ type: 'paste', preventDefault() {}, clipboardData: { getData: () => text } });
const make = (spec: any = {}) => {
  const h = document.createElement('div');
  document.body.appendChild(h);
  const g = sheetGrid({ target: h, columns: COLUMNS, rows: ROWS, onChange: (rows: any[], what: any) => heard.push(what), ...spec });
  open.push(g);
  return g;
};

const COLUMNS = [
  { name: 'what', label: 'What', required: true },
  { name: 'group', label: 'Group', type: 'choice', options: [{ value: 'w', label: { en: 'Wood', fi: 'Puu' } }, { value: 'm', label: { en: 'Metal', fi: 'Metalli' }, also: ['steel'] }] },
  { name: 'price', label: 'Price', type: 'money', currency: 'EUR', min: 0, sum: true },
  { name: 'start', label: 'Start', type: 'month' },
];
const ROWS = [
  { id: 'a', what: 'Boards', group: 'w', price: 10, start: '2026-01', secret: 1 },
  { id: 'b', what: 'Nails', group: 'm', price: 4.5, start: '2026-02' },
  { id: 'c', what: 'Work', group: 'w', price: 40, start: '' },
];

beforeAll(async () => {
  restore = installGlobals({ motion: 'less' });
  (globalThis as any).AIMEAT = { auth: { displayPrefs: () => ({ region: 'en-GB', timezone: 'UTC' }) } };
  // @ts-expect-error a served library's ESM source, JSDoc-typed, with no declaration file
  ({ sheetGrid } = await import('../../src/static/sdk-libs/atelier/sheet-grid.js'));
  // @ts-expect-error a served library's ESM source, JSDoc-typed, with no declaration file
  values = await import('../../src/static/sdk-libs/atelier/sheet-grid-values.js');
  // @ts-expect-error a served library's ESM source, JSDoc-typed, with no declaration file
  ({ i18n } = await import('../../src/static/sdk-libs/atelier/i18n.js'));
  // @ts-expect-error a served library's ESM source, JSDoc-typed, with no declaration file
  ({ menu } = await import('../../src/static/sdk-libs/atelier/menu.js'));
});
afterAll(() => { delete (globalThis as any).AIMEAT; restore(); });
beforeEach(() => { i18n.setLang('en'); heard = []; });
afterEach(() => { open.forEach((g) => g.destroy()); open = []; });

describe('what a person writes', () => {
  const money = { name: 'x', type: 'money', currency: 'EUR' };
  const read = (text: string, col: any = money) => values.readValue(col, text);

  it('reads numbers with groups, signs, currency and brackets', () => {
    for (const [text, n] of [['1,250.50', 1250.5], ['1 250,50', 1250.5], ['1.250,50', 1250.5], ['€12', 12], ['12 e', 12], ['EUR 7', 7], ['(30)', -30], ['\u22125', -5], ['0,125', 0.125]] as [string, number][]) {
      expect(read(text), text).toEqual({ value: n });
    }
  });
  it('asks which number is meant, and keeps what is no number', () => {
    expect(read('1.234').value).toBe(1.234);
    expect(read('1,234').value).toBe(1234);
    expect(read('12 kpl')).toMatchObject({ value: '12 kpl', why: ['number', expect.anything()] });
  });
  it('reads months, days and times', () => {
    const at = (type: string, text: string) => values.readValue({ name: 'x', type }, text).value;
    for (const text of ['2026-09', '9/2026', '9.2026', 'Sep 26', 'syyskuu 2026', '1.9.2026']) expect(at('month', text), text).toBe('2026-09');
    expect(at('date', '24.9.2026')).toBe('2026-09-24');
    expect(at('date', '31.2.2026')).toBe('31.2.2026');
    expect(at('time', '9.30')).toBe('09:30');
  });
  it('finds a choice by its value, its label in another language and its other names', () => {
    for (const text of ['m', 'Metal', 'metalli', 'STEEL']) expect(read(text, COLUMNS[1]).value, text).toBe('m');
    expect(read('Glass', COLUMNS[1]).why[0]).toBe('choice');
  });
  it('takes Excel cells with line breaks and quotes apart', () => {
    expect(values.parseTable('a\t"b\nc ""d"""\r\ne\t5" pipe\r\n')).toEqual([['a', 'b\nc "d"'], ['e', '5" pipe']]);
  });
  it('continues a steady step and repeats anything else', () => {
    expect([0, 1].map((k) => values.fillValue({ type: 'number' }, [1, 3], k))).toEqual([5, 7]);
    expect(values.fillValue({ type: 'month' }, ['2026-11', '2026-12'], 0)).toBe('2027-01');
    expect(values.fillValue({ type: 'text' }, ['a', 'b'], 2)).toBe('a');
  });
});

describe('two states of the rows', () => {
  const ids = (list: any[]) => list.map((r) => r.id).join('');
  it('lays a change over rows that changed elsewhere', () => {
    const from = [{ id: 'a', n: 1, m: 1 }, { id: 'b', n: 1 }], to = [{ id: 'a', n: 2, m: 1 }, { id: 'x' }, from[1]];
    const out = values.carried([{ id: 'a', n: 1, m: 9 }, { id: 'b', n: 5 }, { id: 'c' }], from, to);
    expect(ids(out)).toBe('axbc');
    expect(out[0]).toEqual({ id: 'a', n: 2, m: 9 });
    expect(out[2].n).toBe(5);
  });
  it('keeps a new order and what was removed', () => {
    const rows = ['a', 'b', 'c'].map((id) => ({ id }));
    expect(ids(values.carried([...rows, { id: 'd' }], rows, [rows[2], rows[0], rows[1]]))).toBe('cdab');
    expect(ids(values.carried([...rows, { id: 'd' }], rows, [rows[0], rows[2]]))).toBe('acd');
  });
});

describe('the grid', () => {
  it('types over a cell, goes down, and gives a new object for the changed row only', () => {
    const g = make();
    g.focus('a', 'price');
    write(g, '12,5');
    expect(g.rows()[0]).toEqual({ ...ROWS[0], price: 12.5 });
    expect(g.rows()[1]).toBe(ROWS[1]);
    expect(heard).toEqual([{ kind: 'edit', ids: ['a'] }]);
    expect(document.activeElement).toBe(cell(g, 1, 2));
  });
  it('Escape drops what was typed', () => {
    const g = make();
    g.focus('a', 'what');
    key(table(g), 'x');
    editor(g).value = 'xyz';
    key(editor(g), 'Escape');
    expect(g.rows()).toEqual(ROWS);
    expect(heard).toEqual([]);
  });
  it('pastes over the rows and adds the rest, and undoes it all at once', () => {
    const g = make();
    g.focus('c', 'what');
    pasteText('Glue\tMetalli\t3,20\t3/2026\nTape\t\tcheap\t\n');
    const [, , c, d] = g.rows();
    expect(c).toMatchObject({ id: 'c', what: 'Glue', group: 'm', price: 3.2, start: '2026-03' });
    expect(d).toMatchObject({ what: 'Tape', price: 'cheap' });
    expect(g.problems()).toMatchObject([{ id: d.id, name: 'price', text: 'cheap' }]);
    expect(g.undo()).toBe(true);
    expect(g.rows()).toEqual(ROWS);
    g.redo();
    expect(g.rows().length).toBe(4);
  });
  it('undoes the person\'s change and keeps what the store brought after it', () => {
    const g = make();
    g.focus('a', 'price');
    write(g, '99');
    g.sync(g.rows().map((r: any) => (r.id === 'a' ? { ...r, what: 'Planks' } : r)).concat({ id: 'z', what: 'New', price: 1 }));
    g.undo();
    expect(g.rows()[0]).toMatchObject({ what: 'Planks', price: 10 });
    expect(g.rows().map((r: any) => r.id)).toEqual(['a', 'b', 'c', 'z']);
    g.redo();
    expect(g.rows()[0]).toMatchObject({ what: 'Planks', price: 99 });
  });
  it('starts Undo anew for other rows, and keeps an open cell over them', () => {
    const g = make();
    g.focus('a', 'price');
    write(g, '99');
    g.focus('b', 'what');
    key(table(g), 'F2');
    editor(g).value = 'Screws';
    g.set({ rows: [{ ...ROWS[0], price: 1 }, ROWS[1]] });
    expect(g.canUndo()).toBe(false);
    expect(g.finish()[1].what).toBe('Screws');
  });
  it('puts the rows under headings with their sums', () => {
    const g = make({ groupBy: 'group', totals: true });
    expect(parts(g.el, 'group').map((n: any) => n.textContent)).toEqual(['Wood2 rows', 'Metal1 row']);
    expect(parts(g.el, 'head').filter((n: any) => n.tagName === 'TR').map((n: any) => n.children[1].textContent)).toEqual(['50', '4.50']);
    expect(parts(g.el, 'total')[0].textContent).toContain('54.50');
  });
  it('says at the cell why the app refused a row, until the row changes', () => {
    const g = make();
    g.mark('b', { field: 'price', message: 'Too cheap.' });
    expect(g.problems()).toMatchObject([{ id: 'b', name: 'price', reason: 'Too cheap.' }]);
    expect(cell(g, 1, 2).title).toBe('Too cheap.');
    g.focus('b', 'price');
    write(g, '6');
    expect(g.problems()).toEqual([]);
  });
  it('does not type into a closed row, a calculated column or a value that does not apply', () => {
    const g = make({ locked: (r: any) => r.id === 'a', columns: [COLUMNS[0], { ...COLUMNS[2], applies: (r: any) => r.what !== 'Work' }, { name: 'twice', type: 'number', value: (r: any) => r.price * 2 }] });
    for (const [id, name] of [['a', 'what'], ['c', 'price'], ['b', 'twice']]) { g.focus(id, name); key(table(g), 'F2'); expect(editor(g), id).toBeUndefined(); }
    expect(cell(g, 1, 2).textContent).toBe('9');
  });
});

describe('texts in several languages', () => {
  const rows = [{ id: 'a', name: { fi: 'Koti', en: '' } }, { id: 'b', name: 'Vanha' }];
  const columns = [{ name: 'name', label: { en: 'Name', fi: 'Nimi' }, languages: ['fi', 'en'] }];
  it('shows the other language dimmed and writes only the page\'s own', () => {
    const g = make({ rows, columns });
    expect(cell(g, 0, 0).textContent).toBe('Koti');
    expect(cell(g, 0, 0).hasAttribute('data-dim')).toBe(true);
    g.focus('a', 'name');
    key(table(g), 'F2');
    key(editor(g), 'Enter');
    expect(heard).toEqual([]);
    g.focus('b', 'name');
    write(g, 'Old');
    expect(g.rows().map((r: any) => r.name)).toEqual([{ fi: 'Koti', en: '' }, { fi: 'Vanha', en: 'Old' }]);
  });
  it('keeps an open cell in the language it was opened in', () => {
    const g = make({ rows, columns });
    g.focus('a', 'name');
    key(table(g), 'H');
    editor(g).value = 'Home';
    i18n.setLang('fi');
    expect(g.rows()[0].name).toEqual({ fi: 'Koti', en: 'Home' });
    expect(cell(g, 0, 0).textContent).toBe('Koti');
    expect(parts(g.el, 'head')[0].textContent).toBe('Nimi (fi)');
  });
});

describe('a menu opened at a point', () => {
  const opener = () => { const b = document.createElement('button'); document.body.appendChild(b); b.focus(); return b; };
  const box = () => all(document.body).filter((n) => n.attrs?.role === 'menu').at(-1);
  it('gives the keyboard back on Escape and after a choice, and before the choice runs', () => {
    const back = opener();
    let at: any = null;
    const m = menu({ items: [{ id: 'one', label: 'One', run: () => { at = document.activeElement; } }] });
    m.open({ x: 5, y: 5 }, true);
    expect(document.activeElement).not.toBe(back);
    key(box(), 'Escape');
    expect(document.activeElement).toBe(back);
    m.open({ x: 5, y: 5 }, true);
    parts(box(), 'item')[0].click();
    expect(at).toBe(back);
    m.destroy();
  });
  it('leaves the keyboard alone when a press outside closed it', () => {
    const back = opener();
    const m = menu({ items: [{ id: 'one', label: 'One' }] });
    m.open({ x: 5, y: 5 });
    m.close(false);
    expect(document.activeElement).not.toBe(back);
    m.destroy();
  });
});
