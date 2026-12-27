/**
 * @file wallet.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Wallet routes for the morsel economy — balance check, transaction history,
 *   and morsel request. All endpoints resolve to the owner's single GHII-based balance;
 *   the storage layer handles GAII-to-GHII identity resolution internally.
 * @structure
 *   - GET  /v1/wallet              — current balance, escrow, lifetime stats
 *   - GET  /v1/wallet/transactions — paginated transaction history
 *   - GET  /v1/wallet/history      — deprecated alias for /transactions
 *   - POST /v1/wallet/request      — request daily allowance morsels
 * @version-history
 *   2026-12-23 — `available` is the balance (the escrow was subtracted twice); a page of transactions comes
 *     from the database; a request for less than the day's amount leaves the rest to the daily job
 *     (security review portion 43, F-c8e09a4c97, F-a9c35fb385).
 *   2026-12-16 — GET /v1/wallet/transactions reads and shows its rows through services/wallet/transactions.ts,
 *     which aimeat_wallet_transactions calls too; same answer (security review portion 17, coherence C6).
 *   2026-12-02 — GET /v1/wallet is a part of GET /v1/shell (routes/shell/shell.ts); same answer.
 *   2026-11-14 — GET /v1/wallet/transactions reads `limit` as aimeat_wallet_transactions takes it (1 to
 *     200), which the connector's copy of the tool sends (unit 2b, B18).
 *   2026-11-14 — GET /v1/wallet reads the balance and the account's escrow through walletStanding
 *     (services/wallet/wallet-standing.ts), which aimeat_wallet_balance now asks too (structure
 *     programme 2026-11, unit 2b, B3).
 *   2026-11-09 — GET /v1/wallet computes `lifetime` from per-type totals the database sums
 *     (lifetimeFromTypeSums) instead of reading up to 100 000 rows; the answer is the same. The escrow
 *     is one read of the person's and their agents' work (calculateEscrowMany), not one per identity.
 *   2026-10-15 — POST /v1/wallet/request grants the day's morsels once a day (grantDailyAllowance;
 *     409 ALREADY_GRANTED_TODAY), the grant the daily job makes (feature-list audit 135).
 *   v1.1.0 — 2026-07-27 — Transactions carry `initiator_gaii`: who made the call, beside whose balance
 *     moved. An agent's spending is filed under its owner, so before this it left the owner's history
 *     unable to explain a debit.
 *   v1.0.0 — 2026-03-17 — Simplify to single GHII-based balance (remove dual agent/owner paths)
 *   v1.1.0 — 2026-06-22 — Cache the per-owner escrow sum (services/cache.ts, 60s): it scans every
 *     agent's work items, so the wallet poll re-scanned on each load. Invalidated on work/wallet changes.
 *   v1.2.0 — 2026-07-16 — Add GET /v1/wallet/overview: the Wallet tab's 4 core reads (wallet + transactions
 *     + commerce sessions + orders) folded into one composite (WalletTabService, Phase 4). Owner-gated;
 *     EE PSP stays separate; individual endpoints stay for interactive refresh.
 *   v1.3.0 — 2026-09-04 — `lifetime` comes from services/wallet/wallet-stats.ts, which reads every row kind
 *     (the route had summed four of eleven and said "earned 0" over +190) and adds in/out, ledger_sum,
 *     unrecorded (balance − rows: what the daily pace credited without a row) and by_type.
 *   v1.4.0 — 2026-09-08 — The three `@context` blocks read DEFAULT_CONTEXT (utils/onto-context.ts)
 *     rather than repeating a two-prefix copy of it.
 *   v1.5.0 — 2026-09-26 — `in_escrow` reads the person's own GHII beside their agents': a request made
 *     in person is filed under it.
 *   v1.6.0 — 2026-09-27 — `pacing` beside `daily_allowance`: whether this node burns morsels per metered
 *     call (`enabled`, true when the operator's `pacingTollDefault` is above 0) and the default toll. The
 *     MCP consent page reads it to explain morsels only on a node that paces.
 *   v1.7.0 — 2026-10-11 — `pacing_pack`: the pacing capacity the operator sells for money (morsels,
 *     price, checkout_item), or null when the node sells none.
 */
