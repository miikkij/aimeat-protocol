/**
 * @file test/unit/wallet-divided-holds.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The lines that divide an earlier hold are not counted a second time in the lifetime sums
 *   (security review portion 43, F-b28ee41945). The rows come from the real hold, settlement and refund
 *   (services/morsel/morsel.ts), so the sums are compared with what the balances did: a hold of 11 whose fee is
 *   burned is 11 out, not 12, and nothing is left unrecorded. The two readers of the sums agree, the rows
 *   themselves stay, and the kinds that are debits of their own still count.
 * @usage cd aimeat && pnpm exec vitest run test/unit/wallet-divided-holds.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-23 — Initial (security review portion 43).
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import type { Storage, WalletTransaction, WorkRecord } from '../../src/storage/interface.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import { setThisNodeId } from '../../src/utils/gaii.js';
import { holdEscrow, settlePayment, takeBackFromProvider } from '../../src/services/morsel/morsel.js';
import { lifetimeFromTypeSums, lifetimeOf } from '../../src/services/wallet/wallet-stats.js';

const NODE = 'aimeat-unit-divided';
const ALICE = `alice@${NODE}`; const BOB = `bob@${NODE}`;
const config = { ...loadConfig().config, nodeId: NODE } as AimeatConfig;
let storage: Storage;

const work = (trackingCode: string): WorkRecord => {
  const now = new Date().toISOString();
  return {
    trackingCode, status: 'accepted', actionId: 'a', providerGaii: BOB, requesterGaii: ALICE, input: {},
    cost: { toll: 10, networkFee: 1, total: 11, inEscrow: 11 }, ttlExpiresAt: now, createdAt: now, updatedAt: now,
  } as WorkRecord;
};
/** Both readers of the sums for `ghii`, checked against each other, with the balance as it is. */
async function sums(ghii: string) {
  const balance = (await storage.getGHII(ghii))!.morselBalance!;
  const fromRows = lifetimeOf(await storage.getTransactions(ghii, 1000), balance);
  const fromSums = lifetimeFromTypeSums(await storage.sumTransactionsByType(undefined, ghii), balance);
  expect(fromSums).toEqual(fromRows);
  return { balance, ...fromRows };
}

beforeEach(async () => {
  storage = new SqliteStorage(':memory:') as unknown as Storage;
  setThisNodeId(NODE);
  const now = new Date().toISOString();
  for (const name of ['alice', 'bob']) {
    await storage.createGHII({ username: name, nodeId: NODE, ghii: `${name}@${NODE}`, displayName: name, verificationLevel: 0, ownerName: name, totpEnabled: false, morselBalance: 100, loginCount: 0, createdAt: now, updatedAt: now } as never);
  }
});
afterEach(() => { setThisNodeId(null); (storage as unknown as { close(): void }).close(); });

describe('a hold and the lines that divide it', () => {
  it('a delivered request: the requester spent what was held, once, and the parts are listed and marked', async () => {
    const w = work('tc-divided-1');
    await storage.createWork(w);
    expect(await holdEscrow(storage, ALICE, BOB, w.trackingCode, 11)).toBe(true);
    await settlePayment(storage, config, w);
    const a = await sums(ALICE);
    expect(a.balance).toBe(89);
    expect([a.spent, a.out, a.ledger_sum]).toEqual([11, 11, -11]);
    // 100 came without a row, and that is all that did.
    expect(a.unrecorded).toBe(100);
    const parts = Object.entries(a.by_type).filter(([, l]) => l.divides_earlier_hold);
    expect(parts.length).toBeGreaterThan(0);
    expect(a.total_rows).toBe(Object.values(a.by_type).reduce((n, l) => n + l.count, 0));
    const b = await sums(BOB);
    expect([b.balance, b.earned, b.ledger_sum, b.unrecorded]).toEqual([110, 10, 10, 100]);
  });

  it('a ruling that burns a part: the provider\'s sums follow the provider\'s balance', async () => {
    const w = work('tc-divided-2');
    await storage.createWork(w);
    expect(await holdEscrow(storage, ALICE, BOB, w.trackingCode, 11)).toBe(true);
    await settlePayment(storage, config, w);
    await storage.transaction(() => takeBackFromProvider(storage, w, { toRequester: 6, burned: 2 }));
    for (const who of [ALICE, BOB]) {
      const s = await sums(who);
      expect([who, s.unrecorded]).toEqual([who, 100]);
      expect(s.ledger_sum).toBe(s.balance - 100);
    }
  });

  it('use kept: debits of their own still count, and a kind the list does not know counts too', () => {
    const row = (type: string, amount: number) => ({ id: `t-${type}`, gaii: ALICE, type, amount, timestamp: '2026-12-23T00:00:00.000Z' } as WalletTransaction);
    const l = lifetimeOf([row('escrow_hold', -5), row('pacing_burn', -4), row('extension_pay', -3), row('something_new', -2)], 0);
    expect([l.spent, l.out, l.ledger_sum]).toEqual([14, 14, -14]);
    expect(l.by_type.pacing_burn).toEqual({ count: 1, sum: -4 });
  });
});
