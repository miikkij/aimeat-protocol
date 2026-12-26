/**
 * @file test/unit/atelier-sheet-next-person.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The editable grid with `from` (atelier/model-sheet.js, model-sheet-store.js) while one account
 *   replaces another on the open page (security review portion 84): the rows alice's grid is still storing,
 *   those that were refused and what Undo would bring back are not stored as bob's. A renewed session of the
 *   same person stops no save.
 *
 *   FIRST FAIL: against the store before the change, the rest of alice's pasted rows are stored in bob's memory.
 * @usage cd aimeat && pnpm exec vitest run test/unit/atelier-sheet-next-person.test.ts
 * @version-history
 *   v1.1.0 — 2026-12-27 — The rows leave the page before the save is answered, and the page says how many were lost.
 *   v1.0.0 — 2026-12-26 — Initial (security review portion 84).
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { installGlobals } from './phaser-stub.mjs';

declare const document: any;
declare const window: any;

const BLOCK = { app: 'stock', what: 'x', usedFor: 'y', kinds: {
  item: { label: 'Item', store: 'mine', why: 'x', title: 'name', fields: { name: { type: 'text', label: 'Name', required: true }, price: { type: 'number', label: 'Price' } } },
  part: { label: 'Part', store: 'app', why: 'x', title: 'name', fields: { name: { type: 'text', label: 'Name' } } },
  plan: { label: 'Plan', store: 'mine', why: 'x', title: 'name', fields: {
    name: { type: 'text', label: 'Name' }, items: { type: 'lines', label: 'Items', title: 'name', fields: { name: { type: 'text', label: 'Name' } } },
  } },
} };

let restore: () => void;
let sheetGrid: any;
let model: any;
let session: any;
let memory: Record<string, Record<string, any>>;
/** What the app's server code was asked to save, and in whose name. */
let served: string[];
/** While set, every write waits for it. */
let gate: Promise<void> | null;
let open: any[];
const handlers: Record<string, Array<() => void>> = {};
const emit = (name: string) => { for (const f of (handlers[name] || []).slice()) f(); };
const who = () => (session ? session.owner : '');
const signIn = (name: string) => {
  if (session && session.owner !== name) { session = null; emit('logout'); }
  session = { owner: name, ghii: name + '@stub-node', jwt: 'j' };
  emit('login');
};

const signOut = () => { session = null; emit('logout'); };

const all = (root: any): any[] => [root, ...(root.children || []).flatMap(all)];
const parts = (root: any, name: string) => all(root).filter((n) => n.attrs?.['data-ak-part'] === name);
const key = (n: any, k: string) => n.dispatchEvent({ type: 'keydown', key: k, bubbles: true, preventDefault() {}, stopPropagation() {}, getModifierState: () => false });
const write = (g: any, id: string, name: string, text: string) => { g.focus(id, name); key(parts(g.el, 'table')[0], 'x'); const e = parts(g.el, 'editor')[0]; e.value = text; key(e, 'Enter'); };
const paste = (text: string) => document.dispatchEvent({ type: 'paste', preventDefault() {}, clipboardData: { getData: () => text } });
const settle = async () => { for (let i = 0; i < 30; i++) await new Promise((r) => setTimeout(r, 0)); };
const later = () => { let go: () => void = () => {}; const p = new Promise<void>((r) => { go = r; }); return { p, go }; };
const namesOf = (name: string, kind = 'item') => Object.values(memory[name]?.['stock.' + kind]?.items || {}).map((r: any) => r.name);
const make = async (spec: any) => {
  const h = document.createElement('div');
  document.body.appendChild(h);
  const g = sheetGrid({ target: h, ...spec });
  open.push(g);
  await settle();
  return g;
};

