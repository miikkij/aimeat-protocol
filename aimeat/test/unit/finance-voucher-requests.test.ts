/**
 * @file test/unit/finance-voucher-requests.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The arithmetic of a receipt and of its correction, on an in-memory storage: VAT from the
 *   gross amounts (services/finance/voucher-requests.ts), and which side of the reports a correction
 *   counts on (vouchers.ts reportSide), with the reports' own totals read back.
 *   The path over HTTP, MCP and the CLI is test/e2e-finance-voucher-mcp.ts.
 * @usage cd aimeat && pnpm exec vitest run test/unit/finance-voucher-requests.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-23 — Initial (wish-kuitin-kirjaus-chatista-ja-maventan-oikea-tili).
 */
import { describe, it, expect, beforeEach } from 'vitest';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import type { Storage } from '../../src/storage/interface.js';
import { resetVatSeedCache } from '../../src/services/finance/vat-codes.js';
import { vatFromGross } from '../../src/services/finance/voucher-requests.js';
import { bookVoucher, reverseVoucher } from '../../src/services/finance/vouchers.js';
import { vatPeriodReport } from '../../src/services/finance/vat-report.js';
import { pnlReport } from '../../src/services/finance/pnl.js';

const ALICE = 'alice@test-node';
const TODAY = new Date().toISOString().slice(0, 10);
const MONTH = TODAY.slice(0, 7);
const VAT_2550 = [{ vatCodeId: 'fi-std-2550', vatRateBp: 2550, netMinor: 1000, vatMinor: 255 }];

let storage: Storage;
beforeEach(() => { resetVatSeedCache(); storage = new SqliteStorage(':memory:'); });

describe('VAT from the gross amounts of a receipt', () => {
  const vat = (amount: number, rows: Parameters<typeof vatFromGross>[3]) => vatFromGross(storage, '2026-12-23', amount, rows);

  it('computes the net and the VAT, and net plus VAT is the gross to the cent', async () => {
    for (const gross of [1, 99, 1255, 3333, 99999]) {
      const [row] = await vat(gross, [{ vatCodeId: 'fi-std-2550', grossMinor: gross }]);
      expect(row!.netMinor + row!.vatMinor).toBe(gross);
    }
    expect(await vat(1255, [{ vatCodeId: 'fi-std-2550', grossMinor: 1255 }])).toEqual(VAT_2550);
  });
  it('keeps the printed VAT within 10 cents, and refuses the 11th', async () => {
    expect((await vat(1255, [{ vatCodeId: 'fi-std-2550', grossMinor: 1255, vatMinor: 265 }]))[0]).toMatchObject({ netMinor: 990, vatMinor: 265 });
    await expect(vat(1255, [{ vatCodeId: 'fi-std-2550', grossMinor: 1255, vatMinor: 266 }])).rejects.toMatchObject({ code: 'VAT_AMOUNT_MISMATCH' });
  });
  it('adds two rows of one code together, and refuses a total that is not the voucher', async () => {
    const two = [{ vatCodeId: 'fi-std-2550', grossMinor: 1255 }, { vatCodeId: 'fi-std-2550', grossMinor: 1255 }];
    expect(await vat(2510, two)).toEqual([{ vatCodeId: 'fi-std-2550', vatRateBp: 2550, netMinor: 2000, vatMinor: 510 }]);
    await expect(vat(2511, two)).rejects.toMatchObject({ code: 'VAT_TOTAL_MISMATCH' });
  });
});

describe('a correction counts on the side it corrects', () => {
  const book = (over: Partial<Parameters<typeof bookVoucher>[2]>) => bookVoucher(storage, ALICE, {
    organismId: null, date: TODAY, description: 'x', direction: 'expense', source: 'receipt', amountMinor: 1255, vatBreakdown: VAT_2550, ...over,
  });
  const totals = async () => {
    const v = await vatPeriodReport(storage, ALICE, MONTH, MONTH);
    const p = await pnlReport(storage, ALICE, MONTH, MONTH);
    return { sales: v.totalSalesVatMinor, purchases: v.totalPurchasesVatMinor, income: p.totalIncomeMinor, expense: p.totalExpenseMinor };
  };
  const NOTHING = { sales: 0, purchases: 0, income: 0, expense: 0 };

  it.each([
    ['a purchase', {}, { ...NOTHING, purchases: 255, expense: 1000 }],
    ['a purchase that names an invoice', { invoiceId: 'inv-1' }, { ...NOTHING, purchases: 255, expense: 1000 }],
    ['a sale', { direction: 'income', source: 'invoice', invoiceId: 'inv-1' }, { ...NOTHING, sales: 255, income: 1000 }],
    ['a paid credit note', { direction: 'expense', source: 'invoice', invoiceId: 'inv-1' }, { ...NOTHING, sales: -255, income: -1000 }],
  ] as const)('%s, and its reversal takes it all away', async (_name, over, counted) => {
    const v = await book(over);
    expect(await totals()).toEqual(counted);
    await reverseVoucher(storage, ALICE, v.id, 'test');
    expect(await totals()).toEqual(NOTHING);
    await expect(reverseVoucher(storage, ALICE, v.id, 'again')).rejects.toMatchObject({ code: 'ALREADY_REVERSED' });
  });

  it('a reversal booked before the reference existed still stops a second one', async () => {
    const v = await book({});
    await book({ direction: 'income', source: 'manual', reversesVoucherId: v.id });
    await expect(reverseVoucher(storage, ALICE, v.id, 'again')).rejects.toMatchObject({ code: 'ALREADY_REVERSED' });
  });

  it('the profit and loss of one company names that company\'s VAT, not the account\'s', async () => {
    await book({ organismId: 'org-a', direction: 'income', source: 'manual' });
    await book({ organismId: 'org-b', direction: 'income', source: 'manual' });
    expect((await pnlReport(storage, ALICE, MONTH, MONTH, { companyId: null, organismId: 'org-a' })).vatPayableMinor).toBe(255);
  });
});
