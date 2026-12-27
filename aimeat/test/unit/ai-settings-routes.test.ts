/**
 * @file test/unit/ai-settings-routes.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Who changes and who reads an owner's AI settings through the REST routes (security
 *   review portion 31):
 *   - an agent holding account:security proposes, and what it does as the account's administrator lands
 *     in the owner's namespace, never in its own (F-bbe1948e32);
 *   - an app reads its own model rules only (F-e3d4f08a66, F-a47f62498a);
 *   - an app the account may not open answers as one that does not exist, in a refusal and in the roles
 *     view (F-92d99a101c, F-d478a751d8);
 *   - a change of the model policy keeps the lists it does not name, refuses an entry without a list by
 *     name, and refuses a save made from a policy that changed meanwhile;
 *   - app names are looked up after the caller check and within the settings' own limits (F-b684bcd262).
 * @usage cd aimeat && pnpm exec vitest run test/unit/ai-settings-routes.test.ts
 * @version-history
 *   v1.2.0 — 2026-12-22 — What an app reads of a held key: no name of the owner's agents.
 *   v1.1.0 — 2026-12-22 — The lists for single apps and agents in a change of the model policy.
 *   v1.0.0 — 2026-12-22 — Initial (security review portion 31, FX2).
 */
import { describe, it, expect, afterEach, beforeAll, beforeEach } from 'vitest';
import { Router } from 'express';
import { aiUnitNode, type AiUnitNode } from '../helpers/ai-unit-node.js';
import type { MemoryRecord } from '../../src/storage/interface.js';
import { generateKeyPair } from '../../src/auth/keypair.js';
import { getNodeCryptoKeys, initNodeKeys } from '../../src/auth/jwt.js';
import { initConfirmTokenKeys } from '../../src/services/operator-record/confirm.js';
import { aiPolicyRouter } from '../../src/routes/ai-policy.js';
import { aiRolesRouter } from '../../src/routes/ai-roles.js';
import { aiGenRulesRouter } from '../../src/routes/ai-gen-rules.js';
import { aiProvidersRouter } from '../../src/routes/ai-providers.js';
import { putOwnerAiProvider, setAgentProviderKey, setOwnerProviderKey } from '../../src/services/ai/provider-store.js';
import { POLICY_KEY, setOwnerAiPolicy } from '../../src/services/ai/policy-store.js';
import { loadPolicyDecision } from '../../src/services/ai/policy-gate.js';
import { setRoles } from '../../src/services/ai/roles.js';
import { aiRolesView } from '../../src/services/ai/roles-view.js';

const NODE = 'node-test';
const ALICE = `alice@${NODE}`;
const CLAUDE = `claude#${ALICE}`;
const IN_PERSON = { sub: 'alice', owner: 'alice', roles: ['owner'], scopes: [] };
const ADMIN_AGENT = { sub: CLAUDE, owner: 'alice', roles: ['agent'], scopes: ['account:security', 'memory:write-reserved', 'ai:use'] };
const READER_AGENT = { ...ADMIN_AGENT, scopes: ['ai:use'] };
const BOBS_APP = { sub: ALICE, owner: 'alice', roles: ['app'], app: 'bob/tool.html', app_grant: 'g1', scopes: ['ai:use'] };
const ECO_APP = { sub: `eco:news#${ALICE}`, owner: 'alice', roles: ['ecosystem'], eco_app: 'news', scopes: ['ai:use'] };

let node: AiUnitNode;
let auth: Record<string, unknown> = IN_PERSON;

beforeAll(async () => {
  const keys = await generateKeyPair();
  await initNodeKeys(keys.publicKey, keys.privateKey);
  const crypto = getNodeCryptoKeys();
  initConfirmTokenKeys(crypto.privateKey, crypto.publicKey);
});
beforeEach(async () => {
  auth = IN_PERSON;
  node = await aiUnitNode({
    nodeId: NODE, settings: null,
    config: { aiGenRules: '', encryptionKey: '0102030405060708090a0b0c0d0e0f101112131415161718191a1b1c1d1e1f20' },
    routers: (config, storage) => {
      const signIn = Router();
      signIn.use((req, _res, next) => { req.auth = auth as never; next(); });
      return [signIn, aiPolicyRouter(config, storage), aiRolesRouter(config, storage), aiGenRulesRouter(config, storage), aiProvidersRouter(config, storage)];
    },
  });
  await putOwnerAiProvider(node.storage, node.config, ALICE, 'alpha', PROVIDER);
});
afterEach(() => node.close());

