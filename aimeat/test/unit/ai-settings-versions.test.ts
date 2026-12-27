/**
 * @file test/unit/ai-settings-versions.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Two writes of one AI setting (security review portion 31):
 *   - a change of the routing, the roles or a provider's model is written on the record as it is
 *     stored, so what another write changed in it meanwhile stays (F-98aa5d23ed, F-b65fcaf941,
 *     F-6fd820fed0), and saves side by side do not pass the limit of 20 providers (F-0e9d23d4d1);
 *   - an agent's confirmed proposal does not replace what the owner changed after it: the answer is a
 *     new proposal that says so, and the owner's own change always applies (F-f37e6fda39);
 *   - a new model on a capability that is switched off leaves it off, and the proposal says so.
 * @usage cd aimeat && pnpm exec vitest run test/unit/ai-settings-versions.test.ts
 * @version-history
 *   v1.4.0 — 2026-12-24 — A raise by an agent asks for agent:permissions-add in place of the person
 *     (security review, item 50.5e; Jouni, 2026-12-24); the caller answers has().
 *   v1.3.0 — 2026-12-22 — The two orders of two clearance changes are each forced: which write came first was
 *     left to chance, and the test was red when the lower one did. An empty text and none are one value.
 *   v1.2.0 — 2026-12-22 — Two confirmed changes of one field of an agent side by side: one applies. A save
 *     of a setting as it was does not refuse a proposal, for every kind of proposal.
 *   v1.1.0 — 2026-12-22 — aimeat_operator_agent_configure among the settings an agent proposes; a list the
 *     model rules proposal does not name stays.
 *   v1.0.0 — 2026-12-22 — Initial (security review portion 31, FX2).
 */
import { describe, it, expect, afterEach, beforeAll, beforeEach } from 'vitest';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import type { MemoryRecord, Storage } from '../../src/storage/interface.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import { setThisNodeId } from '../../src/utils/gaii.js';
import { generateKeyPair } from '../../src/auth/keypair.js';
import { getNodeCryptoKeys, initNodeKeys } from '../../src/auth/jwt.js';
import { initConfirmTokenKeys } from '../../src/services/operator-record/confirm.js';
import { readOwnerAiPolicy, setOwnerAiPolicy } from '../../src/services/ai/policy-store.js';
import { setOwnerGenRules } from '../../src/services/ai/gen-rules-store.js';
import { readOwnerGenRulesRecord } from '../../src/services/ai-provenance/arrival-rules.js';
import { agentRoutingKey, readRouting, ROUTING_KEY, setRouting } from '../../src/services/ai/routing.js';
import { readRoles, ROLES_KEY, setRoles } from '../../src/services/ai/roles.js';
import { PROVIDER_PREFIX } from '../../src/services/ai/providers.js';
import { setProviderModel } from '../../src/services/ai/provider-model.js';
import { providersForOwner, putOwnerAiProvider } from '../../src/services/ai/provider-store.js';
import { operatorAiConfig } from '../../src/services/operator-ai/operator-ai-config.js';
import { operatorAgentConfigure } from '../../src/services/agent/operator-configure.js';
import type { CallerContext } from '../../src/services/caller-context.js';

const NODE = 'node-test';
const ALICE = `alice@${NODE}`;
const CLAUDE = `claude#${ALICE}`;
const KNOWN = new Set(['alpha', 'beta']);
const owner = { kind: 'owner' } as const;
const agent = (confirmToken?: string) => ({ kind: 'agent', principal: CLAUDE, ...(confirmToken ? { confirmToken } : {}) }) as const;
let storage: Storage;
let config: AimeatConfig;

beforeAll(async () => {
  setThisNodeId(NODE);
  const keys = await generateKeyPair();
  await initNodeKeys(keys.publicKey, keys.privateKey);
  const crypto = getNodeCryptoKeys();
  initConfirmTokenKeys(crypto.privateKey, crypto.publicKey);
});
beforeEach(async () => {
  storage = new SqliteStorage(':memory:') as unknown as Storage;
  config = { ...loadConfig().config, nodeId: NODE, baseUrl: 'https://node.test', aiProviderAllowlist: [], openrouterInstanceKey: '', aiGenRules: '' } as AimeatConfig;
});

