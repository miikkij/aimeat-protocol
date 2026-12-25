/**
 * @file test/unit/atelier-saved-filters.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The conditions a person builds (condition-editor.js) and the filters they keep
 *   (saved-filters.js) over a data model: what is offered, what stays when the field changes, what narrows
 *   the view, and what happens when a save fails or a field is gone.
 * @version-history
 *   v1.0.0 — 2026-12-25 — Initial.
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { installGlobals } from './phaser-stub.mjs';

declare const document: any;

let restore: () => void;
let rows: any[];
let people: any[];
let memory: Map<string, any>;
let refuse: Error | null;
let signedIn: boolean;

const block = () => ({ app: 'lent-items', what: 'x', usedFor: 'y', kinds: {
  loan: { label: 'Loan', store: 'app', why: 'x', title: 'thing', fields: {
    thing: { type: 'text', label: 'Thing' },
    note: { type: 'longtext', label: 'Note' },
    state: { type: 'choice', label: 'State', options: { out: 'Lent', back: 'Returned' } },
    who: { type: 'ref', label: 'Borrower', to: 'person' },
    keeper: { type: 'person', label: 'Keeper' },
    price: { type: 'money', label: 'Price', currency: 'EUR' },
    count: { type: 'number', label: 'Count' },
    due: { type: 'date', label: 'Due' },
    insured: { type: 'yesno', label: 'Insured' },
    photo: { type: 'picture', label: 'Photo' },
  } },
  person: { label: 'Person', store: 'app', why: 'x', title: 'name', fields: { name: { type: 'text', label: 'Name' } } },
  filter: { label: 'Filter', store: 'app', why: 'x', title: 'name', fields: { name: { type: 'text', label: 'Name' }, rules: { type: 'longtext', label: 'Rules' }, shared: { type: 'yesno', label: 'Shared' } } },
} });

const all = (root: any): any[] => [root, ...(root.children || []).flatMap(all)];
const parts = (root: any, name: string) => all(root).filter((n) => n.attrs && n.attrs['data-ak-part'] === name);
const part = (root: any, name: string, i = 0) => parts(root, name)[i];
const values = (s: any) => s.querySelectorAll('option').map((o: any) => o.attrs.value);
const settle = async () => { for (let i = 0; i < 20; i++) await new Promise((r) => setTimeout(r, 0)); };
const host = () => { const h = document.createElement('div'); document.body.appendChild(h); return h; };
const pick = (c: any, value: string) => { c.value = value; c.dispatchEvent({ type: 'change', bubbles: true }); };
const type = (c: any, value: string) => { c.value = value; c.dispatchEvent({ type: 'input', bubbles: true }); };
const dialogs = () => document.querySelectorAll('dialog');
const act = (id: string) => { const d = dialogs(); return d[d.length - 1].querySelector(`[data-ak-action="${id}"]`); };
const text = (n: any) => n.textContent;

let savedKinds: any[];
/** The kit and one model from the same fresh module graph. */
const kit = async () => {
  vi.resetModules();
  // @ts-expect-error a served library's ESM source, JSDoc-typed, with no declaration file
  const { appModel } = await import('../../src/static/sdk-libs/data/model.js');
  // @ts-expect-error a served library's ESM source, JSDoc-typed, with no declaration file
  const editor = await import('../../src/static/sdk-libs/atelier/condition-editor.js');
  // @ts-expect-error a served library's ESM source, JSDoc-typed, with no declaration file
  const saved = await import('../../src/static/sdk-libs/atelier/saved-filters.js');
  const model = appModel({}, {
    load: async () => ({ loan: rows.map((r) => ({ ...r })), person: people, filter: savedKinds.map((r) => ({ ...r })) }),
    save: async (kind: string, rec: any) => { if (refuse) throw refuse; if (kind === 'filter') savedKinds = savedKinds.filter((r) => r.id !== rec.id).concat(rec); return rec; },
    remove: async (_kind: string, rec: any) => { savedKinds = savedKinds.filter((r) => r.id !== rec.id); },
  });
  await Promise.all([model.loan.load(), model.person.load(), model.filter.load()]);
  return { model, ...editor, ...saved };
};
const menuOf = (root: any) => {
  part(root, 'button').click();
  const box = document.querySelectorAll('.ak-menu').pop();
  return { labels: all(box).filter((n) => n.attrs?.role === 'menuitem').map(text), pick: (id: string) => all(box).find((n) => n.attrs?.['data-ak-id'] === id).click(), close: () => part(root, 'button').click() };
};

