/**
 * @file test/unit/prover-ft2d-removed-limit.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What the first agent of a name bought stays stopped after its owner removed its limit, also when a
 *   new agent of that name gets a limit of its own (security review portion 34, F-8d8224d48c).
 * @usage cd aimeat && pnpm exec vitest run test/unit/prover-ft2d-removed-limit.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-23 — Initial.
 */
import { describe, it, expect, beforeEach } from 'vitest';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import type { AgentRecord, Storage } from '../../src/storage/interface.js';
import type { AimeatConfig } from '../../src/config.js';
import { registerPaymentHandler, resetPaymentHandlers } from '../../src/commerce/payment-handlers.js';
import { testMoneyPaymentHandler } from '../../src/commerce/test-money-handler.js';
import { PLANS_KEY, runSubscriptionRenewals } from '../../src/commerce/subscriptions.js';
import { setPurchaseLimit } from '../../src/commerce/agent-purchase-limit.js';

const NODE = 'node';
const BUYER = `alice@${NODE}`;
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
const agentBuysThePlan = () => write(BUYER, `commerce.subscription.${EXT}.monthly`, {
  ext: EXT, plan: 'monthly', title: 'Monthly', seller_ghii: `bob@${NODE}`, buyer_ghii: BUYER, amount: 3_990_000, currency: 'EUR',
  period_days: 30, started_at: new Date().toISOString(), bought_at: new Date().toISOString(),
  active_until: new Date(Date.now() + DAY).toISOString(), auto_renew: true, bought_by: AGENT,
  kept_payment: { handler: 'test.money', customer: 'testcus_1', payment_method: 'testpm' }, updated_at: new Date().toISOString(),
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

describe('a first agent whose limit the owner removed, and a new agent of its name', () => {
  it('what the first agent bought is not charged under the new agent\'s limit', async () => {
    await agentBuysThePlan();
    await later();
    await setPurchaseLimit(storage, BUYER, AGENT, 'EUR', null);
    expect(await renewal(), 'stopped when the owner removed the limit').toContain('PURCHASE_LIMIT_NOT_SET');
    await storage.deleteAgent(AGENT);
    await makeAgent();
    expect(await renewal(), 'and with the new agent, before it has a limit').toContain('PURCHASE_LIMIT_NOT_SET');
    await setPurchaseLimit(storage, BUYER, AGENT, 'EUR', 5_000_000);
    expect(await renewal(), 'and after the new agent got its own').toContain('PURCHASE_LIMIT_NOT_SET');
  });
});
