/**
 * @file test/unit/prover-fn-currency-case.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Proof run on the finance change of security review portion 44: a voucher whose currency was
 *   sent as "eur" (POST /v1/finance/vouchers takes any three letters and stores them as they came) is euros
 *   in the result and in the voucher CSV alike.
 * @usage cd aimeat && pnpm exec vitest run test/unit/prover-fn-currency-case.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-23 — Initial.
 */
import { afterAll, beforeAll, expect, it } from 'vitest';
import { createStorage } from '../../src/storage/storage-factory.js';
import type { Storage } from '../../src/storage/interface.js';
import { bookVoucher } from '../../src/services/finance/vouchers.js';
import { eachVoucher } from '../../src/services/finance/book-rows.js';
import { vouchersCsv } from '../../src/services/finance/export.js';
import { pnlReport } from '../../src/services/finance/pnl.js';

const owner = 'alice@unit-prover-fn-002';
let storage: Storage & { close(): void | Promise<void> };
beforeAll(async () => { storage = await createStorage({ provider: 'sqlite', sqlitePath: ':memory:' }) as typeof storage; }, 60_000);
afterAll(async () => { await storage.close(); });

it('a voucher of "eur" has its amount in the euro column, as the result counts it', async () => {
  await bookVoucher(storage, owner, { date: '2026-06-15', description: 'Kahvit', direction: 'expense', source: 'receipt', amountMinor: 1_250, currency: 'eur' });
  expect(await pnlReport(storage, owner, '2026-01', '2026-12')).toMatchObject({ currency: 'EUR', totalExpenseMinor: 1_250 });
  let csv = '';
  for await (const piece of vouchersCsv(eachVoucher(storage, { ownerGhii: owner }))) csv += piece;
  const [head, row] = csv.replace(/^\uFEFF/, '').trim().split('\r\n').map((l) => l.split(';'));
  expect(row[head.indexOf('summa_eur')]).toBe('12,50');
});
