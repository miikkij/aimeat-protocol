/**
 * @file living-pulse-page.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The page's own "Pulse now" (public/js/services/living.js pulseInstance): each section's text
 *   comes from POST /v1/living/derive, which reads the stored sources, and no source is put in a prompt in
 *   the browser. What the page does around it stays: the progress per section, the waiting change of a
 *   document that asks for approval, the agent sections, the ledger and the cost (security review portion 98).
 * @version-history
 *   v1.0.0 — 2026-12-30 — Initial (security review portion 98).
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

type Value = Record<string, unknown>;
const store = new Map<string, Value>();
const calls: Array<{ path: string; body: Value }> = [];
let hits: Array<Record<string, unknown>> = [];
let answer: (path: string, body: Value) => unknown;
let offers: Value = {};
let stored: { key: string; value: unknown } | null = null;

vi.mock('/js/api.js', () => ({
  api: async (path: string, opts: { body: string }) => { const body = JSON.parse(opts.body) as Value; calls.push({ path, body }); return answer(path, body); },
  apiGet: async () => (stored ? { data: { items: [stored] } } : { data: { items: [] } }),
}));
vi.mock('/js/services/memory.js', () => ({
  createMemory: async (key: string, value: Value) => { store.set(key, value); return { ok: true }; },
  getMemory: async (key: string) => ({ data: { value: store.get(key) } }),
  listMemories: async () => [...store].map(([key, value]) => ({ key, value })),
  deleteMemory: async (key: string) => { store.delete(key); },
  librarianSearch: async () => hits,
}));
vi.mock('/js/services/organisms.js', () => ({ wsRoot: (o: string, w: string) => `organism.${o}.w.${w}`, saveManifest: async () => ({}) }));
vi.mock('/js/services/agent-tasks.js', () => ({ getTask: async () => ({ data: { task: { status: 'done' } } }), createTask: vi.fn(), rateTask: vi.fn() }));
vi.mock('/js/utils.js', () => ({ copyToClipboard: vi.fn() }));
vi.mock('/js/services/offers.js', async (real) => ({
  ...await real<object>(), listOffers: async () => offers, ask: async () => ({ kind: 'task', taskId: 't1' }),
}));
vi.mock('/js/swallowed.js', () => ({ swallowed: vi.fn() }));

// @ts-expect-error -- a browser module without types
const { pulseInstance } = await import('../../public/js/services/living.js');

const ROOT = 'organism.org1.w.ws1';
const under = (part: string) => [...store].filter(([k]) => k.startsWith(`${ROOT}.${part}.doc1__`)).map(([, v]) => v);
const config = (over: Value = {}) => store.set(`${ROOT}.living.doc1.latest`, {
  type: 'living-config', title: 'Doc', charter: { scope: 'x' }, status: { version: 1, cost: 1 },
  template: [{ slot: 's1', section: 'Summary' }, { slot: 's2', section: 'Other' }], ...over,
});
const source = (id: string, slot: string) => store.set(`${ROOT}.living-src.doc1__${id}.latest`, { id, slot, text: `text of ${id}`, origin: `notes.${id}`, active: true });
const derived = (body: Value) => ({ ok: true, data: { slot: body.slot, content: `text for ${body.slot}`, derived_from: [`${body.slot}-src`], left_out: 0, cost_usd: 0.25 } });

beforeEach(() => {
  store.clear(); calls.length = 0; hits = []; offers = {}; stored = null;
  answer = (_p, body) => derived(body);
  (globalThis as unknown as { window: unknown }).window = { addEventListener: () => {}, removeEventListener: () => {} };
  config();
  source('a', 's1'); source('b', 's2');
});

describe('the page\'s Pulse now', () => {
  it('asks the server for each section by its address, and sends no source text', async () => {
    await pulseInstance('org1', 'ws1', 'doc1');
    expect(calls).toEqual(['s1', 's2'].map(slot => ({
      path: '/v1/living/derive', body: { organism_id: 'org1', workspace_id: 'ws1', doc_id: 'doc1', slot },
    })));
  });

  it('a refused section fails with its reason in the ledger, and the other one is written', async () => {
    answer = (_p, body) => (body.slot === 's1' ? { ok: false, error: { code: 'CLASSIFIED', message: 'The domain health lets no model read this.' } } : derived(body));
    const out = await pulseInstance('org1', 'ws1', 'doc1');
    expect(out.results).toEqual([{ slot: 's1', ok: false }, expect.objectContaining({ slot: 's2', ok: true })]);
    expect(under('living-ledger').find(l => l.event === 'derive-failed')).toMatchObject({ slot: 's1', error: 'The domain health lets no model read this.' });
    expect(under('living-slot')).toEqual([expect.objectContaining({ slot: 's2', markdown: 'text for s2' })]);
  });

  it('an agent\'s result names the record it was read from when the task named none', async () => {
    config({ template: [{ slot: 's1', section: 'Summary', agent: 'bot/o1' }] });
    offers = { data: { agents: [{ agent: 'bot', gaii: 'bot#alice@n', offers: [{ id: 'o1' }] }] } };
    stored = { key: 'organism.o9.w.health.reports.latest_output', value: 'the report' };
    await pulseInstance('org1', 'ws1', 'doc1');
    expect(under('living-src').find(s => s.text === 'the report')).toMatchObject({
      origin: 'task:t1', producer: 'bot#alice@n', sourceKey: 'organism.o9.w.health.reports.latest_output',
    });
  });
});

describe('use kept', () => {
  it('the text, its sources, the history, the ledger and the cost are stored, and each section reports its progress', async () => {
    const phases: string[] = [];
    const out = await pulseInstance('org1', 'ws1', 'doc1', { onStatus: (slot: string, phase: string) => phases.push(`${slot}:${phase}`) });
    expect(phases).toEqual(['s1:searching', 's1:deriving', 's1:done', 's2:searching', 's2:deriving', 's2:done']);
    expect(under('living-slot')[0]).toMatchObject({ slot: 's1', markdown: 'text for s1', derivedFrom: ['s1-src'], producedBy: 'pulse' });
    expect(under('living-hist')).toHaveLength(2);
    expect(under('living-ledger').filter(l => l.event === 'slot-derived')).toHaveLength(2);
    expect(out).toMatchObject({ costUsd: 0.5, status: { version: 2, cost: 1.5, health: 'green' } });
  });

  it('a document that asks for approval keeps the text as a waiting change', async () => {
    config({ charter: { scope: 'x', trust: { derive: 'gated' } } });
    await pulseInstance('org1', 'ws1', 'doc1');
    expect(under('living-pending')).toHaveLength(2);
    expect(under('living-pending')[0]).toMatchObject({ markdown: 'text for s1', pending: true });
    expect(under('living-slot')).toEqual([]);
  });

  it('a section with no source asks nothing', async () => {
    store.delete(`${ROOT}.living-src.doc1__b.latest`);
    const out = await pulseInstance('org1', 'ws1', 'doc1');
    expect(calls).toHaveLength(1);
    expect(out.results[1]).toMatchObject({ slot: 's2', ok: true, empty: true });
  });
});
