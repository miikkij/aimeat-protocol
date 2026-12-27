/**
 * @file src/services/db/wallet-tab-db-service.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Purpose-built Application DB Service for the profile Wallet tab — the ONE call behind
 *   GET /v1/wallet/overview. The tab mounts a 5-request fan-out: the tab itself (wallet + transactions),
 *   plus two child sections (SellingSection → /v1/commerce/payout; MoneyActivity → checkout-sessions +
 *   orders). This folds the FOUR core reads (wallet + transactions + checkout-sessions + orders) into one
 *   read scope; the ledger's totals and its newest rows come from the database. The Selling & payments section reads the seller's payout rails from a different endpoint and
 *   is conditionally rendered, so it stays self-fetching. Single-master: serves the Wallet tab mount
 *   only; the individual endpoints stay for interactive re-fetches.
 *
 * @structure WalletTabService.overview(ownerName, ownerGhii) → { wallet, transactions, checkoutSessions, orders }
 * @usage const w = await createWalletTabService(config, storage).overview(owner, `${owner}@${nodeId}`);
 * @version-history
 *   v1.4.0 — 2026-12-23 — The balance, escrow and `available` come from walletStanding, the lifetime totals
 *     from the database's per-type sums, and the rows from services/wallet/transactions.ts, which names the
 *     agent that made the call. It read up to 100 000 rows on every open of the tab (security review
 *     portion 43, F-c8e09a4c97, coherence C9).
 *   v1.3.1 — 2026-11-09 — The escrow is one read of the person's and their agents' work (calculateEscrowMany).
 *   v1.3.0 — 2026-10-11 — `wallet.pacing_pack`, as GET /v1/wallet answers it: the Wallet tab mounts from
 *     this call, so the pack chip never showed.
 *   v1.2.0 — 2026-09-26 — The escrow sum reads the person's own GHII beside their agents': a request
 *     made in person is filed under it.
 *   v1.1.0 — 2026-09-04 — `lifetime` through services/wallet/wallet-stats.ts, the same function GET /v1/wallet
 *     uses: every row kind counted, plus in/out, ledger_sum, unrecorded and by_type.
 *   v1.0.0 — 2026-07-16 — Phase 4: fold the Wallet tab's 4 core reads into one composite.
 */
import type { AimeatConfig } from '../../config.js';
import type { Storage } from '../../storage/interface.js';
import { runInReadScope } from '../../storage/read-scope/read-scope.js';
import { listSessions, listOrders } from '../../commerce/session-service.js';
import { lifetimeFromTypeSums } from '../wallet/wallet-stats.js';
import { walletStanding } from '../wallet/wallet-standing.js';
import { readOwnerTransactionPage, walletTransactionView } from '../wallet/transactions.js';
import { pacingPackOffer } from '../../commerce/pacing-pack.js';

export interface WalletOverview {
  wallet: Record<string, unknown> | null;
  transactions: { transactions: Array<Record<string, unknown>>; total: number };
  checkoutSessions: { sessions: unknown[]; total: number };
  orders: { orders: unknown[]; total: number };
}

export class WalletTabService {
  constructor(private readonly config: AimeatConfig, private readonly storage: Storage) {}

  /**
   * The Wallet tab mount for one owner in a single read scope: what GET /v1/wallet answers (walletStanding
   * and the per-type totals, summed by the database) and the 20 newest rows of
   * GET /v1/wallet/transactions, through the same functions those routes call.
   */
  overview(ownerName: string, ownerGhii: string): Promise<WalletOverview> {
    return runInReadScope(async () => {
      // The balance, the escrow and what is available, as GET /v1/wallet and aimeat_wallet_balance read
      // them (services/wallet/wallet-standing.ts).
      const standing = await walletStanding(this.storage, ownerName);
      if (!standing) {
        return { wallet: null, transactions: { transactions: [], total: 0 }, checkoutSessions: { sessions: [], total: 0 }, orders: { orders: [], total: 0 } };
      }
      const identity = standing.ghii.ghii;
      const { balance } = standing;

      const [typeSums, recent, sessions, orders] = await Promise.all([
        this.storage.sumTransactionsByType(undefined, identity),
        readOwnerTransactionPage(this.storage, ownerName, { limit: 20 }),
        listSessions(this.storage, ownerGhii, 100),   // buyer's checkout sessions (purchases)
        listOrders(this.storage, ownerGhii, 100),      // seller's received orders (sales)
      ]);

      // Lifetime totals from the database's per-type sums: the same figures GET /v1/wallet answers.
      const wallet = {
        gaii: identity,
        balance,
        in_escrow: standing.inEscrow,
        available: standing.available,
        daily_allowance: { amount: this.config.dailyAllowance, accumulation_cap: this.config.dailyAllowanceCap },
        // The pacing capacity the operator sells for money, as GET /v1/wallet answers it (null = none).
        pacing_pack: pacingPackOffer(this.config),
        lifetime: lifetimeFromTypeSums(typeSums, balance),
      };

      // Recent list — first 20, in the GET /v1/wallet/transactions row shape.
      const transactions = { transactions: recent.rows.map(walletTransactionView), total: recent.total };

      return {
        wallet,
        transactions,
        checkoutSessions: { sessions, total: sessions.length },
        orders: { orders, total: orders.length },
      };
    });
  }
}

/** Assemble the Wallet tab composite over the given storage. */
export function createWalletTabService(config: AimeatConfig, storage: Storage): WalletTabService {
  return new WalletTabService(config, storage);
}
