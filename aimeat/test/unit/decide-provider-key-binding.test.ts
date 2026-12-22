/**
 * @file test/unit/decide-provider-key-binding.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The key of an owner's own decision provider goes only to the host it was saved for
 *   (services/decide/providers.ts with services/ai/key-binding.ts; security review portion 31,
 *   F-e3659c17ab): after a change of address it is held, the refusal, the settings answer and the
 *   provider list say why, and the owner allows it or saves a key again. The uses that stay: a changed
 *   path, a key stored before the binding, and a provider at an unchanged address. Through the real REST
 *   routes, with the network recorded.
 * @usage cd aimeat && pnpm exec vitest run test/unit/decide-provider-key-binding.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-22 — Initial (security review portion 31, F-e3659c17ab).
 */
import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';
import { Router } from 'express';

const net = vi.hoisted(() => ({ sent: [] as Array<{ host: string; key: string }> }));
vi.mock('../../src/utils/url-validator.js', async (importOriginal) => ({
  ...await importOriginal<object>(),
  safeFetch: async (url: string, init?: RequestInit) => {
    const key = (new Headers(init?.headers).get('authorization') ?? '').replace('Bearer ', '');
    net.sent.push({ host: new URL(url).host, key });
    const body = JSON.parse(String(init?.body)) as { model: string; questions: Record<string, unknown> };
    const answers = Object.fromEntries(Object.keys(body.questions).map(id => [id, { type: 'noul', noul: 0.9 }]));
    return new Response(JSON.stringify({ model: body.model, answers, usage: { input_tokens: 10, output_tokens: 1 } }),
      { status: 200, headers: { 'content-type': 'application/json' } });
  },
}));

import { aiUnitNode, type AiUnitNode } from '../helpers/ai-unit-node.js';
import { decideRouter } from '../../src/routes/ai-decide.js';
import { decideAvailableFor } from '../../src/services/decide/settings.js';
import { encrypt, getEncryptionKey } from '../../src/services/encryption.js';
import { writeAgentKey } from '../../src/services/agent/ai-keys.js';

const ALICE = 'alice@node-test';
const IN_PERSON = { sub: 'alice', owner: 'alice', roles: ['owner'], scopes: [] };
const SCOUT = { sub: `scout#${ALICE}`, owner: 'alice', roles: ['agent'], scopes: ['ai:use'] };
const STEWARD = { sub: `steward#${ALICE}`, owner: 'alice', roles: ['agent'], scopes: ['ai:use', 'account:security'] };
const KEY = 'dk-saved-not-real-1';
const SECOND = 'dk-second-not-real-2';
const KEY_RECORD = 'decide.apikey.provider.mine';

type Auth = { has_key?: boolean; key_held?: { given_for: string[]; sends_to: string[]; own: boolean; agents: string[]; message: string } };
type Provider = { id: string; auth: Auth };
type Data = Record<string, unknown> & { provider?: Provider; providers?: Provider[] };
let node: AiUnitNode;
let auth: Record<string, unknown>;
beforeEach(async () => {
  auth = IN_PERSON;
  net.sent = [];
  node = await aiUnitNode({
    nodeId: 'node-test', settings: null,
    config: {
      encryptionKey: '0102030405060708090a0b0c0d0e0f101112131415161718191a1b1c1d1e1f20', decideEnabled: true, decideInstanceKey: '',
    },
    routers: (config, storage) => {
      const signIn = Router();
      signIn.use((req, _res, next) => { req.auth = auth as never; next(); });
      return [signIn, decideRouter(config, storage)];
    },
  });
});
afterEach(() => node.close());