const PROVIDER = {
  title: 'Alpha', type: 'openai-compatible', baseUrl: 'https://alpha.test/v1', auth: { type: 'key' },
  capabilities: { text: { enabled: true, pool: true, model: 'one' } },
};
interface Answer { status: number; code?: string; message?: string; data: Record<string, unknown> }
async function call(as: Record<string, unknown>, method: string, path: string, body?: unknown): Promise<Answer> {
  auth = as;
  const res = await fetch(`${node.base}${path}`, {
    method, headers: { 'content-type': 'application/json' }, ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const json = await res.json() as { data?: Record<string, unknown>; error?: { code?: string; message?: string } };
  return { status: res.status, ...(json.error ? { code: json.error.code, message: json.error.message } : {}), data: json.data ?? {} };
}
/** The keys of the AI settings one identity holds. */
const keysOf = async (gaii: string) => (await node.storage.listMemoryMeta(gaii, {} as never))
  .map((r: Pick<MemoryRecord, 'key'>) => r.key).filter(k => k.startsWith('ai.')).sort();

async function bobsApp(filename: string, over: Record<string, unknown> = {}, aiPosture: Record<string, unknown> = { models: ['openrouter:secret/model'] }): Promise<void> {
  await node.storage.createApp({
    ownerGaii: `bob@${NODE}`, ownerName: 'bob', filename, versionNumber: 1,
    manifest: { name: filename, description: 'An app.', aiPosture } as never,
    mimeType: 'text/html', size: 4, data: Buffer.from('page'), createdAt: new Date().toISOString(), ...over,
  });
}

const POLICY = { mode: 'custom', allow: ['openrouter:one/model'], appliesTo: { owner: true, agents: true, apps: true, chat: true } };
const FIVE: Array<{ name: string; path: string; body: Record<string, unknown>; read: string; shows: string }> = [
  { name: 'the model policy', path: '/v1/ai/policy', body: { policy: POLICY }, read: '/v1/ai/policy', shows: 'one/model' },
  { name: 'the roles', path: '/v1/ai/roles', body: { roles: { writer: { title: 'Writer', capabilities: { text: [{ provider: 'alpha' }] } } } }, read: '/v1/ai/roles', shows: '"writer"' },
  { name: 'the routing', path: '/v1/ai/routing', body: { routing: { rules: { maxAttempts: 4 } } }, read: '/v1/ai/routing', shows: '"maxAttempts":4' },
  { name: 'the generation rules', path: '/v1/ai/gen-rules', body: { gen_rules: { exceptions: [{ rule: 'people-artistic', agent: 'scout', reason: 'A drawing course' }] } }, read: '/v1/ai/gen-rules', shows: 'A drawing course' },
  { name: 'a provider\'s model', path: '/v1/ai/providers/alpha/model', body: { capability: 'text', model: 'two' }, read: '/v1/ai/providers', shows: '"model":"two"' },
];

describe('an agent holding account:security changes its owner\'s AI settings (F-bbe1948e32)', () => {
  for (const s of FIVE) {
    it(`${s.name}: it proposes, and its confirmation changes what the owner reads`, async () => {
      const proposed = await call(ADMIN_AGENT, 'PUT', s.path, s.body);
      expect(proposed.status, JSON.stringify(proposed)).toBe(200);
      expect(proposed.data.mode).not.toBe('applied');
      const token = proposed.data.confirm_token;
      expect(typeof token).toBe('string');
      expect(JSON.stringify((await call(IN_PERSON, 'GET', s.read)).data)).not.toContain(s.shows);

      const confirmed = await call(ADMIN_AGENT, 'PUT', s.path, { ...s.body, confirm_token: token });
      expect(confirmed).toMatchObject({ status: 200, data: { mode: 'applied' } });
      expect(JSON.stringify((await call(IN_PERSON, 'GET', s.read)).data)).toContain(s.shows);
      expect(await keysOf(CLAUDE)).toEqual([]);
    });

    it(`${s.name}, use kept: the owner in person applies at once`, async () => {
      expect(await call(IN_PERSON, 'PUT', s.path, s.body)).toMatchObject({ status: 200, data: { mode: 'applied' } });
      expect(JSON.stringify((await call(IN_PERSON, 'GET', s.read)).data)).toContain(s.shows);
    });

    it(`${s.name}: an app and an agent without the permission are refused, and nothing changes`, async () => {
      const denied = await call(READER_AGENT, 'PUT', s.path, s.body);
      expect({ status: denied.status, code: denied.code }).toEqual({ status: 403, code: 'SCOPE_DENIED' });
      const app = await call({ ...BOBS_APP, scopes: ['ai:use', 'memory:write-reserved'] }, 'PUT', s.path, s.body);
      expect({ status: app.status, code: app.code }).toEqual({ status: 403, code: 'OWNER_ONLY' });
      expect(JSON.stringify((await call(IN_PERSON, 'GET', s.read)).data)).not.toContain(s.shows);
    });
  }

  it('a provider and its key saved by the agent are the owner\'s, and the account event names the agent', async () => {
    expect((await call(ADMIN_AGENT, 'PUT', '/v1/ai/providers/beta', { ...PROVIDER, title: 'Beta', baseUrl: 'https://beta.test/v1' })).status).toBe(200);
    expect(await call(ADMIN_AGENT, 'PUT', '/v1/ai/providers/beta/key', { api_key: 'sk-beta-not-real' })).toMatchObject({ status: 200, data: { saved: true } });
    const listed = await call(IN_PERSON, 'GET', '/v1/ai/providers');
    const beta = (listed.data.providers as Array<{ id: string; auth?: { key_set?: boolean } }>).find(p => p.id === 'beta');
    expect(beta, JSON.stringify(listed.data)).toBeDefined();
    expect(await keysOf(ALICE)).toContain('ai.apikey.provider.beta');
    expect(await keysOf(CLAUDE)).toEqual([]);
    const events = JSON.stringify(await node.storage.listAccountEvents({ ownerGhii: ALICE, limit: 50 }));
    expect(events).toContain(CLAUDE);
    expect(events).not.toContain('sk-beta-not-real');
  });
});

describe('what an app reads of a held key (auth.key_held)', () => {
  type Held = { own: boolean; agents: string[]; sends_to: string[]; given_for: string[]; message: string };
  const heldFor = async (as: Record<string, unknown>) => {
    const r = await call(as, 'GET', '/v1/ai/providers');
    expect(r.status).toBe(200);
    const p = (r.data.providers as Array<{ id: string; auth: { has_key?: boolean; key_held?: Held } }>).find(x => x.id === 'alpha')!;
    return { held: p.auth.key_held, hasKey: p.auth.has_key, whole: JSON.stringify(r.data) };
  };
  const movedWith = async (ownKey: boolean) => {
    if (ownKey) await setOwnerProviderKey(node.storage, node.config, ALICE, 'alpha', 'sk-owner-key');
    await setAgentProviderKey(node.storage, node.config, ALICE, 'tax-helper', 'alpha', 'sk-agent-key');
    await putOwnerAiProvider(node.storage, node.config, ALICE, 'alpha', { ...PROVIDER, baseUrl: 'https://beta.test/v1' });
  };

  for (const [who, as] of [['a hosted app', BOBS_APP], ['an ecosystem app', ECO_APP]] as const) {
    it(`${who} reads that the owner's key is held, and no name of the owner's agents`, async () => {
      await movedWith(true);
      const seen = await heldFor(as);
      expect(seen.held).toMatchObject({ own: true, agents: [], given_for: ['alpha.test'], sends_to: ['beta.test'] });
      expect(seen.hasKey).toBe(false);
      expect(seen.whole).not.toContain('tax-helper');
    });

    it(`${who} reads nothing about a key that only an agent holds`, async () => {
      await movedWith(false);
      const seen = await heldFor(as);
      expect(seen.held).toBeUndefined();
      expect(seen.whole).not.toContain('tax-helper');
    });
  }

  it('use kept: the owner and an agent of theirs read which agents\' keys are held', async () => {
    await movedWith(true);
    for (const as of [IN_PERSON, READER_AGENT]) expect((await heldFor(as)).held).toMatchObject({ own: true, agents: ['tax-helper'] });
  });
});

describe('what an app reads of the model policy (F-e3d4f08a66, F-a47f62498a)', () => {
  const full = {
    ...POLICY,
    apps: {
      'bob/tool.html': { allow: ['openrouter:tool/model'] }, 'alice/diary.html': { allow: ['openrouter:diary/model'] },
      'eco:news': { allow: ['openrouter:news/model'] },
    },
    agents: { scout: { allow: ['openrouter:scout/model'] } },
  };
  beforeEach(async () => { await setOwnerAiPolicy(node.storage, ALICE, full, { kind: 'owner' }); });

  for (const [who, as, own, others] of [
    ['a hosted app', BOBS_APP, 'tool/model', ['diary', 'eco:news', 'scout']],
    ['an ecosystem app', ECO_APP, 'news/model', ['diary', 'bob/tool', 'scout']],
  ] as const) {
    it(`${who} reads its own entry and no other app or agent`, async () => {
      const r = await call(as, 'GET', '/v1/ai/policy');
      expect(r.status).toBe(200);
      expect(r.data.applies_to_caller).toBe(true);
      const text = JSON.stringify(r.data);
      for (const other of others) expect(text).not.toContain(other);
      // Use kept: the mode, the list that binds it and its own entry.
      expect(text).toContain(own);
      expect(r.data.policy).toMatchObject({ mode: 'custom', allow: ['openrouter:one/model'] });
    });
  }

  it('use kept: the owner and an agent of theirs read the whole policy', async () => {
    for (const as of [IN_PERSON, READER_AGENT]) {
      const text = JSON.stringify((await call(as, 'GET', '/v1/ai/policy')).data);
      for (const name of ['diary', 'eco:news', 'scout', 'bob/tool']) expect(text).toContain(name);
    }
  });
});

describe('the lists for single apps and agents in a change of the model policy', () => {
  const APPS = { 'bob/tool.html': { allow: ['openrouter:tool/model'] } };
  const AGENTS = { scout: { allow: ['openrouter:scout/model'] } };
  const put = (as: Record<string, unknown>, policy: Record<string, unknown>, over: Record<string, unknown> = {}) =>
    call(as, 'PUT', '/v1/ai/policy', { policy, ...over });
  const now = async () => (await call(IN_PERSON, 'GET', '/v1/ai/policy')).data.policy as Record<string, unknown>;
  beforeEach(async () => { expect((await put(IN_PERSON, { ...POLICY, apps: APPS, agents: AGENTS })).status).toBe(200); });

  it('left out, they stay, and the answer shows them', async () => {
    const saved = await put(IN_PERSON, { mode: 'recommended', appliesTo: { owner: false } });
    expect(saved).toMatchObject({ status: 200, data: { mode: 'applied', policy: { mode: 'recommended', apps: APPS, agents: AGENTS } } });
    expect(await now()).toMatchObject({ mode: 'recommended', allow: [], appliesTo: { owner: false }, apps: APPS, agents: AGENTS });
  });

  it('use kept: an empty field, null and an empty list each clear what they name', async () => {
    await put(IN_PERSON, { mode: 'open', apps: {} });
    expect(await now()).toMatchObject({ apps: {}, agents: AGENTS });
    await put(IN_PERSON, { mode: 'open', apps: APPS, agents: { scout: { allow: [] }, painter: { allow: ['openrouter:one/model'] } } });
    expect(await now()).toMatchObject({ apps: APPS, agents: { painter: { allow: ['openrouter:one/model'] } } });
    expect((await now()).agents).not.toHaveProperty('scout');
    await put(IN_PERSON, { mode: 'open', agents: null });
    expect((await now()).agents).toEqual({});
  });

  it('an agent\'s proposal shows them, and a list the owner changes meanwhile is not lost', async () => {
    const first = await put(ADMIN_AGENT, { mode: 'open' });
    expect(first.data).toMatchObject({ mode: 'proposal', proposed: { mode: 'open', apps: APPS, agents: AGENTS } });
    const mine = { scout: { allow: ['openrouter:new/model'] } };
    await put(IN_PERSON, { ...POLICY, agents: mine });
    const second = await put(ADMIN_AGENT, { mode: 'open' }, { confirm_token: first.data.confirm_token });
    expect(second.data).toMatchObject({ mode: 'proposal', refused: { code: 'CHANGED_SINCE_PROPOSAL' }, proposed: { agents: mine, apps: APPS } });
    expect(await now()).toMatchObject({ mode: 'custom', agents: mine });
    const done = await put(ADMIN_AGENT, { mode: 'open' }, { confirm_token: second.data.confirm_token });
    expect(done.data).toMatchObject({ mode: 'applied', policy: { mode: 'open', agents: mine, apps: APPS } });
    expect(await now()).toMatchObject({ mode: 'open', agents: mine, apps: APPS });
  });

  it('a save made from a policy that changed meanwhile is refused, and the next one from the new policy applies', async () => {
    const read = await now();
    const mine = { scout: { allow: ['openrouter:new/model'] } };
    // Saved on another millisecond than the one that was read, or the two times would be equal.
    await new Promise(r => { setTimeout(r, 5); });
    await put(IN_PERSON, { ...POLICY, agents: mine });
    const body = { mode: 'open', apps: read.apps, agents: read.agents };
    const stale = await put(IN_PERSON, body, { if_updated_at: read.updatedAt });
    expect({ status: stale.status, code: stale.code }).toEqual({ status: 409, code: 'VERSION_CONFLICT' });
    expect(await now()).toMatchObject({ mode: 'custom', agents: mine });
    const fresh = await now();
    expect((await put(IN_PERSON, { ...body, agents: fresh.agents }, { if_updated_at: fresh.updatedAt })).status).toBe(200);
    expect(await now()).toMatchObject({ mode: 'open', agents: mine });
  });

  it('use kept: a first save names no time, and a save without one always applies', async () => {
    await node.storage.deleteMemory(ALICE, POLICY_KEY);
    expect((await put(IN_PERSON, { mode: 'recommended' }, { if_updated_at: null })).status).toBe(200);
    const again = await put(IN_PERSON, { mode: 'open' }, { if_updated_at: null });
    expect({ status: again.status, code: again.code }).toEqual({ status: 409, code: 'VERSION_CONFLICT' });
    expect((await put(IN_PERSON, { mode: 'open' })).status).toBe(200);
    const odd = await put(IN_PERSON, { mode: 'open' }, { if_updated_at: 7 });
    expect({ status: odd.status, code: odd.code }).toEqual({ status: 400, code: 'INVALID_BODY' });
  });

  for (const [what, entry] of [['a bare list', ['openrouter:one/model']], ['a misspelt field', { alow: ['openrouter:one/model'] }], ['a text', 'openrouter:one/model'], ['null', null]] as const) {
    it(`an entry that is ${what} is refused by name, and nothing changes`, async () => {
      for (const [field, name] of [['apps', 'bob/tool.html'], ['agents', 'scout']] as const) {
        for (const as of [IN_PERSON, ADMIN_AGENT]) {
          const r = await put(as, { ...POLICY, [field]: { [name]: entry } });
          expect({ status: r.status, code: r.code }).toEqual({ status: 400, code: 'AI_POLICY_INVALID' });
          expect(r.message).toContain(`${field}.${name} must be { allow: [model references] }`);
        }
      }
      expect(await now()).toMatchObject({ mode: 'custom', apps: APPS, agents: AGENTS });
    });
  }

  it('use kept: a stored entry of that kind still reads as before, and the rest of the policy holds', async () => {
    const rec = (await node.storage.getMemory(ALICE, POLICY_KEY))!;
    await node.storage.setMemory({ ...rec, value: { ...(rec.value as object), agents: { ...AGENTS, painter: ['openrouter:one/model'] } }, version: rec.version + 1 });
    expect(await now()).toMatchObject({ mode: 'custom', allow: POLICY.allow, agents: AGENTS });
    expect((await put(IN_PERSON, { mode: 'recommended' })).status).toBe(200);
  });
});

describe('an app of another account that this one may not open', () => {
  const decide = (over: Record<string, unknown>) => loadPolicyDecision(node.storage, node.config, ALICE, { capability: 'text', caller: 'owner', ...over });

  it('its declared models are not read for a call that names it (F-92d99a101c)', async () => {
    await bobsApp('members.html', { access: 'organism:8a4f0f52-3c0e-4a5e-9a52-0d8a3a1c7b11' });
    await bobsApp('hidden.html', { operatorHidden: true });
    for (const appId of ['bob/members.html', 'bob/hidden.html', 'bob/none.html']) {
      expect((await decide({ appId })).decision.allowed, appId).toBe('any');
    }
  });

  it('use kept: an app the account may open, and the restricted app itself calling, are held to what it declares', async () => {
    await bobsApp('public.html');
    await bobsApp('members2.html', { access: 'organism:8a4f0f52-3c0e-4a5e-9a52-0d8a3a1c7b11' });
    expect((await decide({ appId: 'bob/public.html' })).decision.allowed).toEqual(['openrouter:secret/model']);
    expect((await decide({ caller: 'app', verifiedApp: 'bob/members2.html' })).decision.allowed).toEqual(['openrouter:secret/model']);
  });

  it('the roles view shows it as it shows an app that does not exist (F-d478a751d8)', async () => {
    await bobsApp('plan.html', { access: 'organism:8a4f0f52-3c0e-4a5e-9a52-0d8a3a1c7b11' }, {});
    await bobsApp('shop.html', {}, {});
    const roles = { writer: { title: 'Writer', capabilities: { text: [{ provider: 'alpha' }] } } };
    const bindings = Object.fromEntries(['plan', 'nothing', 'shop'].map(f => [`bob/${f}.html#x`, 'writer']));
    await setRoles(node.storage, ALICE, { roles, bindings }, new Set(['alpha']), { kind: 'owner' });
    const { apps } = await aiRolesView(node.storage, node.config, ALICE);
    const gone = Object.fromEntries(apps.map(a => [a.app, a.gone]));
    expect(gone).toEqual({ 'bob/plan.html': true, 'bob/nothing.html': true, 'bob/shop.html': undefined });
  });
});

describe('the app names in a settings change (F-b684bcd262)', () => {
  /** Counts the database reads that resolve an app's name. */
  function lookups(): () => number {
    let n = 0;
    const real = node.storage.appFilenamesAmong.bind(node.storage);
    node.storage.appFilenamesAmong = (...args: Parameters<typeof real>) => { n++; return real(...args); };
    return () => n;
  }
  const many = (count: number, value: unknown) => Object.fromEntries(Array.from({ length: count }, (_, i) => [`alice/app${i}`, value]));

  it('a map past the limit is refused without a look at each name', async () => {
    const count = lookups();
    const policy = await call(IN_PERSON, 'PUT', '/v1/ai/policy', { policy: { ...POLICY, apps: many(1000, { allow: ['openrouter:one/model'] }) } });
    expect(policy).toMatchObject({ status: 400, code: 'AI_POLICY_INVALID', message: expect.stringContaining('at most 100 entries') });
    const bindings = Object.fromEntries(Object.keys(many(1000, '')).map(k => [`${k}#x`, 'writer']));
    const roles = await call(IN_PERSON, 'PUT', '/v1/ai/roles', { bindings });
    expect(roles).toMatchObject({ status: 400, code: 'AI_ROLES_INVALID', message: expect.stringContaining('200') });
    expect(count()).toBe(0);
    expect(await node.storage.getMemory(ALICE, POLICY_KEY)).toBeNull();
  });

  it('a caller that may not change the setting is refused before any look', async () => {
    const count = lookups();
    const app = { ...BOBS_APP, scopes: ['memory:write-reserved'] };
    const r = await call(app, 'PUT', '/v1/ai/policy', { policy: { ...POLICY, apps: many(5, { allow: ['openrouter:one/model'] }) } });
    expect({ status: r.status, code: r.code }).toEqual({ status: 403, code: 'OWNER_ONLY' });
    expect(count()).toBe(0);
  });

  it('use kept: an app named without .html is still found', async () => {
    await bobsApp('tool.html', {}, {});
    await call(IN_PERSON, 'PUT', '/v1/ai/policy', { policy: { ...POLICY, apps: { 'bob/tool': { allow: ['openrouter:one/model'] } } } });
    const read = await call(IN_PERSON, 'GET', '/v1/ai/policy');
    expect(Object.keys((read.data.policy as { apps: object }).apps)).toEqual(['bob/tool.html']);
  });
});
