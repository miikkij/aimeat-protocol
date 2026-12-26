/**
 * @file test/unit/metered-seller-deactivated.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The metered chokepoint (services/metered/access.ts) while the seller's account is
 *   deactivated. What the buyer has paid for (a running month, a block with calls left) and what only
 *   paces work to their end. A call that would take new money for the seller, and every call that costs
 *   the buyer anything once the operator stopped the contracts too, answers `seller_deactivated` before
 *   the pacing and the settlement, and the contract record stays byte for byte as it was. A grant and a
 *   contract that costs nothing go on in both. An extension's own purchase (ctx.buy) answers the same
 *   code. Real in-memory SQLite. The surfaces are in test/e2e-seller-deactivated.ts.
 * @usage cd aimeat && pnpm exec vitest run test/unit/metered-seller-deactivated.test.ts
 * @version-history
 *   v2.0.0 — 2026-12-22 — A paid contract runs to its end, and the operator can stop it (Jouni,
 *     2026-12-22). In v1 every paid contract waited while the account was closed.
 *   v1.0.0 — 2026-12-22 — Initial (Jouni, 2026-12-22).
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { randomUUID } from 'node:crypto';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import type { Storage } from '../../src/storage/interface.js';
import type { AimeatConfig } from '../../src/config.js';
import { authoriseMeteredCall } from '../../src/services/metered/access.js';
import { persistEntitlement, readContractForCall, type MeteredEntitlement } from '../../src/services/metered/entitlements.js';
import { meteredRefusalText } from '../../src/services/extension-access/metered-response.js';
import { buyForExtension } from '../../src/services/extension/internal/purchase.js';
import { setPaidContractsStopped } from '../../src/services/account/contracts-stopped.js';
import { registerPaymentHandler, resetPaymentHandlers } from '../../src/commerce/payment-handlers.js';
import { testMoneyPaymentHandler } from '../../src/commerce/test-money-handler.js';

const NODE = 'meter-node';
const BUYER = `bob@${NODE}`;
const SELLER = `sally@${NODE}`;
const config = {
  nodeId: NODE, burnRate: 0, marketplaceFeeMode: 'burn', pacingTollDefault: 0, extensionMaxDebitPerCall: 1000,
  commerceFeePercent: 0,
} as unknown as AimeatConfig;

let storage: Storage;
const setDisabled = (on: boolean) => storage.updateOwner('sally', { disabledAt: on ? '2026-12-20T08:00:00.000Z' : null } as never);

beforeEach(async () => {
  storage = new SqliteStorage(':memory:') as unknown as Storage;
  const at = '2026-12-01T00:00:00Z';
  for (const name of ['bob', 'sally']) {
    await storage.createOwner({ name, displayName: name, publicKey: 'pk', roles: ['owner'], createdAt: at });
    await storage.createGHII({ username: name, nodeId: NODE, ghii: `${name}@${NODE}`, displayName: name, verificationLevel: 0, ownerName: name, createdAt: at, updatedAt: at } as never);
    await storage.creditBalance(`${name}@${NODE}`, 100);
  }
});

const balances = async () => [Number((await storage.getGHII(BUYER))?.morselBalance), Number((await storage.getGHII(SELLER))?.morselBalance)];

async function contract(over: Partial<MeteredEntitlement> = {}): Promise<void> {
  const now = new Date().toISOString();
  await persistEntitlement(storage, {
    entitlementId: randomUUID(), consumerGaii: BUYER, appId: null, providerGhii: SELLER, ext: 'paidext', action: 'run',
    capabilityLabel: 'paidext/run', unit: 'morsels', pricePerCall: 2, currency: null,
    pricing: { model: 'per_call' }, budget: { capUnits: null, spentUnits: 0, calls: 0 }, rakePercent: 0,
    tollMorsels: 5, contractRef: 'test:paidext.run', escrowParty: null, state: 'active',
    createdAt: now, createdBy: BUYER, updatedAt: now, ...over,
  });
}
const stored = () => readContractForCall(storage, BUYER, 'paidext', 'run');
const call = () => authoriseMeteredCall({ config, storage, caller: BUYER, product: { ext: 'paidext', action: 'run', label: 'paidext/run', providerOwner: 'sally' } });

const month = () => ({
  model: 'subscription' as const, periodSeconds: 2_592_000, periodPrice: 30, callsPerWindow: 10, windowSeconds: 3600,
  validUntil: new Date(Date.now() + 86_400_000).toISOString(), windowStart: new Date().toISOString(), windowCount: 1,
});

const EUR = { unit: 'money' as const, currency: 'EUR', tollMorsels: 0 };
const block = (callsRemaining: number) => ({ model: 'bundle' as const, blockSize: 10, blockPrice: 20_000, callsRemaining });
/** What the buyer has already paid for, and what paces and costs no money. */
const PAID: Array<[string, Partial<MeteredEntitlement>]> = [
  ['a paid month', { ...EUR, pricePerCall: 0, pricing: month() }],
  ['a block of calls with some left', { ...EUR, pricePerCall: 0, pricing: block(4) }],
  ['pacing alone', { pricePerCall: 0 }],
  ['a contract of the time when a price was in morsels', {}],
];
/** Each call here takes new money for the seller. */
const NEW_MONEY: Array<[string, Partial<MeteredEntitlement>]> = [
  ['a price per call', { ...EUR, pricePerCall: 10_000 }],
  ['a price per call inside a budget the buyer set', { ...EUR, pricePerCall: 10_000, budget: { capUnits: 1_000_000, spentUnits: 0, calls: 0 } }],
  ['the next block', { ...EUR, pricePerCall: 0, pricing: block(0) }],
  ['the next month', { ...EUR, pricePerCall: 0, pricing: { ...month(), validUntil: '2026-12-21T00:00:00.000Z' } }],
];
const stop = (on: boolean) => setPaidContractsStopped(storage, 'sally', NODE, on, 'op');

