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
let kit: any, bind: any, detail: any;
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
const model = async () => {
  vi.resetModules();
  // @ts-expect-error a served library's ESM source, JSDoc-typed, with no declaration file
  const { appModel } = await import('../../src/static/sdk-libs/data/model.js');
  return appModel({}, {
  load: async () => ({ loan: rows.map((r) => ({ ...r })) }),
  save: async (_k: string, rec: any) => { saved.push(rec); return rec; },
  remove: async (_k: string, id: string) => { rows = rows.filter((r) => r.id !== id); },
  });
};

beforeAll(async () => {
  restore = installGlobals({ motion: 'less' });
  const find = document.getElementById?.bind(document);
  document.getElementById = (id: string) => (id === 'aimeat-model' ? { textContent: JSON.stringify(BLOCK) } : find?.(id) ?? null);
  // @ts-expect-error a served library's ESM source, JSDoc-typed, with no declaration file
  kit = await import('../../src/static/sdk-libs/atelier/records.js');
  // @ts-expect-error a served library's ESM source, JSDoc-typed, with no declaration file
  bind = await import('../../src/static/sdk-libs/atelier/model-bind.js');
  // @ts-expect-error a served library's ESM source, JSDoc-typed, with no declaration file
  detail = await import('../../src/static/sdk-libs/atelier/detail.js');
  // @ts-expect-error a served library's ESM source, JSDoc-typed, with no declaration file
  (await import('../../src/static/sdk-libs/atelier/i18n.js')).i18n.setLang('en');
});
afterAll(() => restore());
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
