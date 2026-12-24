/**
 * @file src/storage/providers/sqlite/methods/wallet.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description SQLite methods for the domain of postgres-kysely/methods/wallet.ts (walletMethods), so a fix
 *   in one provider finds its twin by file name. Bodies moved verbatim from the files named in the version
 *   history; bound to SqliteStorage via the prototype merge in ../index.ts.
 * @structure walletMethods
 * @usage Object.assign(SqliteStorage.prototype, walletMethods) in ../index.ts
 * @version-history
 *   2026-12-23 — listTransactionsPage: a page and its row count from the database (security review portion 43).
 *   2026-10-31 — sumTransactionsSince takes an optional counterparty, for the per-peer settlement ceiling
 *     (services/settlement-ceiling.ts; secaudit2026oct31w2 round 10).
 *   2026-10-16 — getTransactions returns newest first, as PostgreSQL does; it reversed its newest-first
 *     window, so page 1 of the wallet history was the oldest rows here (QA audit D4-04).
 *   2026-11-09 — sumTransactionsByType(since, gaii): one principal's ledger, resolved as getTransactions resolves it.
 *   2026-10-15 — sumTransactionsByType: per-type totals in one GROUP BY (feature-list audit #169).
 *   2026-10-15 — sumTransactionsSince: the positive amounts of some transaction types since a moment,
 *     summed by the database; the daily mint ceiling read only the newest 10 000 rows (feature-list audit 176).
 *   v1.0.0 — 2026-10-05 — debitBalance, creditBalance, creditBalanceCapped moved here from agents.ts;
 *     addTransaction, getTransactions, findTransactionByTrackingCode, listAllTransactions,
 *     deserializeTransaction moved here from work.ts so the file mirrors postgres-kysely/methods/wallet.ts
 *     (secaudit 2026-10, M8).
 */
import type { WalletTransaction } from '../../../interface.js';
import type { TransactionTypeSum } from '../../../repositories/wallet.repository.js';
import type { SqliteStorage } from '../index.js';

