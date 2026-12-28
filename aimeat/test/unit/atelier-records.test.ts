/**
 * @file test/unit/atelier-records.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The Atelier kit's records component bound to a collection of AIMEAT.data.model():
 *   which field takes which place, what an action given as data saves and undoes, that a change of
 *   the records is drawn, and what stands there before there is anything to draw.
 * @version-history
 *   v1.0.0 — 2026-12-24 — Initial.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { installGlobals } from './phaser-stub.mjs';

declare const document: any;
declare const window: any;

let restore: () => void;
let kit: any, bind: any, detail: any, form: any;
let rows: any[];
let saved: any[];

const BLOCK = { app: 'lent-items', what: 'x', usedFor: 'y', kinds: { loan: {
  label: 'Loan', store: 'app', why: 'x', title: 'thing',
  fields: {
    thing: { type: 'text', label: 'Thing', required: true },
    who: { type: 'person', label: 'Borrower' },
    lent: { type: 'date', label: 'Lent on' },
    due: { type: 'date', label: 'Due back' },
    state: { type: 'choice', label: 'State', options: { out: 'Lent', back: 'Returned' } },
  },
} } };

const all = (root: any): any[] => [root, ...(root.children || []).flatMap(all)];
const byAttr = (root: any, name: string, value?: string) => all(root).filter((n) => n.attrs && name in n.attrs && (value === undefined || n.attrs[name] === value));
const settle = async () => { for (let i = 0; i < 20; i++) await new Promise((r) => setTimeout(r, 0)); };
const host = () => { const h = document.createElement('div'); document.body.appendChild(h); return h; };
/** A page has one model, so each test takes the module afresh. */
const model = async (refusals?: Record<string, unknown>) => {
  vi.resetModules();
  // @ts-expect-error a served library's ESM source, JSDoc-typed, with no declaration file
  const { appModel } = await import('../../src/static/sdk-libs/data/model.js');
  return appModel({}, {
  refusals,
  load: async () => ({ loan: rows.map((r) => ({ ...r })) }),
  save: async (_k: string, rec: any) => { saved.push(rec); return rec; },
  remove: async (_k: string, id: string) => { rows = rows.filter((r) => r.id !== id); },
  });
};

// Node's own Event locks currentTarget, which the stub's bubbling sets, so a control's event is a plain one here.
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
  form = await import('../../src/static/sdk-libs/atelier/model-form.js');
  // @ts-expect-error a served library's ESM source, JSDoc-typed, with no declaration file
  detail = await import('../../src/static/sdk-libs/atelier/detail.js');
  // @ts-expect-error a served library's ESM source, JSDoc-typed, with no declaration file
  (await import('../../src/static/sdk-libs/atelier/i18n.js')).i18n.setLang('en');
});
afterAll(() => { (globalThis as any).Event = NativeEvent; restore(); });
beforeEach(() => {
  saved = [];
  rows = [{ id: 'a', thing: 'Tent', who: 'carol', due: '2026-12-20', state: 'out' }, { id: 'b', thing: 'Axe', who: 'alice', due: '2027-01-10', state: 'out' }];
  window.AIMEAT = { auth: { getSession: () => ({ owner: 'bob' }) } };
});

describe('a component bound to the data model', () => {
  it('places the fields by their types when the app names none', async () => {
    expect(bind.autoFields((await model()).loan)).toMatchObject({ title: 'thing', person: 'who', state: 'state', start: 'lent', end: 'due' });
  });

  it('takes the label and the wording of a field from the model', async () => {
    const m = await model();
    await m.loan.load();
    const f = bind.boundFields(m.loan, { title: 'thing', state: 'state' });
    expect([f.state.label(), f.state.show(m.loan.get('a'))]).toEqual(['State', 'Lent']);
  });

  it('warns about a field the kind does not have', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    bind.boundFields((await model()).loan, { title: 'thing', end: 'dueDate' });
    expect(warn.mock.calls[0]![0]).toContain('"dueDate", which loan does not have');
    warn.mockRestore();
  });

  it('saves an action given as data, and Undo puts the earlier value back', async () => {
    const m = await model();
    await m.loan.load();
    const [back] = bind.boundActions(m.loan, [{ id: 'back', label: 'Returned', set: { state: 'back' } }], {});
    const before = m.loan.get('a');
    await back.run(before);
    expect(m.loan.get('a').state).toBe('back');
    await back.undo(before);
    expect(saved.map((r) => r.state)).toEqual(['back', 'out']);
    expect(saved[1]).toMatchObject({ thing: 'Tent', who: 'carol' });
  });
});

