/**
 * @file test/unit/atelier-sheet-grid-model.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The editable grid with `from` (atelier/model-sheet.js, model-sheet-store.js) over a real data model whose
 *   store is in the test: what is stored after each change, a refused row that holds back nothing but itself, Undo,
 *   records that change elsewhere, and the lines inside one record.
 * @version-history
 *   v1.0.0 — 2026-12-26 — Initial.
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { installGlobals } from './phaser-stub.mjs';

declare const document: any;
declare const window: any;

let restore: () => void;
let sheetGrid: any, appModel: any;
let open: any[] = [];
let kept: Record<string, any[]>;
let calls: any[];
/** What the server says to a save, when it says no. */
let refuse: (kind: string, rec: any) => any;

const BLOCK = { app: 'stock', what: 'x', usedFor: 'y', kinds: {
  shelf: { label: 'Shelf', store: 'app', why: 'x', title: 'name', fields: { name: { type: 'text', label: 'Name' } } },
  item: { label: 'Item', store: 'app', why: 'x', title: 'name', fields: {
    name: { type: 'text', label: 'Name', required: true },
    shelf: { type: 'ref', to: 'shelf', label: 'Shelf' },
    kind: { type: 'choice', label: 'Kind', default: 'w', options: { w: { en: 'Wood', fi: 'Puu' }, m: { en: 'Metal', fi: 'Metalli' } } },
    price: { type: 'money', label: 'Price', currency: 'EUR', min: 0 },
    seen: { type: 'datetime', label: 'Seen' },
  } },
  plan: { label: 'Plan', store: 'app', why: 'x', title: 'name', fields: {
    name: { type: 'text', label: 'Name' },
    items: { type: 'lines', label: 'Items', title: 'name', fields: {
      name: { type: 'text', label: 'Name', languages: ['fi', 'en'], required: true }, amount: { type: 'money', label: 'Amount', currency: 'EUR' }, start: { type: 'month', label: 'Start' },
    } },
  } },
} };

const all = (root: any): any[] => [root, ...(root.children || []).flatMap(all)];
const parts = (root: any, name: string) => all(root).filter((n) => n.attrs?.['data-ak-part'] === name);
const cell = (g: any, row: number, col: number) => parts(parts(g.el, 'row')[row], 'cell')[col];
const table = (g: any) => parts(g.el, 'table')[0];
const key = (n: any, k: string, more = {}) => n.dispatchEvent({ type: 'keydown', key: k, bubbles: true, preventDefault() {}, stopPropagation() {}, getModifierState: () => false, ...more });
const editor = (g: any) => parts(g.el, 'editor')[0];
const write = (g: any, id: string, name: string, text: string) => { g.focus(id, name); key(table(g), 'x'); editor(g).value = text; key(editor(g), 'Enter'); };
const pasteText = (text: string) => document.dispatchEvent({ type: 'paste', preventDefault() {}, clipboardData: { getData: () => text } });
const settle = async () => { for (let i = 0; i < 20; i++) await new Promise((r) => setTimeout(r, 0)); };
const stored = (kind: string, id: string) => kept[kind].find((r) => r.id === id);

const model = async () => {
  const m = appModel({}, {
    load: async () => structuredClone(kept),
    save: async (kind: string, rec: any) => {
      const no = refuse(kind, rec);
      if (no) throw Object.assign(new Error(no.message), no);
      calls.push({ save: kind, id: rec.id });
      kept[kind] = kept[kind].some((r) => r.id === rec.id) ? kept[kind].map((r) => (r.id === rec.id ? structuredClone(rec) : r)) : kept[kind].concat(structuredClone(rec));
      return structuredClone(rec);
    },
    remove: async (kind: string, rec: any) => { const id = rec.id ?? rec; calls.push({ remove: kind, id }); kept[kind] = kept[kind].filter((r) => r.id !== id); },
  });
  await Promise.all([m.item.load(), m.shelf.load(), m.plan.load()]);
  return m;
};
const make = async (spec: (m: any) => any) => {
  const m = await model();
  const h = document.createElement('div');
  document.body.appendChild(h);
  const g = sheetGrid({ target: h, ...spec(m) });
  open.push(g);
  await settle();
  return { g, m };
};