/** The same storage, on which `other` writes right before the first write of `key`. */
let meanwhile: { key: string; ran: boolean } | null = null;
afterEach(() => {
  const m = meanwhile;
  meanwhile = null;
  if (m) expect(m.ran, `the other write of ${m.key} ran`).toBe(true);
});
function writtenMeanwhile(key: string, other: () => Promise<unknown>): Storage {
  const m: { key: string; ran: boolean } = { key, ran: false };
  meanwhile = m;
  return new Proxy(storage, {
    get(target, prop) {
      const v = Reflect.get(target, prop) as unknown;
      if (typeof v !== 'function') return v;
      return async (...args: unknown[]) => {
        if (['setMemory', 'setMemoryIfVersion', 'createMemoryIfAbsent'].includes(String(prop)) && (args[0] as MemoryRecord).key === key && !m.ran) {
          m.ran = true;
          await other();
        }
        return (v as (...a: unknown[]) => unknown).apply(target, args);
      };
    },
  });
}

const alpha = (over: Record<string, unknown> = {}) => ({
  title: 'Alpha', type: 'openai-compatible', baseUrl: 'https://alpha.test/v1', auth: { type: 'key' },
  capabilities: { text: { enabled: true, pool: true, model: 'one' }, vision: { enabled: true, pool: true, model: 'eye' } }, ...over,
});
const stored = async () => (await providersForOwner(storage, config, ALICE)).owner.find(p => p.id === 'alpha')!;

describe('a setting written on the record as it is stored', () => {
  it('routing: a rule another write set meanwhile stays (F-98aa5d23ed)', async () => {
    await setRouting(storage, ALICE, { rules: { maxAttempts: 2 } }, KNOWN, owner);
    const s = writtenMeanwhile(ROUTING_KEY, () => setRouting(storage, ALICE, { rules: { fallbackMayLeaveMachine: false, maxCostPerCallUsd: 0.5 } }, KNOWN, owner));
    await setRouting(s, ALICE, { defaults: { text: ['beta'] } }, KNOWN, owner);
    const { owner: r } = await readRouting(storage, ALICE);
    expect(r.defaults.text).toEqual(['beta']);
    expect(r.rules).toMatchObject({ maxAttempts: 2, fallbackMayLeaveMachine: false, maxCostPerCallUsd: 0.5 });
  });

  it('routing: an agent\'s own record too', async () => {
    await setRouting(storage, ALICE, { agent: 'scout', defaults: { text: ['alpha'] } }, KNOWN, owner);
    const s = writtenMeanwhile(agentRoutingKey('scout'), () => setRouting(storage, ALICE, { agent: 'scout', model: 'vendor/model' }, KNOWN, owner));
    await setRouting(s, ALICE, { agent: 'scout', defaults: { text: ['beta'] } }, KNOWN, owner);
    expect(await readRouting(storage, ALICE, 'scout')).toMatchObject({ agent: { text: ['beta'] }, agentModel: 'vendor/model' });
  });

  it('roles: a role another write set meanwhile stays (F-b65fcaf941)', async () => {
    const role = (title: string, extra: Record<string, unknown> = {}) => ({ title, capabilities: { text: [{ provider: 'alpha' }] }, ...extra });
    await setRoles(storage, ALICE, { roles: { writer: role('Writer') } }, KNOWN, owner);
    const s = writtenMeanwhile(ROLES_KEY, () => setRoles(storage, ALICE, { roles: { writer: role('Writer', { local: true }) } }, KNOWN, owner));
    await setRoles(s, ALICE, { roles: { reader: role('Reader') } }, KNOWN, owner);
    const { roles } = await readRoles(storage, ALICE);
    expect(Object.keys(roles).sort()).toEqual(['reader', 'writer']);
    expect(roles.writer.local).toBe(true);
  });

  it('a provider\'s model: the address and a capability the owner changed meanwhile stay (F-6fd820fed0)', async () => {
    await putOwnerAiProvider(storage, config, ALICE, 'alpha', alpha());
    const s = writtenMeanwhile(`${PROVIDER_PREFIX}alpha`, () => putOwnerAiProvider(storage, config, ALICE, 'alpha', alpha({
      baseUrl: 'https://beta.test/v1',
      capabilities: { text: { enabled: true, pool: true, model: 'one' }, vision: { enabled: false, model: 'eye' } },
    })));
    expect(await setProviderModel(s, config, ALICE, { provider: 'alpha', model: 'two' }, owner)).toMatchObject({ mode: 'applied' });
    const p = await stored();
    expect(p.baseUrl).toBe('https://beta.test/v1');
    expect(p.capabilities.vision?.enabled).toBe(false);
    expect(p.capabilities.text?.model).toBe('two');
  });

  it('30 new providers saved side by side: the account holds at most 20 (F-0e9d23d4d1)', async () => {
    const saves = await Promise.allSettled(Array.from({ length: 30 }, (_, i) => putOwnerAiProvider(storage, config, ALICE, `p${i}`, alpha())));
    const held = (await providersForOwner(storage, config, ALICE)).owner.length;
    expect(held).toBeLessThanOrEqual(20);
    expect(saves.filter(r => r.status === 'fulfilled')).toHaveLength(held);
    for (const r of saves) if (r.status === 'rejected') expect(r.reason).toMatchObject({ code: 'TOO_MANY_PROVIDERS', status: 409 });
  });

  it('use kept: 20 providers one after another, and a saved one is changed at the limit', async () => {
    for (let i = 0; i < 20; i++) await putOwnerAiProvider(storage, config, ALICE, `p${i}`, alpha());
    await putOwnerAiProvider(storage, config, ALICE, 'p3', alpha({ title: 'Third' }));
    await expect(putOwnerAiProvider(storage, config, ALICE, 'p20', alpha())).rejects.toMatchObject({ code: 'TOO_MANY_PROVIDERS' });
    const { owner: held } = await providersForOwner(storage, config, ALICE);
    expect(held).toHaveLength(20);
    expect(held.find(p => p.id === 'p3')?.title).toBe('Third');
  });
});