describe('records({ from })', () => {
  it('draws the loading rows first, then the records its where keeps in the order asked', async () => {
    const m = await model();
    const h = host();
    const list = kit.records({ target: h, from: m.loan, where: (l: any) => l.state !== 'back', sort: '-due', today: '2026-12-24', actions: ['remove'] });
    expect(byAttr(h, 'data-ak-id')).toEqual([]);
    await settle();
    expect(byAttr(h, 'data-ak-id').map((n) => n.attrs['data-ak-id'])).toEqual(['b', 'a']);
    await m.loan.save({ id: 'b', state: 'back' });
    await settle();
    expect(byAttr(h, 'data-ak-id').map((n) => n.attrs['data-ak-id'])).toContain('a');
    expect(list.uses().fields).toEqual(expect.arrayContaining(['thing', 'due']));
    list.destroy();
  });

  it('leaves an empty field off the row, so its gap moves nothing', async () => {
    const m = await model();
    await m.loan.load();
    const h = kit.records({ target: host(), from: m.loan, fields: { title: 'thing', person: () => '', state: 'state' } });
    await settle();
    expect(byAttr(h.el, 'data-ak-part', 'state')).toHaveLength(2);
    expect(byAttr(h.el, 'data-ak-part', 'person')).toHaveLength(0);
    h.destroy();
  });

  it('gives each row one main action, and a dense list none', async () => {
    const m = await model();
    const mains = async (variant?: string) => {
      const h = host();
      kit.records({ target: h, from: m.loan, variant, actions: [{ id: 'back', label: 'Returned', set: { state: 'back' } }, 'edit'] });
      await settle();
      return [m.loan.items().length, byAttr(h, 'data-ak-act').filter((n) => /ak-btn--primary/.test(n.className || n.attrs.class || '')).length];
    };
    const [rows, plain] = await mains();
    expect([rows > 0, plain]).toEqual([true, rows]);
    expect((await mains('dense'))[1]).toBe(0);
  });

  it('keeps edit and remove off the row when a press opens the record', async () => {
    const m = await model();
    const h = host();
    kit.records({ target: h, from: m.loan, onPick: 'open', actions: [{ id: 'back', label: 'Returned', set: { state: 'back' } }, 'edit', 'remove'] });
    await settle();
    const acts = (root: any) => new Set(byAttr(root, 'data-ak-act').map((n) => n.attrs['data-ak-act']));
    expect([...acts(h)].filter((a) => a.startsWith('do:'))).toEqual(['do:back']);
    const h2 = host();
    kit.records({ target: h2, from: m.loan, actions: ['edit', 'remove'] });
    await settle();
    expect([...acts(h2)].filter((a) => a.startsWith('do:'))).toEqual(['do:edit', 'do:remove']);
  });

  it('is an ordinary row again when a record that left comes back', async () => {
    const m = await model();
    const h = host();
    kit.records({ target: h, from: m.loan, where: (l: any) => l.state !== 'back', actions: [{ id: 'back', label: 'Returned', set: { state: 'back' } }] });
    await settle();
    const press = (act: string) => byAttr(byAttr(h, 'data-ak-id', 'a')[0], 'data-ak-act', act)[0].dispatchEvent({ type: 'click', bubbles: true });
    press('do:back');
    await settle();
    expect(byAttr(byAttr(h, 'data-ak-id', 'a')[0], 'data-ak-act', 'undo')).toHaveLength(1);
    await m.loan.save({ id: 'a', state: 'out' });
    await settle();
    expect(byAttr(byAttr(h, 'data-ak-id', 'a')[0], 'data-ak-act', 'do:back')).toHaveLength(1);
  });

  it('says there is nothing yet in the app\'s own words', async () => {
    rows = [];
    const h = host();
    kit.records({ target: h, from: (await model()).loan, empty: { title: 'Nothing is lent out' } });
    await settle();
    expect(String(h.textContent)).toContain('Nothing is lent out');
  });
});