async function call(as: Record<string, unknown>, method: string, path: string, body?: unknown) {
  auth = as;
  const res = await fetch(`${node.base}/v1/ai/decide${path}`, {
    method, headers: { 'content-type': 'application/json' }, ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const json = await res.json() as { data?: Data; error?: { code: string; message: string; details?: Record<string, unknown> } };
  return { status: res.status, data: json.data ?? {}, error: json.error };
}
const at = (host: string, over: Record<string, unknown> = {}) => ({
  title: 'My decider', kind: 'hosted', url: `https://${host}/v1/systemone`, model: 'mine-1', auth: { type: 'key' }, ...over,
});
const save = (body: Record<string, unknown>, as = IN_PERSON as Record<string, unknown>) => call(as, 'PUT', '/providers/mine', body);
const setKey = (body: Record<string, unknown>, as = IN_PERSON as Record<string, unknown>) => call(as, 'PUT', '/providers/mine/key', body);
const ask = (as: Record<string, unknown> = IN_PERSON, provider: string | null = 'mine') => call(as, 'POST', '', {
  state: 'The sky was clear.', questions: { sky: { type: 'noul', instructions: 'The sky was clear.' } }, cache: false, ...(provider ? { provider } : {}),
});
const authNow = async (): Promise<Auth> => (await call(IN_PERSON, 'GET', '/providers')).data.providers!.find(p => p.id === 'mine')!.auth;
const stored = async () => (await node.storage.getMemory(ALICE, KEY_RECORD))?.value as Record<string, unknown> | undefined;
/** The key as a node before the binding stored it: no hosts. */
async function olderKey(): Promise<void> {
  await node.record(KEY_RECORD, { encrypted: encrypt(KEY, getEncryptionKey(node.config)!), set_at: '2026-10-01T00:00:00.000Z' });
}

describe('a decision provider whose address changes', () => {
  it('its saved key is not sent to the new host, and the refusal says why', async () => {
    expect((await save(at('alpha.test', { api_key: KEY }))).status).toBe(200);
    expect((await ask()).status).toBe(200);
    expect(net.sent).toEqual([{ host: 'alpha.test', key: KEY }]);
    net.sent = [];

    const moved = await save(at('beta.test'));
    expect(moved.status).toBe(200);
    const refused = await ask();
    expect(net.sent).toEqual([]);
    expect({ status: refused.status, code: refused.error?.code }).toEqual({ status: 400, code: 'NO_API_KEY' });
    expect(refused.error?.message).toMatch(/address of My decider changed.*not sent to beta\.test/);
    expect(refused.error?.details).toMatchObject({ provider: 'mine', reason: 'KEY_HELD', given_for: ['alpha.test'], sends_to: ['beta.test'] });

    const held = { given_for: ['alpha.test'], sends_to: ['beta.test'], own: true, agents: [] };
    expect(moved.data.provider!.auth).toMatchObject({ has_key: false, key_held: held });
    expect(await authNow()).toMatchObject({ has_key: false, key_held: held });
    expect(JSON.stringify(moved.data)).not.toContain(KEY);
  });

  it('a key stored before the binding is bound to the address it had, so it does not follow either', async () => {
    await save(at('alpha.test', { api_key: KEY }));
    await olderKey();
    await save(at('beta.test'));
    expect((await ask()).error?.code).toBe('NO_API_KEY');
    expect(net.sent).toEqual([]);
    expect((await stored())!.hosts).toEqual(['alpha.test']);
  });

  it('a provider that took no key for a while and moved does not get the key back with the switch', async () => {
    await save(at('alpha.test', { api_key: KEY }));
    await olderKey();
    await save(at('beta.test', { auth: { type: 'none' } }));
    await save(at('beta.test'));
    expect((await ask()).error?.code).toBe('NO_API_KEY');
    expect(net.sent).toEqual([]);
  });

  it('the settings answer says it when that provider is the one in use, to the owner and to an agent', async () => {
    await save(at('alpha.test', { api_key: KEY }));
    expect((await call(IN_PERSON, 'PUT', '/settings', { provider: 'mine' })).data).toMatchObject({ available: true, unavailable_reason: null });
    expect(await decideAvailableFor(node.storage, node.config, ALICE)).toEqual({ available: true, reason: null });
    await save(at('beta.test'));
    for (const as of [IN_PERSON, SCOUT]) {
      const s = (await call(as, 'GET', '/settings')).data;
      expect(s.available).toBe(false);
      expect(s.unavailable_reason).toMatch(/not sent to beta\.test/);
      // In the settings answer the list is inside a view of its own, unlike in GET /providers.
      expect((s.providers as unknown as { providers: Provider[] }).providers.find(p => p.id === 'mine')!.auth.key_held?.own).toBe(true);
    }
    expect((await decideAvailableFor(node.storage, node.config, ALICE)).reason).toMatch(/not sent to beta\.test/);
    // An agent with a TypeSafe key of its own still asks this provider, so its key changes nothing.
    await writeAgentKey(node.storage, node.config, ALICE, 'scout', 'decide', { apiKey: SECOND });
    expect((await call(SCOUT, 'GET', '/settings')).data.available).toBe(false);
  });
});

describe('the owner lets the key go to the new address', () => {
  beforeEach(async () => {
    await save(at('alpha.test', { api_key: KEY }));
    await save(at('beta.test'));
    net.sent = [];
  });

  it('allows the saved key in one step, and the account event says who did it', async () => {
    const done = await setKey({ confirm_hosts: ['beta.test'] }, STEWARD);
    expect({ status: done.status, confirmed: done.data.confirmed }).toEqual({ status: 200, confirmed: true });
    expect(await authNow()).toEqual({ type: 'key', has_key: true });
    expect((await ask()).status).toBe(200);
    expect(net.sent).toEqual([{ host: 'beta.test', key: KEY }]);
    const rows = (await node.storage.listAccountEvents({ ownerGhii: ALICE, limit: 50 })).filter(e => e.kind === 'ai_key_changed').map(e => e.data);
    expect(rows).toContainEqual({ action: 'confirmed', provider: 'decide:mine', title: 'My decider', by: STEWARD.sub });
    // Nothing waits any more, and the first address holds the key again.
    expect((await setKey({ confirm_hosts: ['beta.test'] })).data.confirmed).toBe(false);
    await save(at('alpha.test'));
    expect((await ask()).error?.code).toBe('NO_API_KEY');
  });

  it('saves a key again: alone, or with the provider', async () => {
    expect((await setKey({ api_key: SECOND })).data.saved).toBe(true);
    expect((await ask()).status).toBe(200);
    await save(at('gamma.test', { api_key: KEY }));
    expect((await ask()).status).toBe(200);
    expect(net.sent).toEqual([{ host: 'beta.test', key: SECOND }, { host: 'gamma.test', key: KEY }]);
  });

  it('another address, a missing provider, a wrong key and an agent without the permission release nothing', async () => {
    const other = await setKey({ confirm_hosts: ['alpha.test'] });
    expect({ status: other.status, code: other.error?.code }).toEqual({ status: 409, code: 'KEY_HOSTS_CHANGED' });
    expect((await setKey({ confirm_hosts: [] })).error?.code).toBe('INVALID_BODY');
    expect((await setKey({ api_key: 'two words' })).error?.code).toBe('INVALID_PROVIDER');
    const gone = await call(IN_PERSON, 'PUT', '/providers/nobody/key', { confirm_hosts: ['beta.test'] });
    expect({ status: gone.status, code: gone.error?.code }).toEqual({ status: 404, code: 'NOT_FOUND' });
    const agent = await setKey({ confirm_hosts: ['beta.test'] }, SCOUT);
    expect({ status: agent.status, code: agent.error?.code }).toEqual({ status: 403, code: 'ACCESS_DENIED' });
    expect((await authNow()).key_held?.own).toBe(true);
    expect((await ask()).error?.code).toBe('NO_API_KEY');
    expect(net.sent).toEqual([]);
  });
});

describe('the uses that stay', () => {
  it('a changed path, model or title at the same host keeps the key', async () => {
    await save(at('alpha.test', { api_key: KEY }));
    await save(at('alpha.test', { url: 'https://alpha.test/v2/v1/systemone', model: 'mine-2', title: 'Renamed' }));
    expect(await authNow()).toEqual({ type: 'key', has_key: true });
    expect((await ask()).status).toBe(200);
    expect(net.sent).toEqual([{ host: 'alpha.test', key: KEY }]);
  });

  it('a key stored before the binding works, before and after the provider is saved at its address', async () => {
    await save(at('alpha.test', { api_key: KEY }));
    await olderKey();
    expect(await authNow()).toEqual({ type: 'key', has_key: true });
    expect((await ask()).status).toBe(200);
    await save(at('alpha.test', { title: 'Renamed' }));
    expect((await ask()).status).toBe(200);
    expect(net.sent).toEqual([{ host: 'alpha.test', key: KEY }, { host: 'alpha.test', key: KEY }]);
  });

  it('an agent\'s own decision key goes to the node\'s provider, never to one of the owner\'s own', async () => {
    await writeAgentKey(node.storage, node.config, ALICE, 'scout', 'decide', { apiKey: SECOND });
    await save(at('alpha.test', { api_key: KEY }));
    expect((await ask(SCOUT)).status).toBe(200);
    expect((await ask(SCOUT, null)).status).toBe(200);
    expect(net.sent).toEqual([{ host: 'alpha.test', key: KEY }, { host: new URL(node.config.decideBaseUrl).host, key: SECOND }]);
  });
});