/** Each setting an agent proposes: the agent's change, the owner's change after it, and what is read. */
type Answer = { mode: string; confirm_token?: string; refused?: { code: string; message: string } };
const CASES: { name: string; before: () => Promise<unknown>; again?: () => Promise<unknown>; propose: (token?: string) => Promise<unknown>; owners: () => Promise<unknown>; read: () => Promise<unknown>; mine: unknown; theirs: unknown }[] = [
  {
    name: 'the model rules',
    before: () => setOwnerAiPolicy(storage, ALICE, { mode: 'open' }, owner),
    propose: t => setOwnerAiPolicy(storage, ALICE, { mode: 'custom', allow: ['openai:big'] }, agent(t)),
    owners: () => setOwnerAiPolicy(storage, ALICE, { mode: 'custom', allow: ['openai:small'], agents: { scout: { allow: ['openai:small'] } } }, owner),
    read: async () => { const p = await readOwnerAiPolicy(storage, ALICE); return { allow: p.allow, scout: p.agents?.scout?.allow ?? null }; },
    // The agent's change names no list for a single agent, so scout's list stays when it applies.
    mine: { allow: ['openai:small'], scout: ['openai:small'] }, theirs: { allow: ['openai:big'], scout: ['openai:small'] },
  },
  {
    name: 'an agent (aimeat_operator_agent_configure)',
    before: async () => {
      const at = new Date().toISOString();
      await storage.createAgent({
        name: 'scout', owner: 'alice', gaii: `scout#${ALICE}`, publicKey: 'pk', trustScore: 50, morselBalance: 0, capabilities: [],
        description: 'Reads maps', defaultScopes: ['memory:read', 'ai:use'], createdAt: at, lastSeen: at,
      } as never);
    },
    again: () => storage.updateAgent(`scout#${ALICE}`, { description: 'Reads maps', defaultScopes: ['memory:read', 'ai:use'], lastSeen: new Date().toISOString() }),
    propose: t => configureScout({ description: 'Writes poems', scopes: ['memory:read'] }, t),
    owners: () => storage.updateAgent(`scout#${ALICE}`, { description: 'Reads the news' }),
    read: async () => { const a = await storage.getAgent(`scout#${ALICE}`); return { description: a?.description, scopes: a?.defaultScopes }; },
    mine: { description: 'Reads the news', scopes: ['memory:read', 'ai:use'] }, theirs: { description: 'Writes poems', scopes: ['memory:read'] },
  },
  {
    name: 'the generation rules',
    before: () => setOwnerGenRules(storage, config, ALICE, { rules: { 'people-artistic': true } }, owner),
    propose: t => setOwnerGenRules(storage, config, ALICE, { exceptions: [{ rule: 'people-artistic', agent: 'scout', reason: 'maps' }] }, agent(t)),
    owners: () => setOwnerGenRules(storage, config, ALICE, { exceptions: [{ rule: 'people-artistic', agent: 'painter', reason: 'portraits' }] }, owner),
    read: async () => (await readOwnerGenRulesRecord(storage, ALICE)).exceptions.map(e => e.agent),
    mine: ['painter'], theirs: ['scout'],
  },
  {
    name: 'the routing',
    before: () => setRouting(storage, ALICE, { rules: { maxCostPerCallUsd: 1 } }, KNOWN, owner),
    propose: t => setRouting(storage, ALICE, { rules: { maxCostPerCallUsd: 5 } }, KNOWN, agent(t)),
    owners: () => setRouting(storage, ALICE, { rules: { maxCostPerCallUsd: 0.1 } }, KNOWN, owner),
    read: async () => (await readRouting(storage, ALICE)).owner.rules.maxCostPerCallUsd,
    mine: 0.1, theirs: 5,
  },
  {
    name: 'a role',
    before: () => setRoles(storage, ALICE, { roles: { writer: { title: 'Writer', capabilities: { text: [{ provider: 'alpha' }] } } } }, KNOWN, owner),
    propose: t => setRoles(storage, ALICE, { roles: { writer: { title: 'Writer', capabilities: { text: [{ provider: 'beta' }] } } } }, KNOWN, agent(t)),
    owners: () => setRoles(storage, ALICE, { roles: { writer: { title: 'Writer', capabilities: { text: [{ provider: 'alpha' }] }, local: true } } }, KNOWN, owner),
    read: async () => (await readRoles(storage, ALICE)).roles.writer.capabilities.text,
    mine: [{ provider: 'alpha' }], theirs: [{ provider: 'beta' }],
  },
  {
    name: 'a provider\'s model',
    before: () => putOwnerAiProvider(storage, config, ALICE, 'alpha', alpha()),
    propose: t => setProviderModel(storage, config, ALICE, { provider: 'alpha', model: 'two' }, agent(t)),
    owners: () => setProviderModel(storage, config, ALICE, { provider: 'alpha', model: 'three' }, owner),
    read: async () => (await stored()).capabilities.text?.model,
    mine: 'three', theirs: 'two',
  },
  {
    name: 'the budget (aimeat_operator_ai_config)',
    before: () => budget(1, true),
    propose: t => budget(9, false, t),
    owners: () => budget(2, true),
    read: async () => ((await storage.getMemory(ALICE, 'openrouter.settings'))?.value as { daily_budget_usd?: number }).daily_budget_usd,
    mine: 2, theirs: 9,
  },
];

