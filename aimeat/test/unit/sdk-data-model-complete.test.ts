/**
 * @file test/unit/sdk-data-model-complete.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The fields an app puts on a team's record at every save (`stores: { contact: { complete } }`):
 *   the library still stores the record on its version, so two people's changes both stay.
 * @version-history
 *   v1.0.0 — 2026-12-25 — Initial.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { installGlobals } from './phaser-stub.mjs';

declare const document: any;
declare const window: any;

let restore: () => void;
let table: Map<string, any>;
let clock = 0;

const BLOCK = { app: 'people', what: 'x', usedFor: 'y', kinds: { contact: { label: 'Contact', store: 'team', why: 'x', title: 'name', rows: { gone: 'gone_at' }, fields: {
  name: { type: 'text', label: 'Name', required: true }, mail: { type: 'text', label: 'Mail' }, city: { type: 'text', label: 'City' },
} } } };
const rows = {
  read: async (_o: string, _w: string, _s: string, q: any) => ({ rows: structuredClone([...table.values()].filter((r) => !q.changedSince || r.updatedAt >= q.changedSince)), cursor: null }),
  stats: async () => ({ rows: table.size }),
  append: async (_o: string, _w: string, _s: string, body: any, o: any) => {
    if ((table.get(o.rowId)?.updatedAt ?? null) !== o.expectedUpdatedAt) throw Object.assign(new Error('changed'), { code: 'VERSION_CONFLICT' });
    const updatedAt = new Date(++clock * 1000).toISOString();
    table.set(o.rowId, { rowId: o.rowId, body: structuredClone(body), occurredAt: o.occurredAt, updatedAt });
    return { updated_at: { [o.rowId]: updatedAt } };
  },
};
/** A device of its own, with the person who uses it. */
const device = async (who: string) => {
  vi.resetModules();
  // @ts-expect-error a served library's ESM source, JSDoc-typed, with no declaration file
  const { appModel } = await import('../../src/static/sdk-libs/data/model.js');
  const m = appModel({}, { stores: { contact: { complete: (whole: any, before: any) => ({
    key: whole.mail ? whole.mail.toLowerCase() : null, version: ((before && before.version) || 0) + 1, by: who,
  }) } } });
  await m.contact.load();
  return m.contact;
};

beforeAll(() => {
  restore = installGlobals({ motion: 'less' });
  document.getElementById = (id: string) => (id === 'aimeat-model' ? { textContent: JSON.stringify(BLOCK) } : null);
  window.AIMEAT = { rows, organism: { recall: async () => ({ orgId: 'o', wsId: 'w' }) }, auth: { getSession: () => ({ owner: 'bob', ghii: 'bob@n' }) } };
});
afterAll(() => restore());
beforeEach(() => { table = new Map([['c1', { rowId: 'c1', body: { name: 'Ann', mail: 'Ann@A.example', version: 3 }, occurredAt: 'x', updatedAt: new Date(++clock * 1000).toISOString() }]]); });

describe('the fields an app adds to every change', () => {
  it('go with the change, and are worked out again on the newest record', async () => {
    const a = await device('alice');
    const b = await device('bob');
    await a.save({ id: 'c1', mail: 'New@A.example' });
    expect(table.get('c1').body).toEqual({ name: 'Ann', mail: 'New@A.example', key: 'new@a.example', version: 4, by: 'alice' });
    await b.save({ id: 'c1', city: 'Oulu' });
    expect(table.get('c1').body).toEqual({ name: 'Ann', mail: 'New@A.example', city: 'Oulu', key: 'new@a.example', version: 5, by: 'bob' });
    expect(b.stored.get('c1')).toMatchObject({ version: 5, by: 'bob', mail: 'New@A.example' });
  });

  it('are on a new record too, and a save that changes nothing writes nothing', async () => {
    const a = await device('alice');
    const made = await a.save({ name: 'Carol' });
    expect(table.get(made.id).body).toMatchObject({ name: 'Carol', version: 1, by: 'alice' });
    expect(table.get(made.id).body.key ?? null).toBeNull();
    const at = table.get('c1').updatedAt;
    await a.save({ id: 'c1', name: 'Ann' });
    expect(table.get('c1').updatedAt).toBe(at);
  });
});
