/**
 * @file test/unit/wallet-standing-and-pages.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Security review portion 43 (F-c8e09a4c97, F-43e65d13fa, coherence C9): what an account can
 *   use now is its balance, on every surface, because the escrow leaves the balance when it is held; a
 *   page of transactions is taken and counted by the database; and the Wallet tab's rows name the agent
 *   that made the call, as GET /v1/wallet/transactions does.
 * @usage cd aimeat && pnpm exec vitest run test/unit/wallet-standing-and-pages.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-23 — Initial.
 */
import { describe, it, expect, beforeEach, vi } from 'vitest';
import express from 'express';
import type { AddressInfo } from 'node:net';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import type { Storage } from '../../src/storage/interface.js';
import type { AimeatConfig } from '../../src/config.js';
import { holdEscrow } from '../../src/services/morsel/morsel.js';
import { walletStanding } from '../../src/services/wallet/wallet-standing.js';
import { createWalletTabService } from '../../src/services/db/wallet-tab-db-service.js';
import { walletRouter } from '../../src/routes/wallet.js';
import { clearCache } from '../../src/services/cache.js';

const NODE = 'unit-wallet-001';
const ALICE = `alice@${NODE}`;
const AGENT = `helper#${ALICE}`;
const config = {
  nodeId: NODE, nodeType: 'full', dailyAllowance: 50, dailyAllowanceCap: 500, pacingTollDefault: 0,
} as unknown as AimeatConfig;
let storage: Storage;

/** GET one wallet route as alice, signed in, through the router the node mounts. */
async function get(path: string): Promise<{ data: Record<string, any>; meta?: Record<string, any> }> {
  const app = express();
  app.use((req, _res, next) => {
    req.auth = { sub: 'alice', owner: 'alice', roles: ['owner'], scopes: ['*'] } as never;
    next();
  });
  app.use(walletRouter(config, storage));
  const server = app.listen(0);
  try {
    const res = await fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}${path}`);
    expect(res.status).toBe(200);
    return await res.json() as never;
  } finally { server.close(); }
}

beforeEach(async () => {
  storage = new SqliteStorage(':memory:') as unknown as Storage;
  clearCache();
  const now = new Date().toISOString();
  await storage.createOwner({ name: 'alice', displayName: 'Alice', publicKey: 'pk', roles: ['owner'], createdAt: now });
  await storage.createGHII({
    username: 'alice', nodeId: NODE, ghii: ALICE, displayName: 'Alice', verificationLevel: 0, ownerName: 'alice',
    totpEnabled: false, morselBalance: 100, loginCount: 0, createdAt: now, updatedAt: now,
  } as never);
  await storage.createAgent({
    name: 'helper', owner: 'alice', gaii: AGENT, capabilities: [], publicKey: 'pk',
    trustScore: 50, morselBalance: 0, createdAt: now, lastSeen: now,
  } as never);
});

/** Put 30 of alice's 100 morsels in escrow for one open piece of work, as an action request does. */
async function hold30(): Promise<void> {
  expect(await holdEscrow(storage, ALICE, `worker#bob@${NODE}`, 'wrk-1', 30)).toBe(true);
  const now = new Date().toISOString();
  await storage.createWork({
    trackingCode: 'wrk-1', actionId: 'act-1', requesterGaii: ALICE, providerGaii: `worker#bob@${NODE}`,
    status: 'pending', input: {}, cost: { toll: 28, networkFee: 2, total: 30, inEscrow: 30 },
    createdAt: now, updatedAt: now, ttlExpiresAt: new Date(Date.now() + 3_600_000).toISOString(),
  } as never);
}

describe('what an account can use now', () => {
  it('is the balance: 70 after 30 of 100 went into escrow, on the shared function, the route and the tab', async () => {
    await hold30();
    const standing = await walletStanding(storage, 'alice');
    expect(standing).toMatchObject({ balance: 70, inEscrow: 30, available: 70 });
    // It is what a debit of this account may take.
    expect(await storage.debitBalance(ALICE, standing!.available)).toBe(true);
    expect(await storage.creditBalance(ALICE, 70)).toBe(true);

    expect((await get('/v1/wallet')).data).toMatchObject({ balance: 70, in_escrow: 30, available: 70 });
    const tab = await createWalletTabService(config, storage).overview('alice', ALICE);
    expect(tab.wallet).toMatchObject({ balance: 70, in_escrow: 30, available: 70 });
  });
});

describe('the transactions', () => {
  /** 60 rows, one a minute: every third is a pacing row an agent caused. */
  async function ledger(): Promise<void> {
    const from = Date.parse('2026-12-01T00:00:00.000Z');
    for (let i = 0; i < 60; i++) {
      await storage.addTransaction({
        id: `tx-${String(i).padStart(2, '0')}`, gaii: i % 3 === 0 ? AGENT : ALICE,
        type: i % 3 === 0 ? 'pacing_charge' : 'earned', amount: i % 3 === 0 ? -1 : 2,
        timestamp: new Date(from + i * 60_000).toISOString(),
      });
    }
  }

  it('come as pages the database takes, newest first, with the count of what the filter admits', async () => {
    await ledger();
    const second = await get('/v1/wallet/transactions?type=pacing_charge&page=2&per_page=8');
    expect(second.data.total).toBe(20);
    expect(second.data.transactions.map((t: any) => t.id)).toEqual(['tx-33', 'tx-30', 'tx-27', 'tx-24', 'tx-21', 'tx-18', 'tx-15', 'tx-12']);
    expect(second.data.transactions[0].initiator_gaii).toBe(AGENT);
    const all = await get('/v1/wallet/transactions');
    expect(all.data.total).toBe(60);
    expect(all.data.transactions).toHaveLength(50);
    expect((await get('/v1/wallet/transactions?page=9')).data.transactions).toEqual([]);
  });

  it('are never read whole into the process for one page', async () => {
    await ledger();
    const wide = vi.spyOn(storage, 'getTransactions');
    await get('/v1/wallet/transactions?per_page=5');
    await createWalletTabService(config, storage).overview('alice', ALICE);
    expect(wide.mock.calls.filter(([, limit]) => (limit ?? 50) > 200)).toEqual([]);
  });

  it('answer the first page for a page or a limit that is not a number', async () => {
    await ledger();
    const odd = await get('/v1/wallet/transactions?page=abc&per_page=xyz');
    expect(odd.data.transactions).toHaveLength(50);
    expect(odd.data.transactions[0].id).toBe('tx-59');
    // SQLite reads LIMIT -1 as "every row".
    expect((await get('/v1/wallet/history?limit=-1')).data.transactions).toHaveLength(1);
  });

  it('name the agent that made the call on the Wallet tab too (C9)', async () => {
    await ledger();
    const tab = await createWalletTabService(config, storage).overview('alice', ALICE);
    expect(tab.transactions.total).toBe(60);
    expect(tab.transactions.transactions).toHaveLength(20);
    const byAgent = tab.transactions.transactions.find(t => t.id === 'tx-57');
    expect(byAgent).toMatchObject({ type: 'pacing_charge', initiator_gaii: AGENT });
    expect((tab.wallet as any).lifetime).toMatchObject({ earned: 80, spent: 20, total_rows: 60 });
  });
});
