/**
 * @file test/unit/atelier-2-form-seen.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Two people write in the same field of one record: with Atelier 2 the second one is told what the
 *   first one wrote before it is replaced, also when both press Save at the same moment; a second press puts
 *   their own in its place. Another field, another value of an object and a form of Atelier 1 save as before
 *   (sdk-libs/data/model-guarded.js, sdk-libs/atelier/model-form.js).
 * @version-history
 *   v1.1.0 — 2026-12-28 — Two fields that met are told one after the other, one language at a time, and a record
 *     deleted meanwhile is not made again.
 *   v1.0.0 — 2026-12-28 — Initial (wish-uusi-sovellus-ei-julkaistu-ilman-tietomallia-ja-tietomalli-n).
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { installGlobals } from './phaser-stub.mjs';

declare const document: any;
declare const window: any;

let restore: () => void;
let modelForm: any;
/** The one stored record of the kind, and its version. */
let node: { value: any; version: number };

const BLOCK = { app: 'shed', what: 'x', usedFor: 'y', kinds: { thing: {
  label: 'Thing', store: 'mine', why: 'x', title: 'name',
  fields: {
    name: { type: 'text', label: 'Name', required: true }, about: { type: 'longtext', label: 'About' },
    note: { type: 'text', label: 'Note', languages: ['en', 'fi'] },
    size: { type: 'object', label: 'Size', fields: { wide: { type: 'number', label: 'Wide' }, high: { type: 'number', label: 'High' } } },
  },
} } };

const all = (root: any): any[] => [root, ...(root.children || []).flatMap(all)];
const said = (root: any) => all(root).map((n) => (n.children && n.children.length ? '' : n.textContent || '')).join(' ');
const settle = async () => { for (let i = 0; i < 20; i++) await new Promise((r) => setTimeout(r, 0)); };
const host = () => { const h = document.createElement('div'); document.body.appendChild(h); return h; };
const submit = async (f: any) => { f.el.dispatchEvent({ type: 'submit', preventDefault() {} }); await settle(); };
const stored = () => node.value.items.t1;
/** What somebody else saves meanwhile, straight to the node, so this page does not know of it. */
const elsewhere = (patch: any) => { node = { value: { items: { t1: { ...stored(), ...patch } } }, version: node.version + 1 }; };

const things = async () => {
  vi.resetModules();
  // @ts-expect-error a served library's ESM source, JSDoc-typed, with no declaration file
  const { appModel } = await import('../../src/static/sdk-libs/data/model.js');
  const entry = () => ({ key: 'shed.thing', version: node.version, visibility: 'owner', value: structuredClone(node.value) });
  const m = appModel({
    getEntry: async () => entry(),
    patch: async (_key: string, p: any, o: any) => {
      if (o && o.ifVersion != null && o.ifVersion !== node.version) throw Object.assign(new Error('conflict'), { code: 'VERSION_CONFLICT' });
      const at = stored();
      const next = { ...at, ...p.items.t1 };
      if (p.items.t1.size && at.size) next.size = { ...at.size, ...p.items.t1.size };
      node = { value: { items: { t1: next } }, version: node.version + 1 };
      return { version: node.version };
    },
  });
  await m.thing.load();
  return m.thing;
};
const opened = async (generation: 1 | 2) => {
  modelForm.tellWhatChanged(generation === 2);
  const col = await things();
  const h = host();
  return { h, f: modelForm.boundForm({ target: h, from: col, rec: col.get('t1') }) };
};

beforeAll(async () => {
  restore = installGlobals({ motion: 'less' });
  const find = document.getElementById?.bind(document);
  document.getElementById = (id: string) => (id === 'aimeat-model' ? { textContent: JSON.stringify(BLOCK) } : find?.(id) ?? null);
  // @ts-expect-error a served library's ESM source, JSDoc-typed, with no declaration file
  modelForm = await import('../../src/static/sdk-libs/atelier/model-form.js');
});
afterAll(() => restore());
beforeEach(() => {
  window.AIMEAT = { auth: { getSession: () => ({ owner: 'bob', ghii: 'bob@node-1' }), getLang: () => 'en' } };
  node = { value: { items: { t1: { name: 'Ladder', about: 'Old text', size: { wide: 1, high: 2 } } } }, version: 3 };
});

