/**
 * @file test/unit/atelier-chart-full.test.ts
 * @description The full chart of the Atelier kit (chart() with stacks, line styles, bands, marks, a table):
 *   which calls get it, the plan it draws from as plain functions, and what it does in the stub browser:
 *   the legend hides a series and keeps it hidden, the arrow keys read a step out, a press answers
 *   onPick, and a call without one of its options is drawn as before.
 * @usage cd aimeat && pnpm exec vitest run test/unit/atelier-chart-full.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-26 — Initial (atelier 0.84.0).
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { installGlobals } from './phaser-stub.mjs';

declare const document: any;

const at = '../../src/static/sdk-libs/atelier/';
let restore: () => void;
let plan: any, chartMod: any, words: any, i18n: any, tables: any;

beforeAll(async () => {
  restore = installGlobals({ motion: 'less' });
  plan = await import(at + 'chart-plan.js');
  chartMod = await import(at + 'chart.js');
  words = await import(at + 'chart-i18n.js');
  tables = await import(at + 'chart-table.js');
  i18n = (await import(at + 'i18n.js')).i18n;
  i18n.setLang('en');
}, 60000);
afterAll(() => restore());

const all = (root: any): any[] => [root, ...(root.children || []).flatMap(all)];
const byClass = (root: any, name: string) => all(root).filter((n) => String(n.getAttribute?.('class') || n.className || '').split(' ').includes(name));
const host = () => { const h = document.createElement('div'); document.body.appendChild(h); return h; };
const press = (node: any, key: string) => node.dispatchEvent({ type: 'keydown', key, preventDefault() {}, stopPropagation() {}, bubbles: true });

const month = (n: number) => { const a = new Date(Date.UTC(2027, n, 1)); const b = new Date(Date.UTC(2027, n + 1, 0)); return { key: 'm' + n, label: 'M' + (n + 1), bold: true, from: a.toISOString().slice(0, 10), to: b.toISOString().slice(0, 10) }; };
const budget = () => ({
  slots: [month(0), month(1), { key: 'w', label: '1.3.', from: '2027-03-01', to: '2027-03-07' }],
  series: [
    { id: 'pay', label: 'Salaries', stack: 'Costs', values: [100, 200, 50] },
    { id: 'rent', label: 'Rent', stack: 'Costs', values: [10, 20, 0] },
    { id: 'sales', label: 'Sales', stack: 'Income', values: [150, 100, 90] },
    { id: 'low', label: 'Low', kind: 'line', dash: 'long', values: [null, -80, -20] },
    { id: 'high', label: 'High', kind: 'line', dash: 'short', values: [null, 40, 70] },
  ],
  bands: [{ id: 'range', from: 'low', to: 'high', label: 'Range' }],
  marks: [{ at: '2027-02-15', title: 'VAT', tone: 'err' }],
});

describe('which calls get the full chart', () => {
  it('a plain call does not, and each new option does', () => {
    const plain = { labels: ['a'], stacked: true, time: true, note: { label: 'a', text: 'x' }, series: [{ id: 's', label: 'S', kind: 'line', values: [1] }] };
    expect(plan.wantsFull({ title: 'T', format: String, tick: String, presentation: 'mural', empty: {} }, plain)).toBe(false);
    expect(plan.wantsFull({}, null)).toBe(false);
    for (const spec of [{ full: true }, { caption: 'c' }, { table: true }, { paper: true }, { onPick() {} }]) expect(plan.wantsFull(spec, plain)).toBe(true);
    for (const s of [{ stack: 'a' }, { dash: 'long' }, { tone: 'ok' }, { strong: true }]) expect(plan.wantsFull({}, { labels: ['a'], series: [{ label: 'S', values: [1], ...s }] })).toBe(true);
    for (const more of [{ slots: [] }, { bands: [{}] }, { marks: [{}] }]) expect(plan.wantsFull({}, { ...plain, ...more })).toBe(true);
  });

  it('a plain call keeps its box, its legend and its role', () => {
    const c = chartMod.chart({ target: host(), title: 'T', data: { labels: ['a', 'b'], series: [{ label: 'S', values: [1, 2] }] } });
    expect(c.el.getAttribute('role')).toBe('img');
    expect(byClass(c.el, 'ak-chart__svg')[0].getAttribute('viewBox')).toBe('0 0 560 300');
    expect(byClass(c.el, 'ak-chart__legend')).toHaveLength(1);
    expect(byClass(c.el, 'ak-chart__title')).toHaveLength(0);
    c.destroy();
  });
});

describe('the plan', () => {
  it('stands named stacks beside each other, and a bar without one alone', () => {
    const series = plan.seriesOf({ series: [{ label: 'A', stack: 'x', values: [1] }, { label: 'B', values: [1] }, { label: 'C', stack: 'x', values: [1] }, { label: 'L', kind: 'line', values: [1] }] });
    expect(plan.stacksOf(series, false).map((s: any) => [s.name, s.series.map((x: any) => x.label)])).toEqual([['x', ['A', 'C']], [null, ['B']]]);
    expect(plan.stacksOf(series.slice(1, 2).concat(series[1]), true)).toHaveLength(1);
  });

  it('scales over the stack totals, the lines and zero', () => {
    const d = plan.seriesOf(budget());
    const s = plan.scaleOf(d, plan.stacksOf(d, false), 3);
    expect(s.min).toBeLessThanOrEqual(-80);
    expect(s.max).toBeGreaterThanOrEqual(220);
    expect(s.ticks).toContain(0);
    expect(plan.scaleOf([{ kind: 'line', values: [0.1, 0.35] }], [], 2).ticks.every((v: number) => String(v).length < 5)).toBe(true);
  });

  it('places a mark by its day inside the step, by a number of steps, and says when it cannot', () => {
    const slots = plan.slotsOf(budget());
    expect(plan.placeAt('2027-02-15', slots)).toBe(1.5);
    expect(plan.placeAt('2027-01-01', slots)).toBe(0);
    expect(plan.placeAt(2.25, slots)).toBe(2.25);
    expect(plan.placeAt('2028-01-01', slots)).toBeNull();
    expect(plan.placeAt(9, slots)).toBeNull();
    expect(plan.placeAt('2027-02-15', plan.slotsOf({ labels: ['a', 'b'] }))).toBeNaN();
  });

  it('writes at most so many names, the bold ones first, and none over another', () => {
    const slots = plan.slotsOf({ slots: Array.from({ length: 24 }, (_, i) => ({ label: 'name' + i, bold: i < 6 })) });
    expect(plan.keepNames(slots, 60, 24)).toHaveLength(24);
    const kept = plan.keepNames(slots, 60, 10);
    expect(kept.length).toBeLessThanOrEqual(10);
    expect(kept.filter((i: number) => i < 6)).toEqual([0, 2, 4]);
    // Many bold names at the start leave names for the rest of the axis.
    expect(kept.filter((i: number) => i >= 6).length).toBeGreaterThan(4);
    const narrow = plan.keepNames(slots, 12);
    expect(narrow.length).toBeGreaterThan(1);
    for (let n = 1; n < narrow.length; n++) expect((narrow[n] - narrow[n - 1]) * 12).toBeGreaterThan(30);
  });

  it('breaks a line where there is no value, and keeps a colour when another series goes', () => {
    expect(plan.runsOf([1, null, 2, 3, undefined, 4])).toEqual([[0], [2, 3], [5]]);
    expect(plan.seriesOf({ series: [{ label: 'a', values: [1, 'x', NaN, null] }] })[0].values).toEqual([1, null, null, null]);
    const colour = plan.colourOf([{ label: 'a' }, { label: 'b', tone: 'err' }, { label: 'c' }, { label: 'd', tone: 5 }]);
    expect([colour({ label: 'a' }), colour({ label: 'b' }), colour({ label: 'c' }), colour({ label: 'd' })]).toEqual(['var(--ak-cs-1)', 'var(--ak-err)', 'var(--ak-cs-2)', 'var(--ak-cs-5)']);
  });

  it('names a whole month in the language of the page', () => {
    const slot = plan.slotsOf(budget())[1];
    expect(plan.spanText(slot)).toBe('February 2027');
    i18n.setLang('fi');
    expect(plan.spanText(slot)).toBe('helmikuu 2027');
    i18n.setLang('en');
  });

  it('puts the numbers of close marks on rows of their own', () => {
    expect(plan.markRows([10, 100, 14, 18], 20, 4)).toEqual([0, 0, 1, 2]);
  });
});

describe('the words', () => {
  it('has the same keys in three languages', () => {
    const keys = Object.keys(words.CHART_WORDS.en).sort();
    for (const lang of ['fi', 'es']) {
      expect(Object.keys(words.CHART_WORDS[lang]).sort()).toEqual(keys);
      expect(Object.values(words.CHART_WORDS[lang]).every(Boolean)).toBe(true);
    }
  });
});

describe('the full chart on the page', () => {
  it('has a visible title that names it, and an invisible drawing', () => {
    const c = chartMod.chart({ target: host(), title: 'Budget', caption: 'By month', data: budget() });
    const title = byClass(c.el, 'ak-chart__title')[0];
    expect(title.textContent).toBe('Budget');
    expect(c.el.getAttribute('aria-labelledby')).toBe(title.getAttribute('id'));
    expect(c.el.getAttribute('role')).toBeNull();
    expect(byClass(c.el, 'ak-chart__svg')[0].getAttribute('aria-hidden')).toBe('true');
    expect(byClass(c.el, 'ak-chart__mark')).toHaveLength(1);
    expect(byClass(c.el, 'ak-chart__col')).toHaveLength(3);
    c.destroy();
  });

  it('hides a series from the legend and keeps it hidden with new data', () => {
    const onHide = vi.fn();
    const c = chartMod.chart({ target: host(), title: 'Budget', onHide, data: budget() });
    const key = (id: string) => byClass(c.el, 'ak-chart__toggle').find((n) => n.getAttribute('data-ak-key') === id);
    key('rent').click();
    expect(onHide).toHaveBeenCalledWith(['rent']);
    expect(key('rent').getAttribute('aria-pressed')).toBe('false');
    expect(byClass(c.el, 'ak-chart__col')).toHaveLength(2);
    c.set({ data: budget() });
    expect(key('rent').getAttribute('aria-pressed')).toBe('false');
    expect(byClass(c.el, 'ak-chart__col')).toHaveLength(2);
    c.set({ hidden: [] });
    expect(byClass(c.el, 'ak-chart__col')).toHaveLength(3);
    key('range').click();
    expect(byClass(c.el, 'ak-chart__band').filter((n) => n.tagName?.toLowerCase() === 'path')).toHaveLength(0);
    c.destroy();
  });

  it('reads the steps out with the arrow keys and picks one with Enter', () => {
    const onPick = vi.fn();
    const c = chartMod.chart({ target: host(), title: 'Budget', onPick, data: budget() });
    const slider = byClass(c.el, 'ak-chart__reach')[0];
    expect(slider.getAttribute('role')).toBe('slider');
    expect(slider.getAttribute('aria-label')).toBe('Budget');
    press(slider, 'End');
    expect(slider.getAttribute('aria-valuenow')).toBe('3');
    press(slider, 'ArrowLeft');
    const said = slider.getAttribute('aria-valuetext');
    for (const part of ['Costs 220', 'Salaries 200', 'Rent 20', 'Sales 100', 'Low -80', 'High 40', 'VAT']) expect(said.replace('−', '-')).toContain(part);
    press(slider, 'Home');
    expect(slider.getAttribute('aria-valuetext')).not.toContain('Low');
    press(slider, 'Enter');
    expect(onPick).toHaveBeenCalledTimes(1);
    expect(onPick.mock.calls[0][0]).toMatchObject({ index: 0, key: 'm0', from: '2027-01-01' });
    expect(onPick.mock.calls[0][1]).toBeNull();
    c.destroy();
  });

  it('keeps the data when only another option changes, and shows the words for no data', () => {
    const c = chartMod.chart({ target: host(), title: 'Budget', caption: 'One', data: budget() });
    c.set({ caption: 'Two' });
    expect(byClass(c.el, 'ak-chart__caption')[0].textContent).toBe('Two');
    expect(byClass(c.el, 'ak-chart__col')).toHaveLength(3);
    c.set({ data: null });
    expect(byClass(c.el, 'ak-chart__svg')).toHaveLength(0);
    expect(byClass(c.el, 'ak-chart__title')[0].textContent).toBe('Budget');
    c.set({ data: budget() });
    expect(byClass(c.el, 'ak-chart__svg')).toHaveLength(1);
    c.destroy();
  });

  it('paints the band, then the columns, then the ground of every line, then the lines', () => {
    const c = chartMod.chart({ target: host(), title: 'Budget', data: budget() });
    const order = all(byClass(c.el, 'ak-chart__svg')[0]).map((n) => String(n.getAttribute?.('class') || '')).filter((k) => /ak-chart__(band|col|halo|stroke)$/.test(k)).map((k) => k.replace('ak-chart__', ''));
    expect(order).toEqual(['band', 'col', 'col', 'col', 'halo', 'halo', 'stroke', 'stroke']);
    c.destroy();
  });

  it('gives the table the new title', () => {
    const c = chartMod.chart({ target: host(), paper: true, table: true, title: 'Budget', data: budget() });
    const caption = () => all(c.el).filter((n) => String(n.tagName).toLowerCase() === 'caption').map((n) => n.textContent);
    expect(caption()).toEqual(['Budget']);
    c.set({ title: 'Budget 2027' });
    expect(caption()).toEqual(['Budget 2027']);
    c.destroy();
  });

  it('has no controls on paper', () => {
    const c = chartMod.chart({ target: host(), paper: true, title: 'Budget', data: budget() });
    expect(byClass(c.el, 'ak-chart__reach')).toHaveLength(0);
    expect(all(c.el).filter((n) => String(n.tagName).toLowerCase() === 'button')).toHaveLength(0);
    c.destroy();
  });

  it('refuses a picture of a kind that has none', async () => {
    const c = chartMod.chart({ target: host(), kind: 'donut', data: { slices: [{ label: 'A', value: 1 }] } });
    await expect(c.picture()).rejects.toThrow('vertical axes chart');
    c.destroy();
  });
});

describe('the figures as a table', () => {
  it('has a column for each series, gaps left empty, and the days of each step', () => {
    const f = tables.figuresOf('axes', budget());
    expect(f.columns.map((c: any) => c.label)).toEqual(['Period', 'Costs: Salaries', 'Costs: Rent', 'Income: Sales', 'Low', 'High']);
    expect(f.rows).toHaveLength(3);
    expect(f.rows[0].v3).toBeNull();
    expect(f.rows[1]).toMatchObject({ v0: 200, v3: -80 });
  });
  it('knows the other kinds too', () => {
    expect(tables.figuresOf('donut', { slices: [{ label: 'A', value: 2 }] }).rows).toEqual([{ id: 0, name: 'A', v0: 2 }]);
    expect(tables.figuresOf('flow', { nodes: [{ id: 'a', label: 'From here' }, { id: 'b' }], links: [{ from: 'a', to: 'b', value: 3 }] }).rows[0]).toMatchObject({ name: 'From here', to: 'b', v0: 3 });
    expect(tables.figuresOf('donut', null).rows).toEqual([]);
  });
});
