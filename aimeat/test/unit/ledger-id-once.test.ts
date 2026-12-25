/**
 * @file test/unit/ledger-id-once.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A ledger row's id is written once, on both providers (security review portion 60;
 *   Postgres migration 0189, SQLite the primary key of transactions). Two callers read the id as what
 *   refuses the second write: the refund of a pacing pack (commerce/pacing-pack.ts), which two reports
 *   can reach at one moment, and the restore of a backup (services/node-admin/restore.ts), which counts
 *   a refused id as a row that is already there.
 * @usage cd aimeat && pnpm exec vitest run test/unit/ledger-id-once.test.ts
 *   (with DATABASE_URL set, the PostgreSQL half runs too)
 * @version-history
 *   2026-12-25 -- Initial (security review portion 60).
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import { createStorage } from '../../src/storage/storage-factory.js';
import type { Storage, WalletTransaction } from '../../src/storage/interface.js';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import { isUniqueViolation } from '../../src/services/agent-tasks/commission-dedupe.js';
import { reversePacingPack } from '../../src/commerce/pacing-pack.js';

type TestStorage = Storage & { close(): void | Promise<void> };
type Loose = { db: { deleteFrom(t: string): { where(c: string, o: string, v: string): { execute(): Promise<unknown> } } } };
const NAMES = ['sqlite', ...(process.env.DATABASE_URL ? ['postgres-kysely'] : [])];
const providers = new Map<string, TestStorage>();
const NODE = 'ledger-once-node';
const SELLER = `carol@${NODE}`;
const people: Array<{ storage: TestStorage; name: string }> = [];

beforeAll(async () => {
  providers.set('sqlite', await createStorage({ provider: 'sqlite', sqlitePath: ':memory:' }) as TestStorage);
  if (process.env.DATABASE_URL) {
    providers.set('postgres-kysely', await createStorage({ provider: 'postgres-kysely', dbUrl: process.env.DATABASE_URL }) as TestStorage);
  } else if (process.env.AIMEAT_CONFORMANCE_REQUIRE_POSTGRES === 'true') {
    throw new Error('The PostgreSQL half of ledger-id-once needs DATABASE_URL.');
  }
}, 60_000);

afterAll(async () => {
  for (const { storage, name } of people) {
    if (!(storage instanceof SqliteStorage)) {
      await (storage as unknown as Loose).db.deleteFrom('Transaction').where('gaii', '=', `${name}@${NODE}`).execute();
    }
    await storage.deleteOwner(name);
  }
  for (const storage of providers.values()) await storage.close();
});

/** A buyer with a balance of their own, under a name no other run uses. */
async function buyer(storage: TestStorage, balance: number): Promise<string> {
  const name = `bob${randomUUID().slice(0, 8)}`;
  const now = new Date().toISOString();
  await storage.createOwner({ name, publicKey: 'x', roles: ['owner'], createdAt: now });
  await storage.createGHII({
    username: name, nodeId: NODE, ghii: `${name}@${NODE}`, displayName: name, ownerName: name,
    verificationLevel: 0, totpEnabled: false, createdAt: now, updatedAt: now,
  } as never);
  people.push({ storage, name });
  const ghii = `${name}@${NODE}`;
  const had = (await storage.getGHII(ghii))?.morselBalance ?? 0;
  if (had > 0) await storage.debitBalance(ghii, had);
  await storage.creditBalance(ghii, balance);
  return ghii;
}

const row = (gaii: string, id: string): WalletTransaction =>
  ({ id, gaii, type: 'earned', amount: 10, timestamp: new Date().toISOString() });

describe('a ledger row\'s id is written once', () => {
  it.each(NAMES)('%s: ATTACK: the second row with one id is refused as a repeat', async name => {
    const storage = providers.get(name)!;
    const ghii = await buyer(storage, 0);
    const id = `tx-${randomUUID()}`;
    await storage.addTransaction(row(ghii, id));
    const second = await storage.addTransaction(row(ghii, id)).then(() => null, (e: unknown) => e);
    expect(isUniqueViolation(second)).toBe(true);
    expect((await storage.getTransactions(ghii)).filter(t => t.id === id)).toHaveLength(1);
  });

  it.each(NAMES)('%s: USE KEPT: rows with ids of their own are taken, equal in everything else', async name => {
    const storage = providers.get(name)!;
    const ghii = await buyer(storage, 0);
    const at = new Date().toISOString();
    for (let n = 0; n < 3; n++) await storage.addTransaction({ ...row(ghii, `tx-${randomUUID()}`), trackingCode: 'one-code', timestamp: at });
    expect(await storage.getTransactions(ghii)).toHaveLength(3);
  });
});

describe('two reports of one refund at the same moment', () => {
  it.each(NAMES)('%s: ATTACK: take the pack\'s morsels off the balance once, and neither fails', async name => {
    const storage = providers.get(name)!;
    const ghii = await buyer(storage, 1000);
    const session = randomUUID();
    await storage.addTransaction({
      id: `pack-${randomUUID()}`, gaii: ghii, type: 'pacing_pack', amount: 100,
      counterpartyGaii: SELLER, trackingCode: `pacing-pack:${session}`, timestamp: new Date().toISOString(),
    });
    // Both reports have asked "is it taken back already" before either writes.
    let asked = 0;
    let bothAsked!: () => void;
    const gate = new Promise<void>(resolve => { bothAsked = resolve; });
    const slow = new Proxy(storage, {
      get(target, prop) {
        const value = Reflect.get(target, prop, target) as unknown;
        if (typeof value !== 'function') return value;
        if (prop !== 'findTransactionByTrackingCode') return (value as (...a: unknown[]) => unknown).bind(target);
        return async (gaii: string, code: string, type: string) => {
          const found = await target.findTransactionByTrackingCode(gaii, code, type);
          if (type === 'pacing_pack_refund' && asked < 2) {
            if (++asked === 2) bothAsked();
            await gate;
          }
          return found;
        };
      },
    });
    const said = await Promise.all([1, 2].map(() => reversePacingPack(slow, SELLER, { buyer: ghii, session })));
    expect(said.sort()).toEqual([false, true]);
    expect((await storage.getGHII(ghii))!.morselBalance).toBe(900);
    expect((await storage.getTransactions(ghii)).filter(t => t.type === 'pacing_pack_refund')).toHaveLength(1);
  });
});
