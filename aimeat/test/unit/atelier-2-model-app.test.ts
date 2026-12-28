/**
 * @file test/unit/atelier-2-model-app.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description modelApp(): the pages an app gets from its data model with no code of its own, what the
 *   overview shows with and without records, the opened record in the address, and what `pages` changes
 *   (sdk-libs/atelier-2/model-app.js).
 * @version-history
 *   v1.0.0 — 2026-12-28 — Initial (wish-uusi-sovellus-ei-julkaistu-ilman-tietomallia-ja-tietomalli-n).
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { installGlobals } from './phaser-stub.mjs';

declare const document: any;
declare const window: any;

let restore: () => void;
let modelApp: any;
let kept: Record<string, any[]>;
let made: any;

const BLOCK = { app: 'tool-shed', what: 'x', usedFor: 'y', kinds: {
  thing: { label: 'Thing', plural: 'Things', store: 'app', why: 'x', title: 'name', fields: {
    name: { type: 'text', label: 'Name', required: true }, holder: { type: 'person', label: 'Holder', readonly: true },
    state: { type: 'choice', label: 'State', readonly: true, default: 'in', options: { in: 'In', out: 'Out' }, moves: [{ id: 'take', label: 'Take it', from: 'in', to: 'out', set: { holder: 'me' } }, { id: 'back', label: 'Give back', from: 'out', to: 'in' }] },
  } },
  note: { label: 'Note', plural: 'Notes', store: 'app', why: 'x', title: 'text', fields: { text: { type: 'text', label: 'Text' }, thing: { type: 'ref', to: 'thing', label: 'Thing', required: true } } },
} };

const all = (root: any): any[] => [root, ...(root.children || []).flatMap(all)];
const words = (root: any) => all(root).map((n) => (n.children && n.children.length ? '' : n.textContent || '')).join(' ');
const buttons = (root: any, text: string) => all(root).filter((n) => n.tagName === 'BUTTON' && String(n.textContent).trim() === text);
const settle = async () => { for (let i = 0; i < 25; i++) await new Promise((r) => setTimeout(r, 0)); };
const NativeEvent = (globalThis as any).Event;

const start = async (spec: any = {}) => {
  vi.resetModules();
  // @ts-expect-error a served library's ESM source, JSDoc-typed, with no declaration file
  const { appModel } = await import('../../src/static/sdk-libs/data/model.js');
  const data = {
    load: async () => structuredClone(kept),
    save: async (k: string, r: any) => { kept[k] = kept[k]!.filter((x) => x.id !== r.id).concat(structuredClone(r)); return r; },
    remove: async (k: string, r: any) => { kept[k] = kept[k]!.filter((x) => x.id !== (r.id ?? r)); },
  };
  made = modelApp({ title: 'Tool shed', requireLogin: false, model: appModel({}, data), data, ...spec });
  await settle();
  return made;
};

beforeAll(async () => {
  restore = installGlobals({ motion: 'less' });
  (globalThis as any).Event = class { type: string; bubbles: boolean; constructor(t: string, init?: any) { this.type = t; this.bubbles = !!(init && init.bubbles); } };
  // The address as a browser keeps it: the page writes it through history and reads it from location.
  const write = (_s: unknown, _t: string, to: string) => { (globalThis as any).location.hash = to; };
  (globalThis as any).location ||= { hash: '' };
  (globalThis as any).history = { pushState: write, replaceState: write };
  const find = document.getElementById?.bind(document);
  document.getElementById = (id: string) => (id === 'aimeat-model' ? { textContent: JSON.stringify(BLOCK) } : find?.(id) ?? null);
  // @ts-expect-error a served library's ESM source, JSDoc-typed, with no declaration file
  ({ modelApp } = await import('../../src/static/sdk-libs/atelier-2/model-app.js'));
  // @ts-expect-error a served library's ESM source, JSDoc-typed, with no declaration file
  (await import('../../src/static/sdk-libs/atelier/i18n.js')).i18n.setLang('en');
});
afterAll(() => { (globalThis as any).Event = NativeEvent; delete (globalThis as any).history; restore(); });
beforeEach(() => {
  kept = { thing: [{ id: 'a', name: 'Drill', state: 'in' }, { id: 'b', name: 'Ladder', state: 'out', holder: 'bob' }], note: [{ id: 'n', text: 'Sharp', thing: 'a' }] };
  window.AIMEAT = { auth: { getSession: () => ({ owner: 'bob', ghii: 'bob@n' }) } };
  (globalThis as any).location.hash = '';
});
afterEach(() => { try { made?.destroy(); } catch { /* the stub has no whole frame */ } for (const n of [...document.body.children]) document.body.removeChild(n); });

describe('an app made of its data model', () => {
  it('opens on an overview, and has a page for a kind and none for a part of one', async () => {
    const a = await start();
    expect(a.page()).toBe('overview');
    a.open('thing');
    expect(a.page()).toBe('thing');
    a.open('note');
    expect(a.page()).toBe('overview');
  });

  it('shows on the overview what the signed-in person has begun', async () => {
    await start();
    expect(words(document.body)).toContain('Ladder');
    expect(words(document.body)).not.toContain('Drill');
    expect(buttons(document.body, 'Give back').length).toBeGreaterThan(0);
  });

  it('leaves out what the person\'s own AI is doing: it waits for nobody', async () => {
    kept.thing = [{ id: 'b', name: 'Ladder', state: 'out', holder: 'claude#bob' }];
    const a = await start();
    const back = buttons(a.app.main, 'Give back');
    expect(back).toHaveLength(0);
    expect(words(a.app.main)).toContain('Nothing waits for you');
  });
  it('opens a record at its own address, with the steps of the model on it', async () => {
    const a = await start();
    a.open('thing', 'a');
    await settle();
    expect((globalThis as any).location.hash).toBe('#thing/a');
    expect(words(document.body)).toContain('Drill');
    expect(buttons(document.body, 'Take it').length).toBeGreaterThan(0);
  });

  it('offers the first record when there is none, of the kind that needs no other', async () => {
    kept = { thing: [], note: [] };
    await start();
    expect(buttons(document.body, 'Add: Thing').length + buttons(document.body, 'Add thing').length).toBe(1);
    expect(buttons(document.body, 'Add: Note')).toEqual([]);
  });

  it('names an action in the language of the page when its label is given in several', async () => {
    const a = await start({ pages: { thing: { list: { actions: ['moves', { id: 'lend', label: { en: 'Ask for it', fi: 'Pyydä' }, run: () => null }] } } } });
    a.open('thing', 'a');
    await settle();
    expect(buttons(document.body, 'Ask for it').length).toBeGreaterThan(0);
  });

  it('leaves out a page set to false, and draws one of the app\'s own', async () => {
    let ctx: any;
    const a = await start({ pages: { overview: false, map: (host: any, c: any) => { ctx = c; const p = document.createElement('p'); p.textContent = 'My own map'; host.appendChild(p); } } });
    expect(a.page()).toBe('thing');
    a.open('map');
    await settle();
    expect(words(document.body)).toContain('My own map');
    expect(ctx).toMatchObject({ page: 'map', id: null });
    expect(ctx.model).toBe(a.model);
  });
});
