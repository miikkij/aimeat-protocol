/**
 * @file test/unit/agent-purchase-limit-new-agent.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A daily purchase limit is given to one agent (security review portion 34, F-8d8224d48c): a new
 *   agent under a removed agent's name starts with none, what the removed one bought keeps renewing under
 *   its limit, an agent that stays keeps its limit, and the anti-money-laundering report counts the agents
 *   that may spend.
 * @usage cd aimeat && pnpm exec vitest run test/unit/agent-purchase-limit-new-agent.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-23 — Initial (security review portion 34).
 */
import { describe, it, expect, beforeEach } from 'vitest';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import type { AgentRecord } from '../../src/storage/interface.js';
import type { AimeatConfig } from '../../src/config.js';
import { agentPurchaseRefusal, LIMITS_KEY, readPurchaseLimit, reserveAgentPurchase, setPurchaseLimit } from '../../src/commerce/agent-purchase-limit.js';
import { gatherAmlFacts } from '../../src/services/aml/internal/findings.js';

const OWNER = 'alice@test-node';
const AGENT = 'shopper#alice@test-node';
const OTHER = 'reader#alice@test-node';
const config = { baseUrl: 'http://localhost', nodeId: 'test-node', amlMode: 'off' } as unknown as AimeatConfig;
const caller = { sub: AGENT, roles: ['agent'] };
const spend = (total: number, more: { boughtAt?: string; currency?: string } = {}) => ({ buyerGhii: OWNER, currency: 'EUR', total, ...more });

let storage: SqliteStorage;
const makeAgent = (gaii: string) => storage.createAgent({
  name: gaii.split('#')[0]!, owner: 'alice', gaii, capabilities: [], defaultScopes: [], publicKey: 'pk', trustScore: 50, morselBalance: 0,
  createdAt: new Date().toISOString(), lastSeen: new Date().toISOString(),
} as AgentRecord);
const later = () => new Promise(r => setTimeout(r, 5));
/** The agent is removed, and the owner makes another one with the same name. */
async function replaceAgent(): Promise<void> {
  await later();
  await storage.deleteAgent(AGENT);
  await makeAgent(AGENT);
  await later();
}
const codeOf = async (out: Promise<{ code: string } | null>) => (await out)?.code ?? 'ok';

beforeEach(async () => {
  storage = new SqliteStorage(':memory:');
  await storage.createOwner({ name: 'alice', displayName: 'alice', publicKey: 'pk', roles: ['owner'], createdAt: new Date().toISOString() } as never);
  await makeAgent(AGENT);
  await makeAgent(OTHER);
  await later();
  await setPurchaseLimit(storage, OWNER, AGENT, 'EUR', 10_000_000);
});

describe('a new agent under a removed agent\'s name', () => {
  it('ATTACK: spends nothing until the owner gives it a limit', async () => {
    await replaceAgent();
    expect(await readPurchaseLimit(storage, OWNER, AGENT)).toEqual({});
    expect(await codeOf(agentPurchaseRefusal(storage, config, spend(1_000_000), caller))).toBe('PURCHASE_LIMIT_NOT_SET');
    expect(await codeOf(reserveAgentPurchase(storage, config, spend(1_000_000), caller))).toBe('PURCHASE_LIMIT_NOT_SET');
  });

  it('has only the limits the owner gives it, in the currency they name', async () => {
    await replaceAgent();
    await setPurchaseLimit(storage, OWNER, AGENT, 'USD', 5_000_000);
    expect(await readPurchaseLimit(storage, OWNER, AGENT)).toEqual({ USD: 5_000_000 });
    expect(await codeOf(reserveAgentPurchase(storage, config, spend(1_000_000, { currency: 'USD' }), caller))).toBe('ok');
    expect(await codeOf(reserveAgentPurchase(storage, config, spend(1_000_000), caller))).toBe('PURCHASE_LIMIT_NOT_SET');
  });

  it('what the removed agent bought renews under its limit: with no agent, with the new one, and after that one got a limit', async () => {
    const boughtAt = new Date().toISOString();
    const renews = (n: number) => codeOf(reserveAgentPurchase(storage, config, spend(n, { boughtAt }), caller));
    await storage.deleteAgent(AGENT);
    expect(await renews(1_000_000)).toBe('ok');
    await later();
    await makeAgent(AGENT);
    await later();
    expect(await renews(1_000_000)).toBe('ok');
    await setPurchaseLimit(storage, OWNER, AGENT, 'USD', 5_000_000);
    expect(await renews(1_000_000)).toBe('ok');
    expect(await renews(8_000_000), 'the limit still holds').toBe('PURCHASE_LIMIT_REACHED');
  });

  it('a limit from before the dates were kept counts as the removed agent\'s too', async () => {
    const rec = (await storage.getMemory(OWNER, LIMITS_KEY))!;
    await storage.setMemory({ ...rec, value: { limits: { [AGENT]: { EUR: 10_000_000 }, [OTHER]: { EUR: 3_000_000 } } }, version: rec.version + 1 });
    await replaceAgent();
    expect(await readPurchaseLimit(storage, OWNER, AGENT)).toEqual({});
    // A later write for another agent does not make the old limit look new.
    await setPurchaseLimit(storage, OWNER, OTHER, 'EUR', 4_000_000);
    expect(await readPurchaseLimit(storage, OWNER, AGENT)).toEqual({});
  });
});

describe('the designed use', () => {
  it('an agent that stays keeps its limit, whatever is set for another one', async () => {
    await setPurchaseLimit(storage, OWNER, OTHER, 'EUR', 4_000_000);
    expect(await readPurchaseLimit(storage, OWNER, AGENT)).toEqual({ EUR: 10_000_000 });
    expect(await codeOf(reserveAgentPurchase(storage, config, spend(9_000_000), caller))).toBe('ok');
    expect(await codeOf(reserveAgentPurchase(storage, config, spend(2_000_000), caller))).toBe('PURCHASE_LIMIT_REACHED');
  });

  it('the anti-money-laundering report counts the agents that may spend, and no removed one', async () => {
    await setPurchaseLimit(storage, OWNER, OTHER, 'EUR', 4_000_000);
    const count = async () => (await gatherAmlFacts({ storage, config }, { owner: 'alice' })).agentLimits;
    expect(await count()).toEqual([{ owner: 'alice', agents: 2 }]);
    await storage.deleteAgent(OTHER);
    expect(await count()).toEqual([{ owner: 'alice', agents: 1 }]);
    await replaceAgent();
    expect(await count()).toEqual([]);
  });
});