beforeAll(async () => {
  restore = installGlobals({ motion: 'less' });
  window.AIMEAT = { auth: { getSession: () => ({ owner: 'bob' }), displayPrefs: () => ({ region: 'en-GB', timezone: 'UTC' }) } };
  (globalThis as any).AIMEAT = window.AIMEAT;
  const find = document.getElementById?.bind(document);
  document.getElementById = (id: string) => (id === 'aimeat-model' ? { textContent: JSON.stringify(BLOCK) } : find?.(id) ?? null);
  // @ts-expect-error a served library's ESM source, JSDoc-typed, with no declaration file
  ({ sheetGrid } = await import('../../src/static/sdk-libs/atelier/bound.js'));
  // @ts-expect-error a served library's ESM source, JSDoc-typed, with no declaration file
  ({ appModel } = await import('../../src/static/sdk-libs/data/model.js'));
  // @ts-expect-error a served library's ESM source, JSDoc-typed, with no declaration file
  (await import('../../src/static/sdk-libs/atelier/i18n.js')).i18n.setLang('en');
});
afterAll(() => { delete (globalThis as any).AIMEAT; restore(); });
beforeEach(() => {
  calls = [];
  refuse = () => null;
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
  kept = {
    shelf: [{ id: 's1', name: 'Left' }, { id: 's2', name: 'Right' }],
    item: [{ id: 'a', name: 'Boards', shelf: 's1', kind: 'w', price: 10 }, { id: 'b', name: 'Nails', kind: 'm', price: 4.5 }, { id: 'c', name: 'Glue', kind: 'w', price: 3 }],
    plan: [{ id: 'p', name: 'Home', items: [{ id: '1', name: { fi: 'Vuokra', en: 'Rent' }, amount: 900, start: '2026-01' }, { id: '2', name: { fi: 'Ruoka' }, amount: 400 }, { id: '3', name: { en: 'Fun' }, amount: 50 }] }],
  };
});
afterEach(() => { open.forEach((g) => g.destroy()); open = []; vi.restoreAllMocks(); });

describe('a row is a record', () => {
  it('takes its columns from the model: a ref is a choice, a moment is shown', async () => {
    const { g } = await make((m) => ({ from: m.item }));
    expect(parts(g.el, 'head').map((n: any) => n.textContent)).toEqual(['Name', 'Shelf', 'Kind', 'Price (EUR)', 'Seen']);
    expect(cell(g, 0, 1).textContent).toBe('Left');
    expect(cell(g, 0, 4).hasAttribute('data-fixed')).toBe(true);
    write(g, 'a', 'price', '12,50');
    expect(await g.saved()).toBe(true);
    expect(stored('item', 'a')).toMatchObject({ price: 12.5, shelf: 's1' });
    expect(calls).toEqual([{ save: 'item', id: 'a' }]);
  });
  it('stores the right rows of a paste, and holds back the wrong one with its reason', async () => {
    const { g } = await make((m) => ({ from: m.item, columns: ['name', 'kind', 'price'] }));
    g.focus('c', 'name');
    pasteText('Glue\tMetalli\t5\nTape\tPuu\tcheap\nRope\tWood\t8');
    expect(await g.saved()).toBe(false);
    expect(kept.item.map((r) => r.name)).toEqual(['Boards', 'Nails', 'Glue', 'Rope']);
    expect(stored('item', 'c').kind).toBe('m');
    expect(g.unsaved()).toBe(1);
    const tape = g.rows().find((r: any) => r.name === 'Tape');
    expect(g.problems()).toMatchObject([{ id: tape.id, name: 'price' }]);
    write(g, tape.id, 'price', '2');
    expect(await g.saved()).toBe(true);
    expect(stored('item', tape.id)).toMatchObject({ name: 'Tape', price: 2 });
  });
  it('shows what the server refused at the cell, and tries again when the row changes', async () => {
    refuse = (_k, rec) => (rec.price > 100 ? { field: 'price', message: 'Over the limit.' } : null);
    const { g } = await make((m) => ({ from: m.item }));
    write(g, 'a', 'price', '500');
    expect(await g.saved()).toBe(false);
    expect(g.problems()).toMatchObject([{ id: 'a', name: 'price', reason: 'Over the limit.' }]);
    expect(g.rows()[0].price).toBe(500);
    write(g, 'a', 'price', '90');
    expect(await g.saved()).toBe(true);
    expect(stored('item', 'a').price).toBe(90);
  });
  it('deletes the record, and Undo brings it back with its own id', async () => {
    const { g } = await make((m) => ({ from: m.item, columns: ['name', 'price'] }));
    g.focus('b', 'name');
    key(table(g), ' ', { shiftKey: true });
    key(table(g), 'Delete');
    expect(await g.saved()).toBe(true);
    expect(kept.item.map((r) => r.id)).toEqual(['a', 'c']);
    g.undo();
    expect(await g.saved()).toBe(true);
    expect(stored('item', 'b')).toMatchObject({ name: 'Nails', kind: 'm', price: 4.5 });
    expect(g.rows().map((r: any) => r.id)).toEqual(['a', 'b', 'c']);
  });
  it('takes in what changed elsewhere and keeps the change that is not stored', async () => {
    refuse = (_k, rec) => (rec.id === 'a' ? { field: 'price', message: 'No.' } : null);
    const { g, m } = await make((x) => ({ from: x.item }));
    write(g, 'a', 'price', '500');
    await g.saved();
    kept.item = kept.item.map((r) => (r.id === 'a' ? { ...r, name: 'Planks' } : r)).concat({ id: 'z', name: 'New', price: 1 });
    await m.item.load();
    await settle();
    expect(g.rows()[0]).toMatchObject({ name: 'Planks', price: 500 });
    expect(g.rows().at(-1).id).toBe('z');
    g.undo();
    expect(await g.saved()).toBe(true);
    expect(g.rows()[0]).toMatchObject({ name: 'Planks', price: 10 });
  });
  it('an empty new row waits until something is written into it', async () => {
    const { g } = await make((m) => ({ from: m.item }));
    const id = g.addRow({});
    expect(await g.saved()).toBe(true);
    expect(calls).toEqual([]);
    expect(g.unsaved()).toBe(0);
    write(g, id, 'name', 'Rope');
    expect(await g.saved()).toBe(true);
    expect(stored('item', id)).toMatchObject({ name: 'Rope', kind: 'w' });
  });
});

