/**
 * @file test/unit/wallet-balance-events.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A write that moves a morsel balance fires the wallet domain for its account, and a
 *   write that moved nothing fires none (src/services/wallet/balance-events.ts). Until 2026-12-19
 *   the domain was fired by hand in four code paths and not in the thirty others, so an open
 *   balance learned of an allowance and never of a spend.
 * @usage pnpm exec vitest run test/unit/wallet-balance-events.test.ts
 * @version-history
 *   v1.1.0 - 2026-12-22 - The options of a transaction and a run that is repeated.
 *   v1.0.0 - 2026-12-19 - Initial.
 */
import { describe, it, expect, beforeEach } from 'vitest';
import type { Storage } from '../../src/storage/interface.js';
import { installBalanceEvents, BALANCE_WRITES } from '../../src/services/wallet/balance-events.js';
import { onChangeEvent, type ChangeEvent } from '../../src/services/event-bus.js';

const seen: ChangeEvent[] = [];
onChangeEvent((evt) => { if (evt.domain === 'wallet') seen.push(evt); });

/** A storage that holds one balance and answers as the providers do. */
function fakeStorage() {
  const s = {
    balance: 10,
    self: [] as unknown[],
    async debitBalance(this: unknown, _gaii: string, amount: number): Promise<boolean> {
      s.self.push(this);
      if (amount > s.balance) return false;
      s.balance -= amount;
      return true;
    },
    async creditBalance(this: unknown, _gaii: string, amount: number): Promise<boolean> { s.self.push(this); s.balance += amount; return amount > 0; },
    async creditBalanceCapped(this: unknown, _gaii: string, amount: number, cap: number): Promise<number> {
      s.self.push(this);
      const added = Math.max(0, Math.min(amount, cap - s.balance));
      s.balance += added;
      return added;
    },
  };
  return s;
}

describe('a balance write tells the live stream', () => {
  beforeEach(() => { seen.length = 0; });

  it('wraps exactly the three methods that move a balance', () => {
    expect([...BALANCE_WRITES]).toEqual(['debitBalance', 'creditBalance', 'creditBalanceCapped']);
  });

  it('a spend fires the wallet domain for the account whose balance moved, and answers as before', async () => {
    const s = fakeStorage();
    installBalanceEvents(s as unknown as Storage);
    expect(await s.debitBalance('bot#alice@node-a', 4)).toBe(true);
    expect(s.balance).toBe(6);
    expect(seen.map((e) => e.ownerGaii)).toEqual(['bot#alice@node-a']);
    expect(s.self[0], 'the method still runs on the storage itself').toBe(s);
  });

  it('a refused spend fires nothing', async () => {
    const s = fakeStorage();
    installBalanceEvents(s as unknown as Storage);
    expect(await s.debitBalance('alice@node-a', 50)).toBe(false);
    expect(s.balance).toBe(10);
    expect(seen).toEqual([]);
  });

  it('a credit fires it, and a capped credit only when it added something', async () => {
    const s = fakeStorage();
    installBalanceEvents(s as unknown as Storage);
    expect(await s.creditBalance('alice@node-a', 3)).toBe(true);
    expect(await s.creditBalanceCapped('alice@node-a', 5, 13)).toBe(0);
    expect(await s.creditBalanceCapped('alice@node-a', 5, 15)).toBe(2);
    expect(seen.length).toBe(2);
    expect(seen.every((e) => e.ownerGaii === 'alice@node-a')).toBe(true);
  });

  it('a transaction gets its options, and a run that is repeated tells only what its last run moved', async () => {
    const s = fakeStorage();
    const got: unknown[] = [];
    // As the PostgreSQL provider does after a lost deadlock: the first run is rolled back, and fn runs again.
    const storage = Object.assign(s, { async transaction(fn: () => Promise<unknown>, opts?: unknown) { got.push(opts); await fn(); s.balance = 10; return fn(); } });
    installBalanceEvents(storage as unknown as Storage);
    let runs = 0;
    await (storage as unknown as Storage).transaction(async () => {
      await s.debitBalance(++runs === 1 ? 'alice@node-a' : 'bob@node-a', 1);
    }, { againOnDeadlock: true });
    expect(got).toEqual([{ againOnDeadlock: true }]);
    expect(seen.map((e) => e.ownerGaii)).toEqual(['bob@node-a']);
  });

  it('a second install adds no second event', async () => {
    const s = fakeStorage();
    installBalanceEvents(s as unknown as Storage);
    installBalanceEvents(s as unknown as Storage);
    await s.debitBalance('alice@node-a', 1);
    expect(seen.length).toBe(1);
  });

  it('a write that throws fires nothing and throws on', async () => {
    const s = fakeStorage();
    s.debitBalance = async () => { throw new Error('database gone'); };
    installBalanceEvents(s as unknown as Storage);
    await expect(s.debitBalance('alice@node-a', 1)).rejects.toThrow('database gone');
    expect(seen).toEqual([]);
  });
});