beforeAll(async () => {
  restore = installGlobals({ motion: 'less' });
  const find = document.getElementById.bind(document);
  document.getElementById = (id: string) => (id === 'aimeat-model' ? { textContent: JSON.stringify(BLOCK) } : find(id));
  session = null;
  memory = {};
  window.AIMEAT = {
    auth: {
      getSession: () => session, displayPrefs: () => ({ region: 'en-GB', timezone: 'UTC' }),
      on: (ev: string, fn: () => void) => { (handlers[ev] ||= []).push(fn); },
      off: (ev: string, fn: () => void) => { handlers[ev] = (handlers[ev] || []).filter((f) => f !== fn); },
    },
  };
  const data = {
    getEntry: async (k: string) => { const v = memory[who()]?.[k]; return v ? { value: structuredClone(v), version: 1 } : null; },
    patch: async (k: string, p: any) => {
      // The request leaves with the session of this moment, and its answer may take long.
      const mine = (memory[who()] ||= {});
      const items = { ...(mine[k]?.items || {}) };
      for (const id of Object.keys(p.items)) { if (p.items[id] === null) delete items[id]; else items[id] = { ...items[id], ...p.items[id] }; }
      mine[k] = { items };
      if (gate) await gate;
    },
  };
  // @ts-expect-error a served library's ESM source, JSDoc-typed, with no declaration file
  ({ sheetGrid } = await import('../../src/static/sdk-libs/atelier/bound.js'));
  // @ts-expect-error a served library's ESM source, JSDoc-typed, with no declaration file
  const { appModel } = await import('../../src/static/sdk-libs/data/model.js');
  // @ts-expect-error a served library's ESM source, JSDoc-typed, with no declaration file
  (await import('../../src/static/sdk-libs/atelier/i18n.js')).i18n.setLang('en');
  model = appModel(data, {
    load: async () => ({ part: [{ id: 'p1', name: 'Bolt' }] }),
    save: async (_kind: string, rec: any) => { served.push(who() + ' ' + rec.name); if (gate) await gate; return rec; },
    remove: async () => {},
  });
});
afterAll(() => { delete (globalThis as any).AIMEAT; restore(); });
beforeEach(async () => {
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
  gate = null;
  served = [];
  open = [];
  memory = {
    alice: { 'stock.item': { items: { a: { name: 'Boards' } } }, 'stock.plan': { items: { p: { name: 'Home', items: [{ id: '1', name: 'Rent' }] } } } },
    bob: { 'stock.item': { items: { b: { name: 'Nails' } } } },
  };
  signIn('alice');
  await Promise.all([model.item.load(), model.part.load(), model.plan.load()]);
  await settle();
});
afterEach(async () => { open.forEach((g) => g.destroy()); for (const n of [...document.body.children]) n.remove(); session = null; emit('logout'); await settle(); vi.restoreAllMocks(); });

