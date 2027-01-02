/**
 * @file test/unit/decide-provider-allowlist.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description AIMEAT_AI_PROVIDER_ALLOWLIST on an owner's own decision provider (Core PACE-16): saving
 *   one at another host is refused and stores nothing, and one saved before the operator set the list is
 *   refused at the call, before anything is sent. The uses that stay: a listed host is saved and called,
 *   an empty list limits nothing, and a provider of the node is the operator's own choice and is called
 *   whatever the list says. Through the real REST routes, with the network recorded.
 * @usage cd aimeat && pnpm exec vitest run test/unit/decide-provider-allowlist.test.ts
 * @version-history
 *   v1.0.0 — 2027-01-02 — Initial.
 */
import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';
import { Router } from 'express';

const net = vi.hoisted(() => ({ sent: [] as string[] }));
vi.mock('../../src/utils/url-validator.js', async (importOriginal) => ({
  ...await importOriginal<object>(),
  safeFetch: async (url: string, init?: RequestInit) => {
    net.sent.push(new URL(url).host);
    const body = JSON.parse(String(init?.body)) as { model: string; questions: Record<string, unknown> };
    const answers = Object.fromEntries(Object.keys(body.questions).map(id => [id, { type: 'noul', noul: 0.9 }]));
    return new Response(JSON.stringify({ model: body.model, answers, usage: { input_tokens: 10, output_tokens: 1 } }),
      { status: 200, headers: { 'content-type': 'application/json' } });
  },
}));

import { aiUnitNode, onNodeKey, type AiUnitNode } from '../helpers/ai-unit-node.js';
import { decideRouter } from '../../src/routes/ai-decide.js';

const ALICE = 'alice@node-test';
const KEY = 'dk-allowlist-not-real-1';
let node: AiUnitNode;
beforeEach(async () => {
  net.sent = [];
  node = await aiUnitNode({
    nodeId: 'node-test', settings: null,
    config: onNodeKey(50, {
      encryptionKey: '0102030405060708090a0b0c0d0e0f101112131415161718191a1b1c1d1e1f20', decideEnabled: true,
      decideInstanceKey: 'dk-node-not-real',
    }),
    routers: (config, storage) => {
      const signIn = Router();
      signIn.use((req, _res, next) => { req.auth = { sub: 'alice', owner: 'alice', roles: ['owner'], scopes: [] } as never; next(); });
      return [signIn, decideRouter(config, storage)];
    },
  });
});
afterEach(() => node.close());

async function call(method: string, path: string, body?: unknown) {
  const res = await fetch(`${node.base}/v1/ai/decide${path}`, {
    method, headers: { 'content-type': 'application/json' }, ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const json = await res.json() as { error?: { code: string; message: string } };
  return { status: res.status, error: json.error };
}
const save = (host: string) => call('PUT', '/providers/mine', {
  title: 'My decider', kind: 'hosted', url: `https://${host}/v1/systemone`, model: 'mine-1', auth: { type: 'key' }, api_key: KEY,
});
const ask = (provider?: string) => call('POST', '', {
  state: 'The sky was clear.', questions: { sky: { type: 'noul', instructions: 'The sky was clear.' } }, cache: false, ...(provider ? { provider } : {}),
});
const stored = async () => (await node.storage.listMemoryMeta(ALICE, { prefix: 'decide.', limit: 20 })).map(r => r.key).filter(k => k.includes('provider'));

describe('an owner\'s decision provider outside the operator\'s host list', () => {
  it('is not saved: 403 PROVIDER_NOT_ALLOWED names the host, and neither the record nor the key is stored', async () => {
    node.config.aiProviderAllowlist = ['allowed.test'];
    const r = await save('outside.test');
    expect(r.status).toBe(403);
    expect(r.error?.code).toBe('PROVIDER_NOT_ALLOWED');
    expect(r.error?.message).toContain('outside.test');
    expect(await stored()).toEqual([]);
  });

  it('is not called when it was saved before the list was set: nothing is sent', async () => {
    expect((await save('outside.test')).status).toBe(200);
    node.config.aiProviderAllowlist = ['allowed.test'];
    const r = await ask('mine');
    expect([r.status, r.error?.code]).toEqual([403, 'PROVIDER_NOT_ALLOWED']);
    expect(net.sent).toEqual([]);
  });
});

describe('the uses that stay', () => {
  it('a listed host is saved and called', async () => {
    node.config.aiProviderAllowlist = ['allowed.test'];
    expect((await save('allowed.test')).status).toBe(200);
    expect((await ask('mine')).status).toBe(200);
    expect(net.sent).toEqual(['allowed.test']);
  });

  it('an empty list limits nothing', async () => {
    expect((await save('outside.test')).status).toBe(200);
    expect((await ask('mine')).status).toBe(200);
    expect(net.sent).toEqual(['outside.test']);
  });

  it('a provider of the node is called whatever the list says: the operator chose its address', async () => {
    node.config.aiProviderAllowlist = ['allowed.test'];
    const r = await ask();
    expect(r.status, JSON.stringify(r.error)).toBe(200);
    expect(net.sent).toHaveLength(1);
    expect(net.sent[0]).not.toBe('allowed.test');
  });
});
