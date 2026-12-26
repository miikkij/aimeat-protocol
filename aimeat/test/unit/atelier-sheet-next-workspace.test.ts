/**
 * @file test/unit/atelier-sheet-next-workspace.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The editable grid with `from` (atelier/model-sheet.js, model-sheet-store.js) while the same person
 *   opens another workspace of the app (security review portion 84): the rows that are still being stored, those
 *   that were refused and what Undo would bring back stay out of the workspace that is open now, and the grid
 *   names the rows that were not stored. The same workspace announced again, and a renewed session, stop no save.
 *
 *   FIRST FAIL: against the store before the change, the rest of a pasted list is stored in the workspace that
 *   was opened during the save.
 * @usage cd aimeat && pnpm exec vitest run test/unit/atelier-sheet-next-workspace.test.ts
 * @version-history
 *   v1.1.0 — 2026-12-27 — The other workspace's rows are shown before the save is answered.
 *   v1.0.0 — 2026-12-26 — Initial (security review portion 84).
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { installGlobals } from './phaser-stub.mjs';

declare const document: any;
declare const window: any;

const name = { name: { type: 'text', label: 'Name', required: true } };
const BLOCK = { app: 'stock', what: 'x', usedFor: 'y',
  places: { branch: { label: 'Branch', kind: 'stock-branch', many: true } },
  kinds: {
    item: { label: 'Item', store: 'team', why: 'x', title: 'name', fields: name },
    order: { label: 'Order', store: 'team', place: 'branch', why: 'x', title: 'name', fields: name },
    plan: { label: 'Plan', store: 'team', why: 'x', title: 'name', fields: { ...name, items: { type: 'lines', label: 'Items', title: 'name', fields: name } } },
  } };

type Space = { org: string; kind: string; records: Record<string, { of: string; value: any; version: number }> };
let restore: () => void;
let sheetGrid: any;
let announce: (app: string, choice: any) => void;
let model: any;
let session: any;
let spaces: Record<string, Space>;
/** What the app remembers as the person's workspace. */
let recalled: any;
/** While set, every write waits for it after it was stored. */
let gate: Promise<void> | null;
/** While set, every read of a workspace waits for it. */
let reads: Promise<void> | null = null;
let open: any[];
const handlers: Record<string, Array<() => void>> = {};
const emit = (ev: string) => { for (const f of (handlers[ev] || []).slice()) f(); };
const signIn = () => { session = { owner: 'alice', ghii: 'alice@stub-node', jwt: 'j' }; emit('login'); };
const choose = (org: string, ws: string) => { recalled = { orgId: org, wsId: ws }; announce('stock', recalled); };

