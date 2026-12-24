/**
 * @file src/services/wallet/transactions.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description An account's wallet transactions as every surface reads and shows them: the read under the
 *   owner's GHII (the wallet is the person's, shared by every agent of the account) and the one row view.
 *   GET /v1/wallet/transactions, its deprecated alias /v1/wallet/history, the Wallet tab's composite
 *   (GET /v1/wallet/overview) and aimeat_wallet_transactions all use them. The MCP tool mapped its own
 *   six fields, so the `initiator_gaii` REST answers since 2026-07 (which agent or connected app made
 *   the call) never reached an AI asking over MCP (security review portion 17, coherence C6); the
 *   composite and the alias mapped their own six fields too, so the Wallet tab's first rows did not
 *   name the agent (portion 43, coherence C9).
 *
 *   The database takes the page. The list route and the composite read up to 100 000 rows into the
 *   process and cut the page there, on every request (portion 43).
 * @structure readOwnerTransactions · readOwnerTransactionPage · listNumber · walletTransactionView
 * @usage
 *   const { rows, total } = await readOwnerTransactionPage(storage, ownerName, { limit: 50, offset: 0 });
 *   res.json({ transactions: rows.map(walletTransactionView), total });
 * @version-history
 *   v1.1.0 — 2026-12-23 — readOwnerTransactionPage: the page and the row count come from the database, for
 *     the list route, its alias and the Wallet tab (security review portion 43).
 *   v1.0.0 — 2026-12-16 — Initial: the read and the row view of routes/wallet.ts, which the MCP tool calls
 *     too (security review portion 17, coherence C6).
 */
import type { Storage, WalletTransaction } from '../../storage/interface.js';

/** The account's transactions, newest first, at most `limit`; none for an account with no GHII record. */
export async function readOwnerTransactions(storage: Storage, ownerName: string, limit: number): Promise<WalletTransaction[]> {
  return (await readOwnerTransactionPage(storage, ownerName, { limit })).rows;
}

/**
 * One page of the account's transactions, newest first, and how many rows there are in all (of `type`
 * when given). An account with no GHII record has none.
 */
export async function readOwnerTransactionPage(
  storage: Storage, ownerName: string, page: { type?: string; limit: number; offset?: number },
): Promise<{ rows: WalletTransaction[]; total: number }> {
  const ghiiRecord = await storage.getGHIIByOwner(ownerName);
  return ghiiRecord ? storage.listTransactionsPage(ghiiRecord.ghii, page) : { rows: [], total: 0 };
}

/**
 * A page number or a page size from a query string: a whole number from 1 to `max`, and `fallback` for
 * anything that is not a number. A limit of -1 reached the database, which SQLite reads as "no limit".
 */
export function listNumber(value: unknown, fallback: number, max: number): number {
  const n = parseInt(String(value ?? ''), 10);
  return Number.isNaN(n) ? fallback : Math.min(max, Math.max(1, n));
}

/** One transaction on the wire. */
export function walletTransactionView(tx: WalletTransaction) {
  return {
    id: tx.id,
    type: tx.type,
    amount: tx.amount,
    counterparty_gaii: tx.counterpartyGaii,
    tracking_code: tx.trackingCode,
    // Who made the call, when that was not you: one of your agents, or an app you connected.
    initiator_gaii: tx.initiatorGaii ?? null,
    timestamp: tx.timestamp,
  };
}
