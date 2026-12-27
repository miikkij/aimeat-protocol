/**
 * @file src/services/wallet/wallet-standing.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description An account's wallet as one caller reads it: the owner's GHII record, the balance, and
 *   the morsels held in escrow for work in flight. The wallet is the owner's, shared by every agent of
 *   the account, and escrow is tracked per identity (a work item names the person's GHII or an agent's
 *   GAII), so the escrow is summed over the person and all their agents. GET /v1/wallet did that; the
 *   MCP tool aimeat_wallet_balance summed only the calling agent's own work, so a sibling agent read the
 *   whole balance as spendable while another agent's work held part of it (structure programme
 *   2026-11, unit 2b, B3).
 *
 *   Cached 60 s per owner, as the route had it: a full work-item scan per identity, and the wallet is
 *   read on every page load. The 'work' and 'wallet' write paths broadcast their domain (no owner), so
 *   the broad domain tags drop it.
 *
 *   `available` IS THE BALANCE. The escrow leaves the balance when it is taken (holdEscrow in
 *   services/morsel/morsel.ts debits it), so `in_escrow` is beside the balance and not inside it. Every
 *   surface subtracted it a second time: an account with 100 that put 30 in escrow read a balance of 70
 *   and 40 available, and was told so by an AI, while the node let it use 70.
 * @structure WalletStanding · walletStanding(storage, ownerName)
 * @usage const standing = await walletStanding(storage, req.auth!.owner); if (!standing) return notFound();
 * @version-history
 *   v1.1.0 — 2026-12-23 — `available` is the balance: the escrow was subtracted twice. GET /v1/wallet and
 *     the Wallet tab's composite read `available` here too (security review portion 43, F-c8e09a4c97).
 *   v1.0.0 — 2026-11-14 — Initial (structure programme 2026-11, unit 2b part 2, phase B, B3).
 */
import type { Storage, GHIIRecord } from '../../storage/interface.js';
import { calculateEscrowMany } from '../morsel/morsel.js';
import { cached, TTL } from '../cache.js';
import { loadOwnerAgents } from '../owner-scope/owner-identity.js';

export interface WalletStanding {
    ghii: GHIIRecord;
    /** What the account can use now. The escrow has already left it. */
    balance: number;
    /** What work in flight holds, beside the balance. */
    inEscrow: number;
    /** The amount a debit of this account may take now: the balance. */
    available: number;
}

/** The account `ownerName`'s wallet, or null when the account has no GHII record. */
export async function walletStanding(storage: Storage, ownerName: string): Promise<WalletStanding | null> {
    const ghii = await storage.getGHIIByOwner(ownerName);
    if (!ghii) return null;
    const balance = ghii.morselBalance ?? 0;
    const inEscrow = await cached(
        `escrow:${ownerName}`, TTL.dashboard,
        async () => {
            const agents = await loadOwnerAgents(storage, ownerName);
            return calculateEscrowMany(storage, [ghii.ghii, ...agents.map(a => a.gaii)]);
        },
        ['domain:work', 'domain:wallet'],
    );
    return { ghii, balance, inEscrow, available: balance };
}
