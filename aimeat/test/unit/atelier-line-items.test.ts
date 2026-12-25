/**
 * @file test/unit/atelier-line-items.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The rows inside one record (atelier/line-items.js): numbers as a person writes them,
 *   calculated columns and sums while typing, products, moving and removing with Undo, saving with its
 *   refusals, and stored rows that change while there are unsaved changes.
 * @version-history
 *   v1.0.0 — 2026-12-25 — Initial.
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { installGlobals } from './phaser-stub.mjs';

declare const document: any;

let restore: () => void;
let lineItems: any, cells: any, i18n: any;
let open: any[] = [];

const all = (root: any): any[] => [root, ...(root.children || []).flatMap(all)];
const parts = (root: any, name: string) => all(root).filter((n) => n.attrs?.['data-ak-part'] === name);
const part = (root: any, name: string) => parts(root, name)[0];
const act = (root: any, id: string) => all(root).find((n) => n.attrs?.['data-ak-act'] === id);
const cell = (l: any, row: number, name: string) => all(parts(l.el, 'row')[row]).find((n) => n.attrs?.['data-ak-field'] === name);
const input = (l: any, row: number, name: string) => part(cell(l, row, name), 'input');
const say = (c: any, value: any, event = 'input') => { if (typeof value === 'boolean') c.checked = value; else c.value = value; c.dispatchEvent({ type: event, bubbles: true }); };
const type = (l: any, row: number, name: string, value: any, event = 'input') => say(input(l, row, name), value, event);
const error = (l: any, row: number, name: string) => { const e = part(cell(l, row, name), 'error'); return e.hidden ? '' : e.textContent; };
const settle = async () => { for (let i = 0; i < 10; i++) await new Promise((r) => setTimeout(r, 0)); };
const make = (spec: any) => { const h = document.createElement('div'); document.body.appendChild(h); const l = lineItems({ target: h, columns: COLUMNS, items: ITEMS, ...spec }); open.push(l); return l; };
const undoToast = () => all(document.body).filter((n) => n.attrs?.class === 'ak-toast').at(-1).querySelector('button').click();
const names = (l: any) => l.rows().map((r: any) => r.what);
const save = async (l: any) => { act(l.el, 'save').click(); await settle(); };

const COLUMNS = [
  { name: 'what', label: 'What', type: 'text', required: true },
  { name: 'n', label: 'Quantity', type: 'number', min: 0, step: 0.5 },
  { name: 'price', label: 'Price', type: 'money', currency: 'EUR' },
  { name: 'sum', label: 'Total', type: 'money', currency: 'EUR', value: (r: any) => r.n * r.price },
];
const ITEMS = [{ id: '1', what: 'Boards', n: 2, price: 10 }, { id: '2', what: 'Nails', n: 1, price: 4.5 }, { id: '3', what: 'Work', n: 3, price: 40 }];
const totals = (rows: any[], extra: any) => [{ label: 'All', value: rows.reduce((s, r) => s + r.sum, 0) - (extra.discount || 0), type: 'money', strong: true }];
const sum = (l: any) => part(l.el, 'totals').textContent;

beforeAll(async () => {
  restore = installGlobals({ motion: 'less' });
  (globalThis as any).AIMEAT = { auth: { displayPrefs: () => ({ region: 'en-GB', timezone: 'UTC' }) } };
  // @ts-expect-error a served library's ESM source, JSDoc-typed, with no declaration file
  ({ lineItems } = await import('../../src/static/sdk-libs/atelier/line-items.js'));
  // @ts-expect-error a served library's ESM source, JSDoc-typed, with no declaration file
  cells = await import('../../src/static/sdk-libs/atelier/line-cells.js');
  // @ts-expect-error a served library's ESM source, JSDoc-typed, with no declaration file
  ({ i18n } = await import('../../src/static/sdk-libs/atelier/i18n.js'));
});
afterAll(() => { delete (globalThis as any).AIMEAT; restore(); });
beforeEach(() => { i18n.setLang('en'); });
afterEach(() => { open.forEach((l) => l.destroy()); open = []; });

describe('numbers', () => {
  it('reads a decimal comma, a point, groups and signs, and refuses what is no number', () => {
    const read = cells.readNumber;
    expect(['12,5', '12.5', '1,125', ' 7 ', '-0,5', '\u22123', '1 234,50', '1,234.50', '5 €', ',5'].map(read)).toEqual([12.5, 12.5, 1.125, 7, -0.5, -3, 1234.5, 1234.5, 5, 0.5]);
    expect(read('')).toBeNull();
    for (const bad of ['a dozen', '12 kg', '1,2,3', '-', '1e5']) expect(read(bad), bad).toBeNaN();
  });
  it('shows a number so that it reads back the same', () => {
    for (const region of ['fi-FI', 'en-GB', 'es-ES', 'ar-EG']) {
      (globalThis as any).AIMEAT.auth.displayPrefs = () => ({ region, timezone: 'UTC' });
      for (const n of [0, -3.25, 1234567.891, 0.005]) expect(cells.readNumber(cells.showNumber(n, true)), region + n).toBe(n);
    }
    (globalThis as any).AIMEAT.auth.displayPrefs = () => ({ region: 'fi-FI', timezone: 'UTC' });
    expect(cells.showNumber(12.5, true)).toBe('12,50');
    (globalThis as any).AIMEAT.auth.displayPrefs = () => ({ region: 'en-GB', timezone: 'UTC' });
  });
});

describe('typing', () => {
  it('counts the columns and the sums at once, with a decimal comma', () => {
    const onChange = vi.fn();
    const l = make({ totals, onChange, onSave: () => undefined });
    expect(sum(l)).toBe('All€144.50');
    expect([l.dirty(), part(l.el, 'bar').hidden]).toEqual([false, true]);
    type(l, 0, 'n', '2,5');
    expect(part(cell(l, 0, 'sum'), 'calculated').textContent).toBe('€25.00');
    expect(sum(l)).toBe('All€149.50');
    expect(l.rows()[0]).toEqual({ id: '1', what: 'Boards', n: 2.5, price: 10, sum: 25 });
    expect(onChange.mock.lastCall![0][0].sum).toBe(25);
    expect([l.dirty(), part(l.el, 'bar').hidden]).toEqual([true, false]);
    expect(part(l.el, 'bar').textContent).toContain('not saved yet');
    type(l, 0, 'n', '2');
    expect([l.dirty(), part(l.el, 'bar').hidden]).toEqual([false, true]);
  });

  it('says at the field that a number cannot be read, and keeps what was typed', () => {
    const l = make({ onSave: () => undefined });
    type(l, 0, 'n', 'two');
    expect(error(l, 0, 'n')).toBe('');
    type(l, 0, 'n', 'two', 'change');
    expect(error(l, 0, 'n')).toBe('Write a number, for example 12.50.');
    expect([input(l, 0, 'n').value, l.rows()[0].n, l.dirty()]).toEqual(['two', null, true]);
    type(l, 0, 'n', '2');
    expect(error(l, 0, 'n')).toBe('');
  });

  it('steps a number with the arrow keys and stays over the least value', () => {
    const l = make({});
    const c = input(l, 1, 'n');
    c.dispatchEvent({ type: 'keydown', key: 'ArrowUp' });
    expect(l.rows()[1].n).toBe(1.5);
    for (let i = 0; i < 5; i++) c.dispatchEvent({ type: 'keydown', key: 'ArrowDown' });
    expect(l.rows()[1].n).toBe(0);
  });

  it('has a control for every type of column', () => {
    const l = make({ columns: [{ name: 'a', label: 'A', type: 'longtext' }, { name: 'b', label: 'B', type: 'choice', options: { x: 'Ex' } }, { name: 'c', label: 'C', type: 'yesno' }, { name: 'd', label: 'D', type: 'date' }, { name: 'e', label: 'E', type: 'text', readonly: true }], items: [{ a: 'x', b: 'old', c: true, d: '2026-12-25', e: 'fixed' }] });
    expect(['a', 'b', 'c', 'd'].map((n) => input(l, 0, n).tagName + ':' + input(l, 0, n).type)).toEqual(['TEXTAREA:', 'SELECT:', 'INPUT:checkbox', 'INPUT:date']);
    expect(input(l, 0, 'b').options.map((o: any) => o.value)).toEqual(['', 'x', 'old']);
    expect(part(cell(l, 0, 'e'), 'value').textContent).toBe('fixed');
    type(l, 0, 'c', false, 'change');
    type(l, 0, 'a', '');
    expect(l.rows()[0]).toMatchObject({ a: null, c: false });
    for (const n of ['a', 'b', 'c', 'd']) expect(all(cell(l, 0, n)).find((x) => x.tagName === 'LABEL').attrs.for).toBe(input(l, 0, n).id);
  });
});

describe('rows', () => {
  it('moves, and keeps the keyboard on the row', () => {
    const l = make({});
    parts(l.el, 'up')[2].click();
    expect(names(l)).toEqual(['Boards', 'Work', 'Nails']);
    expect(document.activeElement).toBe(parts(l.el, 'up')[1]);
    parts(l.el, 'up')[1].click();
    expect(names(l)).toEqual(['Work', 'Boards', 'Nails']);
    expect(document.activeElement).toBe(parts(l.el, 'down')[0]);
    expect(parts(l.el, 'up').map((b) => b.disabled)).toEqual([true, false, false]);
    expect(parts(l.el, 'down')[1].getAttribute('aria-label')).toBe('Move row 2 down');
    expect(l.dirty()).toBe(true);
  });

  it('removes with an undo that puts the row back where it was', () => {
    const l = make({ totals });
    parts(l.el, 'remove')[1].click();
    expect(names(l)).toEqual(['Boards', 'Work']);
    expect(sum(l)).toBe('All€140.00');
    undoToast();
    expect(names(l)).toEqual(['Boards', 'Nails', 'Work']);
    expect(l.dirty()).toBe(false);
  });

  it('adds a row of one\'s own or of a product, which the person may change', () => {
    const l = make({ items: [], add: { values: { n: 1 } }, products: { from: [{ id: 'p', name: 'Door', cost: 99 }], values: (p: any) => ({ what: p.name, price: p.cost, product: p.id }) } });
    expect(part(l.el, 'empty').hidden).toBe(false);
    part(l.el, 'add').click();
    expect(l.rows()).toEqual([{ n: 1, price: null, sum: 0 }]);
    expect(document.activeElement).toBe(input(l, 0, 'what'));
    const pick = part(part(l.el, 'adder'), 'input');
    expect(pick.options.map((o: any) => o.textContent)).toEqual(['A row of your own', 'Door']);
    say(pick, 'p', 'change');
    expect(l.rows()).toHaveLength(1);
    part(l.el, 'add').click();
    expect(l.rows()[1]).toEqual({ n: 1, what: 'Door', price: 99, product: 'p', sum: 99 });
    expect(pick.value).toBe('');
    type(l, 1, 'price', '80');
    expect(l.rows()[1].sum).toBe(80);
  });

  it('fills other cells from a column\'s new value, once per value, and hands a sum the fields under the rows', () => {
    const asked: any[] = [];
    const columns = [
      { name: 'product', label: 'Product', type: 'choice', options: { door: 'Door', sill: 'Sill' }, onChange: (v: any, row: any) => { asked.push([v, row.n]); return v === 'door' ? { price: 99, what: 'Oak door' } : undefined; } },
      ...COLUMNS.slice(0, 3), { ...COLUMNS[3]!, value: (r: any, _all: any[], extra: any) => r.n * r.price * (1 - (extra.off || 0) / 100) },
    ];
    const l = make({ columns, items: [{ id: '1', what: 'Work', n: 2, price: 10 }], extra: [{ name: 'off', label: 'Off, %', type: 'number', value: 50 }] });
    expect(l.rows()[0].sum).toBe(10);
    type(l, 0, 'product', 'door');
    type(l, 0, 'product', 'door', 'change');
    expect([input(l, 0, 'price').value, input(l, 0, 'what').value, l.rows()[0].sum]).toEqual(['99', 'Oak door', 99]);
    type(l, 0, 'price', '80', 'change');
    type(l, 0, 'product', 'door', 'change');
    expect(l.rows()[0].price).toBe(80);
    type(l, 0, 'product', 'sill', 'change');
    expect([asked, l.rows()[0].price]).toEqual([[['door', 2], ['sill', 2]], 80]);
  });

  it('draws the first 100 of many, counts all, and draws a new one', () => {
    const l = make({ items: Array.from({ length: 1000 }, (_, i) => ({ id: String(i), what: 'w' + i, n: 1, price: 1 })), totals });
    expect(parts(l.el, 'row')).toHaveLength(100);
    expect(sum(l)).toBe('All€1,000.00');
    act(l.el, 'more').click();
    expect(parts(l.el, 'row')).toHaveLength(200);
    part(l.el, 'add').click();
    expect(parts(l.el, 'row')).toHaveLength(201);
    expect(part(parts(l.el, 'row')[200], 'number').textContent).toBe('1001');
  });
});

describe('saving', () => {
  it('hands over the rows and the fields under them, and is then clean', async () => {
    const onSave = vi.fn();
    const l = make({ onSave, totals, extra: [{ name: 'discount', label: 'Discount', type: 'number', value: 5, min: 0 }] });
    expect(sum(l)).toBe('All€139.50');
    say(part(part(l.el, 'extra'), 'input'), '7,5');
    expect(sum(l)).toBe('All€137.00');
    type(l, 0, 'what', 'Planks');
    await save(l);
    expect(onSave.mock.lastCall![0].map((r: any) => r.what)).toEqual(['Planks', 'Nails', 'Work']);
    expect(onSave.mock.lastCall![1]).toEqual({ discount: 7.5 });
    expect([l.dirty(), part(l.el, 'bar').hidden, part(l.el, 'said').textContent]).toEqual([false, true, 'Saved.']);
    l.set({ editable: false, reason: 'Sent.' });
    expect(part(l.el, 'extra').textContent).toBe('Discount7.5');
  });

  it('is held back by a required field, an unread number and a value under the least', async () => {
    const onSave = vi.fn();
    const l = make({ onSave, extra: [{ name: 'discount', label: 'Discount', type: 'number', max: 10 }] });
    type(l, 0, 'what', '');
    type(l, 1, 'n', '-1');
    type(l, 2, 'price', 'x');
    say(part(part(l.el, 'extra'), 'input'), '11');
    await save(l);
    expect(onSave).not.toHaveBeenCalled();
    expect([error(l, 0, 'what'), error(l, 1, 'n'), error(l, 2, 'price')].every(Boolean)).toBe(true);
    expect(part(part(l.el, 'extra'), 'error').hidden).toBe(false);
    expect(document.activeElement).toBe(input(l, 0, 'what'));
  });

  it('puts a refusal at the row it names, wherever that row is now, and keeps the changes', async () => {
    let refuse: any;
    const l = make({ onSave: () => new Promise((_r, no) => { refuse = no; }) });
    type(l, 2, 'what', 'Digging');
    act(l.el, 'save').click();
    await settle();
    parts(l.el, 'up')[2].click();
    refuse({ line: 2, field: 'price', message: 'Over the limit.' });
    await settle();
    expect(error(l, 1, 'price')).toBe('Over the limit.');
    expect(error(l, 2, 'price')).toBe('');
    expect(l.dirty()).toBe(true);
    act(l.el, 'save').click();
    await settle();
    refuse(new Error('Closed.'));
    await settle();
    expect([part(l.el, 'refusal').hidden, part(l.el, 'refusal').textContent]).toEqual([false, 'Closed.']);
  });

  it('keeps what is typed while the save is on its way as a new change', async () => {
    let end: any;
    const l = make({ onSave: () => new Promise((r) => { end = r; }) });
    type(l, 0, 'what', 'A');
    act(l.el, 'save').click();
    await settle();
    type(l, 1, 'what', 'B');
    l.set({ items: [{ ...ITEMS[0], what: 'A' }, ITEMS[1], ITEMS[2]] });
    end();
    await settle();
    expect([names(l), l.dirty(), part(l.el, 'changed').hidden]).toEqual([['A', 'B', 'Work'], true, true]);
  });

  it('is not saved when onSave answers false', async () => {
    const l = make({ onSave: () => false });
    type(l, 0, 'what', 'A');
    await save(l);
    expect(l.dirty()).toBe(true);
  });

  it('undoes the changes, and that can be undone', () => {
    const l = make({ onSave: () => undefined });
    type(l, 0, 'what', 'A');
    parts(l.el, 'remove')[2].click();
    act(l.el, 'reset').click();
    expect([names(l), l.dirty(), input(l, 0, 'what').value]).toEqual([['Boards', 'Nails', 'Work'], false, 'Boards']);
    undoToast();
    expect([names(l), l.dirty()]).toEqual([['A', 'Nails'], true]);
  });
});

describe('stored rows that change', () => {
  const next = [{ id: '9', what: 'New', n: 1, price: 1 }];

  it('are shown at once when there is nothing unsaved', () => {
    const l = make({ onSave: () => undefined });
    const field = input(l, 0, 'what');
    l.set({ items: ITEMS.map((r) => ({ ...r })) });
    expect(input(l, 0, 'what')).toBe(field);
    l.set({ items: next });
    expect([names(l), l.dirty()]).toEqual([['New'], false]);
  });

  it('leave unsaved changes in place, say so, and are one press away', () => {
    const l = make({ onSave: () => undefined });
    type(l, 0, 'what', 'Mine');
    l.set({ items: ITEMS.map((r) => ({ ...r })) });
    expect(part(l.el, 'changed').hidden).toBe(true);
    l.set({ items: next });
    expect([names(l)[0], part(l.el, 'changed').hidden, l.dirty()]).toEqual(['Mine', false, true]);
    expect(part(l.el, 'changed').textContent).toContain('have changed');
    act(l.el, 'stored').click();
    expect([names(l), part(l.el, 'changed').hidden, l.dirty()]).toEqual([['New'], true, false]);
  });

  it('take the stored value of a field the person did not touch', () => {
    const extra = (a: number, b: number) => [{ name: 'a', label: 'A', type: 'number', value: a }, { name: 'b', label: 'B', type: 'number', value: b }];
    const l = make({ extra: extra(1, 1), onSave: () => undefined });
    say(part(part(l.el, 'extra'), 'input'), '5');
    l.set({ extra: extra(2, 2) });
    expect(l.extra()).toEqual({ a: 5, b: 2 });
    expect(part(l.el, 'changed').hidden).toBe(false);
  });
});

describe('read-only, language and destroy', () => {
  it('draws text with the reason above, no fields and no buttons', () => {
    const l = make({ editable: false, reason: 'The quote is sent.', totals, onSave: () => undefined });
    expect([part(l.el, 'reason').textContent, part(l.el, 'reason').hidden]).toEqual(['The quote is sent.', false]);
    expect(all(part(l.el, 'table')).some((n) => ['INPUT', 'BUTTON'].includes(n.tagName))).toBe(false);
    expect(part(l.el, 'adder').hidden).toBe(true);
    expect(part(cell(l, 1, 'price'), 'value').textContent).toBe('€4.50');
    expect(sum(l)).toBe('All€144.50');
  });

  it('shows what is stored when it becomes read-only, and brings unsaved changes back', () => {
    const l = make({ onSave: () => undefined });
    type(l, 0, 'what', 'Mine');
    l.set({ editable: false });
    expect([names(l)[0], part(l.el, 'changed').hidden, l.dirty()]).toEqual(['Boards', false, true]);
    l.set({ editable: true });
    expect([names(l)[0], l.dirty(), input(l, 0, 'what').value, part(l.el, 'changed').hidden]).toEqual(['Mine', true, 'Mine', true]);
  });

  it('keeps the changes over a change of language', () => {
    const l = make({ onSave: () => undefined, extra: [{ name: 'note', label: 'Note' }] });
    type(l, 0, 'what', 'Mine');
    say(part(part(l.el, 'extra'), 'input'), 'x');
    i18n.setLang('fi');
    expect([names(l)[0], l.extra().note, act(l.el, 'save').textContent]).toEqual(['Mine', 'x', 'Tallenna']);
  });

  it('is gone after destroy, its Undo too', () => {
    const l = make({});
    const h = l.el.parentNode;
    parts(l.el, 'remove')[0].click();
    l.destroy();
    expect(h.children).toHaveLength(0);
    expect(all(document.body).filter((n) => n.attrs?.class === 'ak-toast')).toHaveLength(0);
    i18n.setLang('fi');
  });
});
