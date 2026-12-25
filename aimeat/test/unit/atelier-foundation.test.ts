/**
 * @file test/unit/atelier-foundation.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What every component of the Atelier kit shares when it reads the data model: one chosen
 *   record, who wrote a record, what an AI proposes and a person accepts, and what stands there when the
 *   records cannot be read (sdk-libs/atelier/model-states.js, model-proposals.js, model-bind.js).
 * @version-history
 *   v1.0.0 — 2026-12-25 — Initial.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { installGlobals } from './phaser-stub.mjs';

declare const document: any;
declare const window: any;

let restore: () => void;
let kit: any, records: any, detail: any, proposals: any, dom: any, waits: any;
let kept: Record<string, any[]>;
let fail: any;

const BLOCK = { app: 'walks', what: 'x', usedFor: 'y', kinds: {
  spot: { label: 'Place', store: 'app', why: 'x', title: 'name', writers: ['person', 'agent'], fields: {
    name: { type: 'text', label: 'Name', required: true },
    state: { type: 'choice', label: 'State', options: { open: 'Open', shut: 'Closed' } },
  } },
  trip: { label: 'Walk', store: 'app', why: 'x', title: 'name', fields: { name: { type: 'text', label: 'Name' }, spot: { type: 'ref', to: 'spot', label: 'Place' } } },
} };

const all = (root: any): any[] => [root, ...(root.children || []).flatMap(all)];
const byAttr = (root: any, name: string, value?: string) => all(root).filter((n) => n.attrs && name in n.attrs && (value === undefined || n.attrs[name] === value));
const words = (root: any) => all(root).map((n) => (n.children && n.children.length ? '' : n.textContent || '')).join(' ');
const settle = async () => { for (let i = 0; i < 20; i++) await new Promise((r) => setTimeout(r, 0)); };
const host = () => { const h = document.createElement('div'); document.body.appendChild(h); return h; };
const model = async () => {
  vi.resetModules();
  // @ts-expect-error a served library's ESM source, JSDoc-typed, with no declaration file
  const { appModel } = await import('../../src/static/sdk-libs/data/model.js');
  return appModel({}, {
    load: async () => { if (fail) throw fail; return structuredClone(kept); },
    save: async (k: string, r: any) => { kept[k] = kept[k]!.filter((x) => x.id !== r.id).concat(structuredClone(r)); return r; },
    remove: async (k: string, r: any) => { kept[k] = kept[k]!.filter((x) => x.id !== (r.id ?? r)); },
  });
};

const NativeEvent = (globalThis as any).Event;

beforeAll(async () => {
  restore = installGlobals({ motion: 'less' });
  (globalThis as any).Event = class { type: string; bubbles: boolean; constructor(t: string, init?: any) { this.type = t; this.bubbles = !!(init && init.bubbles); } };
  const find = document.getElementById?.bind(document);
  document.getElementById = (id: string) => (id === 'aimeat-model' ? { textContent: JSON.stringify(BLOCK) } : find?.(id) ?? null);
  // @ts-expect-error a served library's ESM source, JSDoc-typed, with no declaration file
  kit = await import('../../src/static/sdk-libs/atelier/bound.js');
  // @ts-expect-error a served library's ESM source, JSDoc-typed, with no declaration file
  records = await import('../../src/static/sdk-libs/atelier/records.js');
  // @ts-expect-error a served library's ESM source, JSDoc-typed, with no declaration file
  detail = await import('../../src/static/sdk-libs/atelier/detail.js');
  // @ts-expect-error a served library's ESM source, JSDoc-typed, with no declaration file
  proposals = await import('../../src/static/sdk-libs/atelier/model-proposals.js');
  // @ts-expect-error a served library's ESM source, JSDoc-typed, with no declaration file
  dom = await import('../../src/static/sdk-libs/atelier/dom.js');
  // @ts-expect-error a served library's ESM source, JSDoc-typed, with no declaration file
  waits = await import('../../src/static/sdk-libs/atelier/model-waits.js');
  // @ts-expect-error a served library's ESM source, JSDoc-typed, with no declaration file
  (await import('../../src/static/sdk-libs/atelier/i18n.js')).i18n.setLang('en');
});
afterAll(() => { (globalThis as any).Event = NativeEvent; restore(); });
beforeEach(() => {
  fail = null;
  kept = {
    spot: [
      { id: 'a', name: 'Tower', state: 'open', origin: { by: 'person', who: 'bob@n' } }, { id: 'b', name: 'Beach', state: 'open' },
      { id: 'p', state: 'shut', origin: { by: 'agent', who: 'scout', source: 'town notice', proposed: true, of: 'a' } },
    ],
    trip: [{ id: 't', name: 'Morning', spot: 'a' }],
  };
  window.AIMEAT = { auth: { getSession: () => ({ owner: 'bob', ghii: 'bob@n' }) } };
});

describe('the chosen record', () => {
  it('is marked in the list and opened in the detail when they share a view', async () => {
    const m = await model();
    const seen = m.spot.view();
    const left = host();
    const right = host();
    records.records({ target: left, from: seen, onPick: 'select' });
    detail.detail({ target: right, from: seen });
    await settle();
    expect(words(right)).not.toContain('Beach');
    seen.select('b');
    await settle();
    const marked = byAttr(left, 'data-ak-chosen');
    expect(marked.map((n) => n.attrs['data-ak-id'])).toEqual(['b']);
    expect(words(right)).toContain('Beach');
  });
});

describe('the parts of an opened record', () => {
  it('draws the app\'s own part once, tells it of a change, and drops it with the record', async () => {
    const m = await model();
    const at = host();
    const log: string[] = [];
    const d = detail.detail({ target: at, from: m.spot, id: 'a', related: [
      { title: 'Weather', draw: (h: any, r: any) => { log.push('draw ' + r.id); h.textContent = 'Sunny'; return { update: (now: any) => log.push('update ' + now.name), destroy: () => log.push('gone') }; } },
      { title: 'Reopen', when: (r: any) => r.state === 'shut', draw: (h: any) => { h.textContent = 'Shut now'; } },
      { title: 'Same start', from: m.trip, match: (t: any, r: any) => t.name[0] === r.name[0] },
    ] });
    await settle();
    expect(words(at)).toMatch(/Weather[\s\S]*Sunny/);
    expect(words(at)).not.toContain('Shut now');
    expect(words(at)).not.toContain('Morning');
    log.length = 0;
    await m.spot.save({ id: 'a', name: 'Mill' });
    await settle();
    expect(log.filter((x) => x.startsWith('draw'))).toEqual([]);
    expect(log).toContain('update Mill');
    expect(words(at)).toContain('Morning');
    await m.spot.save({ id: 'a', state: 'shut' });
    await settle();
    expect(words(at)).toContain('Shut now');
    log.length = 0;
    d.set({ id: 'b' });
    await settle();
    expect(log.slice(0, 2)).toEqual(['gone', 'draw b']);
    expect(words(at)).not.toContain('Shut now');
  });
});

describe('the heading of the related records', () => {
  it('may be a function of the record and how many there are, and follows both', async () => {
    const m = await model();
    const at = host();
    detail.detail({ target: at, from: m.spot, id: 'a', related: [{ from: m.trip, by: 'spot', title: (r: any, n: number) => 'Trips to ' + r.name + ' (' + n + ')' }] });
    await settle();
    expect(words(at)).toContain('Trips to Tower (1)');
    await m.trip.save({ id: 't2', name: 'Evening', spot: 'a' });
    await m.trip.save({ id: 't3', name: 'Night', spot: 'b' });
    await settle();
    expect(words(at)).toContain('Trips to Tower (2)');
    await m.spot.save({ id: 'a', name: 'Mill' });
    await settle();
    expect(words(at)).toContain('Trips to Mill (2)');
  });
});

describe('a list with the chosen record beside it', () => {
  it('has a line under the second one when the app names it', async () => {
    const m = await model();
    const draw = async (fields: any) => { const at = host(); kit.listDetail({ target: at, from: m.trip, fields }); await settle(); return all(at).filter((n) => n.attrs?.class === 'ak-list__meta').map((n) => n.textContent); };
    expect(await draw({ title: 'name', note: 'spot', when: { show: (r: any) => 'Trip ' + r.id } })).toEqual(['Trip t']);
    expect((await draw({ title: 'name', note: 'spot' })).filter(Boolean)).toEqual([]);
  });
});

describe('what an agent proposes', () => {
  it('is in no list, is shown as before and after, and leaves the page when it is accepted', async () => {
    const m = await model();
    const list = host();
    const box = host();
    const count = vi.fn();
    records.records({ target: list, from: m.spot });
    proposals.proposals({ target: box, from: m.spot, onCount: count });
    await settle();
    expect(byAttr(list, 'data-ak-id').map((n) => n.attrs['data-ak-id']).sort()).toEqual(['a', 'b']);
    expect(byAttr(box, 'data-ak-part', 'change').map((n) => n.attrs['data-ak-field'])).toEqual(['state']);
    expect(words(box)).toMatch(/Open[\s\S]*Closed[\s\S]*scout[\s\S]*town notice/);
    expect(count).toHaveBeenLastCalledWith(1);
    await m.spot.accept(m.spot.proposals.items()[0]);
    await settle();
    expect([m.spot.get('a').state, m.spot.proposals.items().length]).toEqual(['shut', 0]);
    expect(count).toHaveBeenLastCalledWith(0);
  });
});

describe('records that cannot be read', () => {
  beforeEach(() => { vi.spyOn(console, 'error').mockImplementation(() => {}); });
  const shown = async (error: any) => {
    fail = error;
    const m = await model();
    const h = host();
    records.records({ target: h, from: m.spot });
    await settle();
    return { text: words(h), buttons: all(h).filter((n) => /button/i.test(n.tagName || '')).length };
  };
  it('say that the right is missing, with no button that would not help', async () => {
    const denied = await shown(Object.assign(new Error('no'), { code: 'SCOPE_DENIED' }));
    const broken = await shown(Object.assign(new Error('Broken today'), { code: 'INTERNAL' }));
    expect(denied.buttons).toBe(0);
    expect(denied.text).not.toBe(broken.text);
    expect([broken.buttons, broken.text.includes('Broken today')]).toEqual([1, true]);
  });
});

describe('a list of sources', () => {
  it('takes a bare collection beside one with a condition, and the graph draws both', async () => {
    const m = await model();
    expect(waits.sourcesOf({ from: [m.spot, { from: m.trip, title: 'x' }] }).map((s: any) => s.from.name)).toEqual(['spot', 'trip']);
    expect(waits.sourcesOf({ from: [{ label: 'x' }] })).toBeNull();
    const h = host();
    kit.graph({ target: h, from: [m.spot, { from: m.trip }] });
    await settle();
    expect(all(h).filter((n) => /ak-graph__node/.test(n.attrs?.class || '')).length).toBe(3);
    expect(all(h).filter((n) => /ak-graph__edge/.test(n.attrs?.class || '')).length).toBe(1);
  });
});

describe('a part that draws itself again', () => {
  it('gives the keyboard back to the same item, and leaves a focus elsewhere alone', () => {
    const h = host();
    const draw = () => { dom.clear(h); for (const key of ['x', 'y']) h.appendChild(dom.el('button', { 'data-ak-key': key }, key)); };
    draw();
    const active = Object.getOwnPropertyDescriptor(document, 'activeElement');
    let at: any = h.children[1];
    Object.defineProperty(document, 'activeElement', { configurable: true, get: () => at });
    const focused = vi.fn();
    dom.keepFocus(h, () => { draw(); h.children[1].focus = () => focused('y'); });
    expect(focused).toHaveBeenCalledWith('y');
    at = document.body;
    dom.keepFocus(h, () => { draw(); h.children[0].focus = () => focused('x'); });
    expect(focused).toHaveBeenCalledTimes(1);
    if (active) Object.defineProperty(document, 'activeElement', active); else delete document.activeElement;
  });

  it('lets in only the booking that was not there a moment ago', () => {
    document.documentElement.setAttribute('data-ak-motion', 'full');
    const h = host();
    const e = (label: string, chosen = false) => ({ day: 0, from: '10:00', to: '11:00', label, chosen });
    const week = kit.schedule({ target: h, data: { events: [e('One')] } });
    const entering = () => all(h).filter((n) => n.classList?.contains('ak-schedule__event--enter')).length;
    const first = entering();
    week.set({ data: { events: [e('One', true)] } });
    expect(entering()).toBe(0);
    week.set({ data: { events: [e('One'), e('Two')] } });
    expect(entering()).toBe(first);
  });
});
