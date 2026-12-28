/**
 * @file test/unit/app-model-tools-person-step.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What an AI's tools may store beside a step that only a person takes (`"by": "person"`), and a
 *   step that leaves the state as it is, taken by two at the same moment. The tools run as on a node, on the
 *   served data library; only the memory routes are a stand-in, which checks the version of a write.
 * @usage pnpm exec vitest run test/unit/app-model-tools-person-step.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-28 — Initial (wish-uusi-sovellus-ei-julkaistu-ilman-tietomallia-ja-tietomalli-n).
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { AimeatConfig } from '../../src/config.js';
import type { Storage } from '../../src/storage/interface.js';

type Json = Record<string, any>;
let node: Record<string, { value: Json; version: number }>;
/** Both callers have read before either writes. */
let gate: { reads: number; wait: number; open: (() => void)[] } | null;

const merge = (t: any, p: Json): Json => {
  const out: Json = { ...(t ?? {}) };
  for (const [k, v] of Object.entries(p)) {
    if (v === null) delete out[k];
    else out[k] = v && typeof v === 'object' && !Array.isArray(v) ? merge(out[k], v) : v;
  }
  return out;
};
const answer = (status: number, body: Json) => new Response(JSON.stringify(body), { status });
const ME = 'alice@node-1';

async function route(path: string, init: RequestInit = {}): Promise<Response> {
  const url = new URL(path, 'https://node.test');
  const key = url.pathname.split('/').slice(3).map(decodeURIComponent)[0];
  if (!key) return answer(200, { ok: true, data: { items: Object.entries(node).map(([k, e]) => ({ key: k, owner_gaii: ME, ...e })) } });
  if (init.method !== 'PATCH') {
    const e = node[key] && structuredClone(node[key]);
    return e ? answer(200, { ok: true, data: { key, ...e } }) : answer(404, { ok: false, error: { code: 'NOT_FOUND', message: 'none' } });
  }
  if (gate && ++gate.reads <= gate.wait) {
    // A write waits until the other caller is about to write too.
    if (gate.reads < gate.wait) await new Promise<void>((r) => gate!.open.push(r));
    else gate.open.forEach((r) => r());
  }
  const e = node[key];
  const body = JSON.parse(String(init.body)) as Json;
  if (body.if_version !== undefined && body.if_version !== (e?.version ?? 0)) return answer(409, { ok: false, error: { code: 'VERSION_CONFLICT', message: 'changed' } });
  node[key] = { value: merge(e?.value, body.patch), version: (e?.version ?? 0) + 1 };
  return answer(200, { ok: true, data: { key, version: node[key]!.version } });
}

vi.mock('../../src/services/request/injector.js', () => ({
  withInProcessFetch: (_config: unknown, _auth: unknown, run: (f: (path: string, init?: RequestInit) => Promise<Response>) => Promise<unknown>) => run((path, init) => route(path, init)),
}));

const { runModelTool } = await import('../../src/services/app-model-tools/run.js');
const { bindingOf } = await import('../../src/services/app-model-tools/binding.js');
const { modelCapability } = await import('../../src/services/app-model-tools/capability.js');
const { parseAppModel } = await import('../../src/services/app-model/data-model.js');

const text = (label: string) => ({ type: 'text', label });
let html = '';
const use = (tools: string[], fields: Json) => {
  html = `<!doctype html><script type="application/json" id="aimeat-model">${JSON.stringify({ app: 'orders', what: 'Orders.', usedFor: 'To order.', kinds: { order: { label: 'Order', store: 'mine', personal: false, why: 'To keep them', title: 'name', tools, fields: { name: text('Name'), ...fields } } } })}</script>`;
  const parsed = parseAppModel(html);
  if (!parsed || 'error' in parsed) throw new Error(JSON.stringify(parsed));
};
const holds = (rec: Json) => { node['orders.order'] = { value: { items: { o1: { id: 'o1', name: 'Paper', ...rec } } }, version: 1 }; };
const stored = () => Object.values((node['orders.order']?.value.items ?? {}) as Json) as Json[];
const call = (verb: 'save' | 'move', input: Json, agent = 'claude') => runModelTool(
  { storage: { getAppByOwnerName: async () => ({ ownerGaii: ME, ownerName: 'alice', filename: 'orders.html', data: Buffer.from(html) }) } as unknown as Storage, config: { nodeId: 'node-1' } as unknown as AimeatConfig },
  { capability: modelCapability(bindingOf('orders.html', 'order', verb), ME)!, input, caller: `${agent}#${ME}`, jwt: 't' },
) as Promise<Json>;

const PERSON = { statusCode: 403, code: 'PERSON_TAKES_THE_STEP' };
const state = { type: 'choice', label: 'State', default: 'draft', options: { draft: 'Draft', approved: 'Approved', sent: 'Sent' }, moves: [
  { id: 'approve', label: 'Approve', from: 'draft', to: 'approved', by: 'person' },
  { id: 'send', label: 'Send', from: 'approved', to: 'sent' },
] };

beforeEach(() => { node = {}; gate = null; });

