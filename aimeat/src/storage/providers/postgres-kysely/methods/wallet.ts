/**
 * @file src/storage/providers/postgres-kysely/methods/wallet.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Wallet transaction ledger for the Postgres+Kysely backend (Transaction table) plus the
 *   atomic morsel-BALANCE mutations (debit/credit/creditCapped) on GHIIRecord.morselBalance —
 *   all balance ops resolve any GAII/GEAI/bare-name to the owner GHII first (agents hold no balance).
 *   Translated 1:1 from the SQLite/Prisma implementations.
 * @version-history
 *   2026-12-23 — listTransactionsPage: a page and its row count from the database (security review portion 43).
 *   2026-10-31 — sumTransactionsSince takes an optional counterparty, for the per-peer settlement ceiling
 *     (services/settlement-ceiling.ts; secaudit2026oct31w2 round 10).
 *   2026-10-16 — getTransactions breaks a timestamp tie by id, the order SQLite uses (QA audit D4-04).
 *   2026-11-09 — sumTransactionsByType(since, gaii): one principal's ledger, resolved as getTransactions resolves it.
 *   2026-10-15 — sumTransactionsByType: per-type totals in one GROUP BY (feature-list audit #169).
 *   2026-10-15 — sumTransactionsSince: the positive amounts of some transaction types since a moment,
 *     summed by the database; the daily mint ceiling read only the newest 10 000 rows (feature-list audit 176).
 *   v1.4.0 — 2026-09-26 — resolveGhii moved to ../ghii-resolve.ts by pure extraction, so the owner
 *     cascade gives an erased person's requesters their held morsels back through the same resolver.
 *   v1.3.0 — 2026-09-09 — deleteTransactions and transferBalance deleted: no caller.
 *   v1.2.0 — 2026-08-16 — The ledger resolves the principal on both sides, the way every balance op
 *     already did: a row written with an agent GAII is filed under the owner GHII (with initiatorGaii
 *     keeping who acted), and a lookup by an agent GAII resolves too, so the federation replay guard
 *     still finds what it wrote. Before this, an agent earning on a work item moved the owner balance
 *     and left a row no wallet surface could see. E2E test-quality audit, reported and then fixed.
 *   v1.1.0 — 2026-07-15 — Phase 5: atomic balance mutations (debit/credit/creditCapped/transfer).
 *   v1.0.0 — 2026-07-15 — Phase 5: wallet transaction ledger on Postgres+Kysely.
 */
import { sql } from 'kysely';
import type { Selectable } from 'kysely';
import type { WalletTransaction } from '../../../interface.js';
import type { TransactionTypeSum } from '../../../repositories/wallet.repository.js';
import type { Transaction } from '../db-types.js';
import type { PostgresKyselyStorage } from '../index.js';
import { resolveGhii } from '../ghii-resolve.js';

function mapTx(r: Selectable<Transaction>): WalletTransaction {
  return {
    id: r.txId, gaii: r.gaii, type: r.type, amount: r.amount,
    counterpartyGaii: r.counterpartyGaii ?? undefined, trackingCode: r.trackingCode ?? undefined,
    initiatorGaii: r.initiatorGaii ?? undefined,
    timestamp: (r.timestamp instanceof Date ? r.timestamp : new Date(r.timestamp)).toISOString(),
  };
}