beforeAll(() => {
  restore = installGlobals({ motion: 'less' });
  const find = document.getElementById.bind(document);
  document.getElementById = (id: string) => (id === 'aimeat-model' ? { textContent: JSON.stringify(block()) } : find(id));
  (globalThis as any).AIMEAT = {
    auth: { getSession: () => (signedIn ? { ghii: 'alice@stub-node' } : null), on() {}, off() {} },
    data: {
      getEntry: async (key: string) => (memory.has(key) ? { value: memory.get(key), version: 1 } : null),
      patch: async (key: string, patch: any) => {
        if (refuse) throw refuse;
        const items = { ...(memory.get(key)?.items || {}) };
        for (const id of Object.keys(patch.items)) { if (patch.items[id] === null) delete items[id]; else items[id] = { ...items[id], ...patch.items[id] }; }
        memory.set(key, { items });
      },
    },
  };
});
afterAll(() => { delete (globalThis as any).AIMEAT; restore(); });
beforeEach(() => {
  signedIn = true;
  refuse = null;
  savedKinds = [];
  memory = new Map();
  people = [{ id: 'p1', name: 'Alice' }, { id: 'p2', name: 'Bob' }];
  rows = [
    { id: 'a', thing: 'Tent', state: 'out', who: 'p1', keeper: 'carol', price: 100, insured: true },
    { id: 'b', thing: 'Boat', state: 'back', who: 'p2', keeper: 'bob', price: 900, insured: false },
    { id: 'c', thing: 'Tarp', state: 'out', who: 'p2' },
  ];
});
afterEach(() => { document.body.children.slice().forEach((n: any) => n.remove()); document.activeElement = document.body; vi.restoreAllMocks(); });

const TENTS = { join: 'and', rules: [{ field: 'thing', op: 'contains', value: 'ten' }] };