describe('a form of Atelier 2 whose field somebody else changed meanwhile', () => {
  it('tells what it now says and stores nothing, and the next press stores the person\'s own', async () => {
    const { h, f } = await opened(2);
    elsewhere({ about: 'Text of Alice', _origin: { by: 'person', who: 'alice@node-1', at: '2026-12-28T09:00:00.000Z' } });
    f.setValues({ about: 'Text of Bob' });
    await submit(f);
    expect(stored().about).toBe('Text of Alice');
    expect(said(h)).toContain('Text of Alice');
    expect(f.values().about).toBe('Text of Bob');
    await submit(f);
    expect(stored().about).toBe('Text of Bob');
    f.destroy();
  });

  it('tells again when a third text came between the two presses', async () => {
    const { h, f } = await opened(2);
    elsewhere({ about: 'Text of Alice' });
    f.setValues({ about: 'Text of Bob' });
    await submit(f);
    elsewhere({ about: 'Text of Carol' });
    await submit(f);
    expect(stored().about).toBe('Text of Carol');
    expect(said(h)).toContain('Text of Carol');
    f.destroy();
  });

  it('tells of each of two fields before it is replaced', async () => {
    const { h, f } = await opened(2);
    elsewhere({ name: 'Name of Alice', about: 'Text of Alice' });
    f.setValues({ name: 'Name of Bob', about: 'Text of Bob' });
    await submit(f);
    expect(said(h)).toContain('Name of Alice');
    await submit(f);
    expect(said(h)).toContain('Text of Alice');
    expect(stored()).toMatchObject({ name: 'Name of Alice', about: 'Text of Alice' });
    await submit(f);
    expect(stored()).toMatchObject({ name: 'Name of Bob', about: 'Text of Bob' });
    f.destroy();
  });

  it('tells of each language of a text before it is replaced', async () => {
    const col = await things();
    const seen = { ...col.get('t1') };
    elsewhere({ note: { en: 'Alice en', fi: 'Alice fi' } });
    const save = (from: any) => col.save({ id: 't1', note: { en: 'Bob en', fi: 'Bob fi' } }, { change: true, seen: from }).then(() => null, (e: any) => e);
    const first = await save(seen);
    expect(first).toMatchObject({ code: 'FIELD_CHANGED', message: expect.stringContaining('EN: Alice en') });
    const second = await save(first.seen);
    expect(second).toMatchObject({ code: 'FIELD_CHANGED', message: expect.stringContaining('FI: Alice fi') });
    expect(await save(second.seen)).toBeNull();
    expect(stored().note).toEqual({ en: 'Bob en', fi: 'Bob fi' });
  });

  it('does not make a record again that somebody deleted, also when the page knows it is gone', async () => {
    const col = await things();
    const seen = { ...col.get('t1') };
    node = { value: { items: {} }, version: node.version + 1 };
    await col.load();
    await expect(col.save({ id: 't1', name: 'Mine' }, { change: true, seen })).rejects.toMatchObject({ code: 'RECORD_GONE' });
    expect(node.value.items).toEqual({});
  });

  it('stores another field at once and keeps what the other one wrote', async () => {
    const { f } = await opened(2);
    elsewhere({ about: 'Text of Alice' });
    f.setValues({ name: 'Long ladder' });
    await submit(f);
    expect(stored()).toMatchObject({ name: 'Long ladder', about: 'Text of Alice' });
    f.destroy();
  });

  it('asks nothing when both wrote the same', async () => {
    const { f } = await opened(2);
    elsewhere({ about: 'Same' });
    f.setValues({ about: 'Same', name: 'Long ladder' });
    await submit(f);
    expect(stored()).toMatchObject({ name: 'Long ladder', about: 'Same' });
    f.destroy();
  });

  it('of an object looks at the value the person changed, and keeps the other one', async () => {
    const { f } = await opened(2);
    elsewhere({ size: { wide: 1, high: 9 } });
    f.setValues({ 'size.wide': 5 });
    await submit(f);
    expect(stored().size).toEqual({ wide: 5, high: 9 });
    f.destroy();
  });
});

describe('a form of Atelier 1', () => {
  it('saves as before', async () => {
    const { f } = await opened(1);
    elsewhere({ about: 'Text of Alice' });
    f.setValues({ about: 'Text of Bob' });
    await submit(f);
    expect(stored().about).toBe('Text of Bob');
    f.destroy();
  });
});