describe('an action that asks something first', () => {
  /** The dialog is another component's: this answers it at once, as a person would. */
  const asked = (answer: any, seen: any[]) => ({
    open() {}, edit: (_rec: any, o: any) => { seen.push(o); Promise.resolve(answer === null ? null : o.onSubmit(answer)).then(() => o.onClosed(answer !== null)); },
  });

  it('hands the answers to run, reads the server again, and says nothing happened when the dialog is closed', async () => {
    const m = await model();
    await m.loan.load();
    const seen: any[] = [], ran: any[] = [];
    const action = { id: 'agree', label: 'Agree', fields: [{ name: 'message', label: 'Message', type: 'longtext' }], run: async (rec: any, values: any) => { ran.push([rec.id, values]); rows = [rows[1]]; } };
    const [a] = bind.boundActions(m.loan, [action], asked({ id: 'a', message: 'Welcome' }, seen));
    expect(await a.run(m.loan.get('a'))).toBe(true);
    expect(seen[0]).toMatchObject({ title: 'Agree', submitLabel: 'Agree', fields: action.fields });
    expect(ran).toEqual([['a', { message: 'Welcome' }]]);
    expect(m.loan.items().map((r: any) => r.id)).toEqual(['b']);
    const [b] = bind.boundActions(m.loan, [action], asked(null, seen));
    expect(await b.run(m.loan.get('b'))).toBe(false);
  });

  it('asks what the record calls for, with a line about it', async () => {
    const m = await model();
    await m.loan.load();
    const seen: any[] = [];
    const [a] = bind.boundActions(m.loan, [{ id: 'more', label: 'More days', text: (l: any) => l.who + ' has it', fields: (l: any) => [{ name: 'due', value: l.due }], set: {} }], asked({ id: 'a', due: '2026-12-28' }, seen));
    await a.run(m.loan.get('a'));
    expect(seen[0]).toMatchObject({ text: 'carol has it', fields: [{ name: 'due', value: '2026-12-20' }] });
    await a.undo({ id: 'a', due: '2026-12-20' });
    expect(saved.map((r) => r.due)).toEqual(['2026-12-28', '2026-12-20']);
  });

  it('stores the answers with set, and Undo puts each of them back', async () => {
    const m = await model();
    await m.loan.load();
    const [a] = bind.boundActions(m.loan, [{ id: 'back', label: 'Returned', fields: ['due'], set: { state: 'back' } }], asked({ id: 'a', due: '2026-12-24' }, []));
    const before = m.loan.get('a');
    await a.run(before);
    expect(saved[0]).toMatchObject({ id: 'a', state: 'back', due: '2026-12-24' });
    await a.undo(before);
    expect(saved[1]).toMatchObject({ id: 'a', state: 'out', due: '2026-12-20' });
  });
});

describe('formDialog(), a step that stands on no row', () => {
  const open = () => { const d = byAttr(document.body, 'data-ak-part', 'root').find((n) => n.tagName === 'DIALOG') ?? all(document.body).filter((n) => n.tagName === 'DIALOG').pop(); return d; };
  const submit = async (d: any) => { all(d).find((n) => n.tagName === 'FORM').dispatchEvent({ type: 'submit', preventDefault() {} }); await settle(); };
  const field = (d: any, name: string) => byAttr(d, 'data-ak-field', name)[0];

  it('keeps the dialog open with the refusal at its field, then answers what the step gave', async () => {
    const m = await model({ REASON_NEEDED: { field: 'note', message: 'Write why.' } });
    await m.loan.load();
    const got: any[] = [];
    let answer: unknown;
    form.formDialog({ title: 'Ask', from: m.loan, fields: [{ name: 'note', label: 'Note', type: 'longtext' }, 'due'], run: (v: any) => {
      got.push(v);
      if (!v.note) throw Object.assign(new Error('REASON_NEEDED'), { code: 'REASON_NEEDED' });
      rows = [rows[0]];
      return { id: 'n1' };
    } }).then((r: unknown) => { answer = r; });
    await settle();
    const d = open();
    await submit(d);
    expect(answer).toBeUndefined();
    expect(byAttr(field(d, 'note'), 'data-ak-part', 'error')[0].textContent).toContain('Write why.');
    all(field(d, 'note')).find((n) => n.tagName === 'TEXTAREA').value = 'For the trip';
    await submit(d);
    expect(got[1]).toMatchObject({ note: 'For the trip', due: null });
    expect(m.loan.items()).toHaveLength(1);
    expect(answer).toEqual({ id: 'n1' });
  });
});

