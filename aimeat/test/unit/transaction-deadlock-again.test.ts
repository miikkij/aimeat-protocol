/**
 * @file test/unit/transaction-deadlock-again.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A transaction that asks to run again after a lost deadlock (Storage.transaction,
 *   `againOnDeadlock`) does so on the storage the node serves with, which initializeConfig prepares with
 *   installRequestMemo and installBalanceEvents, as it does on the storage as created. PostgreSQL only:
 *   SQLite has one writer and no deadlock.
 * @usage cd aimeat && pnpm exec vitest run test/unit/transaction-deadlock-again.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-22 — Initial.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { randomUUID } from 'node:crypto';
import { requirePostgresWhenAsked } from './postgres-arm.js';
import { createStorage } from '../../src/storage/storage-factory.js';
import { installRequestMemo } from '../../src/services/request/memo.js';
import { installBalanceEvents } from '../../src/services/wallet/balance-events.js';
import { eraseOwner } from '../../src/services/owner/erasure.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import { setThisNodeId } from '../../src/utils/gaii.js';
import { people, now, NODE, type TestStorage } from './erasure-test-kit.js';

requirePostgresWhenAsked('transaction-deadlock-again');
const configOf = (): AimeatConfig => ({ ...loadConfig().config, nodeId: NODE });

describe.skipIf(!process.env.DATABASE_URL).each([['as created', false], ['as the node serves with it', true]])('a lost deadlock on the storage %s', (_what, served) => {
  let s: TestStorage;
  beforeAll(async () => {
    setThisNodeId(NODE);
    s = await createStorage({ provider: 'postgres-kysely', sqlitePath: ':memory:', dbUrl: process.env.DATABASE_URL }) as TestStorage;
    if (served) { installRequestMemo(s); installBalanceEvents(s); } // server-bootstrap/config-init.ts, in this order
  }, 60_000);
  afterAll(async () => { await s.close(); });

  it('two transactions that wait for each other both finish', async () => {
    const p = await people(s);
    let met = 0;
    let bothHold!: () => void;
    const both = new Promise<void>(r => { bothHold = r; });
    const cross = (first: string, second: string) => s.transaction(async () => {
      await s.updateOwner(first, { displayName: 'one' });
      if (++met === 2) bothHold();
      await both;
      await s.updateOwner(second, { displayName: 'two' });
      return 'done';
    }, { againOnDeadlock: true }).catch(e => String((e as Error).message));
    expect(await Promise.all([cross(p.alice, p.bob), cross(p.bob, p.alice)])).toEqual(['done', 'done']);
  }, 60_000);

  // The other transaction holds bob's thread and then asks for bob's owner row. The erasure of bob is the
  // one that closes the circle: its last step, the storage's own cascade, waits for the thread.
  it('an erasure that lost a deadlock runs again and answers without an error', async () => {
    const p = await people(s);
    const id = randomUUID();
    const at = now();
    await s.createConversation({ id, participants: [p.aliceGhii, p.bobGhii], invited: [], createdBy: p.aliceGhii, subject: 'Trip', createdAt: at, updatedAt: at } as never);
    let lost = 0;
    let threadHeld!: () => void;
    const holding = new Promise<void>(r => { threadHeld = r; });
    let ownerHeld!: () => void;
    const ownerRow = new Promise<void>(r => { ownerHeld = r; });
    // The erasure holds the owner row before its cascade reaches the threads, on its first run only.
    const real = s.deleteOwner.bind(s);
    let runs = 0;
    (s as unknown as Record<string, unknown>).deleteOwner = async (name: string) => {
      if (name === p.bob && ++runs === 1) {
        await s.updateOwner(name, { displayName: 'leaving' });
        ownerHeld();
        await holding;
        await new Promise(r => setTimeout(r, 1500)); // the other one waits first, so the erasure is the one PostgreSQL ends
      }
      return real(name).catch((e: unknown) => { lost++; throw e; });
    };
    const other = s.transaction(async () => {
      await s.changeConversation(id, () => ({ subject: 'Trip, changed' }));
      threadHeld();
      await ownerRow;
      await s.updateOwner(p.bob, { displayName: 'changed beside' });
    }, { againOnDeadlock: true }).then(() => 'done', e => String((e as Error).message));
    const erased = await eraseOwner(s, NODE, p.bob, configOf()).then(r => ({ reservedFor: r.nameReservedFor ?? null }), e => ({ error: String((e as Error).message) }));
    await other;
    delete (s as unknown as Record<string, unknown>).deleteOwner;
    expect({ erased, bob: await s.getOwner(p.bob), lost }).toEqual({ erased: { reservedFor: null }, bob: null, lost: 1 });
  }, 60_000);
});