describe('a row is a line of one record', () => {
  const lines = (m: any) => ({ from: m.plan, id: 'p', list: 'items' });
  it('stores the whole list after a change, one language of a text at a time', async () => {
    const { g } = await make(lines);
    expect(parts(g.el, 'head').map((n: any) => n.textContent)).toEqual(['Name (en)', 'Amount (EUR)', 'Start']);
    write(g, '2', 'name', 'Food');
    write(g, '1', 'start', '3/2026');
    expect(await g.saved()).toBe(true);
    expect(stored('plan', 'p').items).toEqual([{ id: '1', name: { fi: 'Vuokra', en: 'Rent' }, amount: 900, start: '2026-03' }, { id: '2', name: { fi: 'Ruoka', en: 'Food' }, amount: 400 }, { id: '3', name: { en: 'Fun' }, amount: 50 }]);
  });
  it('a wrong line stays as it was in the store, and the others go on', async () => {
    const { g } = await make(lines);
    write(g, '1', 'amount', 'much');
    write(g, '2', 'amount', '450');
    expect(await g.saved()).toBe(false);
    expect(stored('plan', 'p').items.map((l: any) => l.amount)).toEqual([900, 450, 50]);
    expect(g.rows()[0].amount).toBe('much');
    expect(g.problems()).toMatchObject([{ id: '1', name: 'amount' }]);
  });
  it('moves a line and undoes it', async () => {
    const { g } = await make(lines);
    g.focus('3', 'name');
    key(table(g), 'ArrowUp', { altKey: true });
    expect(await g.saved()).toBe(true);
    expect(stored('plan', 'p').items.map((l: any) => l.id)).toEqual(['1', '3', '2']);
    g.undo();
    expect(await g.saved()).toBe(true);
    expect(stored('plan', 'p').items.map((l: any) => l.id)).toEqual(['1', '2', '3']);
  });
  it('says that nothing was stored when the server does not answer, and stores it at the next try', async () => {
    refuse = () => ({ message: 'The server does not answer.' });
    const { g } = await make(lines);
    write(g, '1', 'amount', '950');
    expect(await g.saved()).toBe(false);
    expect(parts(g.el, 'foot')[0].textContent).toContain('1 row is not saved yet. The server does not answer.');
    refuse = () => null;
    expect(await g.saved()).toBe(true);
    expect(stored('plan', 'p').items[0].amount).toBe(950);
  });
  it('shows the lines of another record, and stores the open cell of the first one', async () => {
    kept.plan.push({ id: 'q', name: 'Work', items: [{ id: '9', name: { en: 'Desk' }, amount: 1 }] });
    const { g } = await make(lines);
    g.focus('1', 'amount');
    key(table(g), 'x');
    editor(g).value = '700';
    g.set({ id: 'q' });
    await settle();
    expect(g.rows().map((r: any) => r.id)).toEqual(['9']);
    expect(stored('plan', 'p').items[0].amount).toBe(700);
    expect(stored('plan', 'q').items[0].amount).toBe(1);
  });
});