/** A change of the agent scout by its owner's agent claude, over MCP. */
async function configureScout(change: Record<string, unknown>, token?: string, by = CLAUDE): Promise<unknown> {
  const scopes = ['agent:permissions', 'agent:write'];
  const caller = { principal: by, kind: 'agent', owner: 'alice', ownerGhii: ALICE, scopes, has: (w: string) => scopes.includes(w), inPerson: false } as unknown as CallerContext;
  const r = await operatorAgentConfigure({ storage, config }, { agentGaii: by, callerOwner: 'alice', caller: () => caller },
    { agent_name: 'scout', ...change, ...(token ? { confirm_token: token } : {}) });
  if (!r.ok) throw new Error(`${r.code} ${r.message}`);
  return r.data;
}

/** From here on a write of the clearance `later` waits until a write of `first` is done. */
function writeClearanceAfter(later: string, first: string): void {
  const write = storage.updateAgentProfileIf.bind(storage);
  let firstDone = (): void => undefined;
  const done = new Promise<void>(r => { firstDone = r; });
  storage.updateAgentProfileIf = async (gaii, shown, set) => {
    if (set.clearance === later) await done;
    const wrote = await write(gaii, shown, set);
    if (set.clearance === first) firstDone();
    return wrote;
  };
}

/** The daily budget: written by the owner, or proposed and confirmed by their agent. */
async function budget(usd: number, byOwner: boolean, token?: string): Promise<unknown> {
  if (byOwner) {
    const rec = await storage.getMemory(ALICE, 'openrouter.settings');
    const now = new Date().toISOString();
    return storage.setMemory({
      key: 'openrouter.settings', ownerGaii: ALICE, value: { ...(rec?.value as object | undefined), daily_budget_usd: usd }, visibility: 'private',
      tags: ['openrouter'], ttlHours: null, version: (rec?.version ?? 0) + 1, createdAt: now, updatedAt: now,
    } as MemoryRecord);
  }
  const scopes = ['memory:write-reserved', 'memory:write-as-owner'];
  const r = await operatorAiConfig({ storage, config },
    { agentGaii: CLAUDE, ownerName: 'alice', scopes, principalView: { principal: CLAUDE, owner: 'alice', roles: ['agent'], scopes } },
    { daily_budget_usd: usd, pipeline: 'test', ...(token ? { confirm_token: token } : {}) });
  if (!r.ok) throw new Error(`${r.code} ${r.message}`);
  return r.data;
}

