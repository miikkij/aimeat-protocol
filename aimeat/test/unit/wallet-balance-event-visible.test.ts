/**
 * @file test/unit/wallet-balance-event-visible.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The wallet event a balance write fires (src/services/wallet/balance-events.ts) is sent
 *   to the owner's stream at once (routes/sse.ts, the leading edge of the coalescing window), and the
 *   page that hears it reads GET /v1/wallet again at once (sdk-libs/wallet mountBadge). Most spends
 *   debit inside storage.transaction() with more writes after the debit (boards/post.ts: the ledger
 *   row, the provenance record, the post). So the event must not be told while that transaction is
 *   open: a read it prompts then lands before the commit, and on PostgreSQL, where the read has its
 *   own pooled connection, it reads the old balance and no second event comes for the same spend.
 *   Held here on both backends: nothing is told inside the transaction, the event comes after the
 *   commit, the read it prompts sees the new balance, and a transaction that fails tells nothing.
 * @usage cd aimeat && pnpm exec vitest run test/unit/wallet-balance-event-visible.test.ts
 *   (with DATABASE_URL from the worktree's .env.test.postgres-kysely for the PostgreSQL arm)
 * @version-history
 *   v1.1.0 — 2026-12-19 — Asserts the fixed order: silent inside the transaction, told after the
 *     commit, nothing after a rollback.
 *   v1.0.0 — 2026-12-19 — Initial, from the proof run that found the event told before the commit.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { rmSync, existsSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { createStorage } from '../../src/storage/storage-factory.js';
import type { Storage } from '../../src/storage/interface.js';
import { installBalanceEvents } from '../../src/services/wallet/balance-events.js';
import { onChangeEvent, offChangeEvent, type ChangeEvent } from '../../src/services/event-bus.js';
import { requirePostgresWhenAsked } from './postgres-arm.js';

requirePostgresWhenAsked('wallet-balance-event-visible');

const SQLITE_PATH = `./test/.wallet-event-visible-${process.pid}.db`;
const PG_URL = process.env.DATABASE_URL ?? '';
const N = 'aimeat-unit-walletvis-001';

interface Provider { name: string; storage: Storage }
const provs: Provider[] = [];

beforeAll(async () => {
  provs.push({ name: 'sqlite', storage: await createStorage({ provider: 'sqlite', sqlitePath: SQLITE_PATH }) });
  if (PG_URL) provs.push({ name: 'postgres-kysely', storage: await createStorage({ provider: 'postgres-kysely', dbUrl: PG_URL }) });
  for (const p of provs) installBalanceEvents(p.storage);
}, 60_000);

afterAll(async () => {
  for (const { storage } of provs) await (storage as unknown as { close?: () => void | Promise<void> }).close?.();
  for (const suffix of ['', '-wal', '-shm']) {
    const p = SQLITE_PATH + suffix;
    if (existsSync(p)) { try { rmSync(p); } catch { /* the test's own scratch file */ } }
  }
});

const wait = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/** One account with 100 morsels, and a listener that records each wallet event for it with the balance read at that moment. */
async function account(storage: Storage) {
  const name = `wv${randomUUID().slice(0, 8)}`;
  const ghii = `${name}@${N}`;
  const at = new Date().toISOString();
  await storage.createOwner({ name, displayName: name, publicKey: 'pk', roles: ['owner'], createdAt: at } as never);
  await storage.createGHII({ ghii, username: name, nodeId: N, ownerName: name, displayName: name,
    verificationLevel: 0, totpEnabled: false, createdAt: at, updatedAt: at } as never);
  expect(await storage.creditBalance(ghii, 100)).toBe(true);
  const balance = async () => (await storage.getGHIIByOwner(name))?.morselBalance ?? null;
  const reads: Array<Promise<number | null>> = [];
  // The page: it reads the balance the moment a wallet event for this account arrives, on a
  // connection of its own, as another request does.
  const listener = (evt: ChangeEvent) => { if (evt.domain === 'wallet' && evt.ownerGaii === ghii) reads.push(balance()); };
  onChangeEvent(listener);
  return { ghii, balance, reads, stop: () => offChangeEvent(listener) };
}

describe('the wallet event of a spend inside a transaction comes after the commit', () => {
  it.each(['sqlite', 'postgres-kysely'])('%s: silent while the transaction is open, then told, and the read it prompts sees the new balance', async (backend) => {
    const prov = provs.find((p) => p.name === backend);
    if (!prov) return; // PostgreSQL arm only with DATABASE_URL
    const a = await account(prov.storage);
    try {
      let toldInside = -1;
      // The spend, shaped as services/boards/post.ts shapes it: the debit, more writes, then COMMIT.
      await prov.storage.transaction(async () => {
        expect(await prov.storage.debitBalance(a.ghii, 10)).toBe(true);
        await prov.storage.addTransaction({ id: `tx-${randomUUID()}`, gaii: a.ghii, type: 'spent', amount: -10, timestamp: new Date().toISOString() });
        await wait(150);
        toldInside = a.reads.length;
      });
      expect(toldInside, `${backend}: nothing is told while the transaction is open`).toBe(0);
      expect(a.reads.length, `${backend}: one event after the commit`).toBe(1);
      expect(await a.reads[0], `${backend}: the balance the page read when the event reached it`).toBe(90);
    } finally { a.stop(); }
    expect(await a.balance()).toBe(90);
  }, 20_000);

  it.each(['sqlite', 'postgres-kysely'])('%s: a transaction that fails tells nothing, and the balance is as it was', async (backend) => {
    const prov = provs.find((p) => p.name === backend);
    if (!prov) return;
    const a = await account(prov.storage);
    try {
      await expect(prov.storage.transaction(async () => {
        expect(await prov.storage.debitBalance(a.ghii, 10)).toBe(true);
        throw new Error('the post could not be stored');
      })).rejects.toThrow('the post could not be stored');
      await wait(100);
      expect(a.reads.length, `${backend}: no event for a spend that was rolled back`).toBe(0);
    } finally { a.stop(); }
    expect(await a.balance()).toBe(100);
  }, 20_000);

  it.each(['sqlite', 'postgres-kysely'])('%s: a spend outside any transaction is told at once', async (backend) => {
    const prov = provs.find((p) => p.name === backend);
    if (!prov) return;
    const a = await account(prov.storage);
    try {
      expect(await prov.storage.debitBalance(a.ghii, 5)).toBe(true);
      expect(a.reads.length).toBe(1);
      expect(await a.reads[0]).toBe(95);
    } finally { a.stop(); }
  }, 20_000);
});
