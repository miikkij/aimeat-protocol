/**
 * @file test/unit/atelier-form-model-types.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The kit with the fields of a data model that hold more than one value: the form's controls
 *   (atelier/value-controls.js, lines-control.js) and what a save sends, the record's view, the export, the
 *   importer and the condition editor.
 * @version-history
 *   v1.0.0 — 2026-12-26 — Initial.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { installGlobals } from './phaser-stub.mjs';

declare const document: any;

let restore: () => void;
let form: any, modelForm: any, factParts: any, importer: any, values: any, conditions: any;
let rows: any[];
let saved: any[];

const BLOCK = { app: 'plans', what: 'x', usedFor: 'y', kinds: { plan: {
  label: 'Plan', store: 'app', why: 'x', title: 'name',
  fields: {
    name: { type: 'text', label: 'Name', languages: ['en', 'fi'], required: true },
    events: { type: 'lines', label: 'Events', title: 'title', fields: { title: { type: 'text', label: 'What', required: true }, date: { type: 'date', label: 'Date' }, done: { type: 'yesno', label: 'Done' } } },
    cash: { type: 'object', label: 'Cash', fields: { date: { type: 'date', label: 'Day' }, amount: { type: 'number', label: 'Amount' } } },
    days: { type: 'choice', many: true, numbers: true, label: 'Days', options: [{ value: 1, label: 'Mon' }, { value: 2, label: 'Tue' }, { value: 0, label: 'Sun' }] },
    opens: { type: 'time', label: 'Opens' }, start: { type: 'month', label: 'First month' }, zone: { type: 'zone', label: 'Zone' },
  },
} } };

const all = (root: any): any[] => [root, ...(root.children || []).flatMap(all)];
const attr = (n: any, name: string) => (n.attrs ? n.attrs[name] : undefined);
const field = (root: any, name: string) => all(root).find((n) => attr(n, 'data-ak-field') === name);
const inputs = (root: any, name: string) => all(field(root, name)).filter((n) => attr(n, 'data-ak-part') === 'input');
const settle = async () => { for (let i = 0; i < 20; i++) await new Promise((r) => setTimeout(r, 0)); };
const host = () => { const h = document.createElement('div'); document.body.appendChild(h); return h; };
const type = (input: any, value: any) => {
  if (typeof value === 'boolean') input.checked = value; else input.value = value;
  for (const t of ['input', 'change']) input.dispatchEvent({ type: t, bubbles: true });
};
const submit = async (f: any) => { f.el.dispatchEvent({ type: 'submit', preventDefault() {} }); await settle(); };
const model = async () => {
  vi.resetModules();
  // @ts-expect-error a served library's ESM source, JSDoc-typed, with no declaration file
  const { appModel } = await import('../../src/static/sdk-libs/data/model.js');
  const m = appModel({}, { load: async () => ({ plan: structuredClone(rows) }), save: async (_k: string, rec: any) => { saved.push(structuredClone(rec)); return rec; } });
  await m.plan.load();
  return m;
};

beforeAll(async () => {
  restore = installGlobals({ motion: 'less' });
  // The stub's nodes write on the event they pass on, which Node's own Event does not let them do.
  (globalThis as any).Event = class { type: string; constructor(kind: string, o: object = {}) { this.type = kind; Object.assign(this, { bubbles: false }, o); } };
  const find = document.getElementById?.bind(document);
  document.getElementById = (id: string) => (id === 'aimeat-model' ? { textContent: JSON.stringify(BLOCK) } : find?.(id) ?? null);
  // The page's language, which the language of a text follows.
  document.documentElement.lang = 'en';
  (globalThis as any).window.AIMEAT = { ...(globalThis as any).window.AIMEAT, auth: { getLang: () => 'en', getSession: () => null, displayPrefs: () => ({ region: 'en-GB' }) } };
  (globalThis as any).window.__AIMEAT_SDK_CFG__ = { defaultLocale: 'en' };
  // @ts-expect-error a served library's ESM source, JSDoc-typed, with no declaration file
  form = await import('../../src/static/sdk-libs/atelier/form.js');
  // @ts-expect-error a served library's ESM source, JSDoc-typed, with no declaration file
  modelForm = await import('../../src/static/sdk-libs/atelier/model-form.js');
  // @ts-expect-error a served library's ESM source, JSDoc-typed, with no declaration file
  factParts = await import('../../src/static/sdk-libs/atelier/fact-parts.js');
  // @ts-expect-error a served library's ESM source, JSDoc-typed, with no declaration file
  importer = await import('../../src/static/sdk-libs/atelier/importer-map.js');
  // @ts-expect-error a served library's ESM source, JSDoc-typed, with no declaration file
  values = await import('../../src/static/sdk-libs/atelier/importer-values.js');
  // @ts-expect-error a served library's ESM source, JSDoc-typed, with no declaration file
  conditions = await import('../../src/static/sdk-libs/atelier/condition-editor.js');
});
afterAll(() => restore());
beforeEach(() => {
  saved = [];
  rows = [{ id: 'a', name: { fi: 'Koti' }, events: [{ id: 'e1', title: 'Move', date: '2027-01-02' }, { id: 'e2', title: 'Party' }], cash: { date: '2027-01-01', amount: 100 }, days: [1, 0], opens: '09:30', start: '2027-01', zone: 'Europe/Helsinki' }];
});

describe('the form of a record', () => {
  it('sends nothing of what the person left as it was', async () => {
    const m = await model();
    const f = modelForm.boundForm({ target: host(), from: m.plan, rec: m.plan.get('a'), fields: ['name', 'cash', 'events', 'days', 'opens', 'start', 'zone'] });
    await submit(f);
    expect(saved).toEqual([]);
    expect(m.plan.get('a')).toEqual(rows[0]);
    f.destroy();
  });

  it('asks the page\'s language, shows the stand-in as a placeholder and never stores it', async () => {
    const m = await model();
    const h = host();
    const f = modelForm.boundForm({ target: h, from: m.plan, rec: m.plan.get('a'), fields: ['name'] });
    const [en, fi] = inputs(h, 'name');
    expect([attr(en, 'lang'), en.value, en.placeholder]).toEqual(['en', '', 'Koti']);
    expect([attr(fi, 'lang'), fi.value]).toEqual(['fi', 'Koti']);
    await submit(f);
    expect(saved).toEqual([]);
    type(en, 'Home');
    await submit(f);
    expect(m.plan.get('a').name).toEqual({ fi: 'Koti', en: 'Home' });
    f.destroy();
  });

  it('names the months in full in the language of the page', async () => {
    const m = await model();
    const h = host();
    const f = modelForm.boundForm({ target: h, from: m.plan, rec: m.plan.get('a'), fields: ['start'] });
    const names = all(field(h, 'start')).filter((n) => /^option$/i.test(n.tagName || '')).map((n) => n.textContent);
    expect([names.length, names[1], names[12]]).toEqual([13, 'January', 'December']);
    f.destroy();
  });

  it('asks an object as its own fields and changes one of them', async () => {
    const m = await model();
    const h = host();
    const f = modelForm.boundForm({ target: h, from: m.plan, rec: m.plan.get('a'), fields: ['cash'] });
    expect(all(h).filter((n) => attr(n, 'data-ak-field')).map((n) => attr(n, 'data-ak-field'))).toEqual(['cash.date', 'cash.amount']);
    type(inputs(h, 'cash.amount')[0], '5');
    await submit(f);
    expect(m.plan.get('a').cash).toEqual({ date: '2027-01-01', amount: 5 });
    f.destroy();
  });

  it('keeps the chosen values of a choice of several in the order of the options', async () => {
    const m = await model();
    const h = host();
    const f = modelForm.boundForm({ target: h, from: m.plan, rec: m.plan.get('a'), fields: ['days'] });
    const boxes = inputs(h, 'days');
    expect(boxes.map((b) => !!b.checked)).toEqual([true, false, true]);
    type(boxes[1], true);
    type(boxes[0], false);
    await submit(f);
    expect(m.plan.get('a').days).toEqual([2, 0]);
    f.destroy();
  });

  it('moves and removes a line, and every other line keeps its id', async () => {
    const m = await model();
    const h = host();
    const f = modelForm.boundForm({ target: h, from: m.plan, rec: m.plan.get('a'), fields: ['events'] });
    const act = (name: string) => all(field(h, 'events')).filter((n) => attr(n, 'data-ak-act') === name);
    expect(act('edit-line')).toHaveLength(2);
    act('down')[0].dispatchEvent({ type: 'click' });
    await submit(f);
    expect(m.plan.get('a').events.map((e: any) => e.id)).toEqual(['e2', 'e1']);
    act('remove-line')[0].dispatchEvent({ type: 'click' });
    await submit(f);
    expect(m.plan.get('a').events).toEqual([{ id: 'e1', title: 'Move', date: '2027-01-02' }]);
    f.destroy();
  });

  it('lines as cells send nothing while nothing changed, and a changed cell changes its own line', async () => {
    const m = await model();
    const h = host();
    const f = modelForm.boundForm({ target: h, from: m.plan, rec: m.plan.get('a'), fields: [{ name: 'events', edit: 'cells' }] });
    await settle();
    await submit(f);
    expect(saved).toEqual([]);
    const cell = all(field(h, 'events')).find((n) => (n.tagName || '').toLowerCase() === 'input' && n.value === 'Party');
    type(cell, 'Feast');
    await submit(f);
    expect(m.plan.get('a').events).toEqual([{ id: 'e1', title: 'Move', date: '2027-01-02' }, expect.objectContaining({ id: 'e2', title: 'Feast' })]);
    f.destroy();
  });

  it('says a refusal inside a line at the field that shows the lines', async () => {
    const m = await model();
    const h = host();
    const f = modelForm.boundForm({ target: h, from: m.plan, rec: m.plan.get('a'), fields: ['events'], prepare: (v: any) => ({ ...v, events: [{ id: 'e1', date: '2027-01-02' }] }) });
    await submit(f);
    expect(saved).toEqual([]);
    expect(field(h, 'events').textContent).toContain('What');
    f.destroy();
  });

  it('a plain form keeps the browser\'s own time and month inputs', () => {
    const h = host();
    const f = form.form({ target: h, fields: [{ name: 'm', label: 'M', type: 'month', value: '2027-01' }, { name: 't', label: 'T', type: 'time', value: '09:30' }] });
    expect([attr(inputs(h, 'm')[0], 'type'), attr(inputs(h, 't')[0], 'type')]).toEqual(['month', 'time']);
    expect(f.values()).toEqual({ m: '2027-01', t: '09:30' });
    f.destroy();
  });
});

describe('the record\'s view and what goes out and in', () => {
  it('draws the lines as a list and an object as its own facts', async () => {
    const m = await model();
    const rec = m.plan.get('a');
    const lines = factParts.factNode(m.plan, rec, 'events', {});
    expect(all(lines).filter((n) => attr(n, 'data-ak-part') === 'line')).toHaveLength(2);
    expect(lines.textContent).toContain('Party');
    expect(factParts.factNode(m.plan, rec, 'cash', {}).textContent).toContain('100');
    expect(factParts.factNode(m.plan, rec, 'cash.amount', {}).textContent).toContain('Amount');
    expect(factParts.factNode(m.plan, { id: 'x' }, 'cash', {})).toBeNull();
  });

  it('the importer reads a cell of each type', async () => {
    const m = await model();
    const f = m.plan.fields;
    const by = { dates: 'dmy', decimal: '.', options: { days: new Map([['mon', 1], ['tue', 2], ['sun', 0]]) } };
    const read = (n: string, v: string) => values.readCell(f[n], v, by);
    expect(read('days', 'Mon; Sun')).toEqual({ value: [1, 0] });
    expect(read('days', 'Mon; Never').error).toBeTruthy();
    expect(read('opens', '9.30')).toEqual({ value: '09:30' });
    expect(read('opens', 'noon')).toMatchObject({ error: 'time' });
    expect(read('start', '2027-01')).toEqual({ value: '2027-01' });
    expect(read('zone', 'Europe/Nowhere')).toMatchObject({ error: 'zone' });
    expect(importer.fieldsOf({ from: m.plan })).toEqual(['name', 'days', 'opens', 'start', 'zone']);
  });

  it('a condition asks about a month as a day and about a text as it reads', async () => {
    const m = await model();
    const { offered, known } = conditions.ruleFields(m.plan);
    expect(offered.find((f: any) => f.name === 'start').type).toBe('date');
    expect(offered.find((f: any) => f.name === 'days').options.map((o: any) => o.value)).toEqual(['1', '2', '0']);
    const read = conditions.readerOf(known)(m.plan.get('a'));
    expect([read('start'), read('name'), read('events')]).toEqual(['2027-01-01', 'Koti', 'Move, Party']);
  });
});
