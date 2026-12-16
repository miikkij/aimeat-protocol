/**
 * @file src/services/wallet/transactions.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description An account's wallet transactions as every surface reads and shows them: the read under the
 *   owner's GHII (the wallet is the person's, shared by every agent of the account) and the one row view.
 *   GET /v1/wallet/transactions and aimeat_wallet_transactions both use them. The MCP tool mapped its own
 *   six fields, so the `initiator_gaii` REST answers since 2026-07 (which agent or connected app made
 *   the call) never reached an AI asking over MCP (security review portion 17, coherence C6).
 * @structure readOwnerTransactions · walletTransactionView
 * @usage
 *   const rows = (await readOwnerTransactions(storage, ownerName, 20)).map(walletTransactionView);
 * @version-history
 *   v1.0.0 — 2026-12-16 — Initial: the read and the row view of routes/wallet.ts, which the MCP tool calls
 *     too (security review portion 17, coherence C6).
 */
import type { Storage, WalletTransaction } from '../../storage/interface.js';

/** The account's transactions, newest first, at most `limit`; none for an account with no GHII record. */
export async function readOwnerTransactions(storage: Storage, ownerName: string, limit: number): Promise<WalletTransaction[]> {
  const ghiiRecord = await storage.getGHIIByOwner(ownerName);
  return ghiiRecord ? storage.getTransactions(ghiiRecord.ghii, limit) : [];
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