export const walletMethods = {

  async debitBalance(this: SqliteStorage, gaii: string, amount: number): Promise<boolean> {
    // SECURITY: reject negative/non-finite amounts. A negative amount would INVERT the
    // subtraction (balance - (-n) = balance + n) and mint morsels. 0 is allowed (no-op;
    // free/0-cost work escrow relies on it).
    if (!Number.isFinite(amount) || amount < 0) return false;
    const ghii = this.resolveGhii(gaii);
    if (!ghii) return false;
    const result = this.db.prepare(
      `UPDATE ghiis SET morselBalance = COALESCE(morselBalance, 0) - ? WHERE ghii = ? AND COALESCE(morselBalance, 0) >= ?`
    ).run(amount, ghii, amount);
    return result.changes > 0;
  },

  async creditBalance(this: SqliteStorage, gaii: string, amount: number): Promise<boolean> {
    // SECURITY: reject negative/non-finite amounts (a negative credit would silently debit); 0 is a no-op.
    if (!Number.isFinite(amount) || amount < 0) return false;
    const ghii = this.resolveGhii(gaii);
    if (!ghii) return false;
    const result = this.db.prepare(
      `UPDATE ghiis SET morselBalance = COALESCE(morselBalance, 0) + ? WHERE ghii = ?`
    ).run(amount, ghii);
    return result.changes > 0;
  },

  async creditBalanceCapped(this: SqliteStorage, gaii: string, amount: number, cap: number): Promise<number> {
    // SECURITY: reject negative/non-finite amounts (NaN would slip past the actualCredit<=0 guard below).
    if (!Number.isFinite(amount) || amount < 0) return 0;
    const ghii = this.resolveGhii(gaii);
    if (!ghii) return 0;
    const txn = this.db.transaction(() => {
      const row = this.db.prepare('SELECT morselBalance FROM ghiis WHERE ghii = ?').get(ghii) as { morselBalance: number | null } | undefined;
      if (!row) return 0;
      const oldBalance = row.morselBalance ?? 0;
      if (oldBalance >= cap) return 0;
      const actualCredit = Math.min(amount, cap - oldBalance);
      if (actualCredit <= 0) return 0;
      this.db.prepare('UPDATE ghiis SET morselBalance = COALESCE(morselBalance, 0) + ? WHERE ghii = ?').run(actualCredit, ghii);
      return actualCredit;
    });
    return txn();
  },

  // ══════════════════════════════════════════════════════════
  // ── Wallet Transactions ──
  // ══════════════════════════════════════════════════════════

  // ── The ledger is filed under the HUMAN, on both sides of the read/write pair ──
  // There is one balance per person (GHIIRecord.morselBalance) and debitBalance/creditBalance
  // resolve any principal to it. The ledger did not: a row written with an agent's GAII stayed
  // filed under that GAII, while every wallet surface reads the owner's GHII with an exact match.
  // So an agent earning on a work item moved the owner's balance and left no row explaining it.
  // Resolving on WRITE alone would be worse than the bug — the settlement replay guard looks a
  // tracking code up by the same identity it was written with — so both sides resolve here.
  // `initiatorGaii` keeps who acted, which is the whole reason that column exists.
  async addTransaction(this: SqliteStorage, tx: WalletTransaction): Promise<WalletTransaction> {
    const filedUnder = this.resolveGhii(tx.gaii) ?? tx.gaii;
    const initiator = tx.initiatorGaii ?? (filedUnder !== tx.gaii ? tx.gaii : null);
    this.db.prepare(
      `INSERT INTO wallet_transactions (id, gaii, type, amount, counterpartyGaii, trackingCode, initiatorGaii, timestamp)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(
      tx.id, filedUnder, tx.type, tx.amount,
      tx.counterpartyGaii ?? null, tx.trackingCode ?? null, initiator, tx.timestamp,
    );
    return { ...tx, gaii: filedUnder, ...(initiator ? { initiatorGaii: initiator } : {}) };
  },

  async getTransactions(this: SqliteStorage, gaii: string, limit = 50): Promise<WalletTransaction[]> {
    const identity = this.resolveGhii(gaii) ?? gaii;
    const rows = this.db.prepare(
      'SELECT * FROM wallet_transactions WHERE gaii = ? ORDER BY timestamp DESC, id DESC LIMIT ?'
    ).all(identity, limit) as Record<string, unknown>[];
    return rows.map(r => this.deserializeTransaction(r));
  },

  async listTransactionsPage(this: SqliteStorage, gaii: string, page: { type?: string; limit: number; offset?: number }): Promise<{ rows: WalletTransaction[]; total: number }> {
    const where = page.type === undefined ? 'gaii = ?' : 'gaii = ? AND type = ?';
    const params = [this.resolveGhii(gaii) ?? gaii, ...(page.type === undefined ? [] : [page.type])];
    const { total } = this.db.prepare(`SELECT COUNT(*) AS total FROM wallet_transactions WHERE ${where}`).get(...params) as { total: number };
    const rows = this.db.prepare(
      `SELECT * FROM wallet_transactions WHERE ${where} ORDER BY timestamp DESC, id DESC LIMIT ? OFFSET ?`,
    ).all(...params, page.limit, page.offset ?? 0) as Record<string, unknown>[];
    return { rows: rows.map(r => this.deserializeTransaction(r)), total: Number(total) };
  },

  async findTransactionByTrackingCode(this: SqliteStorage, gaii: string, trackingCode: string, type: string): Promise<WalletTransaction | null> {
    const identity = this.resolveGhii(gaii) ?? gaii;
    const row = this.db.prepare(
      'SELECT * FROM wallet_transactions WHERE gaii = ? AND trackingCode = ? AND type = ? LIMIT 1'
    ).get(identity, trackingCode, type) as Record<string, unknown> | undefined;
    return row ? this.deserializeTransaction(row) : null;
  },

  async listAllTransactions(this: SqliteStorage, limit = 10000): Promise<WalletTransaction[]> {
    const rows = this.db.prepare('SELECT * FROM wallet_transactions ORDER BY timestamp DESC LIMIT ?').all(Math.min(limit, 10000)) as Record<string, unknown>[];
    return rows.map(r => this.deserializeTransaction(r));
  },

  async sumTransactionsByType(this: SqliteStorage, since?: string, gaii?: string): Promise<TransactionTypeSum[]> {
    // The timestamps are ISO strings in UTC, so a string comparison orders them.
    const where: string[] = [];
    const params: unknown[] = [];
    if (since) { where.push('timestamp >= ?'); params.push(since); }
    if (gaii) { where.push('gaii = ?'); params.push(this.resolveGhii(gaii) ?? gaii); }
    const rows = this.db.prepare(
      `SELECT type, COUNT(*) AS count, COALESCE(SUM(amount), 0) AS total, COALESCE(SUM(ABS(amount)), 0) AS absTotal
       FROM wallet_transactions ${where.length ? `WHERE ${where.join(' AND ')}` : ''} GROUP BY type`,
    ).all(...params) as { type: string; count: number; total: number; absTotal: number }[];
    return rows.map(r => ({ type: r.type, count: Number(r.count), total: Number(r.total), absTotal: Number(r.absTotal) }));
  },

  async sumTransactionsSince(this: SqliteStorage, types: readonly string[], since: string, counterparty?: string): Promise<number> {
    if (types.length === 0) return 0;
    const byCounterparty = counterparty !== undefined;
    const row = this.db.prepare(
      `SELECT COALESCE(SUM(CASE WHEN amount > 0 THEN amount ELSE 0 END), 0) AS total FROM wallet_transactions
       WHERE type IN (${types.map(() => '?').join(', ')}) AND timestamp >= ?${byCounterparty ? ' AND counterpartyGaii = ?' : ''}`,
    ).get(...types, since, ...(byCounterparty ? [counterparty] : [])) as { total: number };
    return Number(row.total);
  },

  deserializeTransaction(this: SqliteStorage, row: Record<string, unknown>): WalletTransaction {
    const record: WalletTransaction = {
      id: row.id as string,
      gaii: row.gaii as string,
      type: row.type as string,
      amount: row.amount as number,
      timestamp: row.timestamp as string,
    };
    if (row.counterpartyGaii) record.counterpartyGaii = row.counterpartyGaii as string;
    if (row.trackingCode) record.trackingCode = row.trackingCode as string;
  if (row.initiatorGaii) record.initiatorGaii = row.initiatorGaii as string;
    return record;
  },
};
