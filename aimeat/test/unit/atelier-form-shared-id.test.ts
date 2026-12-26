/**
 * @file test/unit/atelier-form-shared-id.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The kit's form on a public kind (sdk-libs/atelier/model-form.js): opened with the id the app
 *   gives to everybody it stores the person's own record, whole, and opened on a record of somebody else it is
 *   refused and nothing is stored.
 * @version-history
 *   v1.0.0 — 2026-12-26 — Initial (security review portion 56, the poll).
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { installGlobals } from './phaser-stub.mjs';

declare const document: any;
declare const window: any;

let restore: () => void;
let modelForm: any;
/** Each person's record of the kind, as stored. */
let node: Record<string, any>;

const BLOCK = { app: 'poll', what: 'x', usedFor: 'y', kinds: { vote: {
  label: 'Vote', store: 'public', why: 'x', title: 'answer',
  fields: { answer: { type: 'text', label: 'Answer', required: true }, note: { type: 'text', label: 'Note' } },
} } };
const ALICE = 'alice@node-1';
const BOB = 'bob@node-1';
const KEY = 'poll.vote';

const all = (root: any): any[] => [root, ...(root.children || []).flatMap(all)];
const alertOf = (root: any) => all(root).filter((n) => n.attrs && n.attrs['data-ak-part'] === 'alert').map((n) => n.textContent).join('');
const settle = async () => { for (let i = 0; i < 20; i++) await new Promise((r) => setTimeout(r, 0)); };
const host = () => { const h = document.createElement('div'); document.body.appendChild(h); return h; };
const submit = async (f: any) => { f.el.dispatchEvent({ type: 'submit', preventDefault() {} }); await settle(); };

/** The kind as bob's page holds it. */
const votes = async () => {
  vi.resetModules();
  // @ts-expect-error a served library's ESM source, JSDoc-typed, with no declaration file
  const { appModel } = await import('../../src/static/sdk-libs/data/model.js');
  const entry = (who: string) => ({ key: KEY, owner_gaii: who, visibility: 'public', version: 1, value: structuredClone(node[who]) });
  const m = appModel({
    getEntry: async () => (node[BOB] ? entry(BOB) : null),
    list: async () => ({ items: node[BOB] ? [entry(BOB)] : [] }),
    discover: async () => Object.keys(node).filter((w) => w !== BOB).map(entry),
    patch: async (_key: string, p: any) => { for (const [id, v] of Object.entries(p.items)) node[BOB] = { items: { ...node[BOB]?.items, [id]: { ...node[BOB]?.items?.[id], ...(v as any) } } }; },
  });
  await m.vote.load();
  return m.vote;
};

beforeAll(async () => {
  restore = installGlobals({ motion: 'less' });
  const find = document.getElementById?.bind(document);
  document.getElementById = (id: string) => (id === 'aimeat-model' ? { textContent: JSON.stringify(BLOCK) } : find?.(id) ?? null);
  // @ts-expect-error a served library's ESM source, JSDoc-typed, with no declaration file
  modelForm = await import('../../src/static/sdk-libs/atelier/model-form.js');
});
afterAll(() => restore());
beforeEach(() => { window.AIMEAT = { auth: { getSession: () => ({ owner: 'bob', ghii: BOB }), getLang: () => 'en' } }; });

/** alice's answer as this library stores it, and as it was stored before `_givenId`. */
const kinds: [string, any][] = [['today', { answer: 'yes', note: 'hers', _givenId: 'poll1' }], ['before the change', { answer: 'yes', note: 'hers' }]];

describe.each(kinds)('a form of a public kind, beside an answer stored %s', (_when, hers) => {
  beforeEach(() => { node = { [ALICE]: { items: { poll1: hers } } }; });

  it('with the id of the poll stores the person\'s own answer whole, also when it is the same as hers', async () => {
    const col = await votes();
    const f = modelForm.boundForm({ target: host(), from: col, id: 'poll1' });
    f.setValues({ answer: 'yes', note: '' });
    await submit(f);
    expect(node[BOB].items.poll1).toMatchObject({ answer: 'yes', _givenId: 'poll1' });
    expect(node[ALICE].items).toEqual({ poll1: hers });
    expect(col.items()).toHaveLength(2);
    f.destroy();
  });

  it('opened on her answer is refused, and nothing is stored', async () => {
    const col = await votes();
    const h = host();
    const f = modelForm.boundForm({ target: h, from: col, rec: col.items()[0] });
    f.setValues({ answer: 'no' });
    await submit(f);
    expect(alertOf(h)).toContain('Only the person who added this can change it.');
    expect(node[BOB]).toBeUndefined();
    f.destroy();
  });
});

describe('a form of a public kind on the person\'s own answer', () => {
  it('changes it', async () => {
    node = { [ALICE]: { items: { poll1: kinds[0]![1] } }, [BOB]: { items: { poll1: { answer: 'no', note: 'his', _givenId: 'poll1' } } } };
    const col = await votes();
    const f = modelForm.boundForm({ target: host(), from: col, id: 'poll1' });
    expect(f.values()).toMatchObject({ answer: 'no', note: 'his' });
    f.setValues({ answer: 'maybe' });
    await submit(f);
    expect(node[BOB].items.poll1).toMatchObject({ answer: 'maybe', note: 'his' });
    f.destroy();
  });
});