describe('two dates asked as one choice of days', () => {
  it('is what every form of the kind asks, once the kind says so', async () => {
    const m = await model();
    m.loan.form(['thing', { name: 'lent', to: 'due' }]);
    await m.loan.load();
    const h = host();
    const f = form.boundForm({ target: h, from: m.loan, id: 'a' });
    expect(Object.keys(f.values())).toEqual(['thing', 'lent']);
    f.destroy();
    const own = form.boundForm({ target: h, from: m.loan, id: 'a', fields: ['who'] });
    expect(Object.keys(own.values())).toEqual(['who']);
    own.destroy();
  });

  it('leaves a field the person did not touch as another device changed it meanwhile', async () => {
    const m = await model();
    await m.loan.load();
    const f = form.boundForm({ target: host(), from: m.loan, id: 'a', fields: ['who', 'due'] });
    rows[0].due = '2026-12-31';
    await m.loan.load();
    f.setValues({ who: 'dave' });
    f.el.dispatchEvent({ type: 'submit', preventDefault() {} });
    await settle();
    expect(saved[0]).toMatchObject({ id: 'a', who: 'dave', due: '2026-12-31' });
    f.destroy();
  });

  it('strikes the days of the records that hold them, and stores the first and the last day', async () => {
    const m = await model();
    await m.loan.load();
    const h = host();
    const f = form.boundForm({ target: h, from: m.loan, values: { thing: 'Tent', lent: '2026-12-10', due: '2026-12-10' }, fields: ['thing', { name: 'lent', to: 'due', taken: (r: any) => r.id === 'a' }] });
    rows[0].lent = '2026-12-18';
    await m.loan.load();
    const day = (d: string) => byAttr(h, 'data-ak-day', d)[0];
    expect(day('2026-12-19').attrs['aria-disabled']).toBe('true');
    expect(day('2026-12-19').attrs['aria-label']).toContain('taken');
    expect(day('2026-12-21').attrs['aria-disabled']).toBeUndefined();
    // One day is chosen, so the next press is the last day, and the press after that begins again.
    day('2026-12-14').click();
    expect(f.values().lent).toBe('2026-12-10/2026-12-14');
    day('2026-12-16').click();
    expect(f.values().lent).toBe('2026-12-16/2026-12-16');
    // A stretch over taken days begins again at the pressed day.
    day('2026-12-22').click();
    expect(f.values().lent).toBe('2026-12-22/2026-12-22');
    day('2026-12-19').click();
    expect(f.values().lent).toBe('2026-12-22/2026-12-22');
    f.el.dispatchEvent({ type: 'submit', preventDefault() {} });
    await settle();
    expect(saved[0]).toMatchObject({ thing: 'Tent', lent: '2026-12-22', due: '2026-12-22' });
    f.destroy();
  });
});

describe('detail({ from })', () => {
  it('shows every field that has a value with its label', async () => {
    const m = await model();
    await m.loan.load();
    const h = host();
    const d = detail.detail({ target: h, from: m.loan, id: 'a' });
    await settle();
    const said = String(h.textContent);
    expect(said).toContain('Tent');
    expect(said).toContain('Due back');
    expect(said).not.toContain('Lent on');
    d.destroy();
  });
});