import { Router } from 'express';
import type { AimeatConfig } from '../config.js';
import type { Storage } from '../storage/interface.js';
import { requireAuth, requireScope, requireRole } from '../auth/middleware.js';
import { success, error } from '../middleware/envelope.js';
import { DEFAULT_CONTEXT } from '../utils/onto-context.js';
import { walletStanding } from '../services/wallet/wallet-standing.js';
import { listNumber, readOwnerTransactionPage, readOwnerTransactions, walletTransactionView } from '../services/wallet/transactions.js';
import { grantDailyAllowance } from '../services/morsel/daily-allowance.js';
import { MorselRequestSchema, validateBody } from '../models/schemas.js';
import { emitChange } from '../services/event-bus.js';
import { createWalletTabService } from '../services/db/wallet-tab-db-service.js';
import { lifetimeFromTypeSums } from '../services/wallet/wallet-stats.js';
import { resolvePacingToll } from '../services/extension-access/pacing.js';
import { pacingPackOffer } from '../commerce/pacing-pack.js';
import { registerShellPart, sendAnswer } from './shell/shell.js';

export function walletRouter(config: AimeatConfig, storage: Storage): Router {
  const router = Router();
  const walletDb = createWalletTabService(config, storage);

  /* ── GET /v1/wallet/overview — the whole Wallet tab mount in ONE call: wallet (balance/escrow/lifetime)
   * + recent transactions + commerce checkout-sessions + orders, composed in one read scope by
   * WalletTabService (the ledger is read once for both stats and the list). Owner-scope: requires 'owner'
   * role — the Wallet tab is an owner view, and this is stricter than the folded endpoints, so no section
   * is exposed more widely. The Selling & payments section stays on its own /v1/commerce/payout call.
   * The individual endpoints stay for interactive re-fetches. ── */
  router.get('/v1/wallet/overview', requireAuth(), requireRole('owner'), async (req, res) => {
    const owner = req.auth!.owner as string;
    const data = await walletDb.overview(owner, `${owner}@${config.nodeId}`);
    res.json(success(config.nodeId, data));
  });

  // GET /v1/wallet — check balance (single GHII-based balance)
  const balanceAnswer = async (req: Express.Request) => {
    const ownerName = req.auth!.owner as string;
    // The balance and the escrow of the person and all their agents (services/wallet/wallet-standing.ts,
    // which aimeat_wallet_balance asks too).
    const standing = await walletStanding(storage, ownerName);
    if (!standing) {
      return { status: 404, body: error(config.nodeId, 'NOT_FOUND', 'GHII record not found') };
    }

    const identity = standing.ghii.ghii;
    const { balance, inEscrow, available } = standing;
    // Per-type totals summed by the database: every page's header asks this route, and reading the
    // rows (up to 100 000) to add them up cost 172 ms at 50 000 rows on PostgreSQL (2026-11-09).
    const typeSums = await storage.sumTransactionsByType(undefined, identity);

    // Lifetime figures from every row kind, the same ones the tab's composite computes from its rows.
    const lifetime = lifetimeFromTypeSums(typeSums, balance);

    const isAgentSession = req.auth!.roles.includes('agent') && !req.auth!.roles.includes('owner');
    const defaultToll = resolvePacingToll(config, null);
    return { status: 200, body: success(config.nodeId, {
      '@context': DEFAULT_CONTEXT,
      '@type': 'aimeat:Wallet',
      gaii: identity,
      ...(isAgentSession ? { note: 'This is your owner\'s shared wallet. Agents do not have separate balances -- all spending is deducted from the owner\'s account.', accessed_by: req.auth!.sub } : {}),
      balance,
      in_escrow: inEscrow,
      available,
      daily_allowance: {
        amount: config.dailyAllowance,
        accumulation_cap: config.dailyAllowanceCap,
      },
      // The node-wide pacing floor, resolved the way a metered call resolves it when the capability
      // declares no toll (services/extension-access/pacing.ts). 0 is off and is the shipped default; a
      // capability may still declare its own toll, which this does not describe.
      pacing: {
        enabled: defaultToll > 0,
        toll_default: defaultToll,
      },
      // Pacing capacity the operator sells for money, or null when this node sells none.
      pacing_pack: pacingPackOffer(config),
      lifetime,
    }, [
      { description: 'View transaction history', method: 'GET', url: '/v1/wallet/transactions' },
      { description: 'Browse the action catalogue', method: 'GET', url: '/v1/catalogue' },
      { description: 'Request more morsels', method: 'POST', url: '/v1/wallet/request' },
    ]) };
  };
  router.get('/v1/wallet', requireAuth(), requireScope('wallet:read'), async (req, res) => {
    sendAnswer(res, await balanceAnswer(req));
  });
  // GET /v1/shell takes the account holder in person, whom requireScope passes. A relay node refuses
  // /v1/wallet before this router (rejectForRelay in server-bootstrap/middleware-guards.ts), so the
  // shell leaves the part out there and the header asks the route and gets that refusal.
  registerShellPart(storage, '/v1/wallet', async (req) => (config.nodeType === 'relay' ? null : balanceAnswer(req)));

  // GET /v1/wallet/transactions — transaction history (spec path)
  router.get('/v1/wallet/transactions', requireAuth(), requireScope('wallet:read'), async (req, res) => {
    // An empty `type` filters nothing, as before.
    const type = req.query.type ? String(req.query.type) : undefined;
    const page = listNumber(req.query.page, 1, 1_000_000);
    // `limit` is what aimeat_wallet_transactions takes (1 to 200) and what the connector's copy of the
    // tool sends here; it was dropped without a word. Given, it sets the page size; per_page and its
    // default of 50 stay for every other caller (structure programme 2026-11, unit 2b, B18).
    const perPage = listNumber(req.query.limit, listNumber(req.query.per_page, 50, 200), 200);

    // The read and the row view aimeat_wallet_transactions answers too (services/wallet/transactions.ts).
    // The database takes the page and counts the rows.
    const { rows, total } = await readOwnerTransactionPage(storage, req.auth!.owner as string,
      { type, limit: perPage, offset: (page - 1) * perPage });

    res.json(success(config.nodeId, {
      '@context': DEFAULT_CONTEXT,
      transactions: rows.map(tx => ({ '@type': 'schema:TransferAction', ...walletTransactionView(tx) })),
      total,
    }, undefined, { page, per_page: perPage, total }));
  });

  // GET /v1/wallet/history — transaction history (DEPRECATED: use /v1/wallet/transactions)
  router.get('/v1/wallet/history', requireAuth(), requireScope('wallet:read'), async (req, res) => {
    res.setHeader('X-Deprecated', 'Use GET /v1/wallet/transactions instead');
    res.setHeader('Deprecation', 'true');
    res.setHeader('Sunset', '2026-09-01');
    res.setHeader('Link', '</v1/wallet/transactions>; rel="successor-version"');

    const transactions = await readOwnerTransactions(storage, req.auth!.owner as string, listNumber(req.query.limit, 50, 200));

    res.json(success(config.nodeId, {
      '@context': DEFAULT_CONTEXT,
      transactions: transactions.map(tx => ({ '@type': 'schema:TransferAction', ...walletTransactionView(tx) })),
      total: transactions.length,
      _deprecated: 'This endpoint is deprecated. Use GET /v1/wallet/transactions instead.',
    }));
  });

  // POST /v1/wallet/request — request morsels (single GHII-based balance)
  router.post('/v1/wallet/request', requireAuth(), requireScope('wallet:read'), validateBody(MorselRequestSchema, config.nodeId), async (req, res) => {
    const { amount, reason } = req.body ?? {};
    const grantAmount = Math.min(amount ?? config.dailyAllowance, config.dailyAllowance);

    const ownerName = req.auth!.owner as string;
    const ghiiRecord = await storage.getGHIIByOwner(ownerName);
    if (!ghiiRecord) {
      res.status(404).json(error(config.nodeId, 'NOT_FOUND', 'GHII record not found'));
      return;
    }

    // Once a day, the grant the daily job makes too: every call added the day's amount until the
    // balance reached the cap (feature-list audit 135).
    const { credited, already, rest } = await grantDailyAllowance(storage, config, ghiiRecord.ghii, grantAmount);
    if (already) {
      // A smaller request leaves the rest of the day's amount to the daily job (services/morsel/daily-allowance.ts).
      res.status(409).json(error(config.nodeId, 'ALREADY_GRANTED_TODAY', rest
        ? `You already asked today. ${rest} of today's ${config.dailyAllowance} morsels are still open: the node adds them by itself when its daily run comes before midnight UTC. The next day's morsels come tomorrow.`
        : 'Today\'s morsels were already added to your balance. The next ones come tomorrow.'));
      return;
    }
    if (credited <= 0) {
      res.status(409).json(error(config.nodeId, 'QUOTA_EXCEEDED',
        `Balance is already at or above accumulation cap of ${config.dailyAllowanceCap}`));
      return;
    }

    const updatedRecord = await storage.getGHIIByOwner(ownerName);
    res.json(success(config.nodeId, {
      '@type': 'schema:TransferAction',
      granted: credited,
      new_balance: updatedRecord?.morselBalance ?? 0,
      reason,
    }));
    emitChange('wallet');
  });

  return router;
}
