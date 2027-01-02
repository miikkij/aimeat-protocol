/**
 * @file test/unit/forwarded-use-two-process.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Two processes of one node over one database keep the rules of a forwarded call's morsels
 *   (Core 2027-01 FED-52): the hold is lent for that call only, no hold passes the room the day leaves, a
 *   delivery on its way counts in that room, and at home the holds of a day stay inside the person's limit.
 *
 *   "A process" is a fresh copy of the module graph (vi.resetModules) with its own storage instance on one
 *   database, as in ephemeral-claims-two-process.test.ts. Until 2027-01-02 the queues of pacing.ts and
 *   ceiling.ts and the map of the deliveries on their way were in each process's memory, and every test
 *   here that uses both processes failed.
 *   A plain local run without DATABASE_URL checks SQLite only.
 * @usage cd aimeat && pnpm exec vitest run test/unit/forwarded-use-two-process.test.ts
 * @version-history
 *   v1.0.0 — 2027-01-02 — Initial (Core 2027-01 FED-52).
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createStorage } from '../../src/storage/storage-factory.js';
import type { Storage } from '../../src/storage/interface.js';
import type { AimeatConfig } from '../../src/config.js';
import { requirePostgresWhenAsked } from './postgres-arm.js';

requirePostgresWhenAsked('forwarded-use-two-process.test.ts');

type TestStorage = Storage & { close(): void | Promise<void> };
const NODE = 'aimeat-unit-visit-002';
const config = { nodeId: NODE, maxOperatorMintPerDay: 1_000_000_000 } as unknown as AimeatConfig;
const wait = (ms: number): Promise<void> => new Promise(r => { setTimeout(r, ms); });

/** One process: its own module graph over its own storage instance. */
async function boot(storage: TestStorage) {
  vi.resetModules();
  (await import('../../src/auth/middleware.js')).initSessionAuth(storage, config);
  return {
    storage,
    pacing: await import('../../src/services/federation/member-act/pacing.js'),
    ceiling: await import('../../src/services/settlement/ceiling.js'),
    claims: await import('../../src/services/ephemeral-claims.js'),
  };
}
type Proc = Awaited<ReturnType<typeof boot>>;

const nodes: Array<{ name: string; a: Proc; b: Proc }> = [];
let dir = '';
beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), 'aimeat-forwarded-'));
  const pair = async (name: string, open: () => Promise<unknown>) => {
    const [a, b] = [await open() as TestStorage, await open() as TestStorage];
    nodes.push({ name, a: await boot(a), b: await boot(b) });
  };
  await pair('sqlite', () => createStorage({ provider: 'sqlite', sqlitePath: join(dir, 'node.db') }));
  const dbUrl = process.env.DATABASE_URL;
  if (dbUrl) await pair('postgres-kysely', () => createStorage({ provider: 'postgres-kysely', dbUrl }));
}, 120_000);
afterAll(async () => {
  for (const { a, b } of nodes) { await a.storage.close(); await b.storage.close(); }
  rmSync(dir, { recursive: true, force: true });
});

async function account(s: Storage, balance = 0): Promise<string> {
  const name = `carol${randomUUID().slice(0, 12)}`;
  const at = new Date().toISOString();
  await s.createGHII({ username: name, nodeId: NODE, ghii: `${name}@${NODE}`, displayName: 'Carol', verificationLevel: 0, ownerName: name, createdAt: at, updatedAt: at, morselBalance: 0 } as never);
  if (balance) await s.creditBalance(`${name}@${NODE}`, balance);
  return `${name}@${NODE}`;
}
const balanceOf = async (s: Storage, g: string): Promise<number> => (await s.getGHII(g))?.morselBalance ?? 0;
const peer = (): string => `aimeat-home-${randomUUID().slice(0, 12)}`;
/** Each process waits this long between its read of `method` and what it does with the answer. */
function slowReads(p: Proc, method: 'sumTransactionsSince' | 'sumTransactionsByType'): () => void {
  const was = p.storage[method].bind(p.storage) as (...a: unknown[]) => Promise<unknown>;
  (p.storage as unknown as Record<string, unknown>)[method] = async (...a: unknown[]) => { const out = await was(...a); await wait(120); return out; };
  return () => { delete (p.storage as unknown as Record<string, unknown>)[method]; };
}