const all = (root: any): any[] => [root, ...(root.children || []).flatMap(all)];
const parts = (root: any, part: string) => all(root).filter((n) => n.attrs?.['data-ak-part'] === part);
const key = (n: any, k: string) => n.dispatchEvent({ type: 'keydown', key: k, bubbles: true, preventDefault() {}, stopPropagation() {}, getModifierState: () => false });
const write = (g: any, id: string, text: string) => { g.focus(id, 'name'); key(parts(g.el, 'table')[0], 'x'); const e = parts(g.el, 'editor')[0]; e.value = text; key(e, 'Enter'); };
const paste = (text: string) => document.dispatchEvent({ type: 'paste', preventDefault() {}, clipboardData: { getData: () => text } });
const settle = async () => { for (let i = 0; i < 40; i++) await new Promise((r) => setTimeout(r, 0)); };
const later = () => { let go: () => void = () => {}; const p = new Promise<void>((r) => { go = r; }); return { p, go }; };
const stored = (ws: string, of = 'item') => Object.values(spaces[ws]!.records).filter((r) => r.of === of).map((r) => r.value.name);
const shown = (g: any) => g.rows().map((r: any) => r.name);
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
  window.AIMEAT = {
    auth: {
      getSession: () => session, displayPrefs: () => ({ region: 'en-GB', timezone: 'UTC' }),
      on: (ev: string, fn: () => void) => { (handlers[ev] ||= []).push(fn); },
      off: (ev: string, fn: () => void) => { handlers[ev] = (handlers[ev] || []).filter((f) => f !== fn); },
    },
    organism: {
      recall: async () => recalled,
      workspaces: async (org: string) => Object.entries(spaces).filter(([, s]) => s.org === org).map(([id, s]) => ({ id, name: id, kind: s.kind, access: 'write' })),
      read: async (_o: string, ws: string, o: { spaces: string[] }) => {
        if (reads) await reads;
        return { manifest: { kind: spaces[ws]!.kind }, spaces: o.spaces.map((namespace) => ({ namespace,
          items: Object.entries(spaces[ws]!.records).filter(([, r]) => r.of === namespace).map(([id, r]) => ({ id, latest: { ...structuredClone(r.value), _version: r.version, _writtenBy: 'alice@stub-node' } })) })) };
      },
      publishRecords: async (_o: string, ws: string, namespace: string, recs: any[]) => {
        for (const r of recs) spaces[ws]!.records[r.id] = { of: namespace, value: structuredClone(r.value), version: (spaces[ws]!.records[r.id]?.version ?? 0) + 1 };
        if (gate) await gate;
        return { results: recs.map((r) => ({ instance: r.id, ok: true })) };
      },
      deleteRecords: async (_o: string, ws: string, _n: string, ids: string[]) => { for (const id of ids) delete spaces[ws]!.records[id]; return {}; },
      mayWrite: async () => true,
    },
  };
  // @ts-expect-error a served library's ESM source, JSDoc-typed, with no declaration file
  ({ sheetGrid } = await import('../../src/static/sdk-libs/atelier/bound.js'));
  // @ts-expect-error a served library's ESM source, JSDoc-typed, with no declaration file
  ({ announceWorkspace: announce } = await import('../../src/static/sdk-libs/atelier/workspace-choice.js'));
  // @ts-expect-error a served library's ESM source, JSDoc-typed, with no declaration file
  const { appModel } = await import('../../src/static/sdk-libs/data/model.js');
  // @ts-expect-error a served library's ESM source, JSDoc-typed, with no declaration file
  (await import('../../src/static/sdk-libs/atelier/i18n.js')).i18n.setLang('en');
  model = appModel({}, undefined, () => true);
});
afterAll(() => { delete (globalThis as any).AIMEAT; restore(); });
beforeEach(async () => {
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
  gate = null;
  open = [];
  const rec = (of: string, value: any) => ({ of, value, version: 1 });
  spaces = {
    north: { org: 'org-1', kind: 'stock', records: { a: rec('item', { name: 'Boards' }), p: rec('plan', { name: 'North', items: [{ id: '1', name: 'Rent' }] }) } },
    south: { org: 'org-2', kind: 'stock', records: { b: rec('item', { name: 'Nails' }), p: rec('plan', { name: 'South', items: [{ id: '1', name: 'Fuel' }] }) } },
    'north-shop': { org: 'org-1', kind: 'stock-branch', records: { o1: rec('order', { name: 'Lamp' }) } },
    'south-shop': { org: 'org-2', kind: 'stock-branch', records: { o2: rec('order', { name: 'Chair' }) } },
  };
  signIn();
  choose('org-1', 'north');
  await Promise.all([model.item.load(), model.order.load(), model.plan.load()]);
  await settle();
});
afterEach(async () => { open.forEach((g) => g.destroy()); for (const n of [...document.body.children]) n.remove(); session = null; emit('logout'); await settle(); vi.restoreAllMocks(); });

/** Paste under the first row, and open the other workspace while the first new row is being stored. */
const pasteAndLeave = async (g: any, id: string, text: string, during: () => void) => {
  const slow = later();
  gate = slow.p;
  g.focus(id, 'name');
  paste(text);
  await settle();
  during();
  await settle();
  gate = null;
  slow.go();
  await settle();
};

