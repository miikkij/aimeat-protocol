/**
 * @file test/unit/sdk-data-model-server-saves.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A kind whose rules the app's server code holds: its `save` is told what changed and which
 *   step it takes, and a refusal that names the fields it needs opens a form for them. And what the app's
 *   own settings add to a kind while it runs: fields inside an object of the record, and choices.
 * @version-history
 *   v1.0.0 — 2026-12-25 — Initial.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { installGlobals } from './phaser-stub.mjs';
import { parseAppModel } from '../../src/services/app-model/data-model.js';
import { modelReport } from '../../src/services/app/data-model-report.js';
import { toolsFromModel } from '../../src/services/app-model-tools/internal/tools.js';

declare const document: any;

let restore: () => void;
let modelForm: any, bind: any;
let rows: any[];
let told: any[];
let refuse: ((rec: any, about: any) => void) | null;

const FIELDS = {
  name: { type: 'text', label: 'Deal', required: true },
  value: { type: 'money', label: 'Value', minor: true },
  line: { type: 'choice', label: 'Pipeline', options: 'app' },
  stage: { type: 'choice', label: 'Stage', options: 'app' },
  state: { type: 'choice', label: 'State', options: { open: 'Open', won: 'Won' }, moves: [{ id: 'win', label: 'Won', from: 'open', to: 'won' }] },
  size: { type: 'number', label: 'Size', in: 'custom' },
};
const BLOCK = { app: 'deals', what: 'x', usedFor: 'y', kinds: { deal: { label: 'Deal', store: 'app', why: 'x', title: 'name', fields: FIELDS } } };
const STAGES = { a: { label: 'First', when: { line: 'new' } }, b: { label: 'Offer', tone: 'accent', when: { line: 'new' } }, z: { label: 'Renew', when: { line: 'old' } } };

const all = (root: any): any[] => [root, ...(root.children || []).flatMap(all)];
const settle = async () => { for (let i = 0; i < 20; i++) await new Promise((r) => setTimeout(r, 0)); };
const host = () => { const h = document.createElement('div'); document.body.appendChild(h); return h; };
const part = (root: any, name: string) => all(all(root).find((n) => n.attrs && n.attrs['data-ak-field'] === name) || {}).find((n) => n.attrs && n.attrs['data-ak-part'] === 'input');
const options = (root: any, name: string) => part(root, name).children.map((o: any) => o.attrs?.value ?? o.value);
const model = async () => {
  vi.resetModules();
  // @ts-expect-error a served library's ESM source, JSDoc-typed, with no declaration file
  const { appModel } = await import('../../src/static/sdk-libs/data/model.js');
  const m = appModel({}, {
    load: async () => ({ deal: rows.map((r) => ({ ...r })) }),
    save: async (_k: string, rec: any, isNew: boolean, about: any) => { if (refuse) refuse(rec, about); told.push({ rec, isNew, about }); rows = rows.filter((r) => r.id !== rec.id).concat(rec); return rec; },
    refusals: { NEEDS: (e: any) => ({ message: 'Fill these in first.', ask: /fields: (.*)$/.exec(e.message)![1]!.split(', ') }) },
  });
  await m.deal.load();
  return m;
};

beforeAll(async () => {
  restore = installGlobals({ motion: 'less' });
  const find = document.getElementById?.bind(document);
  document.getElementById = (id: string) => (id === 'aimeat-model' ? { textContent: JSON.stringify(BLOCK) } : find?.(id) ?? null);
  // @ts-expect-error a served library's ESM source, JSDoc-typed, with no declaration file
  modelForm = await import('../../src/static/sdk-libs/atelier/model-form.js');
  // @ts-expect-error a served library's ESM source, JSDoc-typed, with no declaration file
  bind = await import('../../src/static/sdk-libs/atelier/model-bind.js');
});
afterAll(() => restore());
beforeEach(() => { told = []; refuse = null; rows = [{ id: 'd1', name: 'Mill', line: 'new', stage: 'a', state: 'open', version: 7, custom: { size: 3, other: 'kept' } }]; });

describe('a kind the app\'s server code saves', () => {
  it('is told what changed, what was there and which step it is', async () => {
    const m = await model();
    await m.deal.save({ id: 'd1', state: 'won' });
    expect(told[0]).toMatchObject({ isNew: false, about: { patch: { state: 'won' }, before: { version: 7, state: 'open' }, move: { id: 'win', field: 'state', from: 'open', to: 'won' } } });
    await m.deal.save({ id: 'd1', value: 12.5 });
    expect(told[1].about).toMatchObject({ patch: { value: { minor: 1250, currency: 'EUR' } }, move: null });
    await m.deal.save({ name: 'New' });
    expect(told[2]).toMatchObject({ isNew: true, about: { before: null, move: null } });
  });

  it('asks the fields a refusal names, then takes the step with the answers', async () => {
    const m = await model();
    refuse = (rec) => { if (rec.state === 'won' && !rec.value) throw new Error('NEEDS: more is needed (fields: value)'.replace('(fields', 'fields').replace(')', '')); };
    const opened: any[] = [];
    const ask = (rec: any, o: any) => { opened.push(o); void o.onSubmit({ id: rec.id, value: 5 }).then(() => o.onClosed(true)); };
    const [win] = bind.boundActions(m.deal, ['moves'], { edit: ask });
    expect(await win.run(m.deal.get('d1'))).toBe(true);
    expect(opened[0]).toMatchObject({ fields: ['value'], text: 'Fill these in first.', title: 'Won' });
    expect(told).toHaveLength(1);
    expect(m.deal.get('d1')).toMatchObject({ state: 'won', value: 5 });
    await win.undo({ ...rows[0], state: 'open', value: undefined });
    expect(m.deal.get('d1')).toMatchObject({ state: 'open' });
    expect(m.deal.get('d1').value).toBeUndefined();
  });

  it('tells a changed sum with its currency, inside an object of the record too', async () => {
    rows = [{ ...rows[0], value: { minor: 1200, currency: 'EUR' }, custom: { size: 3, fee: { minor: 100, currency: 'EUR' } } }];
    const m = await model();
    m.deal.extend({ fields: { fee: { type: 'money', label: 'Fee', minor: true, in: 'custom' } } });
    await m.deal.save({ id: 'd1', value: 25, fee: 2 });
    expect(told[0].about.patch).toEqual({ value: { minor: 2500, currency: 'EUR' }, custom: { fee: { minor: 200, currency: 'EUR' } } });
    await m.deal.save({ id: 'd1', value: null });
    expect(told[1].about.patch).toEqual({ value: null });
  });

  it('adds the fields a refusal names to the form and keeps what was filled in', async () => {
    const m = await model();
    refuse = (rec) => { if (!rec.value) throw new Error('NEEDS fields: value'); };
    const at = host();
    const f = modelForm.boundForm({ target: at, from: m.deal, id: 'd1', fields: ['name'] });
    part(at, 'name').value = 'Big mill';
    f.el.dispatchEvent({ type: 'submit', preventDefault() {} });
    await settle();
    expect(told).toHaveLength(0);
    expect(part(at, 'name').value).toBe('Big mill');
    part(at, 'value').value = '9';
    f.el.dispatchEvent({ type: 'submit', preventDefault() {} });
    await settle();
    expect(told[0].about.patch).toEqual({ name: 'Big mill', value: { minor: 900, currency: 'EUR' } });
  });
});

describe('what the app\'s settings add while it runs', () => {
  it('reads and writes a field inside an object of the record and keeps the rest of it', async () => {
    const m = await model();
    expect(m.deal.get('d1').size).toBe(3);
    await m.deal.save({ id: 'd1', size: 4 });
    expect(told[0].about.patch).toEqual({ custom: { size: 4 } });
    expect(rows[0].custom).toEqual({ size: 4, other: 'kept' });
    m.deal.extend({ fields: { region: { type: 'choice', label: 'Region', options: { n: 'North' }, in: 'custom' } } });
    await m.deal.save({ id: 'd1', region: 'n', size: null });
    expect(rows[0].custom).toEqual({ other: 'kept', region: 'n' });
    expect(m.deal.text(m.deal.get('d1'), 'region')).toBe('North');
    // Taken away again, the field is gone and its value stays in the record.
    m.deal.extend({});
    expect(m.deal.fields.region).toBeUndefined();
    expect(rows[0].custom.region).toBe('n');
  });

  it('takes the choices and the steps of a choice, and a value outside them does not stop a save', async () => {
    const m = await model();
    m.deal.extend({ options: { stage: STAGES, line: { new: 'New', old: 'Old' } }, moves: { stage: [{ id: 'to-b', label: 'To offer', from: 'a', to: 'b' }] } });
    expect(m.deal.text(m.deal.get('d1'), 'stage')).toBe('First');
    expect(m.deal.moves(m.deal.get('d1')).map((x: any) => x.id)).toEqual(['to-b', 'win']);
    await m.deal.save({ id: 'd1', stage: 'b' });
    expect(told[0].about.move).toEqual({ id: 'to-b', field: 'stage', from: 'a', to: 'b' });
    await m.deal.save({ id: 'd1', stage: 'gone', name: 'Kept' });
    expect(m.deal.get('d1')).toMatchObject({ stage: 'gone', name: 'Kept' });
    expect(() => m.deal.extend({ options: { nope: {} } })).toThrow('has no field "nope"');
  });

  it('adds the choices of one field beside those another call gave, and takes them all back at once', async () => {
    const m = await model();
    m.deal.extend({ options: { line: { new: 'New' } } });
    m.deal.extend({ options: { stage: STAGES } });
    expect(m.deal.fields.line.options.map((o: any) => o.value)).toEqual(['new']);
    expect(m.deal.fields.stage.options.length).toBeGreaterThan(1);
    m.deal.extend({ fields: { region: { type: 'text', label: 'Region' } } });
    expect(m.deal.fields.line.options.length).toBe(1);
    m.deal.extend({});
    expect(m.deal.fields.region).toBeUndefined();
    expect(m.deal.fields.line.options.length).toBe(0);
  });

  it('keeps a stored value the choices no longer hold when another field is changed in the form', async () => {
    const m = await model();
    await m.deal.save({ id: 'd1', stage: 'gone' });
    m.deal.extend({ options: { stage: STAGES } });
    const at = host();
    modelForm.boundForm({ target: at, from: m.deal, id: 'd1', fields: ['name', 'stage'] });
    expect(options(at, 'stage')).toContain('gone');
  });

  it('offers only the options whose condition holds, also when the person changes the other field', async () => {
    const m = await model();
    m.deal.extend({ options: { stage: STAGES, line: { new: 'New', old: 'Old' } } });
    const at = host();
    modelForm.boundForm({ target: at, from: m.deal, id: 'd1', fields: ['line', 'stage'] });
    expect(options(at, 'stage')).toEqual(['', 'a', 'b']);
    part(at, 'line').value = 'old';
    part(at, 'line').dispatchEvent({ type: 'change', bubbles: true });
    await settle();
    expect(options(at, 'stage')).toEqual(expect.arrayContaining(['z']));
    expect(options(at, 'stage')).not.toContain('b');
    expect(part(at, 'line').value).toBe('old');
  });
});

describe('many saves at once', () => {
  it('tells what shows the kind once, also when one of them is refused', async () => {
    const m = await model();
    let drawn = 0;
    m.deal.on(() => { drawn++; });
    drawn = 0;
    await m.deal.together(async () => { for (let i = 0; i < 5; i++) await m.deal.save({ name: 'Deal ' + i }); });
    expect(drawn).toBe(1);
    expect(m.deal.items().length).toBeGreaterThanOrEqual(5);
    await expect(m.deal.together(async () => { await m.deal.save({ name: 'Sixth' }); throw new Error('stop'); })).rejects.toThrow('stop');
    expect(drawn).toBe(2);
    await m.deal.together(async () => 1);
    expect(drawn).toBe(2);
  });
});

describe('a team kind the app keeps a copy of', () => {
  it('is read from the copy, and a change of the copy shows after a load', async () => {
    vi.resetModules();
    // @ts-expect-error a served library's ESM source, JSDoc-typed, with no declaration file
    const { appModel } = await import('../../src/static/sdk-libs/data/model.js');
    let copy = [{ id: 'a', name: 'First' }];
    const asked: string[] = [];
    BLOCK.kinds.deal.store = 'team';
    (BLOCK.kinds.deal as any).rows = true;
    const ns = (globalThis as any).window.AIMEAT;
    (globalThis as any).window.AIMEAT = { ...ns, auth: { getSession: () => ({ ghii: 'alice@example.org' }) } };
    try {
      const m = appModel({}, { stores: { deal: { list: () => copy, save: async (rec: any) => { asked.push(rec.name); copy = copy.map((r) => (r.id === rec.id ? rec : r)); return rec; } } } });
      await m.deal.load();
      expect(m.deal.items().map((r: any) => r.name)).toEqual(['First']);
      copy = copy.concat({ id: 'b', name: 'From another device' });
      await m.deal.load();
      expect(m.deal.items().map((r: any) => r.name)).toEqual(['First', 'From another device']);
      await m.deal.save({ id: 'a', name: 'Renamed' });
      expect(asked).toEqual(['Renamed']);
      expect(m.deal.items().map((r: any) => r.name)).toEqual(['Renamed', 'From another device']);
    } finally { (globalThis as any).window.AIMEAT = ns; BLOCK.kinds.deal.store = 'app'; delete (BLOCK.kinds.deal as any).rows; }
  });
});

describe('the node\'s check of such a model', () => {
  const page = (kinds: unknown) => `<script type="application/json" id="aimeat-model">${JSON.stringify({ ...BLOCK, kinds })}</script>`;
  const of = (fields: unknown, more = {}) => parseAppModel(page({ deal: { ...BLOCK.kinds.deal, fields, ...more } }))!;
  it('takes choices the app gives and a field inside an object, and names what is wrong', () => {
    const out = of({ ...FIELDS, stage: { ...FIELDS.stage, default: 'a', moves: [{ label: 'On', from: ['a'], to: 'b' }] } });
    expect(out).toMatchObject({ model: { kinds: { deal: { fields: { size: { in: 'custom' }, stage: { default: 'a' } } } } } });
    const wrong = (fields: unknown) => { const o = of(fields); return 'error' in o ? o.error : ''; };
    expect(wrong({ ...FIELDS, size: { ...FIELDS.size, in: 'id' } })).toContain('size.in');
    expect(wrong({ ...FIELDS, stage: { ...FIELDS.stage, options: 'other' } })).toContain('or is "app"');
    expect(wrong({ ...FIELDS, stage: { ...FIELDS.stage, moves: [{ label: 'On', to: 3 }] } })).toContain('the values the app gives');
  });
  it('says that stored values stay behind when a field moves to another object', () => {
    const at = (size: unknown) => page({ deal: { ...BLOCK.kinds.deal, fields: { ...FIELDS, size } } });
    const report = modelReport(at({ type: 'number', label: 'Size' }), at(FIELDS.size))!;
    expect(report.changes[0]).toMatchObject({ what: 'deal.size', change: 'in' });
    expect(report.problems.join(' ')).toContain('the record → custom');
  });
  it('lets an agent\'s tool take any text for such a choice', () => {
    const kinds = { deal: { ...BLOCK.kinds.deal, store: 'mine', tools: ['save'] } };
    const out = parseAppModel(page(kinds)) as { model: any };
    const [save] = toolsFromModel('deals.html', { ...BLOCK, kinds } as any, out.model);
    const stage = JSON.stringify(save).match(/"stage":(\{[^}]*\})/)![1]!;
    expect(stage).not.toContain('enum');
    expect(stage).toContain('own settings');
  });
});

describe('a text put together from other fields', () => {
  const NAMED = { shown: { type: 'text', label: 'Name', of: ['first', 'last'], or: 'mail' }, first: { type: 'text', label: 'First' }, last: { type: 'text', label: 'Last' }, mail: { type: 'text', label: 'Mail' } };
  it('is read from them, follows them, and is stored only when the record says it in words of its own', async () => {
    // @ts-expect-error a served library's ESM source, JSDoc-typed, with no declaration file
    const f = await import('../../src/static/sdk-libs/data/model-fields.js');
    const fields = f.fieldsOf(NAMED);
    expect(fields.shown.readonly).toBe(true);
    expect(f.toView({ first: 'Ann', last: 'Lee' }, fields).shown).toBe('Ann Lee');
    expect(f.toView({ mail: 'a@b.example' }, fields).shown).toBe('a@b.example');
    expect(f.toView({ first: 'Ann', shown: 'Annie' }, fields).shown).toBe('Annie');
    expect(f.toStored({ first: 'Ann', last: 'Lee', shown: 'Ann Lee' }, fields)).not.toHaveProperty('shown');
    expect(f.toStored({ first: 'Ann', shown: 'Annie' }, fields).shown).toBe('Annie');
    const was = { first: 'Ann', last: 'Lee', shown: 'Ann Lee' };
    expect(f.madeAgain(fields, { ...was, last: 'Ray' }, was).shown).toBe('Ann Ray');
    expect(f.madeAgain(fields, { ...was, last: 'Ray', shown: 'Annie' }, { ...was, shown: 'Annie' }).shown).toBe('Annie');
  });
  it('is checked by the node', () => {
    const page = (fields: unknown) => parseAppModel(`<script type="application/json" id="aimeat-model">${JSON.stringify({ ...BLOCK, kinds: { deal: { ...BLOCK.kinds.deal, title: 'shown', fields } } })}</script>`)!;
    expect(page(NAMED)).toMatchObject({ model: { kinds: { deal: { fields: { shown: { of: ['first', 'last'], or: 'mail', readonly: true } } } } } });
    expect(page({ ...NAMED, shown: { ...NAMED.shown, of: ['nope'] } })).toMatchObject({ error: expect.stringContaining('shown.of') });
  });
});
