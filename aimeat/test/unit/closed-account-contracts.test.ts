/**
 * @file test/unit/closed-account-contracts.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The operator's choice to stop the paid contracts of a closed account
 *   (services/owner/operator-close.ts, services/account/contracts-stopped.ts): off unless given, set and
 *   lifted while the account is closed without touching who closed it, ended by every opening, and never
 *   set by a directory, by the end of an outsider's term or by a home node. Each buyer is told once.
 *   Real in-memory SQLite; the surfaces are in test/e2e-seller-deactivated.ts.
 * @usage cd aimeat && pnpm exec vitest run test/unit/closed-account-contracts.test.ts
 * @version-history
 *   2026-12-25 — The product addresses also hold agent work, an app's address on its own and a name that needs
 *     encoding; productPage is imported from its new file.
 *   v1.0.0 — 2026-12-22 — Initial (Jouni, 2026-12-22).
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { randomUUID } from 'node:crypto';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import { setThisNodeId } from '../../src/utils/gaii.js';
import { closeOwnerByOperator } from '../../src/services/owner/operator-close.js';
import { deactivateOwner, reactivateOwner, reactivateOwnerByOperator } from '../../src/services/owner/lifecycle.js';
import { paidContractsStopped, stoppedClosings } from '../../src/services/account/contracts-stopped.js';
import { productPage } from '../../src/services/exchange/product-page.js';
import { appDeepLink } from '../../src/services/app-record/deep-link.js';
import { persistEntitlement, type MeteredEntitlement } from '../../src/services/metered/entitlements.js';

const NODE = 'close-node';
const SELLER = `alice@${NODE}`;
let storage: SqliteStorage;
let config: AimeatConfig;

beforeEach(async () => {
  setThisNodeId(NODE);
  storage = new SqliteStorage(':memory:');
  config = { ...loadConfig().config, nodeId: NODE, baseUrl: 'http://localhost', pacingTollDefault: 0 } as AimeatConfig;
  const at = '2026-12-01T00:00:00Z';
  for (const [name, roles] of [['alice', ['owner']], ['bob', ['owner']], ['carol', ['owner']], ['op', ['owner', 'operator']]] as const) {
    await storage.createOwner({ name, displayName: name, publicKey: 'pk', roles: [...roles], createdAt: at } as never);
    await storage.createGHII({ username: name, nodeId: NODE, ghii: `${name}@${NODE}`, displayName: name, verificationLevel: 0, ownerName: name, createdAt: at, updatedAt: at } as never);
  }
});
afterEach(() => { setThisNodeId(null); storage.close(); });

const close = (stopPaidContracts?: boolean, target = 'alice') =>
  closeOwnerByOperator(storage, config, { target, by: 'op', actorGaii: `op@${NODE}`, stopPaidContracts });
const isStopped = () => paidContractsStopped(storage, SELLER);
const row = async () => (await storage.getOwner('alice'))!;

async function contract(consumerGaii: string, action: string, over: Partial<MeteredEntitlement> = {}): Promise<void> {
  const now = new Date().toISOString();
  await persistEntitlement(storage, {
    entitlementId: randomUUID(), consumerGaii, appId: null, providerGhii: SELLER, ext: 'paidext', action,
    capabilityLabel: `paidext/${action}`, unit: 'money', pricePerCall: 10_000, currency: 'EUR',
    pricing: { model: 'per_call' }, budget: { capUnits: null, spentUnits: 0, calls: 0 }, rakePercent: 0,
    tollMorsels: 0, contractRef: `test:${action}`, escrowParty: null, state: 'active', createdAt: now, createdBy: consumerGaii, updatedAt: now, ...over,
  });
}
const told = async (name: string) => (await storage.listMemory(`${name}@${NODE}`, { prefix: 'notif.' }))
  .map(m => m.value as { type: string; title: string; body: string; link?: string }).filter(n => n.type === 'exchange_seller_stopped');

describe('the operator closes an account', () => {
  it('without the choice its paid contracts run on, and nobody is told anything', async () => {
    await contract(`bob@${NODE}`, 'run');
    expect(await close()).toMatchObject({ ok: true, paidContractsStopped: false, buyersTold: 0 });
    expect(await isStopped()).toBeNull();
    expect(await told('bob')).toEqual([]);
  });

  it('with the choice they stop; each buyer is told once, whatever the operator does later in this closing', async () => {
    await contract(`bob@${NODE}`, 'run');
    await contract(`helper#bob@${NODE}`, 'summary');
    await contract(`carol@${NODE}`, 'gift', { pricePerCall: 0 });
    await contract(`carol@${NODE}`, 'over', { state: 'revoked' });
    expect(await close(true)).toMatchObject({ ok: true, paidContractsStopped: true, buyersTold: 1 });
    expect(await isStopped()).toBe((await row()).disabledAt!.slice(0, 10));
    const [notice, ...more] = await told('bob');
    expect(more).toEqual([]);
    expect(notice!.title).toContain('alice');
    expect(notice!.body).toMatch(/paidext\/run/);
    expect(notice!.body).toMatch(/paidext\/summary/);
    // No page lists a person's contracts, so the notice leads to where the first product was used.
    expect(notice!.link).toBe('/v1/profile?tab=extensions');
    expect(notice!.body).not.toMatch(/\d{4}-\d{2}-\d{2}/);
    const line = (await storage.listAccountEvents({ ownerGhii: `bob@${NODE}` })).filter(e => e.kind === 'contracts_stopped');
    expect(line.map(e => [e.data?.seller, e.link])).toEqual([['alice', '/v1/profile?tab=extensions']]);
    expect(line[0]!.data?.name).toMatch(/paidext\/run/);
    expect(await told('carol'), 'a contract that costs nothing, and one that ended').toEqual([]);

    expect(await close(true)).toMatchObject({ paidContractsStopped: true, buyersTold: 0 });
    expect(await close(false)).toMatchObject({ paidContractsStopped: false, buyersTold: 0 });
    expect(await isStopped()).toBeNull();
    expect(await close(true)).toMatchObject({ paidContractsStopped: true, buyersTold: 0 });
    expect(await told('bob')).toHaveLength(1);
  });

  it('the notice leads to the product: a data package\'s page, the app, or the extensions page', () => {
    expect(productPage('datapkg:alice/budget')).toBe('/v1/dataset/alice/budget');
    expect(productPage('apptool:alice/game.html')).toBe('/v1/apps/alice/game.html?mode=inline');
    expect(productPage('paidext')).toBe('/v1/profile?tab=extensions');
    expect(productPage('agentwork:alice/writer')).toBe('/v1/profile?tab=inbox');
    expect(appDeepLink('alice/my game.html'), 'the address a roster notification carries').toBe('/v1/apps/alice/my%20game.html?mode=inline');
  });

  it('opening the account ends the stop, and the next closing starts without one', async () => {
    await close(true);
    expect((await stoppedClosings(storage)).get('alice')).toBe((await row()).disabledAt);
    await reactivateOwnerByOperator(storage, 'alice', 'op');
    expect(await isStopped()).toBeNull();
    await new Promise(r => setTimeout(r, 5));
    expect(await close()).toMatchObject({ paidContractsStopped: false });
    expect((await stoppedClosings(storage)).get('alice')).not.toBe((await row()).disabledAt);
  });

  it('the choice given later changes the contracts only: who closed the account stays, so the directory can still open it', async () => {
    await deactivateOwner(storage, 'alice', 'sso:northwind');
    const before = await row();
    expect(await close(true)).toMatchObject({ ok: true, paidContractsStopped: true, result: { sessionsRevoked: 0 } });
    expect([(await row()).disabledBy, (await row()).disabledAt]).toEqual([before.disabledBy, before.disabledAt]);
    expect(await reactivateOwner(storage, 'alice', { onlyClosedBy: 'sso:northwind' })).toBe(true);
    expect(await isStopped()).toBeNull();
  });

  it('refuses your own account and a missing one with the choice too, and sets nothing', async () => {
    expect(await close(true, 'op')).toMatchObject({ ok: false, status: 400 });
    expect((await storage.getOwner('op'))!.disabledAt ?? null).toBeNull();
    expect(await close(true, 'nobody')).toMatchObject({ ok: false, status: 404 });
    expect([...await stoppedClosings(storage)]).toEqual([]);
  });

  it('writes the act to the person\'s account history, once for each change', async () => {
    await close(true);
    await close(true);
    await close(false);
    const acts = (await storage.listAccountEvents({ ownerGhii: SELLER })).filter(e => e.kind === 'operator_acted').map(e => e.data?.action);
    expect(acts.sort()).toEqual(['contracts-run', 'contracts-stop', 'disable']);
  });
});

describe('a closing that is not the operator\'s', () => {
  it.each(['sso:northwind', 'external-ended', 'federation:home-node'])('%s never stops the paid contracts', async (by) => {
    await contract(`bob@${NODE}`, 'run');
    await deactivateOwner(storage, 'alice', by);
    expect((await row()).disabledAt).toBeTruthy();
    expect(await isStopped()).toBeNull();
    expect(await told('bob')).toEqual([]);
  });

  it('an open account and an identity of another node are never stopped', async () => {
    expect(await isStopped()).toBeNull();
    await close(true);
    expect(await paidContractsStopped(storage, 'alice@other-node')).toBeNull();
    expect(await paidContractsStopped(storage, null)).toBeNull();
  });
});
