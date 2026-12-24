/**
 * @file src/storage/repositories/wallet.repository.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Storage-interface contract for the wallet/morsel transaction ledger: append a
 *   transaction and read a principal's (or all) transaction history — implemented per backend.
 *
 * @structure
 *   - WalletRepository: interface implemented per backend
 *   - addTransaction / getTransactions(gaii) / listAllTransactions: append + per-gaii / global reads
 *
 * @version-history
 *   2026-12-23 — listTransactionsPage: a page and its row count from the database (security review portion 43).
 *   2026-11-09 — sumTransactionsByType takes an optional principal, so GET /v1/wallet sums one ledger
 *     in the database instead of reading up to 100 000 of its rows.
 *   2026-10-31 — sumTransactionsSince takes an optional counterparty (secaudit2026oct31w2 round 10).
 *   2026-10-16 — getTransactions states its order: newest first, on every backend (QA audit D4-04).
 *   2026-10-15 — sumTransactionsByType: per-type totals computed in the database, for the admin dashboard's all-time figures (feature-list audit #169).
 *   2026-10-15 — sumTransactionsSince: the positive amounts of some transaction types since a moment,
 *     summed by the database; the daily mint ceiling read only the newest 10 000 rows (feature-list audit 176).
 *   v1.2.0 — 2026-09-09 — deleteTransactions deleted: no caller.
 *   v1.1.0 — 2026-08-10 — findTransactionByTrackingCode for the settlement replay guard (audit June H-4).
 *   v1.0.0 — 2026-07-13 — Header added; file pre-dates header standard
 */
import type { WalletTransaction } from '../interface.js';

export interface WalletRepository {
  addTransaction(tx: WalletTransaction): Promise<WalletTransaction>;
  /** The principal's newest `limit` transactions, NEWEST FIRST on every backend (timestamp, then id).
   *  SQLite returned the same window oldest first until 2026-10-16 (QA audit D4-04). */
  getTransactions(gaii: string, limit?: number): Promise<WalletTransaction[]>;
  /** One page of the principal's transactions in the order of getTransactions, with the number of rows
   *  the page is taken from (of one `type` when given). The database takes the page and counts, so the
   *  size of the ledger never reaches the process. */
  listTransactionsPage(gaii: string, page: { type?: string; limit: number; offset?: number }): Promise<{ rows: WalletTransaction[]; total: number }>;
  /** One transaction by its exact tracking code and type, or null. Replay guards use this instead
   *  of scanning a bounded recent list: a settlement that scrolled out of the window used to look
   *  like a new one (audit: the June H-4 finding). */
  findTransactionByTrackingCode(gaii: string, trackingCode: string, type: string): Promise<WalletTransaction | null>;
  listAllTransactions(limit?: number): Promise<WalletTransaction[]>;
  /** The sum of the positive amounts of these transaction types since `since` (ISO), by the database;
   *  with `counterparty`, only the rows that name it (a peer node's settlements, settlement-ceiling.ts). */
  sumTransactionsSince(types: readonly string[], since: string, counterparty?: string): Promise<number>;
  /**
   * Totals per transaction type, computed in the database over the WHOLE ledger, or over the rows at
   * or after `since` (an ISO timestamp). listAllTransactions stops at the newest 10 000 rows, so an
   * "all time" figure summed from it covered only that window (feature-list audit #169).
   * With `gaii`, only that principal's ledger, the identity resolved as getTransactions resolves it.
   */
  sumTransactionsByType(since?: string, gaii?: string): Promise<TransactionTypeSum[]>;
}

/** One transaction type's totals: the row count, the signed sum and the sum of absolute amounts. */
export interface TransactionTypeSum {
  type: string;
  count: number;
  total: number;
  absTotal: number;
}