describe('another workspace is opened while the grid stores', () => {
  it('stores none of the remaining rows in it, and names them in the grid', async () => {
    const onSaved = vi.fn();
    const g = await make({ from: model.item, onSaved });
    await pasteAndLeave(g, 'a', 'Boards\nTape\nRope\nGlue', () => choose('org-2', 'south'));
    expect(stored('south')).toEqual(['Nails']);
    expect(stored('north')).toEqual(['Boards', 'Tape']);
    expect(shown(g)).toEqual(['Nails']);
    expect(onSaved).not.toHaveBeenCalled();
    expect(g.el.textContent).toContain('2 rows were not saved, because the workspace changed: Rope, Glue');
    // What the person writes now belongs to the workspace that is open.
    write(g, 'b', 'Screws');
    expect(await g.saved()).toBe(true);
    expect(stored('south')).toEqual(['Screws']);
    expect(g.el.textContent).not.toContain('Rope');
  });

  it('shows the rows of the workspace that is open now before the save on its way is answered', async () => {
    const g = await make({ from: model.item });
    const slow = later();
    gate = slow.p;
    g.focus('a', 'name');
    paste('Boards\nTape\nRope');
    await settle();
    choose('org-2', 'south');
    await settle();
    expect(shown(g)).toEqual(['Nails']);
    gate = null;
    slow.go();
    await settle();
    expect(stored('south')).toEqual(['Nails']);
    expect(g.el.textContent).toContain('1 row was not saved, because the workspace changed: Rope');
  });

  it('answers that not everything is stored to the one who waited for it', async () => {
    const g = await make({ from: model.item });
    let done: Promise<boolean> | null = null;
    await pasteAndLeave(g, 'a', 'Boards\nTape\nRope', () => { done = g.saved(); choose('org-2', 'south'); });
    expect(await done).toBe(false);
  });

  it('keeps the rows out of a workspace that is found through the main one', async () => {
    const g = await make({ from: model.order });
    await pasteAndLeave(g, 'o1', 'Lamp\nDesk\nShelf', () => choose('org-2', 'south'));
    expect(stored('south-shop', 'order')).toEqual(['Chair']);
    expect(stored('north-shop', 'order')).toEqual(['Lamp', 'Desk']);
    expect(shown(g)).toEqual(['Chair']);
    expect(g.el.textContent).toContain('1 row was not saved, because the workspace changed: Shelf');
  });

  it('sends a new row that waits for the newest records to no other workspace', async () => {
    // A kind with a rule reads the records before each save, and the other workspace is opened during that read.
    model.order.rule(() => null);
    const g = await make({ from: model.order });
    const slow = later();
    reads = slow.p;
    g.focus('o1', 'name');
    paste('Lamp\nDesk');
    await settle();
    reads = null;
    choose('org-2', 'south');
    await settle();
    slow.go();
    await settle();
    model.order.asks = null;
    expect(stored('south-shop', 'order')).toEqual(['Chair']);
    expect(stored('north-shop', 'order')).toEqual(['Lamp']);
    expect(g.el.textContent).toContain('1 row was not saved, because the workspace changed: Desk');
  });

  it('writes no line into the record with the same id there', async () => {
    const g = await make({ from: model.plan, id: 'p', list: 'items' });
    const slow = later();
    gate = slow.p;
    write(g, '1', 'Rents');
    await settle();
    write(g, '1', 'Rental');
    choose('org-2', 'south');
    await settle();
    gate = null;
    slow.go();
    await settle();
    expect(spaces.south!.records.p!.value.items).toEqual([{ id: '1', name: 'Fuel' }]);
    expect(spaces.north!.records.p!.value.items).toEqual([{ id: '1', name: 'Rents' }]);
    expect(shown(g)).toEqual(['Fuel']);
    expect(g.el.textContent).toContain('1 row was not saved, because the workspace changed: Rental');
  });

  it('says it also when the app has taken the grid away', async () => {
    const g = await make({ from: model.item });
    await pasteAndLeave(g, 'a', 'Boards\nTape\nRope', () => { choose('org-2', 'south'); g.destroy(); });
    expect(stored('south')).toEqual(['Nails']);
    expect(document.body.textContent).toContain('1 row was not saved, because the workspace changed: Rope');
  });
});

describe('another workspace is opened while nothing is being stored', () => {
  it('leaves a refused row and an open edit behind, and names them', async () => {
    spaces.north!.records.c = { of: 'item', value: { name: 'Paint' }, version: 1 };
    await model.item.load();
    const g = await make({ from: model.item });
    write(g, 'a', '');
    await settle();
    expect(g.unsaved()).toBe(1);
    g.focus('c', 'name');
    key(parts(g.el, 'table')[0], 'x');
    parts(g.el, 'editor')[0].value = 'Paint, white';
    choose('org-2', 'south');
    await settle();
    expect(shown(g)).toEqual(['Nails']);
    expect(g.unsaved()).toBe(0);
    expect(stored('south')).toEqual(['Nails']);
    expect(stored('north')).toEqual(['Boards', 'Paint']);
    expect(g.el.textContent).toContain('2 rows were not saved, because the workspace changed');
    expect(g.el.textContent).toContain('Paint, white');
  });

  it('brings nothing over with Undo, and says nothing when everything was stored', async () => {
    const g = await make({ from: model.item });
    write(g, 'a', 'Planks');
    expect(await g.saved()).toBe(true);
    choose('org-2', 'south');
    await settle();
    expect(g.el.textContent).not.toContain('workspace changed');
    g.undo();
    await settle();
    expect(stored('south')).toEqual(['Nails']);
    expect(stored('north')).toEqual(['Planks']);
  });
});

describe('the same workspace', () => {
  it.each([['the choice is announced again', () => choose('org-1', 'north')], ['the session is renewed', () => signIn()]])('has every row stored when %s', async (_when, during) => {
    for (const [kind, id, ws] of [['item', 'a', 'north'], ['order', 'o1', 'north-shop']] as const) {
      const g = await make({ from: model[kind] });
      const first = shown(g)[0];
      await pasteAndLeave(g, id, first + '\nTape\nRope\nGlue', during);
      expect(stored(ws, kind)).toEqual([first, 'Tape', 'Rope', 'Glue']);
      expect(shown(g)).toEqual([first, 'Tape', 'Rope', 'Glue']);
      expect(g.el.textContent).not.toContain('workspace changed');
      g.destroy();
    }
  });
});