describe('a forwarded call of a node with two processes', () => {
  it('a call in the other process cannot spend the hold lent to a running call of the same account', async () => {
    for (const { name, a, b } of nodes) {
      const accountGhii = await account(a.storage);
      const home = peer();
      let release!: () => void;
      const gate = new Promise<void>(r => { release = r; });
      const first = a.pacing.withLentHold({ config, storage: a.storage }, { accountGhii, home, hold: 100, requestId: randomUUID() }, async () => { await gate; return a.storage.debitBalance(accountGhii, 5); });
      await vi.waitFor(async () => expect(await balanceOf(a.storage, accountGhii)).toBe(100), { timeout: 5000 });
      const second = b.pacing.withLentHold({ config, storage: b.storage }, { accountGhii, home, hold: 0, requestId: randomUUID() }, () => b.storage.debitBalance(accountGhii, 3));
      await wait(150);
      release();
      const [ra, rb] = await Promise.all([first, second]);
      expect({ name, a: ra.refused || ra.paced, b: rb.refused || rb.result, left: await balanceOf(a.storage, accountGhii) })
        .toEqual({ name, a: 5, b: false, left: 0 });
    }
  });

  it('a call whose turn does not come before its deadline is not run', async () => {
    for (const { name, a, b } of nodes) {
      const accountGhii = await account(a.storage);
      let release!: () => void;
      const gate = new Promise<void>(r => { release = r; });
      const first = a.pacing.withLentHold({ config, storage: a.storage }, { accountGhii, home: peer(), hold: 0, requestId: randomUUID() }, () => gate);
      await wait(100);
      let ran = false;
      const late = await b.pacing.withLentHold({ config, storage: b.storage }, { accountGhii, home: peer(), hold: 0, requestId: randomUUID(), deadline: Date.now() + 200 }, () => { ran = true; return Promise.resolve(); });
      release();
      await first;
      expect({ name, ran, code: late.refused ? late.code : null }).toEqual({ name, ran: false, code: 'CALL_EXPIRED' });
    }
  });

  it('two holds at once from one home do not both take the last of the day\'s room', async () => {
    for (const { name, a, b } of nodes) {
      const home = peer();
      await a.ceiling.writePeerSettlementCeiling(a.storage, home, 150, 'operator');
      const undo = [slowReads(a, 'sumTransactionsSince'), slowReads(b, 'sumTransactionsSince')];
      const lend = async (p: Proc) => p.pacing.withLentHold({ config, storage: p.storage },
        { accountGhii: await account(p.storage), home, hold: 100, requestId: randomUUID() }, async () => { await wait(400); return true; });
      const out = await Promise.all([lend(a), lend(b)]);
      undo.forEach(f => f());
      expect({ name, codes: out.map(o => (o.refused ? o.code : 'ran')).sort() }).toEqual({ name, codes: ['QUOTA_EXCEEDED', 'ran'] });
    }
  });

  it('a delivery one process is sending takes its room in the other, once, until it ends', async () => {
    for (const { name, a, b } of nodes) {
      const home = peer();
      const work = `trk-${randomUUID()}`;
      await a.ceiling.writePeerSettlementCeiling(a.storage, home, 150, 'operator');
      const giveBack = await a.ceiling.keepRoom(a.storage, work, home, 100);
      expect(giveBack, name).toBeTypeOf('function');
      expect((await b.ceiling.settlementRoom(config, b.storage, home, 100)).ok, name).toBe(false);
      expect(await b.ceiling.sentNow(b.storage, home), name).toBe(100);
      expect(await b.ceiling.keepRoom(b.storage, work, home, 100), `${name}: the same work is being sent already`).toBeNull();
      await giveBack!();
      expect((await b.ceiling.settlementRoom(config, b.storage, home, 100)).ok, name).toBe(true);
      // Given back twice, the second does nothing to a later delivery of the same work.
      const later = await b.ceiling.keepRoom(b.storage, work, home, 70);
      await giveBack!();
      expect(await a.ceiling.sentNow(a.storage, home), name).toBe(70);
      await later!();
    }
  });

  it('the room a stopped process kept ends by itself', async () => {
    for (const { name, a, b } of nodes) {
      const home = peer();
      const work = `trk-${randomUUID()}`;
      const now = Date.now();
      const clock = vi.spyOn(Date, 'now').mockReturnValue(now - 3600_000);
      try { await a.ceiling.keepRoom(a.storage, work, home, 100); } finally { clock.mockRestore(); }
      expect(await b.ceiling.sentNow(b.storage, home), name).toBe(0);
      const mine = await b.ceiling.keepRoom(b.storage, work, home, 40);
      expect(await a.ceiling.sentNow(a.storage, home), name).toBe(40);
      await mine!();
    }
  });

  it('at home, two calls at once hold no more than the person\'s day limit leaves', async () => {
    for (const { name, a, b } of nodes) {
      const ownerGhii = await account(a.storage, 1000);
      const at = new Date().toISOString();
      await a.storage.setMemory({ key: a.pacing.USE_BUDGET_KEY, ownerGaii: ownerGhii, value: { morsels_per_day: 30 }, visibility: 'private', tags: [], ttlHours: null, version: 1, createdAt: at, updatedAt: at });
      const undo = [slowReads(a, 'sumTransactionsByType'), slowReads(b, 'sumTransactionsByType')];
      const hold = (p: Proc) => p.pacing.holdForForward({ storage: p.storage }, { ownerGhii, tool: 'aimeat_app_tool_invoke', requestId: randomUUID(), node: peer(), workSpent: () => Promise.resolve(0) });
      const held = await Promise.all([hold(a), hold(b)]);
      undo.forEach(f => f());
      expect({ name, held: held.reduce((n, h) => n + h, 0), balance: await balanceOf(a.storage, ownerGhii) }).toEqual({ name, held: 30, balance: 970 });
    }
  });

  it('a renewed lock stands as long as its holder works, and ends when a holder stops', async () => {
    for (const { name, a, b } of nodes) {
      const key = randomUUID();
      const mine = await a.claims.takeLock('unit-renewed', key, { standMs: 400, waitMs: 0, renew: true });
      await wait(1300);
      expect(await b.claims.takeLock('unit-renewed', key, { standMs: 400, waitMs: 0 }), `${name}: held past its stand`).toBe(false);
      await (mine as { release: () => Promise<void> }).release();
      const next = await b.claims.takeLock('unit-renewed', key, { standMs: 400, waitMs: 0 });
      expect(next, `${name}: free after the release`).not.toBe(false);
      // Never released, never renewed: the process stopped.
      const after = await a.claims.takeLock('unit-renewed', key, { standMs: 400, waitMs: 3000, renew: true });
      expect(after, `${name}: free after the stand of a stopped holder`).not.toBe(false);
      await (after as { release: () => Promise<void> }).release();
    }
  });
});
