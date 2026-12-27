/**
 * @file test/unit/agent-acts-on-account.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The two service rules behind the acts an agent does for its owner (security review, items
 *   E2.1 to E2.7), over in-memory SQLite. ownerActRefusal answers each kind of caller: the owner in
 *   person, their agent with and without the permission, the operator service's agent, an app, an
 *   outside app, the shared anonymous agent. setAgentPurchaseLimit holds the setter's own limit in each
 *   currency: at it, above it, with none, when it was lowered in between, and for the agent itself.
 * @usage cd aimeat && pnpm exec vitest run test/unit/agent-acts-on-account.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-25 — Initial (security review, items E2.1 to E2.7).
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import type { AgentRecord, Storage } from '../../src/storage/interface.js';
import type { AimeatConfig } from '../../src/config.js';

const NODE = 'node';
const SERVICE = `helpdesk#alice@${NODE}`;
vi.mock('../../src/services/operator-services-record/agent-check.js', () => ({
  isOperatorServiceAgent: async (_s: unknown, _c: unknown, gaii: string) => gaii === SERVICE,
}));

const { callerFromAuth } = await import('../../src/services/caller-context.js');
const { ownerActRefusal } = await import('../../src/services/permission/acts-for-owner.js');
const { setAgentPurchaseLimit } = await import('../../src/services/agent/purchase-limit.js');
const { readPurchaseLimit, setPurchaseLimit } = await import('../../src/commerce/agent-purchase-limit.js');

const ALICE = `alice@${NODE}`;
const config = { nodeId: NODE, baseUrl: 'https://node.test' } as unknown as AimeatConfig;
let storage: Storage;

const agent = (name: string, scopes: string[], owner = 'alice') =>
  callerFromAuth({ sub: `${name}#${owner}@${NODE}`, owner, roles: ['agent'], scopes }, NODE, storage);
const person = (owner = 'alice') => callerFromAuth({ sub: `${owner}@${NODE}`, owner, roles: ['owner'], scopes: [] }, NODE, storage);

async function makeAgent(name: string, owner = 'alice'): Promise<string> {
  const now = new Date(Date.now() - 1000).toISOString();
  const gaii = `${name}#${owner}@${NODE}`;
  await storage.createAgent({
    name, owner, gaii, capabilities: [], defaultScopes: [], publicKey: `pk-${name}`, trustScore: 50, morselBalance: 0, createdAt: now, lastSeen: now,
  } as AgentRecord);
  return gaii;
}

beforeEach(() => { storage = new SqliteStorage(':memory:') as unknown as Storage; });

describe('ownerActRefusal: who does the owner\'s act', () => {
  const ask = (caller: ReturnType<typeof agent>) =>
    ownerActRefusal({ storage, config }, caller, ['secrets:manage'], { what: 'Changing it' });

  it('lets the owner in person and their agent that holds the permission do it', async () => {
    expect(await ask(person())).toBeNull();
    expect(await ask(agent('keeper', ['secrets:manage']))).toBeNull();
  });
  it('names the missing permission to an agent without it, "*" included', async () => {
    for (const scopes of [[], ['memory:write'], ['*']]) {
      expect(await ask(agent('plain', scopes)), JSON.stringify(scopes))
        .toMatchObject({ status: 403, code: 'SCOPE_DENIED', details: { needed: ['secrets:manage'] } });
    }
  });
  it('asks for every word', async () => {
    const caller = agent('half', ['commerce:buy']);
    expect(await ownerActRefusal({ storage, config }, caller, ['commerce:buy', 'agent:permissions-add'], { what: 'Setting it' }))
      .toMatchObject({ code: 'SCOPE_DENIED', details: { needed: ['agent:permissions-add'] } });
  });
  it('refuses, whatever words they carry, the operator service\'s agent, an app, an outside app and the anonymous agent', async () => {
    const all = ['secrets:manage'];
    const others = {
      service: agent('helpdesk', all),
      app: callerFromAuth({ sub: ALICE, owner: 'alice', roles: ['app'], scopes: all }, NODE, storage),
      outside: callerFromAuth({ sub: `eco:desk#alice@${NODE}`, owner: 'alice', roles: ['ecosystem'], scopes: all }, NODE, storage),
      anonymous: callerFromAuth({ sub: `anonymous@${NODE}`, owner: 'anonymous', roles: ['anonymous'], scopes: all, anonymous: true }, NODE, storage),
    };
    for (const [who, caller] of Object.entries(others)) {
      expect(await ask(caller), who).toMatchObject({ status: 403, code: 'ACCESS_DENIED' });
    }
  });
});

describe('setAgentPurchaseLimit: an agent passes on at most its own limit', () => {
  const WORDS = ['commerce:buy', 'agent:permissions-add'];
  let lead = '';
  let buyer = '';
  const set = (caller: ReturnType<typeof agent>, name: string, currency: string, perDay: number | null) =>
    setAgentPurchaseLimit({ storage, config }, caller, name, { currency, per_day: perDay });
  const limits = () => readPurchaseLimit(storage, ALICE, buyer);

  beforeEach(async () => {
    lead = await makeAgent('lead');
    buyer = await makeAgent('buyer');
    await setPurchaseLimit(storage, ALICE, lead, 'EUR', 20_000_000);
  });

  it('sets one at its own limit, lowers it and removes it', async () => {
    expect(await set(agent('lead', WORDS), 'buyer', 'EUR', 20)).toMatchObject({ ok: true });
    expect(await limits()).toEqual({ EUR: 20_000_000 });
    expect(await set(agent('lead', WORDS), 'buyer', 'EUR', 5)).toMatchObject({ ok: true });
    expect(await limits()).toEqual({ EUR: 5_000_000 });
    expect(await set(agent('lead', WORDS), 'buyer', 'EUR', null)).toMatchObject({ ok: true });
    expect(await limits()).toEqual({});
  });
  it('is refused above it, and in a currency it has no limit in, and nothing changes', async () => {
    expect(await set(agent('lead', WORDS), 'buyer', 'EUR', 20.01))
      .toMatchObject({ ok: false, status: 403, code: 'PURCHASE_LIMIT_ABOVE_OWN', details: { currency: 'EUR', own_per_day: 20 } });
    expect(await set(agent('lead', WORDS), 'buyer', 'USD', 0))
      .toMatchObject({ ok: false, status: 403, code: 'PURCHASE_LIMIT_ABOVE_OWN', details: { currency: 'USD', own_per_day: null } });
    expect(await limits()).toEqual({});
  });
  it('reads its own limit at the write: one lowered at the same moment binds, or the higher write came first', async () => {
    const [lowered, given] = await Promise.all([
      setPurchaseLimit(storage, ALICE, lead, 'EUR', 1_000_000),
      set(agent('lead', WORDS), 'buyer', 'EUR', 20),
    ]);
    expect('limits' in lowered).toBe(true);
    expect((await readPurchaseLimit(storage, ALICE, lead)).EUR).toBe(1_000_000);
    expect(await limits()).toEqual(given.ok ? { EUR: 20_000_000 } : {});
    expect(await set(agent('lead', WORDS), 'buyer', 'EUR', 20)).toMatchObject({ ok: false, code: 'PURCHASE_LIMIT_ABOVE_OWN' });
  });
  it('never sets its own; account:security stands in for the owner and does, as before', async () => {
    expect(await set(agent('lead', WORDS), 'lead', 'EUR', 5)).toMatchObject({ ok: false, status: 403, code: 'ACCESS_DENIED' });
    expect(await readPurchaseLimit(storage, ALICE, lead)).toEqual({ EUR: 20_000_000 });
    expect(await set(agent('lead', ['account:security']), 'lead', 'EUR', 5)).toMatchObject({ ok: true });
    expect(await readPurchaseLimit(storage, ALICE, lead)).toEqual({ EUR: 5_000_000 });
  });
  it('answers another owner\'s agent as if there were no such agent', async () => {
    expect(await set(agent('lead', WORDS, 'bob'), buyer, 'EUR', 1)).toMatchObject({ ok: false, status: 404, code: 'AGENT_NOT_FOUND' });
    expect(await limits()).toEqual({});
  });
  it('the owner in person sets any amount', async () => {
    expect(await set(person(), 'buyer', 'USD', 500)).toMatchObject({ ok: true });
    expect(await limits()).toEqual({ USD: 500_000_000 });
  });
});
