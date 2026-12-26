/**
 * @file test/unit/atelier-chart-bound.test.ts
 * @description The full chart straight from the records of a data model: stacks out of two kinds, the days of
 *   each step, a line the app works out, marks that are records, and a bound chart without those options,
 *   which is worked out as before.
 * @usage cd aimeat && pnpm exec vitest run test/unit/atelier-chart-bound.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-26 — Initial (atelier 0.84.0).
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { installGlobals } from './phaser-stub.mjs';

declare const document: any;

const libs = '../../src/static/sdk-libs/';
const FIELDS = { name: { type: 'text', label: 'Name' }, amount: { type: 'number', label: 'Amount' }, day: { type: 'date', label: 'Day' } };
const BLOCK = { app: 'budget', what: 'x', usedFor: 'y', kinds: {
  cost: { label: 'Cost', store: 'app', why: 'x', title: 'name', fields: { ...FIELDS, group: { type: 'choice', label: 'Group', options: { pay: 'Pay', rent: 'Rent' } } } },
  income: { label: 'Income', store: 'app', why: 'x', title: 'name', fields: FIELDS },
} };
const RECORDS = {
  cost: [
    { id: 'c1', name: 'May pay', amount: 100, day: '2027-05-10', group: 'pay' }, { id: 'c2', name: 'May rent', amount: 10, day: '2027-05-01', group: 'rent' },
    { id: 'c3', name: 'June pay', amount: 120, day: '2027-06-10', group: 'pay' },
  ],
  income: [{ id: 'i1', name: 'Sale', amount: 300, day: '2027-08-02' }],
};

let restore: () => void;
let m: any, full: any, figures: any, chartMod: any;
const words = { measure: (o: any) => ({ sum: o.sum }), nameOf: (_c: any, o: any) => o.label || 'Amount' };

beforeAll(async () => {
  restore = installGlobals({ motion: 'less' });
  const find = document.getElementById?.bind(document);
  document.getElementById = (id: string) => (id === 'aimeat-model' ? { textContent: JSON.stringify(BLOCK) } : find?.(id) ?? null);
  const { appModel } = await import(libs + 'data/model.js');
  full = await import(libs + 'atelier/model-chart.js');
  figures = await import(libs + 'atelier/model-figures.js');
  chartMod = await import(libs + 'atelier/chart.js');
  m = appModel({}, { load: async () => structuredClone(RECORDS), save: async (_k: string, r: any) => r, remove: async () => undefined });
  await Promise.all([m.cost.load(), m.income.load()]);
}, 60000);
afterAll(() => restore());

const conf = () => ({
  from: m.cost, by: 'day', step: 'month',
  series: [
    { sum: 'amount', split: 'group', stack: 'Costs' },
    { id: 'in', from: m.income, sum: 'amount', label: 'Income', stack: 'Income' },
    { id: 'inline', from: m.income, sum: 'amount', label: 'Income line', kind: 'line' },
    { id: 'cash', label: 'Cash', kind: 'line', at: (slot: any, i: number) => (i ? Number(slot.to.slice(8)) : null) },
  ],
  marks: [{ from: m.cost, where: { group: 'pay' }, at: 'day', title: 'name', tone: 'err' }, { at: '2027-07-01', title: 'Own' }],
});

describe('the full chart from records', () => {
  it('has every month of both kinds, with its first and last day', () => {
    const d = full.fullData(conf(), words);
    expect(d.slots.map((s: any) => [s.from, s.to, s.under])).toEqual([
      ['2027-05-01', '2027-05-31', '2027'], ['2027-06-01', '2027-06-30', undefined], ['2027-07-01', '2027-07-31', undefined], ['2027-08-01', '2027-08-31', undefined],
    ]);
  });

  it('stands two kinds beside each other, and leaves a line empty where its records do not reach', () => {
    const d = full.fullData(conf(), words);
    expect(d.series.map((s: any) => [s.id, s.stack, s.values])).toEqual([
      ['pay', 'Costs', [100, 120, 0, 0]], ['rent', 'Costs', [10, 0, 0, 0]], ['in', 'Income', [0, 0, 0, 300]],
      ['inline', undefined, [null, null, null, 300]], ['cash', undefined, [null, 30, 31, 31]],
    ]);
  });

  it('makes a mark of each record, and answers with the record when it is picked', () => {
    const onPick = vi.fn();
    const c = conf();
    (c.marks[0] as any).onPick = onPick;
    const d = full.fullData(c, words);
    expect(d.marks.map((x: any) => [x.at, x.title, x.tone])).toEqual([['2027-05-10', 'May pay', 'err'], ['2027-06-10', 'June pay', 'err'], ['2027-07-01', 'Own', undefined]]);
    d.marks[1].onPick();
    expect(onPick.mock.calls[0][0].id).toBe('c3');
  });

  it('follows every kind it draws', () => {
    expect(full.colsOf(conf()).map((c: any) => c.name)).toEqual(['cost', 'income']);
  });

  it('is asked for by its own options only', () => {
    const old = { from: m.cost, by: 'day', step: 'month', sum: 'amount', split: 'group', title: 'T', last: 6 };
    expect(full.asksFull(old)).toBe(false);
    expect(full.asksFull({ ...old, series: [{ sum: 'amount', label: 'A', kind: 'line' }] })).toBe(false);
    expect(full.asksFull({ ...old, table: true })).toBe(true);
    expect(full.needsAxes({ ...old, table: true })).toBe(false);
    expect(full.needsAxes(conf())).toBe(true);
  });

  it('gives the plain chart the same data as before, with its title over it', () => {
    const drawn: any[] = [];
    const spy = (spec: any) => { drawn.push(spec); return { el: spec.target, set() {}, destroy() {} }; };
    const h = figures.boundChart({ from: m.cost, by: 'day', step: 'month', sum: 'amount', title: 'T' }, spy);
    expect(drawn[0].data.series).toEqual([{ label: 'Amount', kind: 'bar', values: [110, 120] }]);
    expect(drawn[0].data.slots).toBeUndefined();
    expect(drawn[0].onHide).toBeUndefined();
    expect(h.el.children[0].textContent).toBe('T');
    h.destroy();
  });

  it('keeps what the person hid when the page changes the call', () => {
    const h = figures.boundChart({ ...conf(), title: 'T' }, chartMod.chart);
    const key = () => all(h.el).find((n: any) => n.getAttribute?.('data-ak-key') === 'rent' && String(n.tagName).toLowerCase() === 'button');
    key().click();
    expect(key().getAttribute('aria-pressed')).toBe('false');
    h.set({ caption: 'Another' });
    expect(key().getAttribute('aria-pressed')).toBe('false');
    h.set({ hidden: [] });
    expect(key().getAttribute('aria-pressed')).toBe('true');
    h.destroy();
  });
});

function all(root: any): any[] { return [root, ...(root.children || []).flatMap(all)]; }
