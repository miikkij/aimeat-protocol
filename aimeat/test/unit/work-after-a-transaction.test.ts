/**
 * @file test/unit/work-after-a-transaction.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Work that starts inside Storage.transaction() and runs after it has ended (a timer, a
 *   promise nobody waits for) reads and writes like any other call. On PostgreSQL it inherited the ended
 *   transaction and every call failed, so the notice of a new member never reached the person's home
 *   node (services/federation/member-act/memberships.ts sends it 1.5 s after the change). Both backends.
 * @usage cd aimeat && pnpm exec vitest run test/unit/work-after-a-transaction.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-23 — Initial.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { requirePostgresWhenAsked } from './postgres-arm.js';
import { createStorage } from '../../src/storage/storage-factory.js';
import { setThisNodeId } from '../../src/utils/gaii.js';
import { people, NODE, type TestStorage } from './erasure-test-kit.js';

requirePostgresWhenAsked('work-after-a-transaction');
const backends = ['sqlite', ...(process.env.DATABASE_URL ? ['postgres-kysely'] : [])] as const;

describe.each(backends)('work that outlives its transaction on %s', (provider) => {
  let s: TestStorage;
  beforeAll(async () => {
    setThisNodeId(NODE);
    s = await createStorage({ provider: provider as 'sqlite', sqlitePath: ':memory:', dbUrl: process.env.DATABASE_URL }) as TestStorage;
  }, 60_000);
  afterAll(async () => { await s.close(); });

  const nameOf = async (owner: string) => (await s.getOwner(owner))?.displayName;

  /** Starts `work` inside a transaction and lets it go on only when that transaction has ended. */
  async function afterTheEnd<T>(work: () => Promise<T>, inside: () => Promise<void>): Promise<{ ended: string; late: T | string }> {
    let release!: () => void;
    const over = new Promise<void>(r => { release = r; });
    let late!: Promise<T | string>;
    const ended = await s.transaction(async () => {
      late = over.then(work).catch((e: unknown) => `failed: ${(e as Error).message}`);
      await inside();
    }).then(() => 'committed', () => 'rolled back');
    release();
    return { ended, late: await late };
  }

  it('reads what the transaction committed, and writes', async () => {
    const p = await people(s);
    const out = await afterTheEnd(async () => {
      const read = await nameOf(p.alice);
      await s.updateOwner(p.bob, { displayName: 'written late' });
      return read;
    }, async () => { await s.updateOwner(p.alice, { displayName: 'committed' }); });
    expect({ ...out, bob: await nameOf(p.bob) }).toEqual({ ended: 'committed', late: 'committed', bob: 'written late' });
  });

  it('goes on after a rollback, and sees nothing of what was undone', async () => {
    const p = await people(s);
    await s.updateOwner(p.alice, { displayName: 'before' });
    const out = await afterTheEnd(() => nameOf(p.alice), async () => {
      await s.updateOwner(p.alice, { displayName: 'undone' });
      throw new Error('undo');
    });
    expect(out).toEqual({ ended: 'rolled back', late: 'before' });
  });

  it('opens a transaction of its own, which is undone whole when it fails', async () => {
    const p = await people(s);
    await s.updateOwner(p.bob, { displayName: 'before' });
    const out = await afterTheEnd(async () => {
      await s.transaction(async () => {
        await s.updateOwner(p.bob, { displayName: 'half' });
        throw new Error('undo');
      }).catch(() => undefined);
      return s.transaction(() => s.savepoint(() => nameOf(p.bob)));
    }, async () => { await s.updateOwner(p.alice, { displayName: 'committed' }); });
    expect(out).toEqual({ ended: 'committed', late: 'before' });
  });

  it.each(['transaction', 'savepoint'] as const)('an inner %s nobody waited for stores nothing when the outer one is undone first', async (kind) => {
    const p = await people(s);
    await s.updateOwner(p.alice, { displayName: 'before' });
    await s.updateOwner(p.bob, { displayName: 'before' });
    let outerIsOver!: () => void;
    const over = new Promise<void>(r => { outerIsOver = r; });
    let wroteFirst!: () => void;
    const first = new Promise<void>(r => { wroteFirst = r; });
    let inner!: Promise<string>;
    await s.transaction(async () => {
      inner = s[kind](async () => {
        await s.updateOwner(p.alice, { displayName: 'half' });
        wroteFirst();
        await over;
        await s.updateOwner(p.bob, { displayName: 'half' });
      }).then(() => 'stored', () => 'refused');
      await first;
      throw new Error('undo');
    }).catch(() => undefined);
    outerIsOver();
    expect({ inner: await inner, alice: await nameOf(p.alice), bob: await nameOf(p.bob) }).toEqual({ inner: 'refused', alice: 'before', bob: 'before' });
  });
});