describe('an agent\'s confirmed proposal and the owner\'s later change (F-f37e6fda39)', () => {
  for (const c of CASES) {
    it(`${c.name}: the owner's change stays, and the answer is a new proposal that applies when confirmed`, async () => {
      await c.before();
      const first = await c.propose() as Answer;
      expect(first.mode).toBe('proposal');
      await c.owners();
      const answer = await c.propose(first.confirm_token) as Answer;
      expect(await c.read()).toEqual(c.mine);
      expect(answer.mode).toBe('proposal');
      expect(answer.refused?.code).toBe('CHANGED_SINCE_PROPOSAL');
      expect(answer.refused?.message).toContain('Nothing was changed.');
      const applied = await c.propose(answer.confirm_token) as Answer;
      expect(applied.mode).toBe('applied');
      expect(await c.read()).toEqual(c.theirs);
    });

    it(`use kept, ${c.name}: confirmed with nothing changed in between, it applies`, async () => {
      await c.before();
      const first = await c.propose() as Answer;
      expect(first.refused).toBeUndefined();
      const applied = await c.propose(first.confirm_token) as Answer;
      expect(applied.mode).toBe('applied');
      expect(await c.read()).not.toEqual(c.mine);
    });
  }

  for (const c of CASES) {
    it(`use kept, ${c.name}: saved again as it was, it does not refuse the proposal`, async () => {
      await c.before();
      const first = await c.propose() as Answer;
      // A later time, so a stored time of the save differs from the one before it.
      await new Promise(r => setTimeout(r, 5));
      await (c.again ?? c.before)();
      expect(await c.propose(first.confirm_token) as Answer).toMatchObject({ mode: 'applied' });
      expect(await c.read()).not.toEqual(c.mine);
    });
  }

  it('use kept: an app\'s role connected again to the same role does not refuse the proposal', async () => {
    const roles = { writer: { title: 'Writer', capabilities: { text: [{ provider: 'alpha' }] } }, reader: { title: 'Reader', capabilities: { text: [{ provider: 'beta' }] } } };
    const bind = (role: string) => ({ bindings: { 'bob/tool.html#summarizer': role } });
    await setRoles(storage, ALICE, { roles, ...bind('writer') }, KNOWN, owner);
    const p = await setRoles(storage, ALICE, bind('reader'), KNOWN, agent()) as Answer;
    await new Promise(r => setTimeout(r, 5));
    await setRoles(storage, ALICE, bind('writer'), KNOWN, owner);
    expect(await setRoles(storage, ALICE, bind('reader'), KNOWN, agent(p.confirm_token))).toMatchObject({ mode: 'applied' });
    expect((await readRoles(storage, ALICE)).bindings['bob/tool.html#summarizer'].role).toBe('reader');
  });

  /** Two agents of the owner each confirm a change of the agent scout's same field at the same moment. */
  const CODEX = `codex#${ALICE}`;
  for (const [field, a, b] of [
    ['description', 'Writes poems', 'Writes letters'], ['display_name', 'Poet', 'Clerk'], ['mode', 'autonomous', 'task-runner'],
    ['tags', ['poems'], ['letters']], ['clearance', 'sisainen', 'julkinen'],
  ] as const) {
    it(`two confirmed changes of an agent's ${field} side by side: one is applied, the other is a new proposal`, async () => {
      await CASES.find(c => c.name.startsWith('an agent '))!.before();
      const one = await configureScout({ [field]: a }) as Answer;
      const two = await configureScout({ [field]: b }, undefined, CODEX) as Answer;
      // An agent without agent:permissions-add only lowers a clearance, so the higher one is written
      // first here; the other order is the next test.
      if (field === 'clearance') writeClearanceAfter('julkinen', 'sisainen');
      const answers = await Promise.all([
        configureScout({ [field]: a }, one.confirm_token), configureScout({ [field]: b }, two.confirm_token, CODEX),
      ]) as (Answer & { current?: Record<string, unknown> })[];
      expect(answers.map(x => x.mode).sort()).toEqual(['applied', 'proposal']);
      const refused = answers.findIndex(x => x.mode === 'proposal');
      expect(answers[refused].refused?.code).toBe('CHANGED_SINCE_PROPOSAL');
      const applied = refused === 0 ? b : a;
      expect(answers[refused].current?.[field]).toEqual(applied);
      const now = await storage.getAgent(`scout#${ALICE}`) as unknown as Record<string, unknown>;
      expect(now[{ display_name: 'displayName', scopes: 'defaultScopes' }[field as string] ?? field]).toEqual(applied);
    });
  }

  it('two confirmed changes of an agent\'s clearance, the lower one written first: the higher one is a raise now, and it is refused', async () => {
    await CASES.find(c => c.name.startsWith('an agent '))!.before();
    const higher = await configureScout({ clearance: 'sisainen' }) as Answer;
    const lower = await configureScout({ clearance: 'julkinen' }, undefined, CODEX) as Answer;
    writeClearanceAfter('sisainen', 'julkinen');
    const [refused, applied] = await Promise.all([
      configureScout({ clearance: 'sisainen' }, higher.confirm_token).then(() => 'answered', e => String((e as Error).message)),
      configureScout({ clearance: 'julkinen' }, lower.confirm_token, CODEX) as Promise<Answer>,
    ]);
    expect(applied.mode).toBe('applied');
    expect(refused).toMatch(/^SCOPE_DENIED .*agent:permissions-add/);
    expect((await storage.getAgent(`scout#${ALICE}`))?.clearance).toBe('julkinen');
  });

  it('two confirmed changes of an agent\'s permissions side by side: one list is stored, and the other is refused', async () => {
    await CASES.find(c => c.name.startsWith('an agent '))!.before();
    const lists = { [CLAUDE]: ['memory:read'], [CODEX]: ['ai:use'] };
    const tokens = await Promise.all(Object.entries(lists).map(async ([by, scopes]) => ((await configureScout({ scopes }, undefined, by)) as Answer).confirm_token));
    // The list left is narrower than the other agent's, so its change is an addition now: refused as one.
    const answers = await Promise.all(Object.entries(lists).map(([by, scopes], i) =>
      configureScout({ scopes }, tokens[i], by).then(r => (r as Answer).mode, e => String((e as Error).message))));
    expect(answers.filter(x => x === 'applied')).toHaveLength(1);
    expect(answers.find(x => x !== 'applied')).toContain('SCOPE_ADDITION_REFUSED');
    expect((await storage.getAgent(`scout#${ALICE}`))?.defaultScopes).toEqual(Object.values(lists)[answers.indexOf('applied')]);
  });

  it('use kept: two confirmed changes of different fields of one agent side by side both apply', async () => {
    await CASES.find(c => c.name.startsWith('an agent '))!.before();
    const one = await configureScout({ description: 'Writes poems', scopes: ['memory:read'] }) as Answer;
    const two = await configureScout({ tags: ['poems'], clearance: 'sisainen' }, undefined, CODEX) as Answer;
    const answers = await Promise.all([
      configureScout({ description: 'Writes poems', scopes: ['memory:read'] }, one.confirm_token),
      configureScout({ tags: ['poems'], clearance: 'sisainen' }, two.confirm_token, CODEX),
    ]) as Answer[];
    expect(answers.map(x => x.mode)).toEqual(['applied', 'applied']);
    expect(await storage.getAgent(`scout#${ALICE}`)).toMatchObject({ description: 'Writes poems', defaultScopes: ['memory:read'], tags: ['poems'], clearance: 'sisainen' });
  });

  it('use kept: a change of a field of the agent that the proposal does not name does not refuse it', async () => {
    await CASES.find(c => c.name.startsWith('an agent '))!.before();
    const p = await configureScout({ description: 'Writes poems' }) as Answer;
    await storage.updateAgent(`scout#${ALICE}`, { displayName: 'Scout', tags: ['maps'] });
    expect(await configureScout({ description: 'Writes poems' }, p.confirm_token)).toMatchObject({ mode: 'applied' });
    expect(await storage.getAgent(`scout#${ALICE}`)).toMatchObject({ description: 'Writes poems', displayName: 'Scout', tags: ['maps'] });
  });

  for (const [field, column] of [['description', 'description'], ['display_name', 'displayName']] as const) {
    it(`an empty ${field} and none are one value: a change after an emptied one applies, and nothing else is proposed for it`, async () => {
      await CASES.find(c => c.name.startsWith('an agent '))!.before();
      const change = async (value: string): Promise<Answer> => {
        const p = await configureScout({ [field]: value }) as Answer;
        return p.confirm_token ? await configureScout({ [field]: value }, p.confirm_token) as Answer : p;
      };
      const stored = async () => (await storage.getAgent(`scout#${ALICE}`) as unknown as Record<string, unknown>)[column] || null;
      expect(await change('First')).toMatchObject({ mode: 'applied' });
      expect(await change('')).toMatchObject({ mode: 'applied' });
      expect(await stored()).toBeNull();
      // Emptied again: nothing to apply.
      expect(await configureScout({ [field]: '' })).toMatchObject({ diff: {} });
      expect(await change('Second')).toMatchObject({ mode: 'applied' });
      expect(await stored()).toBe('Second');
      // Emptied by one write and set to none by another between the proposal and the confirmation: no change.
      await storage.updateAgent(`scout#${ALICE}`, { [column]: '' });
      const p = await configureScout({ [field]: 'Third' }) as Answer;
      await storage.updateAgentProfileIf(`scout#${ALICE}`, {}, { [column]: null });
      expect(await configureScout({ [field]: 'Third' }, p.confirm_token)).toMatchObject({ mode: 'applied' });
      expect(await stored()).toBe('Third');
    });
  }

  it('use kept: a change of another part of the setting does not refuse the proposal', async () => {
    await setRouting(storage, ALICE, { rules: { maxAttempts: 2 } }, KNOWN, owner);
    const p = await setRouting(storage, ALICE, { defaults: { text: ['beta'] } }, KNOWN, agent()) as Answer;
    await setRouting(storage, ALICE, { rules: { maxAttempts: 4 } }, KNOWN, owner);
    expect(await setRouting(storage, ALICE, { defaults: { text: ['beta'] } }, KNOWN, agent(p.confirm_token))).toMatchObject({ mode: 'applied' });
    expect((await readRouting(storage, ALICE)).owner).toMatchObject({ defaults: { text: ['beta'] }, rules: { maxAttempts: 4 } });
  });
});