describe('one account replaces another while the grid stores', () => {
  it('stores the rest of a paste in nobody else\'s memory, and shows the next person their own rows', async () => {
    const onSaved = vi.fn();
    const g = await make({ from: model.item, columns: ['name'], onSaved });
    const slow = later();
    gate = slow.p;
    g.focus('a', 'name');
    paste('Boards\nTape\nRope\nGlue');
    await settle();
    signIn('bob');
    await settle();
    gate = null;
    slow.go();
    await settle();
    expect(namesOf('bob')).toEqual(['Nails']);
    expect(g.rows().map((r: any) => r.name)).toEqual(['Nails']);
    expect(g.unsaved()).toBe(0);
    expect(onSaved).not.toHaveBeenCalled();
    // The next person's own change is stored as theirs.
    write(g, 'b', 'name', 'Screws');
    expect(await g.saved()).toBe(true);
    expect(namesOf('bob')).toEqual(['Screws']);
  });

  it('takes the rows from the page at once, before the save on its way is answered', async () => {
    const g = await make({ from: model.item, columns: ['name'] });
    const slow = later();
    gate = slow.p;
    g.focus('a', 'name');
    paste('Boards\nTape\nRope\nGlue');
    await settle();
    signOut();
    await settle();
    expect(g.rows()).toEqual([]);
    expect(document.body.textContent).not.toMatch(/Boards|Tape|Rope|Glue/);
    signIn('bob');
    await settle();
    expect(g.rows().map((r: any) => r.name)).toEqual(['Nails']);
    expect(document.body.textContent).not.toMatch(/Boards|Tape|Rope|Glue/);
    gate = null;
    slow.go();
    await settle();
    expect(namesOf('bob')).toEqual(['Nails']);
    // The next person is told nothing of rows that are not theirs.
    expect(document.body.textContent).not.toContain('not saved');
  });

  it('says how many rows were not saved while nobody is signed in, and names none', async () => {
    const g = await make({ from: model.item, columns: ['name'] });
    const slow = later();
    gate = slow.p;
    g.focus('a', 'name');
    paste('Boards\nTape\nRope\nGlue');
    await settle();
    signOut();
    gate = null;
    slow.go();
    await settle();
    expect(namesOf('alice')).toEqual(['Boards', 'Tape']);
    expect(document.body.textContent).toContain('2 rows were not saved, because the session ended');
    expect(document.body.textContent).not.toMatch(/Rope|Glue/);
  });

  it('stores every row when the same person is back before the save is answered', async () => {
    const g = await make({ from: model.item, columns: ['name'] });
    const slow = later();
    gate = slow.p;
    g.focus('a', 'name');
    paste('Boards\nTape\nRope\nGlue');
    await settle();
    signOut();
    await settle();
    signIn('alice');
    await settle();
    gate = null;
    slow.go();
    await settle();
    expect(namesOf('alice')).toEqual(['Boards', 'Tape', 'Rope', 'Glue']);
    expect(g.rows().map((r: any) => r.name)).toEqual(['Boards', 'Tape', 'Rope', 'Glue']);
  });

  it('asks the app\'s server code for nothing more in the next person\'s name', async () => {
    const g = await make({ from: model.part });
    const slow = later();
    gate = slow.p;
    g.focus('p1', 'name');
    paste('Bolt\nNut\nWasher\nPin');
    await settle();
    expect(served).toEqual(['alice Nut']);
    signIn('bob');
    gate = null;
    slow.go();
    await settle();
    expect(served).toEqual(['alice Nut']);
    expect(g.rows().map((r: any) => r.name)).toEqual(['Bolt']);
  });

  it('answers that not everything is stored to the one who waited for it', async () => {
    const g = await make({ from: model.part });
    const slow = later();
    gate = slow.p;
    g.focus('p1', 'name');
    paste('Bolt\nNut\nWasher');
    const done = g.saved();
    await settle();
    signIn('bob');
    gate = null;
    slow.go();
    expect(await done).toBe(false);
  });

  it('writes no line of the one before into the next person\'s record with the same id', async () => {
    // An app gives such an id itself, for example when each person has one plan.
    memory.bob['stock.plan'] = { items: { p: { name: 'Car', items: [{ id: '1', name: 'Fuel' }] } } };
    const g = await make({ from: model.plan, id: 'p', list: 'items' });
    const slow = later();
    gate = slow.p;
    write(g, '1', 'name', 'Rents');
    await settle();
    write(g, '1', 'name', 'Rental');
    signIn('bob');
    await settle();
    gate = null;
    slow.go();
    await settle();
    expect(memory.bob['stock.plan'].items.p.items).toEqual([{ id: '1', name: 'Fuel' }]);
    expect(g.rows().map((r: any) => r.name)).toEqual(['Fuel']);
  });

  it('brings nothing of the one before back with Undo', async () => {
    const g = await make({ from: model.part });
    write(g, 'p1', 'name', 'Screw');
    await g.saved();
    const slow = later();
    gate = slow.p;
    write(g, 'p1', 'name', 'Rivet');
    await settle();
    signIn('bob');
    // The next person's records are there before the save has its answer.
    await settle();
    gate = null;
    slow.go();
    await settle();
    served = [];
    g.undo();
    await settle();
    expect(served).toEqual([]);
  });

  it('drops a row that was refused, and an edit that was still open', async () => {
    const g = await make({ from: model.item, columns: ['name', 'price'] });
    write(g, 'a', 'name', '');
    await settle();
    expect(g.unsaved()).toBe(1);
    signIn('bob');
    await settle();
    expect(g.unsaved()).toBe(0);
    g.focus('b', 'name');
    key(parts(g.el, 'table')[0], 'x');
    parts(g.el, 'editor')[0].value = 'Half a word';
    signIn('alice');
    await settle();
    expect(namesOf('alice')).toEqual(['Boards']);
    expect(namesOf('bob')).toEqual(['Nails']);
    expect(g.rows().map((r: any) => r.name)).toEqual(['Boards']);
  });
});

describe('the same person', () => {
  it('has every row of a paste stored when the session is renewed during the save', async () => {
    const g = await make({ from: model.item, columns: ['name'] });
    const slow = later();
    gate = slow.p;
    g.focus('a', 'name');
    paste('Boards\nTape\nRope\nGlue');
    await settle();
    signIn('alice');
    gate = null;
    slow.go();
    await settle();
    expect(namesOf('alice')).toEqual(['Boards', 'Tape', 'Rope', 'Glue']);
    expect(g.rows().map((r: any) => r.name)).toEqual(['Boards', 'Tape', 'Rope', 'Glue']);
  });
});
