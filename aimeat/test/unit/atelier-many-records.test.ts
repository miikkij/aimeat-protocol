/**
 * @file test/unit/atelier-many-records.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The Atelier components over a kind with hundreds of records: how many are drawn, which ones
 *   stay drawn, one choice among many found by typing, what a new record starts with, and the short forms
 *   an action's `when` takes.
 * @version-history
 *   v1.3.0 — 2026-12-25 — `page` over the app's own items.
 *   v1.2.0 — 2026-12-25 — Headings that order a table, and filters a view keeps from one page to the next.
 *   v1.1.0 — 2026-12-25 — A component that names a field the model does not have; long chart figures and colours.
 *   v1.0.0 — 2026-12-25 — Initial.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { installGlobals } from './phaser-stub.mjs';

declare const document: any;
declare const window: any;

let restore: () => void;
let kit: any, bind: any, modelForm: any, form: any, pick: any, more: any;
let deals: any[];
let companies: any[];
let saved: any[];

const BLOCK = { app: 'sales', what: 'x', usedFor: 'y', kinds: {
  company: { label: 'Company', store: 'app', why: 'x', title: 'name', fields: { name: { type: 'text', label: 'Name' } } },
  deal: { label: 'Deal', store: 'app', why: 'x', title: 'name',
    conditions: { big: { label: 'Big', when: { value: { over: 100 } } } },
    fields: {
      name: { type: 'text', label: 'Name', required: true },
      company: { type: 'ref', to: 'company', label: 'Company' },
      value: { type: 'number', label: 'Value' },
      stage: { type: 'choice', label: 'Stage', required: true, default: 'new', options: { new: 'New', offer: 'Offer' } },
      state: { type: 'choice', label: 'State', readonly: true, default: 'open', options: { open: 'Open', lost: 'Lost' } },
      phase: { type: 'choice', label: 'Phase', readonly: true, default: 'talk', options: { talk: 'Talk', bid: 'Bid', sign: 'Sign' }, moves: [
        { id: 'toBid', label: 'To the bid', from: ['talk', 'sign'], to: 'bid' }, { id: 'toTalk', label: 'Back to talk', from: 'bid', to: 'talk' }, { id: 'toSign', label: 'To signing', from: 'bid', to: 'sign' }] },
      source: { type: 'text', label: 'Source', default: 'web' },
      opened: { type: 'date', label: 'Opened', readonly: true, default: 'today' },
      why: { type: 'text', label: 'Why lost', default: 'price', when: { state: 'lost' } },
    } },
} };

const all = (root: any): any[] => [root, ...(root.children || []).flatMap(all)];
const byAttr = (root: any, name: string, value?: string) => all(root).filter((n) => n.attrs && name in n.attrs && (value === undefined || n.attrs[name] === value));
const settle = async () => { for (let i = 0; i < 20; i++) await new Promise((r) => setTimeout(r, 0)); };
const host = () => { const h = document.createElement('div'); document.body.appendChild(h); return h; };
const field = (root: any, name: string) => byAttr(root, 'data-ak-field', name)[0];
const control = (root: any, name: string) => byAttr(field(root, name), 'data-ak-part', 'input')[0];
const submit = async (f: any) => { f.el.dispatchEvent({ type: 'submit', preventDefault() {} }); await settle(); };
const model = async ({ read = true } = {}) => {
  vi.resetModules();
  // @ts-expect-error a served library's ESM source, JSDoc-typed, with no declaration file
  const { appModel } = await import('../../src/static/sdk-libs/data/model.js');
  const m = appModel({}, {
    load: async () => ({ deal: structuredClone(deals), company: structuredClone(companies) }),
    save: async (_k: string, rec: any) => { saved.push(rec); return rec; }, remove: async () => undefined,
  });
  if (read) await Promise.all([m.deal.load(), m.company.load()]);
  return m;
};

const NativeEvent = (globalThis as any).Event;
beforeAll(async () => {
  restore = installGlobals({ motion: 'less' });
  (globalThis as any).Event = class { type: string; bubbles: boolean; constructor(t: string, init?: any) { this.type = t; this.bubbles = !!(init && init.bubbles); } };
  const find = document.getElementById?.bind(document);
  document.getElementById = (id: string) => (id === 'aimeat-model' ? { textContent: JSON.stringify(BLOCK) } : find?.(id) ?? null);
  // @ts-expect-error a served library's ESM source, JSDoc-typed, with no declaration file
  kit = await import('../../src/static/sdk-libs/atelier/records.js');
  // @ts-expect-error a served library's ESM source, JSDoc-typed, with no declaration file
  bind = await import('../../src/static/sdk-libs/atelier/model-bind.js');
  // @ts-expect-error a served library's ESM source, JSDoc-typed, with no declaration file
  modelForm = await import('../../src/static/sdk-libs/atelier/model-form.js');
  // @ts-expect-error a served library's ESM source, JSDoc-typed, with no declaration file
  form = await import('../../src/static/sdk-libs/atelier/form.js');
  // @ts-expect-error a served library's ESM source, JSDoc-typed, with no declaration file
  more = await import('../../src/static/sdk-libs/atelier/model-more.js');
  // @ts-expect-error a served library's ESM source, JSDoc-typed, with no declaration file
  pick = await import('../../src/static/sdk-libs/atelier/pick-control.js');
  // @ts-expect-error a served library's ESM source, JSDoc-typed, with no declaration file
  (await import('../../src/static/sdk-libs/atelier/i18n.js')).i18n.setLang('en');
});
afterAll(() => { (globalThis as any).Event = NativeEvent; restore(); });
beforeEach(() => {
  saved = [];
  const no = (i: number) => String(i).padStart(3, '0');
  companies = Array.from({ length: 60 }, (_, i) => ({ id: 'c' + i, name: 'Company ' + no(i) }));
  deals = Array.from({ length: 250 }, (_, i) => ({ id: 'd' + i, name: 'Deal ' + no(i), value: i, stage: 'new', state: 'open', company: 'c1' }));
  window.AIMEAT = { auth: { getSession: () => ({ owner: 'bob' }) } };
});

describe('a long list', () => {
  const drawn = (h: any) => byAttr(h, 'data-ak-id').length;

  it('draws a hundred, and the button says how many are left and draws the next', async () => {
    const h = host();
    const r = kit.records({ target: h, from: (await model()).deal, sort: 'name' });
    await settle();
    const more = byAttr(h, 'data-ak-act', 'more')[0];
    expect([drawn(h), more.textContent]).toEqual([100, 'Show more (150 left)']);
    more.dispatchEvent({ type: 'click' });
    await settle();
    expect(drawn(h)).toBe(200);
    r.destroy();
  });

  it('draws as many as the app asks, and all of them with false', async () => {
    const h = host();
    const m = await model();
    kit.records({ target: h, from: m.deal, page: 30 });
    await settle();
    expect(drawn(h)).toBe(30);
    const every = host();
    kit.records({ target: every, from: m.deal, page: false });
    await settle();
    expect(drawn(every)).toBe(250);
  });

  it('draws as many of the app\'s own items as the app asks, and all of them when it says nothing', async () => {
    const items = deals.map((d) => ({ id: d.id, name: d.name }));
    const h = host();
    kit.records({ target: h, items, fields: { title: 'name' }, page: 10 });
    expect([drawn(h), byAttr(h, 'data-ak-act', 'more')[0].textContent]).toEqual([10, 'Show more (240 left)']);
    const every = host();
    kit.records({ target: every, items, fields: { title: 'name' } });
    expect(drawn(every)).toBe(250);
  });

  it('keeps the records it is told to, however far down they are, and counts them out of the rest', () => {
    const { rows, left } = more.partOf(deals, 100, (d: any) => d.id === 'd240');
    expect([rows.length, rows[100].id, left]).toEqual([101, 'd240', 149]);
    expect(more.partOf(deals.slice(0, 9), 100)).toEqual({ rows: deals.slice(0, 9), left: 0 });
  });
});

describe('a choice among many', () => {
  const options = [{ value: 'a', label: 'North Stone Ltd' }, { value: 'b', label: 'Stone House' }, { value: 'c', label: 'Wood House' }];

  it('finds by every typed word, the names that begin with it first', () => {
    expect(pick.matching(options, 'stone').map((o: any) => o.value)).toEqual(['b', 'a']);
    expect(pick.matching(options, 'ltd north').map((o: any) => o.value)).toEqual(['a']);
    expect(pick.matching(options, ' ')).toHaveLength(3);
  });

  it('holds an option or nothing, whatever was typed', () => {
    const heard: string[] = [];
    const f = form.form({ target: host(), fields: [{ name: 'co', label: 'Company', type: 'pick', options, value: 'a', onChange: (v: string) => heard.push(v) }] });
    const input = control(f.el, 'co');
    input.select = () => undefined;
    const leave = (text: string) => { input.value = text; input.dispatchEvent({ type: 'blur' }); return [f.values().co, input.value]; };
    expect(input.value).toBe('North Stone Ltd');
    expect(leave('Stone')).toEqual(['a', 'North Stone Ltd']);
    expect(leave('wood house')).toEqual(['c', 'Wood House']);
    expect(leave('')).toEqual(['', '']);
    expect(heard).toEqual(['c', '']);
  });

  it('is what a form asks of a field that points at more than forty records', async () => {
    const m = await model();
    const many = modelForm.boundForm({ target: host(), from: m.deal, fields: ['company'] });
    expect(control(many.el, 'company').attrs.role).toBe('combobox');
    companies = companies.slice(0, 5);
    const few = modelForm.boundForm({ target: host(), from: (await model()).deal, fields: ['company'] });
    expect(control(few.el, 'company').attrs.role).toBeUndefined();
  });
});

describe('a new record', () => {
  it('starts with the defaults of the model in the form, and is stored with those the form does not ask', async () => {
    const m = await model();
    const f = modelForm.boundForm({ target: host(), from: m.deal, fields: ['name', 'source'] });
    expect(f.values()).toEqual({ name: '', source: 'web' });
    f.setValues({ name: 'Fresh' });
    await submit(f);
    expect(saved[0]).toMatchObject({ name: 'Fresh', source: 'web', stage: 'new', state: 'open', opened: m.today() });
    expect(saved[0]).not.toHaveProperty('why');
  });

  it('gets a default with a condition only while that holds, and keeps an emptied field empty', async () => {
    const m = await model();
    expect(await m.deal.save({ name: 'Lost one', state: 'lost', opened: null })).toMatchObject({ why: 'price', state: 'lost' });
    expect(saved[0].opened ?? null).toBeNull();
  });

  it('is the only one that gets them', async () => {
    delete deals[0].state;
    const m = await model();
    await m.deal.save({ id: 'd0', value: 5 });
    expect(saved[0].state ?? null).toBeNull();
  });
});

describe('a component whose code does not fit the model', () => {
  it('says so in its place when the records arrive, and is drawn again when the code is right', async () => {
    const quiet = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const figures = await import('../../src/static/sdk-libs/atelier/model-figures.js' as string);
    const m = await model({ read: false });
    const h = host();
    const given: any[] = [];
    const row = figures.boundStatRow({ target: h, from: m.deal, tiles: [{ label: 'Guests', sum: 'guests' }] },
      (s: any) => { given.push(s.tiles); return { set: () => undefined, destroy: () => undefined }; });
    await m.deal.load();
    await settle();
    const card = h.children.find((n: any) => n !== row.el);
    expect(card.textContent).toContain('This part cannot be shown');
    expect(card.textContent).toContain('guests');
    expect('data-ak-broken' in row.el.attrs).toBe(true);
    row.set({ tiles: [{ label: 'Value', sum: 'value' }] });
    await m.deal.load();
    await settle();
    expect(given.length).toBeGreaterThan(0);
    expect(h.children).toEqual([row.el]);
    expect('data-ak-broken' in row.el.attrs).toBe(false);
    row.destroy();
    expect(h.children).toEqual([]);
    expect(quiet).toHaveBeenCalled();
    quiet.mockRestore();
  });
});

describe('a view the person has worked with', () => {
  it('is ordered from a heading of the table, and the second press turns it round', async () => {
    deals = [7, 2, 9, 4].map((value, i) => ({ id: 'v' + i, name: 'V' + i, value, stage: 'new' }));
    const m = await model();
    const seen = m.deal.view(), h = host();
    const r = kit.records({ target: h, from: seen, layout: 'table', page: false, fields: { title: 'name', more: ['value', 'stage'] } });
    await settle();
    const head = (name: string) => byAttr(h, 'data-ak-sort', name)[0];
    const values = () => seen.items().map((d: any) => d.value);
    head('value').dispatchEvent({ type: 'click' });
    await settle();
    expect(values()).toEqual([...values()].sort((a, b) => a - b));
    expect(byAttr(h, 'aria-sort', 'ascending').length).toBe(1);
    head('value').dispatchEvent({ type: 'click' });
    await settle();
    expect(values()).toEqual([...values()].sort((a, b) => b - a));
    expect(byAttr(h, 'aria-sort', 'descending').length).toBe(1);
    r.destroy();
    const plain = kit.records({ target: h, from: m.deal, layout: 'table', page: false, fields: { title: 'name', more: ['value'] } });
    await settle();
    expect(byAttr(h, 'data-ak-sort').length).toBe(0);
    plain.destroy();
  });
  it('starts with the filter the app names and keeps what was chosen when its page is drawn again', async () => {
    const { filters } = await import('../../src/static/sdk-libs/atelier/filters.js' as string);
    deals = [{ id: 'a', name: 'A', state: 'open' }, { id: 'b', name: 'B', state: 'lost' }, { id: 'c', name: 'C', state: 'open' }];
    const m = await model();
    const seen = m.deal.view(), spec = { from: seen, fields: ['state'], start: { state: 'open' } };
    const first = filters({ target: host(), ...spec });
    expect(seen.items().map((d: any) => d.id)).toEqual(['a', 'c']);
    first.clear();
    expect(seen.items()).toHaveLength(3);
    first.destroy();
    const again = filters({ target: host(), ...spec });
    expect(seen.items()).toHaveLength(3);
    again.destroy();
  });
});

describe('the colours of a chart', () => {
  it('are eight, all different', async () => {
    const { SERIES_VARS } = await import('../../src/static/sdk-libs/atelier/chart-core.js' as string);
    expect(new Set(SERIES_VARS).size).toBe(8);
  });
});

describe('the main button of a record', () => {
  it('is the first step forward, never a step back', async () => {
    const parts = await import('../../src/static/sdk-libs/atelier/fact-parts.js' as string);
    deals = ['talk', 'bid', 'sign'].map((phase, i) => ({ id: 'p' + i, name: 'P' + i, phase }));
    const m = await model();
    const main = (id: string) => {
      const now = bind.boundActions(m.deal, ['moves'], {}).filter((a: any) => a.when(m.deal.get(id)));
      const at = parts.mainAt(now, m.deal.get(id));
      return at < 0 ? null : now[at].id;
    };
    expect([main('p0'), main('p1'), main('p2')]).toEqual(['toBid', 'toSign', null]);
    const h = host();
    const r = kit.records({ target: h, from: m.deal, actions: ['moves'], fields: { title: 'name' } });
    await settle();
    const button = (id: string) => byAttr(h, 'data-ak-act', 'do:' + id).map((b: any) => b.attrs.class.includes('ak-btn--primary'));
    expect([button('toTalk'), button('toSign')]).toEqual([[false], [true]]);
    r.destroy();
  });
});

describe('the `when` of an action', () => {
  it('is a function, a condition\'s name, its opposite or the values of fields', async () => {
    const m = await model();
    const ids = (when: any) => bind.boundActions(m.deal, [{ id: 'x', label: 'X', when, set: { stage: 'offer' } }], {})[0].when;
    const [small, big] = [m.deal.get('d5'), m.deal.get('d200')];
    for (const when of ['big', { value: { over: 100 } }, (d: any) => d.value > 100]) expect([!!ids(when)(small), !!ids(when)(big)]).toEqual([false, true]);
    expect([!!ids('!big')(small), !!ids('!big')(big)]).toEqual([true, false]);
  });
});
