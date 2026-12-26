/**
 * @file test/unit/agent-import-actions.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The actions of a bundle at POST /v1/agents/import are held to what POST /v1/actions asks
 *   (services/catalogue/action-publish.ts), over the real agents router and SQLite: the number of actions
 *   one agent holds, the trust score for an action with pacing, the node's pacing ceiling and the types and
 *   lengths of the fields. What the node itself exported is imported as before.
 * @usage cd aimeat && node node_modules/vitest/vitest.mjs run test/unit/agent-import-actions.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-26 — Initial (security review portion 62). Red on the code before: every action of a
 *     bundle was stored, whatever its number, pacing amount or field types.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import express from 'express';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import type { ActionRecord, Storage } from '../../src/storage/interface.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import { agentsRouter } from '../../src/routes/agents.js';
import { actionsRouter } from '../../src/routes/actions.js';

const NODE = 'aimeat-unit-import-001';
const config = { ...loadConfig().config, nodeId: NODE, maxActionsPerAgent: 3, minTrustForPaidActions: 10 } as AimeatConfig;
const gaii = (name: string) => `${name}#alice@${NODE}`;

/** A node of its own over one storage, with the agents and the actions router. */
async function node(over: Partial<AimeatConfig> = {}): Promise<{ storage: Storage; server: Server; base: string }> {
  const storage = new SqliteStorage(':memory:') as unknown as Storage;
  await storage.createOwner({ name: 'alice', publicKey: 'pk-alice', roles: ['owner'], createdAt: '2026-12-05T10:00:00.000Z' } as never);
  const app = express();
  app.use(express.json({ limit: '5mb' }));
  app.use((req, _res, next) => {
    const as = String(req.headers['x-as'] ?? 'alice');
    req.auth = { sub: as, owner: 'alice', roles: [as === 'alice' ? 'owner' : 'agent'], scopes: ['*'] } as never;
    next();
  });
  app.use(agentsRouter({ ...config, ...over }, storage), actionsRouter({ ...config, ...over }, storage));
  const server = await new Promise<Server>(resolve => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
  return { storage, server, base: `http://127.0.0.1:${(server.address() as AddressInfo).port}` };
}

let main: Awaited<ReturnType<typeof node>>;
let strict: Awaited<ReturnType<typeof node>>;
beforeAll(async () => { main = await node(); strict = await node({ minTrustForPaidActions: 99, extensionMaxDebitPerCall: 7 }); });
afterAll(async () => { for (const n of [main, strict]) await new Promise(resolve => n.server.close(resolve)); });

async function post(n: typeof main, path: string, body: unknown, as = 'alice'): Promise<{ status: number; body: any }> {
  const res = await fetch(`${n.base}${path}`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-as': as }, body: JSON.stringify(body) });
  return { status: res.status, body: await res.json() };
}
const importAgent = (n: typeof main, name: string, actions: unknown) => post(n, '/v1/agents/import', { agent: { name, owner: 'alice' }, actions });
const action = (id: string, more: Record<string, unknown> = {}) => ({
  id, display_name: `Action ${id}`, description: 'Summarises text', category: 'language', input_schema: {}, output_schema: {}, pricing: { tollMorsels: 0 }, tags: [], ...more,
});
const held = async (n: typeof main, name: string): Promise<ActionRecord[]> =>
  (await n.storage.listActionsByProvider(gaii(name))).sort((a, b) => a.id.localeCompare(b.id));
const ids = async (n: typeof main, name: string) => (await held(n, name)).map(a => a.id);

describe('the actions of an imported agent', () => {
  it('stop at the number one agent may hold, and a publish after it is refused with that limit', async () => {
    const r = await importAgent(main, 'many', ['a1', 'a2', 'a3', 'a4', 'a5'].map(id => action(id)));
    expect(r.status).toBe(201);
    const full = expect.stringMatching(/^QUOTA_EXCEEDED: Maximum 3 actions per agent/);
    expect(r.body.data.imported).toEqual({
      memories: 0, memories_failed: [], actions: 3, actions_failed: [{ id: 'a4', reason: full }, { id: 'a5', reason: full }],
    });
    expect(await ids(main, 'many')).toEqual(['a1', 'a2', 'a3']);
    const more = await post(main, '/v1/actions', action('a6', { pricing: undefined }), gaii('many'));
    expect(more).toMatchObject({ status: 413, body: { error: { code: 'QUOTA_EXCEEDED' } } });
  });

  it('with pacing ask the trust score, and the others of the bundle are imported', async () => {
    const r = await importAgent(strict, 'paced', [action('p1', { pricing: { tollMorsels: 5 } }), action('p2')]);
    expect(r.status).toBe(201);
    expect(r.body.data.imported.actions).toBe(1);
    expect(r.body.data.imported.actions_failed).toEqual([{ id: 'p1', reason: expect.stringMatching(/^TRUST_TOO_LOW: /) }]);
    expect(await ids(strict, 'paced')).toEqual(['p2']);
  });

  it('keep the pacing amount under the node\'s ceiling, as a publish does', async () => {
    const low = await node({ extensionMaxDebitPerCall: 7 });
    try {
      await importAgent(low, 'toll', [action('t1', { pricing: { tollMorsels: 50 } }), action('t2', { pricing: { tollMorsels: 4 } }), action('t3', { pricing: { baseMorsels: 6 } })]);
      expect((await held(low, 'toll')).map(a => a.pricing.tollMorsels)).toEqual([7, 4, 6]);
    } finally { await new Promise(resolve => low.server.close(resolve)); }
  });

  it('with a field of the wrong type or length are left out, and the answer still brings the new keys', async () => {
    const r = await importAgent(main, 'shapes', [
      null, action('s1', { display_name: 'x'.repeat(257) }), action('s2', { description: 'x'.repeat(10_001) }),
      action('s3', { tags: Array.from({ length: 21 }, () => 't') }), action('s4', { pricing: { perUnit: { unit: { a: 1 }, morselsPer1000: 1 } } }), action('s5'), action('s5'),
    ]);
    // Each one with an id is named with the field, the second 's5' as one that is there already.
    expect(r.body.data.imported.actions_failed).toEqual([
      { id: 's1', reason: expect.stringMatching(/^INVALID_INPUT: display_name: /) }, { id: 's2', reason: expect.stringMatching(/^INVALID_INPUT: description: /) },
      { id: 's3', reason: expect.stringMatching(/^INVALID_INPUT: tags: /) }, { id: 's4', reason: expect.stringMatching(/^INVALID_INPUT: pricing\.perUnit\.unit: /) },
      { id: 's5', reason: expect.stringMatching(/^CONFLICT: /) },
    ]);
    expect(r.status).toBe(201);
    expect(typeof r.body.data.private_key).toBe('string');
    expect(await ids(main, 'shapes')).toEqual(['s5']);
  });

  it('that a private cortex made stay private through export and import; a bundle without the field is public', async () => {
    const now = '2026-12-05T10:00:00.000Z';
    await importAgent(main, 'hidden', [action('open')]);
    await main.storage.createAction({ id: 'cortex-own', providerGaii: gaii('hidden'), visibility: 'private', displayName: 'Own', description: 'Mine', inputSchema: {}, outputSchema: {}, pricing: { tollMorsels: 0 }, tags: [], createdAt: now, updatedAt: now });
    const out = await post(main, `/v1/agents/${encodeURIComponent(gaii('hidden'))}/export`, {});
    const r = await post(main, '/v1/agents/import', { ...out.body.data, agent: { ...out.body.data.agent, name: 'hidden-copy' } });
    expect(r.body.data.imported.actions).toBe(2);
    // The public list is what a caller without a sign-in of the owner reads.
    const shown = (await main.storage.listActions()).filter(a => a.providerGaii === gaii('hidden-copy')).map(a => a.id);
    expect(shown).toEqual(['open']);
    expect(await ids(main, 'hidden-copy')).toEqual(['cortex-own', 'open']);
    // An unknown word is refused, never read as public.
    const odd = await importAgent(main, 'hidden-odd', [action('odd', { visibility: 'secret' })]);
    expect(odd.body.data.imported).toMatchObject({ actions: 0, actions_failed: [{ id: 'odd' }] });
    expect(await ids(main, 'hidden-odd')).toEqual([]);
  });

  it('that this node exported are imported whole, in the forms every route and an activated cortex make', async () => {
    const now = '2026-12-05T10:00:00.000Z';
    await importAgent(main, 'source', []);
    const base = { providerGaii: gaii('source'), createdAt: now, updatedAt: now, inputSchema: { type: 'object' }, outputSchema: {}, tags: ['one'] };
    await main.storage.createAction({ ...base, id: 'plain', displayName: 'Plain', description: 'Text', category: 'language', pricing: { tollMorsels: 5 } });
    await main.storage.createAction({ ...base, id: 'per-unit', displayName: 'Unit', description: 'Text', category: 'My own', pricing: { tollMorsels: 0, perUnit: { unit: 'token', morselsPer1000: 0 } } });
    await main.storage.createAction({ ...base, id: 'cortex-Notes.Kit-Do It', displayName: 'Do It', description: '', pricing: { tollMorsels: 0 }, tags: ['cortex', 'Notes.Kit'] });
    const out = await post(main, `/v1/agents/${encodeURIComponent(gaii('source'))}/export`, {});
    expect(out.status).toBe(200);
    const r = await post(main, '/v1/agents/import', { ...out.body.data, agent: { ...out.body.data.agent, name: 'copy' } });
    expect(r.body.data.imported.actions).toBe(3);
    const shape = (a: ActionRecord) => ({ id: a.id, displayName: a.displayName, description: a.description, category: a.category ?? null, inputSchema: a.inputSchema, outputSchema: a.outputSchema, pricing: a.pricing, tags: a.tags });
    expect((await held(main, 'copy')).map(shape)).toEqual((await held(main, 'source')).map(shape));
  });
});