describe('a new model on a capability that is switched off', () => {
  const off = () => alpha({ capabilities: { text: { enabled: true, pool: true, model: 'one' }, vision: { enabled: false, model: 'eye', pool: false } } });

  it('stays off, and the proposal and the answer say so', async () => {
    await putOwnerAiProvider(storage, config, ALICE, 'alpha', off());
    const change = { provider: 'alpha', capability: 'vision', model: 'eye-2' };
    const p = await setProviderModel(storage, config, ALICE, change, agent());
    expect(p).toMatchObject({ mode: 'proposal', capability_state: { current: 'off', after: 'off' } });
    expect(p.warnings.join(' ')).toContain('vision is switched off on this provider and stays off');
    expect(await setProviderModel(storage, config, ALICE, change, agent((p as Answer).confirm_token))).toMatchObject({ mode: 'applied' });
    expect((await stored()).capabilities.vision).toMatchObject({ enabled: false, model: 'eye-2' });
  });

  it('use kept: on stays on, and one that was not set up is switched on, which the proposal says', async () => {
    await putOwnerAiProvider(storage, config, ALICE, 'alpha', alpha());
    expect(await setProviderModel(storage, config, ALICE, { provider: 'alpha', model: 'two' }, owner))
      .toMatchObject({ mode: 'applied', capability_state: { current: 'on', after: 'on' } });
    const p = await setProviderModel(storage, config, ALICE, { provider: 'alpha', capability: 'image', model: 'paint' }, agent());
    expect(p).toMatchObject({ capability_state: { current: 'not set up', after: 'on' } });
    expect(p.warnings.join(' ')).toContain('image is not set up on this provider yet. This change switches it on.');
    await setProviderModel(storage, config, ALICE, { provider: 'alpha', capability: 'image', model: 'paint' }, owner);
    expect((await stored()).capabilities).toMatchObject({ text: { enabled: true, model: 'two' }, image: { enabled: true, model: 'paint' } });
  });
});