describe('the editor', () => {
  it('offers the fields of the kind, and the comparisons of the chosen one', async () => {
    const { model, conditionEditor } = await kit();
    const h = host();
    const e = conditionEditor({ target: h, from: model.loan, value: null });
    expect(e.value()).toEqual({ join: 'and', rules: [] });
    expect(e.check()).toBeNull();
    part(h, 'add').click();
    expect(values(part(h, 'field'))).toEqual(['thing', 'note', 'state', 'who', 'keeper', 'price', 'count', 'due', 'insured']);
    expect(values(part(h, 'op'))).toEqual(['contains', 'is', 'not', 'empty', 'filled']);
    expect(document.activeElement).toBe(part(h, 'field'));
    pick(part(h, 'field'), 'price');
    expect(values(part(h, 'op'))).toEqual(['is', 'more', 'less', 'min', 'max', 'empty', 'filled']);
    expect(text(part(h, 'unit'))).toBe('EUR');
    expect(document.activeElement).toBe(part(h, 'field'));
    e.destroy();
    expect(h.children).toHaveLength(0);
  });

  it('keeps the comparison and the value while they still fit another field', async () => {
    const { model, conditionEditor } = await kit();
    const h = host();
    const e = conditionEditor({ target: h, from: model.loan, value: TENTS });
    pick(part(h, 'field'), 'note');
    expect(e.value().rules).toEqual([{ field: 'note', op: 'contains', value: 'ten' }]);
    pick(part(h, 'field'), 'price');
    expect(e.value().rules).toEqual([{ field: 'price', op: 'is' }]);
    pick(part(h, 'op'), 'more');
    type(part(h, 'value'), '50');
    pick(part(h, 'field'), 'count');
    expect(e.value().rules).toEqual([{ field: 'count', op: 'more', value: 50 }]);
    pick(part(h, 'field'), 'insured');
    expect(e.value().rules).toEqual([{ field: 'insured', op: 'is', value: true }]);
    e.destroy();
  });

  it('gives the choices, the records of a ref and the people by their names', async () => {
    const { model, conditionEditor } = await kit();
    const h = host();
    const e = conditionEditor({ target: h, from: model.loan, value: { join: 'and', rules: [{ field: 'state', op: 'is' }] } });
    expect(parts(h, 'choice').map(text)).toEqual(['Lent', 'Returned']);
    parts(h, 'choice')[0].click();
    parts(h, 'choice')[1].click();
    expect(e.value().rules[0].value).toEqual(['out', 'back']);
    parts(h, 'choice')[0].click();
    expect(e.value().rules[0].value).toEqual(['back']);
    pick(part(h, 'field'), 'who');
    expect(parts(h, 'choice').map(text)).toEqual(['Alice', 'Bob']);
    parts(h, 'choice')[1].click();
    expect(e.value().rules[0]).toEqual({ field: 'who', op: 'is', value: ['p2'] });
    pick(part(h, 'field'), 'keeper');
    expect(parts(h, 'choice').map(text)).toEqual(['bob', 'carol']);
    e.destroy();
  });

  it('finds one record among many by typing', async () => {
    // Node's own Event cannot be sent through the stub's nodes, which write currentTarget on it.
    vi.stubGlobal('Event', class { type: string; bubbles: boolean; constructor(name: string, init: any) { this.type = name; this.bubbles = !!init?.bubbles; } });
    people = Array.from({ length: 300 }, (_, i) => ({ id: 'p' + i, name: 'Person ' + i }));
    const { model, conditionEditor } = await kit();
    const h = host();
    const e = conditionEditor({ target: h, from: model.loan, value: { join: 'and', rules: [{ field: 'who', op: 'is' }] } });
    const input = part(h, 'input');
    type(input, 'Person 299');
    part(h, 'pick-row').click();
    expect(e.value().rules[0].value).toEqual(['p299']);
    expect(part(h, 'choice').attrs['aria-label']).toBe('Remove Person 299');
    part(h, 'choice').click();
    expect(e.value().rules[0]).toEqual({ field: 'who', op: 'is' });
    e.destroy();
    vi.unstubAllGlobals();
  });

  it('gives a day as a date or counted from today', async () => {
    const { model, conditionEditor } = await kit();
    const h = host();
    const e = conditionEditor({ target: h, from: model.loan, value: { join: 'and', rules: [{ field: 'due', op: 'before', value: 'today+7' }] } });
    expect([part(h, 'day').value, part(h, 'value').value]).toEqual(['ahead', '7']);
    pick(part(h, 'day'), 'ago');
    expect(e.check()).toEqual({ index: 0, message: 'Give a value.' });
    type(part(h, 'value'), '3');
    expect(e.value().rules[0].value).toBe('today-3');
    pick(part(h, 'day'), 'today');
    expect(e.value().rules[0].value).toBe('today');
    pick(part(h, 'op'), 'next');
    expect([parts(h, 'day').length, e.value().rules[0]]).toEqual([0, { field: 'due', op: 'next' }]);
    type(part(h, 'value'), '14');
    expect(e.value().rules[0].value).toBe(14);
    e.destroy();
  });

  it('has one join for all rows, and a removal keeps the keyboard in the list', async () => {
    const { model, conditionEditor } = await kit();
    const h = host();
    const said: any[] = [];
    const e = conditionEditor({ target: h, from: model.loan, value: { join: 'and', rules: [...TENTS.rules, ...TENTS.rules, ...TENTS.rules] }, onChange: (set: any, problem: any) => said.push([set, problem]) });
    expect(parts(h, 'join-choice')).toHaveLength(1);
    pick(part(h, 'join-choice'), 'or');
    expect(e.value().join).toBe('or');
    expect(text(part(h, 'join', 2))).toBe('or');
    part(h, 'remove', 1).click();
    expect(e.value().rules).toHaveLength(2);
    expect(document.activeElement).toBe(part(h, 'remove', 1));
    type(part(h, 'value'), '');
    expect(said.pop()[1]).toEqual({ index: 0, message: 'Give a value.' });
    e.destroy();
  });

  it('says at the row what is missing, until it is given', async () => {
    const { model, conditionEditor } = await kit();
    const h = host();
    const e = conditionEditor({ target: h, from: model.loan, value: { join: 'and', rules: [...TENTS.rules, { field: 'count', op: 'more' }] } });
    expect(e.check()).toEqual({ index: 1, message: 'Give a value.' });
    expect([part(h, 'problem', 0).hidden, part(h, 'problem', 1).hidden, text(part(h, 'problem', 1))]).toEqual([true, false, 'Give a value.']);
    expect(document.activeElement).toBe(part(h, 'value', 1));
    type(part(h, 'value', 1), '4');
    expect([part(h, 'problem', 1).hidden, part(h, 'value', 1).attrs['aria-invalid']]).toEqual([true, undefined]);
    e.destroy();
  });

  it('shows a condition whose field is gone', async () => {
    const { model, conditionEditor } = await kit();
    const h = host();
    const e = conditionEditor({ target: h, from: model.loan, value: { join: 'and', rules: [{ field: 'colour', op: 'is', value: 'red' }] } });
    expect(text(part(h, 'problem'))).toContain('"colour" is not there any more');
    expect(e.value().rules).toEqual([{ field: 'colour', op: 'is', value: 'red' }]);
    expect(e.check()?.index).toBe(0);
    pick(part(h, 'field'), 'thing');
    expect(e.value().rules).toEqual([{ field: 'thing', op: 'is', value: 'red' }]);
    e.destroy();
  });

  it('takes fields of the app\'s own, groups, and the comparisons the app allows', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const { model, conditionEditor, ruleFields, readerOf } = await kit();
    const own = { name: 'size', label: 'Size', type: 'choice', options: ['big', 'small'], group: 'Counted', valueOf: (r: any) => (r.price > 500 ? 'big' : 'small') };
    const h = host();
    const e = conditionEditor({ target: h, from: model.loan, fields: ['thing', own, 'nothing'], allow: { thing: ['contains'] }, value: TENTS });
    expect(values(part(h, 'field'))).toEqual(['thing', 'size']);
    expect(part(h, 'field').querySelectorAll('optgroup')[0].attrs.label).toBe('Counted');
    expect(values(part(h, 'op'))).toEqual(['contains']);
    expect(warn).toHaveBeenCalledTimes(1);
    e.destroy();
    expect(ruleFields(model.loan, [own]).offered).toHaveLength(10);
    const { known } = ruleFields(model.loan, ['thing', own]);
    expect([readerOf(known)(rows[1])('size'), readerOf(known)(rows[1])('state')]).toEqual(['big', 'back']);
  });

  it('leaves a half-typed value alone when records change, and follows a change of the model', async () => {
    const { model, conditionEditor } = await kit();
    const h = host();
    const e = conditionEditor({ target: h, from: model.loan, value: TENTS });
    const box = part(h, 'value');
    await model.loan.save({ id: 'a', thing: 'Tents' });
    expect(part(h, 'value')).toBe(box);
    model.loan.extend({ fields: { colour: { type: 'text', label: 'Colour' } } });
    expect(values(part(h, 'field'))).toContain('colour');
    e.destroy();
    expect(model.loan.listeners.size).toBe(0);
  });
});

