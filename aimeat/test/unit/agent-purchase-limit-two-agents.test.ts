/**
 * @file test/unit/agent-purchase-limit-two-agents.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What a removed agent bought renews under its own limit, and what the present agent of that name
 *   bought renews under the present one's: the two are told apart also when both had a limit in one currency
 *   (security review portion 34, F-8d8224d48c). Through the daily subscription renewals.
 * @usage cd aimeat && pnpm exec vitest run test/unit/agent-purchase-limit-two-agents.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-23 — Initial (security review portion 47).
 */
import { describe, it, expect, beforeEach } from 'vitest';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import type { AgentRecord, Storage } from '../../src/storage/interface.js';
import type { AimeatConfig } from '../../src/config.js';
import { registerPaymentHandler, resetPaymentHandlers } from '../../src/commerce/payment-handlers.js';
import { testMoneyPaymentHandler } from '../../src/commerce/test-money-handler.js';
import { PLANS_KEY, runSubscriptionRenewals } from '../../src/commerce/subscriptions.js';
import { readPurchaseLimit, setPurchaseLimit } from '../../src/commerce/agent-purchase-limit.js';

const NODE = 'node';
const BUYER = `alice@${NODE}`;
const SELLER = `bob@${NODE}`;
const AGENT = `shopper#alice@${NODE}`;
const EXT = 'bobsubs';
const DAY = 86_400_000;
const config = { nodeId: NODE, commerceFeePercent: 0, baseUrl: 'https://node.test' } as unknown as AimeatConfig;
let storage: Storage;

const write = (owner: string, key: string, value: unknown) => storage.setMemory({
  key, ownerGaii: owner, value, visibility: 'private', tags: [], ttlHours: null, version: 1,
  createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(),
});
const later = () => new Promise(r => setTimeout(r, 5));
async function makeAgent(): Promise<void> {
  await later();
  const now = new Date().toISOString();
  await storage.createAgent({
    name: 'shopper', owner: 'alice', gaii: AGENT, capabilities: [], defaultScopes: [], publicKey: 'pk', trustScore: 50, morselBalance: 0, createdAt: now, lastSeen: now,
  } as AgentRecord);
  await later();
}
/** The agent buys the 3.99 EUR plan now; its period ends tomorrow, so the next daily run renews it. */
const agentBuysThePlan = (over: Record<string, unknown> = {}) => write(BUYER, `commerce.subscription.${EXT}.monthly`, {
  ext: EXT, plan: 'monthly', title: 'Monthly', seller_ghii: SELLER, buyer_ghii: BUYER, amount: 3_990_000, currency: 'EUR',
  period_days: 30, started_at: new Date().toISOString(), active_until: new Date(Date.now() + DAY).toISOString(), auto_renew: true, bought_by: AGENT,
  kept_payment: { handler: 'test.money', customer: 'testcus_1', payment_method: 'testpm' }, updated_at: new Date().toISOString(), ...over,
});
const renewal = async () => { const [r] = await runSubscriptionRenewals(storage, config); return `${r!.result} ${r!.detail ?? ''}`.slice(0, 60); };

beforeEach(async () => {
  storage = new SqliteStorage(':memory:') as unknown as Storage;
  (storage as unknown as { getExtension: (n: string) => Promise<unknown> }).getExtension = async (n: string) =>
    n === EXT ? { name: EXT, status: 'active', installedBy: 'bob', actions: [] } : null;
  resetPaymentHandlers();
  registerPaymentHandler(testMoneyPaymentHandler());
  await write(`ext:${EXT}`, PLANS_KEY, { plans: [{ id: 'monthly', title: 'Monthly', amount: 3_990_000, currency: 'EUR', period_days: 30 }] });
  await makeAgent();
  await setPurchaseLimit(storage, BUYER, AGENT, 'EUR', 10_000_000);
});

describe('two agents of one name, each with a limit in the same currency', () => {
  it('control: an agent that was never replaced stops renewing when its owner removes its limit', async () => {
    await agentBuysThePlan();
    await setPurchaseLimit(storage, BUYER, AGENT, 'EUR', null);
    expect(await renewal()).toContain('PURCHASE_LIMIT_NOT_SET');
  });

  it('what the present agent bought is not charged after its owner removed its limit', async () => {
    await storage.deleteAgent(AGENT);
    await makeAgent();
    await setPurchaseLimit(storage, BUYER, AGENT, 'EUR', 5_000_000);
    await agentBuysThePlan();
    await setPurchaseLimit(storage, BUYER, AGENT, 'EUR', null);
    expect(await readPurchaseLimit(storage, BUYER, AGENT)).toEqual({});
    expect(await renewal()).toContain('PURCHASE_LIMIT_NOT_SET');
  });

  it('what the removed agent bought goes on renewing when the new one got a lower limit', async () => {
    await agentBuysThePlan();
    await storage.deleteAgent(AGENT);
    await makeAgent();
    await setPurchaseLimit(storage, BUYER, AGENT, 'EUR', 1_000_000);
    expect(await renewal()).toMatch(/^renewed/);
  });

  it('a plan the removed agent started and the present one bought again is the present one\'s', async () => {
    const started = new Date().toISOString();
    await storage.deleteAgent(AGENT);
    await makeAgent();
    await setPurchaseLimit(storage, BUYER, AGENT, 'EUR', 5_000_000);
    await agentBuysThePlan({ started_at: started, bought_at: new Date().toISOString() });
    await setPurchaseLimit(storage, BUYER, AGENT, 'EUR', null);
    expect(await renewal()).toContain('PURCHASE_LIMIT_NOT_SET');
  });

  it('with a third agent, what the second one bought after its limit was removed does not renew under the first one\'s', async () => {
    await storage.deleteAgent(AGENT);
    await makeAgent();
    await setPurchaseLimit(storage, BUYER, AGENT, 'EUR', 5_000_000);
    await agentBuysThePlan();
    await setPurchaseLimit(storage, BUYER, AGENT, 'EUR', null);
    await storage.deleteAgent(AGENT);
    await makeAgent();
    expect(await renewal()).toContain('PURCHASE_LIMIT_NOT_SET');
    await setPurchaseLimit(storage, BUYER, AGENT, 'EUR', 9_000_000);
    expect(await renewal()).toContain('PURCHASE_LIMIT_NOT_SET');
  });
});
