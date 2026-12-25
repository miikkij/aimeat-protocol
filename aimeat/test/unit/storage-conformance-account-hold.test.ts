/**
 * @file test/unit/storage-conformance-account-hold.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description AccountHoldRepository on both providers: a write that holds an account and the erasure of
 *   that account wait for each other, whichever began first; the work of a hold is stored whole or not at
 *   all; and a hold inside an open transaction is part of it. Each case runs on every configured provider
 *   and, where both run, requires the same answer.
 * @usage cd aimeat && pnpm exec vitest run test/unit/storage-conformance-account-hold.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-25 — Initial (security review portion 58).
 */
import { describe, it, expect } from 'vitest';
import { requirePostgresWhenAsked } from './postgres-arm.js';
import { people, twoProviders, type TestStorage } from './erasure-test-kit.js';

requirePostgresWhenAsked('storage-conformance-account-hold');
const { names, storageOf } = twoProviders(['sqlite', ...(process.env.DATABASE_URL ? ['postgres-kysely'] : [])]);

/** Run on every provider, with accounts of its own, and require one answer. */
async function onEach<T>(fn: (s: TestStorage, alice: string) => Promise<T>): Promise<T> {
  const out: T[] = [];
  for (const n of names) {
    const s = storageOf(n);
    out.push(await fn(s, (await people(s)).alice));
  }
  for (const o of out.slice(1)) expect(o).toEqual(out[0]);
  return out[0]!;
}

/** A point the test opens by hand. */
function gate(): { open: () => void; opened: Promise<void> } {
  let open!: () => void;
  const opened = new Promise<void>(r => { open = r; });
  return { open, opened };
}
const nameOf = async (s: TestStorage, owner: string) => (await s.getOwner(owner))?.displayName;
const pause = () => new Promise<void>(r => { setTimeout(r, 150); });

describe('the hold of an account', () => {
  it('the erasure waits for a write that holds the account', async () => {
    expect(await onEach(async (s, alice) => {
      const order: string[] = [];
      const [inside, go] = [gate(), gate()];
      const write = s.withAccounts([alice], async () => {
        inside.open();
        await go.opened;
        await s.updateOwner(alice, { displayName: 'written' });
        order.push('write');
      });
      await inside.opened;
      const erasure = s.transaction(async () => {
        await s.holdAccountForErasure(alice);
        order.push(`erasure reads ${await nameOf(s, alice)}`);
      });
      await pause();
      go.open();
      await Promise.all([write, erasure]);
      return order;
    })).toEqual(['write', 'erasure reads written']);
  });

  it('a write waits for an erasure that holds the account, and reads what it left', async () => {
    expect(await onEach(async (s, alice) => {
      const order: string[] = [];
      const [inside, go] = [gate(), gate()];
      const erasure = s.transaction(async () => {
        await s.holdAccountForErasure(alice);
        inside.open();
        await go.opened;
        await s.updateOwner(alice, { displayName: 'erased' });
        order.push('erasure');
      });
      await inside.opened;
      const write = s.withAccounts([alice], async () => { order.push(`write reads ${await nameOf(s, alice)}`); });
      await pause();
      go.open();
      await Promise.all([write, erasure]);
      return order;
    })).toEqual(['erasure', 'write reads erased']);
  });

  it('gives the answer of the work, and stores nothing of a work that fails', async () => {
    expect(await onEach(async (s, alice) => {
      const answer = await s.withAccounts([alice], async () => { await s.updateOwner(alice, { displayName: 'kept' }); return 7; });
      const failed = await s.withAccounts([alice], async () => { await s.updateOwner(alice, { displayName: 'lost' }); throw new Error('no'); })
        .catch((e: Error) => e.message);
      return [answer, failed, await nameOf(s, alice)];
    })).toEqual([7, 'no', 'kept']);
  });

  it('inside an open transaction it goes with that transaction; an account nobody has holds nothing up', async () => {
    expect(await onEach(async (s, alice) => {
      await s.updateOwner(alice, { displayName: 'before' });
      const failed = await s.transaction(async () => {
        await s.withAccounts([alice, 'nobody-has-this-name'], () => s.updateOwner(alice, { displayName: 'inside' }));
        throw new Error('rolled back');
      }).catch((e: Error) => e.message);
      return [failed, await nameOf(s, alice), await s.withAccounts(['nobody-has-this-name'], async () => 'ran')];
    })).toEqual(['rolled back', 'before', 'ran']);
  });
});