async function refusedWithNothingMoved(words: RegExp): Promise<void> {
  const before = await stored();
  const out = await call();
  expect(out).toMatchObject({ kind: 'seller_deactivated', since: '2026-12-20' });
  expect(await stored()).toEqual(before);
  expect(await balances()).toEqual([100, 100]);
  const said = meteredRefusalText(out as never, 'paidext/run', config);
  expect(said).toMatchObject({ status: 403, code: 'ACCOUNT_DISABLED' });
  expect(said.message).toMatch(/not available now.*Nothing was charged\. Your contract stays/s);
  expect(said.message).toMatch(words);
}

describe('a paid contract of a deactivated seller', () => {
  beforeEach(() => { registerPaymentHandler(testMoneyPaymentHandler()); });
  afterEach(() => { resetPaymentHandlers(); });

  it.each(PAID)('USE: %s works to its end while the account is closed', async (_what, terms) => {
    await contract(terms);
    await setDisabled(true);
    expect((await call()).kind).toBe('settled');
    expect((await stored())!.budget.calls).toBe(1);
  });

  it.each(PAID)('%s: refused with nothing counted or charged when the operator stopped the contracts too, and works again when the stop is lifted', async (_what, terms) => {
    await contract(terms);
    await setDisabled(true);
    await stop(true);
    await refusedWithNothingMoved(/operator of this server stopped its contracts/);
    await stop(false);
    expect((await call()).kind).toBe('settled');
  });

  it.each(NEW_MONEY)('%s is a new sale: refused with nothing counted or charged, and works again when the account opens', async (_what, terms) => {
    await contract(terms);
    await setDisabled(true);
    await refusedWithNothingMoved(/this call would be a new purchase/);

    await setDisabled(false);
    expect((await call()).kind).toBe('settled');
    expect((await stored())!.budget.calls).toBe(1);
  });

  it('a block runs out: its last calls work, and the call that would take the next block is refused', async () => {
    await contract({ ...EUR, pricePerCall: 0, pricing: block(2) });
    await setDisabled(true);
    expect([(await call()).kind, (await call()).kind]).toEqual(['settled', 'settled']);
    expect((await stored())!.pricing).toMatchObject({ callsRemaining: 0 });
    await refusedWithNothingMoved(/this call would be a new purchase/);
  });

  it('what costs the buyer nothing goes on: a free contract, and a grant the seller carries', async () => {
    await contract({ pricePerCall: 0, tollMorsels: 0 });
    await setDisabled(true);
    expect((await call()).kind).toBe('settled');
    await contract({ pricePerCall: 0, tollMorsels: 0, grant: {
      grantedBy: SELLER, listPricePerCall: 5, carriedUnits: 0, capCarriedUnits: null, note: '', reason: null, issuedAt: new Date().toISOString(),
    } });
    expect((await call()).kind).toBe('settled');
    expect((await balances())[0]).toBe(100);
    // The operator's stop is about what buyers pay for: the same two go on under it.
    await stop(true);
    expect((await call()).kind).toBe('settled');
    await contract({ pricePerCall: 0, tollMorsels: 0 });
    expect((await call()).kind).toBe('settled');
  });

  it('a contract the buyer ended says so, not that the seller is away', async () => {
    await contract({ state: 'revoked' });
    await setDisabled(true);
    expect((await call()).kind).toBe('inactive');
  });

  it('an extension that buys from the seller (ctx.buy) reads the same code and words', async () => {
    const now = new Date().toISOString();
    await storage.createExtension({
      name: 'sally/forecast', version: '1.0.0', description: 't', author: 't', status: 'active', requiredApis: [],
      actions: [{ id: 'act', method: 'POST', path: '/act', inputSchema: {}, outputSchema: {}, scriptContent: 'export default async () => 1;' }],
      config: {}, limits: { memoryMb: 16, timeoutMs: 5000, maxApiCalls: 10 }, federation: { advertise: false, capabilities: [] },
      installedBy: 'sally', installedAt: now,
    } as never);
    await storage.createCapability({
      id: 'cap-own', name: 'cap-own', summary: '', ownerGhii: SELLER, visibility: 'public', scope: 'local', status: 'active',
      source: { type: 'extension', ref: 'ext:sally/forecast:act', version: '1.0.0' }, authRequired: 'registered', callable: true,
      usage: '', whenToUse: '', whenNotToUse: '', examples: [], dependencies: [], schemaHash: 'x',
      trust: { operatorReviewed: false, reviewedAt: null, vouchCount: 0, publisherTrustScore: 0, codeAudited: false, auditNotes: null },
      redactedFields: [], stats: { totalInvocations: 0, successCount: 0, errorCount: 0, lastInvokedAt: null, avgResponseMs: 0, lastError: null },
      tags: [], createdAt: now, updatedAt: now,
    } as never);
    await storage.setMemory({
      key: 'apps.shop.html.tools', ownerGaii: SELLER, visibility: 'public', tags: [], ttlHours: null, version: 1, createdAt: now, updatedAt: now,
      value: { version: 1, tools: [{ name: 'own', description: 'the seller\'s own extension', action_id: 'cap-own' }] },
    });
    await contract({ consumerGaii: `eco:buyerbot#bob@${NODE}`, ext: 'apptool:sally/shop.html', action: 'own' });
    const buy = () => buyForExtension({
      config, storage, extName: 'buyerbot', extOwner: 'bob', appRef: 'sally/shop.html', tool: 'own', input: {},
      runSellerAction: (async () => ({ kind: 'ok', result: { ran: true } })) as never,
    });
    await setDisabled(true);
    await stop(true);
    const refused = await buy();
    expect(refused).toMatchObject({ ok: false, code: 'ACCOUNT_DISABLED' });
    expect((refused as { message: string }).message).toMatch(/Nothing was charged/);
    expect(await balances()).toEqual([100, 100]);
    await setDisabled(false);
    expect(await buy()).toMatchObject({ ok: true });
  });
});