describe('the saved filters', () => {
  const start = async (more: any = {}) => {
    const k = await kit();
    const h = host();
    const view = k.model.loan.view();
    const f = k.savedFilters({ target: h, from: view, ...more });
    await settle();
    return { ...k, h, view, f, ids: () => view.items().map((r: any) => r.id) };
  };
  const fill = (name: string) => {
    const d = dialogs().pop();
    type(part(d, 'value'), 'ten');
    type(part(d, 'name-field'), name);
  };

  it('uses new conditions without saving them', async () => {
    const { h, f, ids, view } = await start();
    expect(text(part(h, 'name'))).toBe('Saved filters');
    const m = menuOf(h);
    expect(m.labels).toEqual(['New filter']);
    m.pick('new');
    act('use').click();
    expect(dialogs()).toHaveLength(1);
    fill('');
    act('use').click();
    expect(dialogs()).toHaveLength(0);
    expect(ids()).toEqual(['a']);
    expect(text(part(h, 'name'))).toBe('Filter without a name');
    expect(f.value()).toMatchObject({ id: null, saved: false, rules: TENTS });
    expect(memory.size).toBe(0);
    view.clear();
    expect([f.value(), ids().length, text(part(h, 'name'))]).toEqual([null, 3, 'Saved filters']);
    f.destroy();
  });

  it('asks a name for one that is kept, and keeps it in the person\'s own memory', async () => {
    const { h, f, ids } = await start();
    menuOf(h).pick('new');
    fill('');
    act('save').click();
    expect(dialogs()).toHaveLength(1);
    expect(text(part(dialogs()[0], 'problem', 1))).toBe('Give the filter a name.');
    fill('Tents');
    act('save').click();
    await settle();
    expect(dialogs()).toHaveLength(0);
    const kept = memory.get('lent-items.filters.loan').items;
    expect(Object.values(kept)).toEqual([{ name: 'Tents', rules: TENTS }]);
    expect(f.value()).toMatchObject({ id: Object.keys(kept)[0], name: 'Tents', saved: true });
    expect(text(part(h, 'name'))).toBe('Tents');
    expect(menuOf(h).labels).toEqual(['Tents✓ In use', 'New filter', 'Change this one', 'Turn it off', 'Delete']);
    document.querySelectorAll('.ak-menu').pop().remove();
    f.use(null);
    expect(ids()).toHaveLength(3);
    f.destroy();
  });

  it('changes and deletes the one in use', async () => {
    memory.set('lent-items.filters.loan', { items: { x: { name: 'Tents', rules: TENTS } } });
    const { h, f, ids } = await start();
    menuOf(h).pick('use:x');
    expect(ids()).toEqual(['a']);
    menuOf(h).pick('edit');
    type(part(dialogs()[0], 'value'), 'ta');
    act('save').click();
    await settle();
    expect(memory.get('lent-items.filters.loan').items.x.rules.rules[0].value).toBe('ta');
    expect(ids()).toEqual(['c']);
    menuOf(h).pick('delete');
    act('cancel').click();
    await settle();
    expect(f.value()?.id).toBe('x');
    menuOf(h).pick('delete');
    act('confirm').click();
    await settle();
    expect([memory.get('lent-items.filters.loan').items, f.value(), ids().length]).toEqual([{}, null, 3]);
    f.destroy();
  });

  it('stays in use and says so when it could not be kept', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const { h, f, ids } = await start();
    refuse = new Error('No room.');
    menuOf(h).pick('new');
    fill('Tents');
    act('save').click();
    await settle();
    expect(ids()).toEqual(['a']);
    expect(f.value()).toMatchObject({ name: 'Tents', saved: false });
    expect(text(document.querySelector('.ak-toasts'))).toContain('it was not savedNo room.');
    // The same filter is saved again from "Change this one".
    refuse = null;
    menuOf(h).pick('edit');
    act('save').click();
    await settle();
    expect(f.value()).toMatchObject({ name: 'Tents', saved: true });
    f.destroy();
  });

  it('reads and writes nothing for a guest, who may still use one', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    signedIn = false;
    const { h, f, ids } = await start();
    menuOf(h).pick('new');
    fill('Tents');
    act('save').click();
    await settle();
    expect([ids(), f.value()?.saved, memory.size]).toEqual([['a'], false, 0]);
    expect(text(document.querySelector('.ak-toasts'))).toContain('Sign in to save filters.');
    f.destroy();
  });

  it('leaves out a condition whose field is gone and names it', async () => {
    memory.set('lent-items.filters.loan', { items: { x: { name: 'Old', rules: { join: 'and', rules: [...TENTS.rules, { field: 'colour', op: 'is', value: 'red' }] } } } });
    const { h, f, ids, model } = await start();
    f.use('x');
    expect(ids()).toEqual(['a']);
    expect([part(h, 'note').hidden, text(part(h, 'note'))]).toEqual([false, 'Not there any more: colour. That condition is left out.']);
    expect(menuOf(h).labels[0]).toBe('Old✓ In use · Not there: colour');
    // The field comes with the app's settings, and then the condition counts.
    model.loan.extend({ fields: { colour: { type: 'text', label: 'Colour' } } });
    expect([ids(), part(h, 'note').hidden]).toEqual([[], true]);
    f.destroy();
  });

  it('uses a filter asked for before the list has been read, and one set of conditions', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    memory.set('lent-items.filters.loan', { items: { x: { name: 'Tents', rules: TENTS } } });
    const { model, savedFilters } = await kit();
    const seen: any[] = [];
    const f = savedFilters({ target: host(), from: model.loan, onChange: (v: any) => seen.push(v && v.name) });
    f.use('x');
    expect(f.value()).toBeNull();
    await settle();
    expect(f.view.items()).toHaveLength(1);
    f.use({ join: 'and', rules: [{ field: 'insured', op: 'is', value: false }] });
    expect(f.view.items().map((r: any) => r.id)).toEqual(['b']);
    f.use('nothing');
    expect(warn).toHaveBeenCalledTimes(1);
    f.use(null);
    expect(seen).toEqual(['Tents', '', null]);
    f.destroy();
  });

  it('keeps them in a kind of the model, where they may be shared', async () => {
    savedKinds = [{ id: 'x', name: 'Ours', rules: JSON.stringify(TENTS), shared: true }];
    const { model, savedFilters } = await kit();
    const h = host();
    const f = savedFilters({ target: h, from: model.loan.view(), store: model.filter, canShare: true });
    await settle();
    const m = menuOf(h);
    expect(m.labels[0]).toBe('OursShared');
    m.pick('new');
    fill('Mine');
    const share = part(part(dialogs()[0], 'share'), 'input');
    share.checked = true;
    share.dispatchEvent({ type: 'change', bubbles: true });
    act('save').click();
    await settle();
    expect(savedKinds.find((r) => r.name === 'Mine')).toMatchObject({ rules: JSON.stringify(TENTS), shared: true });
    expect(f.value()).toMatchObject({ name: 'Mine', saved: true, shared: true });
    f.destroy();
    expect(() => savedFilters({ from: model.loan, store: model.person })).toThrow('no field "rules"');
  });

  it('takes a store of the app\'s own, follows it, and does not change another person\'s filter', async () => {
    let list: any[] = [{ id: 'x', name: 'Bob\'s', rules: TENTS, shared: true, mine: false }];
    let tell = () => {};
    let stopped = false;
    const saved: any[] = [];
    const { h, f, ids } = await start({ store: { list: () => list, save: async (v: any) => { saved.push(v); list = list.concat(v); }, remove: async () => {}, on: (fn: any) => { tell = fn; return () => { stopped = true; }; } } });
    f.use('x');
    const m = menuOf(h);
    expect(m.labels).not.toContain('Delete');
    m.pick('edit');
    act('save').click();
    await settle();
    expect(saved[0].id).not.toBe('x');
    expect(saved[0]).toMatchObject({ name: 'Bob\'s', shared: false });
    f.use('x');
    list = [{ ...list[0], rules: { join: 'and', rules: [{ field: 'thing', op: 'is', value: 'boat' }] } }];
    tell();
    await settle();
    expect(ids()).toEqual(['b']);
    list = [];
    tell();
    await settle();
    expect([ids(), f.value()?.saved]).toEqual([['b'], false]);
    f.destroy();
    expect([stopped, ids().length, h.children.length]).toEqual([true, 3, 0]);
  });

  it('says in the menu that the kept ones could not be read', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const { h, f } = await start({ store: { list: async () => { throw new Error('Down.'); }, save: async () => {}, remove: async () => {} } });
    expect(menuOf(h).labels).toEqual(['Your saved filters could not be read', 'New filter']);
    f.destroy();
  });
});

describe('the words', () => {
  it('are the same keys in the three languages', async () => {
    vi.resetModules();
    const { readFileSync } = await import('node:fs');
    const source = readFileSync(new URL('../../src/static/sdk-libs/atelier/condition-editor-i18n.js', import.meta.url), 'utf8');
    const keys = ['en', 'fi', 'es'].map((lang) => [...source.split(`\n  ${lang}: {`)[1].split('\n  },')[0].matchAll(/^ {4}'([\w.]+)':/gm)].map((m) => m[1]));
    expect(keys[0].length).toBeGreaterThan(50);
    expect(keys[1]).toEqual(keys[0]);
    expect(keys[2]).toEqual(keys[0]);
  });
});
