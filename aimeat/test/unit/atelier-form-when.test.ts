/**
 * @file test/unit/atelier-form-when.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A form field that applies only while other fields hold certain values (`when`): in a plain
 *   form, in a form bound to the app's data model, in the form an action opens and when the record is
 *   saved. And the toasts, which stand above the kit's bottom bar while it is shown.
 * @version-history
 *   v1.0.0 — 2026-12-25 — Initial (wish-atelier-taso-2-puuttuvat-lomakkeen-ja-valikon-asiat).
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { installGlobals } from './phaser-stub.mjs';

declare const document: any;

let restore: () => void;
let form: any, modelForm: any, bind: any, parts: any;
let rows: any[];
let saved: any[];

const BLOCK = { app: 'lent-items', what: 'x', usedFor: 'y', kinds: { loan: {
  label: 'Loan', store: 'app', why: 'x', title: 'thing',
  fields: {
    thing: { type: 'text', label: 'Thing', required: true },
    state: { type: 'choice', label: 'State', options: { out: 'Lent', back: 'Returned' } },
    broken: { type: 'yesno', label: 'Broken', when: { state: 'back' } },
    what: { type: 'text', label: 'What broke', required: true, when: { broken: true } },
  },
} } };

const all = (root: any): any[] => [root, ...(root.children || []).flatMap(all)];
const field = (root: any, name: string) => all(root).find((n) => n.attrs && n.attrs['data-ak-field'] === name);
const control = (root: any, name: string) => all(field(root, name)).find((n) => n.attrs && n.attrs['data-ak-part'] === 'input');
const shown = (root: any) => all(root).filter((n) => n.attrs && 'data-ak-field' in n.attrs && !n.hidden).map((n) => n.attrs['data-ak-field']);
const settle = async () => { for (let i = 0; i < 20; i++) await new Promise((r) => setTimeout(r, 0)); };
const host = () => { const h = document.createElement('div'); document.body.appendChild(h); return h; };
const choose = (root: any, name: string, value: any) => {
  const c = control(root, name);
  if (typeof value === 'boolean') c.checked = value; else c.value = value;
  c.dispatchEvent({ type: 'change', bubbles: true });
};
const submit = async (f: any) => { f.el.dispatchEvent({ type: 'submit', preventDefault() {} }); await settle(); };
const model = async () => {
  vi.resetModules();
  // @ts-expect-error a served library's ESM source, JSDoc-typed, with no declaration file
  const { appModel } = await import('../../src/static/sdk-libs/data/model.js');
  const m = appModel({}, { load: async () => ({ loan: rows.map((r) => ({ ...r })) }), save: async (_k: string, rec: any) => { saved.push(rec); return rec; } });
  await m.loan.load();
  return m;
};

beforeAll(async () => {
  restore = installGlobals({ motion: 'less' });
  const find = document.getElementById?.bind(document);
  document.getElementById = (id: string) => (id === 'aimeat-model' ? { textContent: JSON.stringify(BLOCK) } : find?.(id) ?? null);
  // @ts-expect-error a served library's ESM source, JSDoc-typed, with no declaration file
  form = await import('../../src/static/sdk-libs/atelier/form.js');
  // @ts-expect-error a served library's ESM source, JSDoc-typed, with no declaration file
  modelForm = await import('../../src/static/sdk-libs/atelier/model-form.js');
  // @ts-expect-error a served library's ESM source, JSDoc-typed, with no declaration file
  bind = await import('../../src/static/sdk-libs/atelier/model-bind.js');
  // @ts-expect-error a served library's ESM source, JSDoc-typed, with no declaration file
  parts = await import('../../src/static/sdk-libs/atelier/parts-ui.js');
});
afterAll(() => restore());
beforeEach(() => { saved = []; rows = [{ id: 'a', thing: 'Tent', state: 'back', broken: true, what: 'A pole' }]; });

describe('a field that applies only while another holds a value', () => {
  const fields = () => [
    { name: 'kind', label: 'Kind', type: 'select', options: [{ value: 'a', label: 'A' }, { value: 'other', label: 'Other' }], value: 'a' },
    { name: 'why', label: 'Why', required: true, when: { kind: 'other' } },
    { name: 'more', label: 'More', when: { why: true } },
  ];

  it('is shown, asked and handed over only then, and keeps what was typed', async () => {
    const got: any[] = [];
    const h = host();
    const f = form.form({ target: h, fields: fields(), onSubmit: (v: any) => { got.push(v); } });
    // The stub's select does not read its chosen option, as a browser's does.
    f.setValues({ kind: 'a' });
    expect(shown(h)).toEqual(['kind']);
    expect(f.ready()).toBe(true);
    await submit(f);
    expect(got).toEqual([{ kind: 'a' }]);

    choose(h, 'kind', 'other');
    expect(shown(h)).toEqual(['kind', 'why']);
    expect(f.missing()).toEqual(['why']);
    await submit(f);
    expect(got).toHaveLength(1);

    choose(h, 'why', 'Because');
    expect(shown(h)).toEqual(['kind', 'why', 'more']);
    choose(h, 'kind', 'a');
    // The field that depends on a field left out is left out with it.
    expect(shown(h)).toEqual(['kind']);
    expect(f.values()).toEqual({ kind: 'a' });
    f.setValues({ kind: 'other' });
    expect(f.values()).toEqual({ kind: 'other', why: 'Because', more: '' });
    f.destroy();
  });

  it('is not asked by the host\'s own schema either while it is out of sight', () => {
    const f = form.form({ target: host(), schema: { type: 'object', required: ['why'] }, fields: [fields()[0], { name: 'why', label: 'Why', when: (v: any) => v.kind === 'other' }] });
    expect(f.ready()).toBe(true);
    f.setValues({ kind: 'other' });
    expect(f.missing()).toEqual(['why']);
    f.destroy();
  });

  it('puts a refusal about a field out of sight where it is seen', async () => {
    const h = host();
    const f = form.form({ target: h, fields: fields(), onSubmit: () => { throw Object.assign(new Error('No.'), { field: 'why' }); } });
    await submit(f);
    const alert = all(h).find((n) => n.attrs && n.attrs['data-ak-part'] === 'alert');
    expect([alert.hidden, alert.textContent]).toEqual([false, 'No.']);
    f.destroy();
  });
});

describe('the same in the data model', () => {
  it('every form of the kind follows it, and a field left out is stored empty', async () => {
    const m = await model();
    const h = host();
    const f = modelForm.boundForm({ target: h, from: m.loan, id: 'a' });
    f.setValues({ state: 'back' });
    expect(shown(h)).toEqual(['thing', 'state', 'broken', 'what']);
    choose(h, 'state', 'out');
    expect(shown(h)).toEqual(['thing', 'state']);
    await submit(f);
    expect(saved).toHaveLength(1);
    expect(saved[0]).toMatchObject({ id: 'a', thing: 'Tent', state: 'out' });
    expect([saved[0].broken ?? null, saved[0].what ?? null]).toEqual([null, null]);
    f.destroy();
  });

  it('reads a field the form does not ask from the record', async () => {
    const m = await model();
    const h = host();
    const f = modelForm.boundForm({ target: h, from: m.loan, id: 'a', fields: ['thing', 'what'] });
    expect(shown(h)).toEqual(['thing', 'what']);
    f.destroy();
    rows[0].broken = false;
    await m.loan.load();
    const g = modelForm.boundForm({ target: h, from: m.loan, id: 'a', fields: ['thing', 'what'] });
    expect(shown(h)).toEqual(['thing']);
    g.destroy();
  });

  it('a required field is refused only while it applies', async () => {
    const m = await model();
    expect(m.loan.check({ thing: 'Tent', state: 'out' })).toBeNull();
    expect(m.loan.check({ thing: 'Tent', state: 'back', broken: true })).toMatchObject({ field: 'what' });
  });

  it('an action asks with the values it sets, and a step of the app\'s own asks all it names', async () => {
    rows = [{ id: 'a', thing: 'Tent', state: 'out' }];
    const m = await model();
    const asked: string[][] = [];
    const openers = { edit: (rec: any, o: any) => { const h = host(); const f = modelForm.boundForm({ target: h, from: m.loan, id: rec.id, fields: o.fields, sets: o.sets }); asked.push(shown(h)); f.destroy(); }, open: () => {} };
    const acts = bind.boundActions(m.loan, [
      { id: 'back', label: 'Returned', set: { state: 'back' }, fields: ['broken'] },
      { id: 'edit2', label: 'Rename', set: { thing: 'Tarp' }, fields: ['broken'] },
      { id: 'own', label: 'Own step', run: () => {}, fields: ['broken'] },
    ], openers);
    acts.forEach((a: any) => { a.run(m.loan.get('a')); });
    expect(asked).toEqual([['broken'], [], ['broken']]);
  });
});

describe('the toasts and the bottom bar', () => {
  it('stand above the bar while it is shown, and where they were without it', () => {
    const bar = document.createElement('nav');
    bar.className = 'ak-bottomnav';
    document.body.appendChild(bar);
    const g = globalThis as any;
    const styleOf = g.getComputedStyle;
    let height = 56;
    bar.getBoundingClientRect = () => ({ height, width: 390, top: 0, left: 0, right: 390, bottom: 0 });
    g.getComputedStyle = (n: any) => (n === bar ? { position: 'fixed' } : styleOf(n));
    try {
      const lift = () => parts.toast({ title: 'Saved', ttl: 0 }).el.parentNode.style.getPropertyValue('--ak-toast-lift');
      expect(lift()).toBe('56px');
      height = 0; // the sheet hides it: a wide window, or the sign-in card
      expect(lift()).toBe('0px');
    } finally { g.getComputedStyle = styleOf; bar.remove(); }
  });
});