describe('a save by an AI does not jump over a step that only a person takes', () => {
  it('control: the value of the person\'s step itself is refused', async () => {
    use(['list', 'save', 'move'], { state });
    await expect(call('save', { name: 'New', state: 'approved' })).rejects.toMatchObject(PERSON);
  });
  it('A: a new record is not made in the state after it', async () => {
    use(['list', 'save', 'move'], { state });
    await call('save', { name: 'New', state: 'sent' }).catch(() => null);
    expect(stored()).toEqual([]);
  });
  it('B: a record that waits for the person is not saved into the state after it', async () => {
    use(['list', 'save'], { state });
    holds({ state: 'draft' });
    await call('save', { id: 'o1', state: 'sent' }).catch(() => null);
    expect(stored()[0]!.state).toBe('draft');
  });
  it('C: nor stored through what another step asks', async () => {
    use(['list', 'save', 'move'], {
      state: { type: 'choice', label: 'State', default: 'draft', options: { draft: 'Draft', ready: 'Ready' }, moves: [{ id: 'finish', label: 'Finish', from: 'draft', to: 'ready', ask: ['approval'] }] },
      approval: { type: 'choice', label: 'Approval', default: 'waits', options: { waits: 'Waits', yes: 'Approved' }, moves: [{ id: 'approve', label: 'Approve', from: 'waits', to: 'yes', by: 'person' }] },
    });
    holds({ state: 'draft', approval: 'waits' });
    await call('move', { id: 'o1', step: 'finish', with: { approval: 'yes' } }).catch(() => null);
    expect(stored()[0]!.approval).toBe('waits');
  });
  it('D: nor in a choice whose values are numbers', async () => {
    use(['list', 'save'], { level: { type: 'choice', label: 'Level', numbers: true, options: { 1: 'Asked', 2: 'Approved' }, moves: [{ id: 'approve', label: 'Approve', to: '2', by: 'person' }] } });
    holds({ level: 1 });
    await call('save', { id: 'o1', level: 2 }).catch(() => null);
    expect(stored()[0]!.level).toBe(1);
  });
});

describe('what is open to an AI beside a person\'s step still works', () => {
  it('a new record starts where the model says, and the refusal says how to go on', async () => {
    use(['list', 'save', 'move'], { state });
    await call('save', { name: 'New', state: 'draft' });
    await call('save', { name: 'Other' });
    expect(stored().map((r) => r.state ?? 'draft')).toEqual(['draft', 'draft']);
    await expect(call('save', { name: 'Third', state: 'sent' })).rejects.toMatchObject({ statusCode: 422, code: 'TAKE_THE_STEP' });
  });
  it('the step after the person\'s is taken once the person has approved, by `move` and by `save`', async () => {
    use(['list', 'save', 'move'], { state });
    holds({ state: 'approved' });
    await call('move', { id: 'o1', step: 'send' });
    expect(stored()[0]!.state).toBe('sent');
    use(['list', 'save'], { state });
    holds({ state: 'approved' });
    await call('save', { id: 'o1', name: 'Paper, A4', state: 'sent' });
    expect(stored()[0]).toMatchObject({ name: 'Paper, A4', state: 'sent' });
  });
  it('a save that gives the state back as it is changes the other fields', async () => {
    use(['list', 'save', 'move'], { state });
    holds({ state: 'approved' });
    await call('save', { id: 'o1', name: 'Paper, A4', state: 'approved' });
    expect(stored()[0]).toMatchObject({ name: 'Paper, A4', state: 'approved' });
  });
  it('a choice without a default gets the value no step leads to, and its steps may name numbers as texts', async () => {
    use(['list', 'save', 'move'], { level: { type: 'choice', label: 'Level', numbers: true, options: { 1: 'Asked', 2: 'Checked', 3: 'Approved' }, moves: [
      { id: 'check', label: 'Check', from: '1', to: '2' }, { id: 'approve', label: 'Approve', from: '2', to: '3', by: 'person' },
    ] } });
    await call('save', { name: 'New', level: 1 });
    await call('move', { id: stored()[0]!.id, step: 'check' });
    expect(stored()[0]!.level).toBe(2);
  });
});

describe('a step that two take at the same moment', () => {
  const taking = (to: string) => ({
    maker: { type: 'person', label: 'Maker', readonly: true },
    state: { type: 'choice', label: 'State', readonly: true, default: 'open', options: { open: 'Open', doing: 'Doing' }, moves: [{ id: 'take', label: 'Take', from: 'open', to, set: { maker: 'me' }, when: { maker: false } }] },
  });
  for (const [name, to] of [['control: with a new state', 'doing'], ['E: that leaves the state as it is', 'open']] as const) {
    it(`${name}, is stored for one`, async () => {
      use(['list', 'move'], taking(to));
      holds({ state: 'open' });
      gate = { reads: 0, wait: 2, open: [] };
      const both = await Promise.allSettled(['claude', 'gemini'].map((a) => call('move', { id: 'o1', step: 'take' }, a)));
      expect(both.map((r) => r.status).sort()).toEqual(['fulfilled', 'rejected']);
    });
  }
});