export const walletMethods = {
  // ── The ledger is filed under the HUMAN, on both sides of the read/write pair ──
  // There is one balance per person (GHIIRecord.morselBalance) and every balance op below already
  // resolves any principal to it. The ledger did not: a row written with an agent's GAII stayed
  // filed under that GAII, while every wallet surface reads the owner's GHII with an exact match.
  // So an agent earning on a work item moved the owner's balance and left no row explaining it.
  // Resolving on WRITE alone would be worse than the bug — the settlement replay guard looks a
  // tracking code up by the identity it was written with, and a guard that stops finding the
  // original row lets a signed settlement be credited twice — so both sides resolve here.
  // `initiatorGaii` keeps who acted, which is the whole reason that column exists.
  async addTransaction(this: PostgresKyselyStorage, tx: WalletTransaction): Promise<WalletTransaction> {
    const owner = await resolveGhii(this.db, tx.gaii);
    const filedUnder = owner ?? tx.gaii;
    const initiator = tx.initiatorGaii ?? (filedUnder !== tx.gaii ? tx.gaii : null);
    const [row] = await this.db.insertInto('Transaction').values({
      txId: tx.id, gaii: filedUnder, type: tx.type, amount: tx.amount,
      counterpartyGaii: tx.counterpartyGaii ?? null, trackingCode: tx.trackingCode ?? null,
      initiatorGaii: initiator, timestamp: new Date(tx.timestamp),
    }).returningAll().execute();
    return mapTx(row);
  },
  async getTransactions(this: PostgresKyselyStorage, gaii: string, limit = 50): Promise<WalletTransaction[]> {
    const identity = (await resolveGhii(this.db, gaii)) ?? gaii;
    const rows = await this.db.selectFrom('Transaction').selectAll().where('gaii', '=', identity).orderBy('timestamp', 'desc').orderBy('id', 'desc').limit(limit).execute();
    return rows.map(mapTx);
  },
  async listTransactionsPage(this: PostgresKyselyStorage, gaii: string, page: { type?: string; limit: number; offset?: number }): Promise<{ rows: WalletTransaction[]; total: number }> {
    let q = this.db.selectFrom('Transaction').where('gaii', '=', (await resolveGhii(this.db, gaii)) ?? gaii);
    if (page.type !== undefined) q = q.where('type', '=', page.type);
    const counted = await q.select(sql<string>`count(*)`.as('total')).executeTakeFirst();
    const rows = await q.selectAll().orderBy('timestamp', 'desc').orderBy('id', 'desc')
      .limit(page.limit).offset(page.offset ?? 0).execute();
    return { rows: rows.map(mapTx), total: Number(counted?.total ?? 0) };
  },
  async findTransactionByTrackingCode(this: PostgresKyselyStorage, gaii: string, trackingCode: string, type: string): Promise<WalletTransaction | null> {
    const identity = (await resolveGhii(this.db, gaii)) ?? gaii;
    const r = await this.db.selectFrom('Transaction').selectAll()
      .where('gaii', '=', identity).where('trackingCode', '=', trackingCode).where('type', '=', type)
      .executeTakeFirst();
    return r ? mapTx(r) : null;
  },
  async listAllTransactions(this: PostgresKyselyStorage, limit = 10000): Promise<WalletTransaction[]> {
    const rows = await this.db.selectFrom('Transaction').selectAll().orderBy('timestamp', 'desc').limit(Math.min(limit, 10000)).execute();
    return rows.map(mapTx);
  },
  async sumTransactionsByType(this: PostgresKyselyStorage, since?: string, gaii?: string): Promise<TransactionTypeSum[]> {
    let q = this.db.selectFrom('Transaction').select([
      'type',
      sql<string>`count(*)`.as('count'),
      sql<string>`coalesce(sum("amount"), 0)`.as('total'),
      sql<string>`coalesce(sum(abs("amount")), 0)`.as('absTotal'),
    ]);
    if (since) q = q.where('timestamp', '>=', new Date(since));
    if (gaii) q = q.where('gaii', '=', (await resolveGhii(this.db, gaii)) ?? gaii);
    const rows = await q.groupBy('type').execute();
    // count and sum come back as strings (bigint / numeric); the totals fit a JS number.
    return rows.map(r => ({ type: r.type, count: Number(r.count), total: Number(r.total), absTotal: Number(r.absTotal) }));
  },

  async sumTransactionsSince(this: PostgresKyselyStorage, types: readonly string[], since: string, counterparty?: string): Promise<number> {
    if (types.length === 0) return 0;
    let q = this.db.selectFrom('Transaction')
      .select(sql<string>`coalesce(sum(case when "amount" > 0 then "amount" else 0 end), 0)`.as('total'))
      .where('type', 'in', [...types])
      .where('timestamp', '>=', new Date(since));
    if (counterparty !== undefined) q = q.where('counterpartyGaii', '=', counterparty);
    const row = await q.executeTakeFirst();
    return Number(row?.total ?? 0);
  },
  // ── Atomic morsel-balance mutations (on GHIIRecord.morselBalance) ──
  async debitBalance(this: PostgresKyselyStorage, gaii: string, amount: number): Promise<boolean> {
    // SECURITY: reject negative/non-finite amounts — a negative amount would INVERT the subtraction and
    // mint morsels. 0 is allowed (no-op; free/0-cost escrow relies on it).
    if (!Number.isFinite(amount) || amount < 0) return false;
    const ghii = await resolveGhii(this.db, gaii);
    if (!ghii) return false;
    const r = await this.db.updateTable('Ghii')
      .set({ morselBalance: sql`COALESCE("morselBalance", 0) - ${amount}` })
      .where('ghii', '=', ghii).where(sql<boolean>`COALESCE("morselBalance", 0) >= ${amount}`)
      .executeTakeFirst();
    return Number(r.numUpdatedRows ?? 0) > 0;
  },
  async creditBalance(this: PostgresKyselyStorage, gaii: string, amount: number): Promise<boolean> {
    // SECURITY: reject negative/non-finite amounts (a negative credit would silently debit); 0 is a no-op.
    if (!Number.isFinite(amount) || amount < 0) return false;
    const ghii = await resolveGhii(this.db, gaii);
    if (!ghii) return false;
    const r = await this.db.updateTable('Ghii')
      .set({ morselBalance: sql`COALESCE("morselBalance", 0) + ${amount}` })
      .where('ghii', '=', ghii).executeTakeFirst();
    return Number(r.numUpdatedRows ?? 0) > 0;
  },
  async creditBalanceCapped(this: PostgresKyselyStorage, gaii: string, amount: number, cap: number): Promise<number> {
    // SECURITY: reject negative/non-finite amounts (NaN would slip past the actualCredit<=0 guard below).
    if (!Number.isFinite(amount) || amount < 0) return 0;
    const ghii = await resolveGhii(this.db, gaii);
    if (!ghii) return 0;
    return this.transaction(async () => {
      const trx = this.db;
      const row = await trx.selectFrom('Ghii').select('morselBalance').where('ghii', '=', ghii).forUpdate().executeTakeFirst();
      if (!row) return 0;
      const oldBalance = row.morselBalance ?? 0;
      if (oldBalance >= cap) return 0;
      const actualCredit = Math.min(amount, cap - oldBalance);
      if (actualCredit <= 0) return 0;
      await trx.updateTable('Ghii').set({ morselBalance: sql`COALESCE("morselBalance", 0) + ${actualCredit}` }).where('ghii', '=', ghii).execute();
      return actualCredit;
    });
  },
};
