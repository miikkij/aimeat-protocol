/**
 * @file src/services/federation/settle-outbound.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description An outbound settlement: morsels this node sends to an identity on a peer node. The
 *   morsels leave a local account first, in one transaction with a ledger row, and come back to it
 *   when the peer refuses. Until 2026-12-14 the route credited the peer without debiting anything or
 *   writing a row here, so a settlement added morsels to the federation from nothing and this node's
 *   ledger never showed it (federation phase 5, finding M2).
 *
 *   ONE TRACKING CODE IS ONE SETTLEMENT, on this node and at the peer:
 *   - The peer credits a (recipient, code) once. The code it sees is this node's id and the
 *     operator's code (`<node>/<code>`), so no other node's code can be the one it already holds,
 *     and its 409 for a copy always means this node's own earlier send: already settled, never a
 *     reason to give the morsels back.
 *   - Here the code is held once for the whole node (one federation_settlement_out row per code,
 *     Postgres 0166, SQLite settleOutOncePerTrackingCode) and bound to its payer, recipient, peer
 *     node and amount. Sending it again with the same four after an unknown result (unreachable, a
 *     timeout, a 5xx) debits nothing and only sends again; with any other value it is refused.
 *   - A refusal that proves the peer holds no credit for the code (NOT_FOUND, QUOTA_EXCEEDED: both
 *     come after its duplicate check) gives the morsels back once: the return row is unique per code
 *     too, written before the credit. The code is then spent. Any other refusal keeps the debit.
 *   The change-prover proved three ways the first version broke this (two refused copies returned
 *   twice, a copy's 409 gave back morsels the peer had credited, a reused code to another recipient
 *   debited nothing); test/unit/settle-outbound.test.ts holds each.
 * @structure sendOutboundSettlement() · OUT_TYPE · RETURNED_TYPE · wireTrackingCode()
 * @version-history
 *   v1.4.0 — 2026-12-23 — The peer's answer is cut and named as the peer's words, and a peer in the grace
 *     after "Stop peering" still takes a settlement (security review portion 46, F-2e3f517607).
 *   v1.3.0 — 2026-12-15 — Morsels come back only on NOT_FOUND or QUOTA_EXCEEDED; a refusal given before
 *     the peer's duplicate check (its rate limiter, the credential layer) keeps the debit (change-prover, second run).
 *   v1.2.0 — 2026-12-14 — The code is the node's at the peer and held once on the node, bound to its
 *     settlement; a 409 is settled; the return is once (change-prover findings 1 to 3).
 *   v1.1.0 — 2026-12-14 — The debit row is written first and is unique (migration 0166).
 *   v1.0.0 — 2026-12-14 — Initial (federation phase 5.0, M2): the body of POST /v1/federation/settle/outbound moved here, with the debit, the ledger rows and the return.
 */
import { randomBytes } from 'node:crypto';
import type { AimeatConfig } from '../../config.js';
import type { Storage, WalletTransaction } from '../../storage/interface.js';
import type { PeerInfo } from '../federation.js';
import { sign } from '../../auth/keypair.js';
import { validateOutboundUrl } from '../../utils/url-validator.js';
import { peerFetch } from '../../utils/peer-fetch.js';
import { peerBody, peerError, peerSays } from '../../utils/peer-words.js';
import { logger } from '../../utils/logger.js';
import { isUniqueViolation } from '../agent-tasks/commission-dedupe.js';

/** The ledger row of morsels sent to a peer, and of morsels that came back when the peer refused. */
export const OUT_TYPE = 'federation_settlement_out';
export const RETURNED_TYPE = 'federation_settlement_out_returned';

export interface OutboundSettlement {
    /** The local account the morsels leave. */
    payer: string;
    targetNode: string;
    /** The identity on the peer node that is credited. */
    gaii: string;
    amount: number;
    trackingCode: string;
    reason?: string;
}

