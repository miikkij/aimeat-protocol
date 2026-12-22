/**
 * @file test/unit/ai-decide-key-trail.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Every change of a decision model key is one ai_key_changed account event, through the REST
 *   routes that write one (security review portion 31, coherence C8): the owner's TypeSafe key and the key
 *   of a decision provider of their own. No MCP tool writes either. Beside them, an agent's own decision
 *   model key. The event names the provider and the agent that did it in the
 *   owner's name, and never the key. A change that touches no key, and a refused one, writes none.
 * @usage cd aimeat && pnpm exec vitest run test/unit/ai-decide-key-trail.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-22 — Initial (security review portion 31, FX2).
 */
import { describe, it, expect, afterEach, beforeEach } from 'vitest';
import { Router } from 'express';
import { aiUnitNode, type AiUnitNode } from '../helpers/ai-unit-node.js';
import { decideRouter } from '../../src/routes/ai-decide.js';
import { clearAgentKey, writeAgentKey } from '../../src/services/agent/ai-keys.js';

const ALICE = 'alice@node-test';
const CLAUDE = `claude#${ALICE}`;
const IN_PERSON = { sub: 'alice', owner: 'alice', roles: ['owner'], scopes: [] };
const ADMIN_AGENT = { sub: CLAUDE, owner: 'alice', roles: ['agent'], scopes: ['account:security', 'ai:use'] };
const READER_AGENT = { ...ADMIN_AGENT, scopes: ['ai:use'] };
const KEY = 'ts-secret-not-real-1';

let node: AiUnitNode;
let auth: Record<string, unknown>;
beforeEach(async () => {
  auth = IN_PERSON;
  node = await aiUnitNode({
    nodeId: 'node-test', settings: null,
    config: { encryptionKey: '0102030405060708090a0b0c0d0e0f101112131415161718191a1b1c1d1e1f20', decideEnabled: true },
    routers: (config, storage) => {
      const signIn = Router();
      signIn.use((req, _res, next) => { req.auth = auth as never; next(); });
      return [signIn, decideRouter(config, storage)];
    },
  });
});
afterEach(() => node.close());

async function call(as: Record<string, unknown>, method: string, path: string, body?: unknown): Promise<{ status: number; code?: string }> {
  auth = as;
  const res = await fetch(`${node.base}${path}`, {
    method, headers: { 'content-type': 'application/json' }, ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const json = await res.json() as { error?: { code?: string } };
  return { status: res.status, ...(json.error ? { code: json.error.code } : {}) };
}
/** The key events so far, without an order: rows of one millisecond are listed in any. */
async function events(): Promise<unknown[]> {
  const rows = (await node.storage.listAccountEvents({ ownerGhii: ALICE, limit: 50 })).filter(e => e.kind === 'ai_key_changed');
  expect(JSON.stringify(rows)).not.toContain('not-real');
  return rows.map(r => r.data);
}
const provider = (over: Record<string, unknown> = {}) => ({
  title: 'My decider', kind: 'hosted', url: 'https://decider.test/v1/systemone', model: 'mine-1', auth: { type: 'key' }, ...over,
});

describe('the owner\'s TypeSafe key', () => {
  it('set and removed: one event each, and none for removing a key that is not there', async () => {
    expect((await call(IN_PERSON, 'PUT', '/v1/ai/decide/settings', { api_key: KEY })).status).toBe(200);
    expect(await events()).toEqual([{ action: 'set', provider: 'decide' }]);
    expect((await call(IN_PERSON, 'DELETE', '/v1/ai/decide/settings/key')).status).toBe(200);
    const both = [{ action: 'set', provider: 'decide' }, { action: 'removed', provider: 'decide' }];
    expect(await events()).toHaveLength(2);
    expect(await events()).toEqual(expect.arrayContaining(both));
    await call(IN_PERSON, 'DELETE', '/v1/ai/decide/settings/key');
    expect(await events()).toHaveLength(2);
  });

  it('changed by an agent that administers the account: the event names it', async () => {
    expect((await call(ADMIN_AGENT, 'PUT', '/v1/ai/decide/settings', { api_key: KEY })).status).toBe(200);
    expect((await call(ADMIN_AGENT, 'DELETE', '/v1/ai/decide/settings/key')).status).toBe(200);
    expect(await events()).toHaveLength(2);
    expect(await events()).toEqual(expect.arrayContaining([
      { action: 'set', provider: 'decide', by: CLAUDE }, { action: 'removed', provider: 'decide', by: CLAUDE },
    ]));
  });

  it('a refused request and a change of the data policy alone write none', async () => {
    const denied = await call(READER_AGENT, 'PUT', '/v1/ai/decide/settings', { api_key: KEY });
    expect({ status: denied.status, code: denied.code }).toEqual({ status: 403, code: 'ACCESS_DENIED' });
    const bad = await call(IN_PERSON, 'PUT', '/v1/ai/decide/settings', { api_key: KEY, policy: 'open' });
    expect({ status: bad.status, code: bad.code }).toEqual({ status: 400, code: 'INVALID_BODY' });
    expect((await call(IN_PERSON, 'PUT', '/v1/ai/decide/settings', { policy: { store_state: true } })).status).toBe(200);
    expect(await events()).toEqual([]);
  });
});

describe('an agent\'s own decision model key', () => {
  it('set and removed: one event each, naming the provider and the agent', async () => {
    await writeAgentKey(node.storage, node.config, ALICE, 'scout', 'decide', { apiKey: KEY });
    expect(await events()).toEqual([{ action: 'set', provider: 'decide', agent: 'scout' }]);
    await clearAgentKey(node.storage, ALICE, 'scout', 'decide', { by: CLAUDE });
    expect(await events()).toHaveLength(2);
    expect(await events()).toEqual(expect.arrayContaining([{ action: 'removed', provider: 'decide', agent: 'scout', by: CLAUDE }]));
  });
});

describe('the key of a decision provider of the owner\'s own', () => {
  it('set with the provider and removed with it: one event each, naming the provider and the agent', async () => {
    expect((await call(ADMIN_AGENT, 'PUT', '/v1/ai/decide/providers/mine', provider({ api_key: KEY }))).status).toBe(200);
    expect(await events()).toEqual([{ action: 'set', provider: 'decide:mine', title: 'My decider', by: CLAUDE }]);
    // A change that sends no key keeps the stored one and is no key change.
    expect((await call(IN_PERSON, 'PUT', '/v1/ai/decide/providers/mine', provider({ title: 'Renamed' }))).status).toBe(200);
    expect(await events()).toHaveLength(1);
    expect((await call(IN_PERSON, 'DELETE', '/v1/ai/decide/providers/mine')).status).toBe(200);
    expect(await events()).toHaveLength(2);
    expect(await events()).toEqual(expect.arrayContaining([{ action: 'removed', provider: 'decide:mine', title: 'Renamed' }]));
  });

  it('a provider that takes no key writes none', async () => {
    expect((await call(IN_PERSON, 'PUT', '/v1/ai/decide/providers/open', provider({ auth: { type: 'none' } }))).status).toBe(200);
    expect((await call(IN_PERSON, 'DELETE', '/v1/ai/decide/providers/open')).status).toBe(200);
    expect(await events()).toEqual([]);
  });
});