export type OutboundResult =
    | { ok: true; status: 'sent' | 'already_settled'; debited: boolean; wireTrackingCode: string; response?: unknown }
    | { ok: false; status: number; code: string; message: string; returned?: boolean };

class Insufficient extends Error {}

const outCode = (tc: string) => `settle-out:${tc}`;
const returnCode = (tc: string) => `settle-out-return:${tc}`;
const counterparty = (s: OutboundSettlement) => `${s.gaii} (${s.targetNode})`;

/** The code the peer sees: this node's id and the operator's code, so it is this node's alone. */
export const wireTrackingCode = (nodeId: string, tc: string): string => `${nodeId}/${tc}`;

const conflict = (message: string): OutboundResult => ({ ok: false, status: 409, code: 'CONFLICT', message });

/** Whether an earlier debit row for the code is this same settlement. Null when it is; the refusal when not. */
function sameSettlement(row: WalletTransaction, s: OutboundSettlement): OutboundResult | null {
    if (row.counterpartyGaii === counterparty(s) && row.amount === -s.amount) return null;
    return conflict(`Tracking code ${s.trackingCode} was used for ${row.counterpartyGaii}, ${-row.amount} morsels. One code is one settlement: use a new code.`);
}

/** Debits the payer once per tracking code, sends the signed settlement, and returns the morsels once when the peer refuses. */
export async function sendOutboundSettlement(
    ctx: { config: AimeatConfig; storage: Storage; peers: Map<string, PeerInfo> },
    s: OutboundSettlement,
): Promise<OutboundResult> {
    const { config, storage, peers } = ctx;
    // A peer in its grace too: what was agreed before "Stop peering" is settled until the grace ends
    // (Jouni, 2026-12-23), and the peer's settle endpoint takes this node in that state.
    const peer = [...peers.values()].find(p => p.nodeId === s.targetNode && (p.status === 'active' || p.status === 'depeering'));
    if (!peer) return { ok: false, status: 404, code: 'FEDERATION_ERROR', message: `No active peer for node ${s.targetNode}` };
    const nodeKey = await storage.getNodeKey();
    if (!nodeKey?.privateKey) return { ok: false, status: 500, code: 'INTERNAL_ERROR', message: 'Node private key not available for signing' };
    const urlCheck = await validateOutboundUrl(peer.url);
    if (!urlCheck.valid) return { ok: false, status: 400, code: 'INVALID_URL', message: urlCheck.reason ?? 'URL validation failed' };

    if (await storage.findTransactionByTrackingCode(s.payer, returnCode(s.trackingCode), RETURNED_TYPE)) {
        return conflict(`The peer refused tracking code ${s.trackingCode} and its morsels came back; send the settlement with a new tracking code.`);
    }
    // Refuse before you write: the row and the debit are one transaction, the row first. The row is
    // unique per code on this node, so a copy sent at the same moment, by this process or another,
    // or the same code from another account here, fails on the row and debits nothing.
    let debited = false;
    let earlier = await storage.findTransactionByTrackingCode(s.payer, outCode(s.trackingCode), OUT_TYPE);
    if (!earlier) {
        try {
            await storage.transaction(async () => {
                await storage.addTransaction({
                    id: `txn-${randomBytes(8).toString('hex')}`, gaii: s.payer, type: OUT_TYPE, amount: -s.amount,
                    counterpartyGaii: counterparty(s), trackingCode: outCode(s.trackingCode), timestamp: new Date().toISOString(),
                });
                if (!await storage.debitBalance(s.payer, s.amount)) throw new Insufficient();
            });
            debited = true;
        } catch (err) {
            if (err instanceof Insufficient) return { ok: false, status: 402, code: 'INSUFFICIENT_MORSELS', message: `${s.payer} has fewer than ${s.amount} morsels to send. Its owner gets more with the daily allowance (POST /v1/wallet/request).` };
            if (!isUniqueViolation(err)) throw err;
            earlier = await storage.findTransactionByTrackingCode(s.payer, outCode(s.trackingCode), OUT_TYPE);
            if (!earlier) return conflict(`Tracking code ${s.trackingCode} is another account's settlement on this node: use a new code.`);
        }
    }
    if (earlier) {
        const other = sameSettlement(earlier, s);
        if (other) return other;
    }

    const wireCode = wireTrackingCode(config.nodeId, s.trackingCode);
    const timestamp = new Date().toISOString();
    const payload = { from_node: config.nodeId, to_node: s.targetNode, gaii: s.gaii, amount: s.amount, tracking_code: wireCode, reason: s.reason ?? 'operator_settlement', timestamp };
    const signature = await sign(nodeKey.privateKey, JSON.stringify(payload));
    const response = await peerFetch(`${peer.url}/v1/federation/settle`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ...payload, signature }),
    }, { timeoutMs: 30_000 });
    if (!response.ok) {
        return { ok: false, status: 502, code: 'FEDERATION_ERROR', message: `Failed to send settlement to ${s.targetNode}: ${response.message}. The morsels stay debited; send it again with the same tracking code.` };
    }
    if (response.status >= 200 && response.status < 300) {
        logger.info(`Outbound settlement sent: ${s.amount} morsels for ${s.gaii} to node ${s.targetNode} (tc: ${wireCode})`);
        return { ok: true, status: 'sent', debited, wireTrackingCode: wireCode, response: peerBody(response.json) };
    }
    // The peer holds this node's code already: an earlier send or a copy of this one was credited.
    if (response.status === 409) return { ok: true, status: 'already_settled', debited, wireTrackingCode: wireCode, response: peerBody(response.json) };
    if (response.status >= 500) {
        return { ok: false, status: 502, code: 'FEDERATION_ERROR', message: `${s.targetNode} answered ${response.status}. The morsels stay debited; send it again with the same tracking code.` };
    }
    // Only an answer the peer gives AFTER its duplicate check proves that it holds no credit for this
    // code: NOT_FOUND (no such account, the credit rolled back) and QUOTA_EXCEEDED (its daily ceiling;
    // the code stays unused there). Every other refusal (its rate limiter's 429, a 401 or 403 of the
    // credential layer, a 400 of the body's checks) comes before that check and says nothing about an
    // earlier copy, which may have been credited: the morsels stay debited (change-prover, second run).
    const peerCode = (response.json as { error?: { code?: unknown } } | undefined)?.error?.code;
    const notCredited = (response.status === 404 && peerCode === 'NOT_FOUND') || (response.status === 429 && peerCode === 'QUOTA_EXCEEDED');
    // The peer's own code and words, cut and named as the peer's (utils/peer-words.ts).
    const said = peerError(response.json, response.text);
    const theirs = `${response.status}${said.code ? ` ${said.code}` : ''}${said.message ? `; ${peerSays(s.targetNode, said.message)}` : ''}`;
    if (!notCredited) {
        return { ok: false, status: 502, code: 'FEDERATION_ERROR', message: `${s.targetNode} refused the settlement (${theirs}). The answer does not say whether an earlier copy was credited, so the morsels stay debited; send it again with the same tracking code when the cause is fixed.` };
    }
    // A refusal that proves no credit: the code's one debit comes back once, and the code is spent. The
    // return row is unique per code, written before the credit, so a second refused copy credits nothing.
    try {
        await storage.transaction(async () => {
            await storage.addTransaction({
                id: `txn-${randomBytes(8).toString('hex')}`, gaii: s.payer, type: RETURNED_TYPE, amount: s.amount,
                counterpartyGaii: counterparty(s), trackingCode: returnCode(s.trackingCode), timestamp: new Date().toISOString(),
            });
            await storage.creditBalance(s.payer, s.amount);
        });
    } catch (err) {
        if (!isUniqueViolation(err)) throw err;
    }
    return { ok: false, status: response.status, code: 'FEDERATION_ERROR', message: `Settlement rejected by peer: ${theirs}. The morsels came back.`, returned: true };
}
