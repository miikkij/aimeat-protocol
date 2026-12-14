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
 *   One tracking code is one settlement. Sending it again after a failure that left the result
 *   unknown (unreachable, a timeout, a 5xx) does not debit twice: the debit row is found by the code
 *   and the settlement is only sent again. The peer credits a tracking code once (409 CONFLICT for a
 *   copy), which this side counts as sent when its debit row was already here. A code the peer
 *   refused and this side returned is spent.
 * @structure sendOutboundSettlement() · OUT_TYPE · RETURNED_TYPE
 * @version-history
 *   v1.1.0 — 2026-12-14 — The debit row is written first and is unique per payer and code (migration
 *     0166), so two copies sent at once debit once.
 *   v1.0.0 — 2026-12-14 — Initial (federation phase 5.0, M2): the body of POST /v1/federation/settle/outbound moved here, with the debit, the ledger rows and the return.
 */
import { randomBytes } from 'node:crypto';
import type { AimeatConfig } from '../../config.js';
import type { Storage } from '../../storage/interface.js';
import type { PeerInfo } from '../federation.js';
import { sign } from '../../auth/keypair.js';
import { validateOutboundUrl } from '../../utils/url-validator.js';
import { peerFetch } from '../../utils/peer-fetch.js';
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
    | { ok: true; status: 'sent' | 'already_settled'; debited: boolean; response?: unknown }
    | { ok: false; status: number; code: string; message: string; returned?: boolean };

class Insufficient extends Error {}

const outCode = (tc: string) => `settle-out:${tc}`;
const returnCode = (tc: string) => `settle-out-return:${tc}`;

/** Debits the payer once per tracking code, sends the signed settlement, and returns the morsels when the peer refuses. */
export async function sendOutboundSettlement(
    ctx: { config: AimeatConfig; storage: Storage; peers: Map<string, PeerInfo> },
    s: OutboundSettlement,
): Promise<OutboundResult> {
    const { config, storage, peers } = ctx;
    const peer = [...peers.values()].find(p => p.nodeId === s.targetNode && p.status === 'active');
    if (!peer) return { ok: false, status: 404, code: 'FEDERATION_ERROR', message: `No active peer for node ${s.targetNode}` };
    const nodeKey = await storage.getNodeKey();
    if (!nodeKey?.privateKey) return { ok: false, status: 500, code: 'INTERNAL_ERROR', message: 'Node private key not available for signing' };
    const urlCheck = await validateOutboundUrl(peer.url);
    if (!urlCheck.valid) return { ok: false, status: 400, code: 'INVALID_URL', message: urlCheck.reason ?? 'URL validation failed' };

    if (await storage.findTransactionByTrackingCode(s.payer, returnCode(s.trackingCode), RETURNED_TYPE)) {
        return { ok: false, status: 409, code: 'CONFLICT', message: `The peer refused tracking code ${s.trackingCode} and its morsels came back; send the settlement with a new tracking code.` };
    }
    // Refuse before you write: the row and the debit are one transaction, the row first. The database
    // holds one row per payer and code (Postgres 0166, SQLite settleOutOncePerTrackingCode), so a copy
    // sent at the same moment, by this process or another, fails on the row and debits nothing.
    let debited = false;
    if (!await storage.findTransactionByTrackingCode(s.payer, outCode(s.trackingCode), OUT_TYPE)) {
        try {
            await storage.transaction(async () => {
                await storage.addTransaction({
                    id: `txn-${randomBytes(8).toString('hex')}`, gaii: s.payer, type: OUT_TYPE, amount: -s.amount,
                    counterpartyGaii: `${s.gaii} (${s.targetNode})`, trackingCode: outCode(s.trackingCode), timestamp: new Date().toISOString(),
                });
                if (!await storage.debitBalance(s.payer, s.amount)) throw new Insufficient();
            });
            debited = true;
        } catch (err) {
            if (err instanceof Insufficient) return { ok: false, status: 402, code: 'INSUFFICIENT_MORSELS', message: `${s.payer} has fewer than ${s.amount} morsels to send.` };
            if (!isUniqueViolation(err)) throw err;
            // Another copy wrote the row first: that copy debited, and this one only sends.
        }
    }

    const timestamp = new Date().toISOString();
    const payload = { from_node: config.nodeId, to_node: s.targetNode, gaii: s.gaii, amount: s.amount, tracking_code: s.trackingCode, reason: s.reason ?? 'operator_settlement', timestamp };
    const signature = await sign(nodeKey.privateKey, JSON.stringify(payload));
    const response = await peerFetch(`${peer.url}/v1/federation/settle`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ...payload, signature }),
    }, { timeoutMs: 30_000 });
    if (!response.ok) {
        return { ok: false, status: 502, code: 'FEDERATION_ERROR', message: `Failed to send settlement to ${s.targetNode}: ${response.message}. The morsels stay debited; send it again with the same tracking code.` };
    }
    if (response.status >= 200 && response.status < 300) {
        logger.info(`Outbound settlement sent: ${s.amount} morsels for ${s.gaii} to node ${s.targetNode} (tc: ${s.trackingCode})`);
        return { ok: true, status: 'sent', debited, response: response.json ?? null };
    }
    // A copy: the peer credited this code before. It is this side's own earlier send when the debit row
    // was already here; when this call debited, the code came from elsewhere, and the morsels come back.
    if (response.status === 409 && !debited) return { ok: true, status: 'already_settled', debited, response: response.json ?? null };
    if (response.status >= 500) {
        return { ok: false, status: 502, code: 'FEDERATION_ERROR', message: `${s.targetNode} answered ${response.status}. The morsels stay debited; send it again with the same tracking code.` };
    }
    // A definite refusal: the morsels come back, and the code is spent.
    await storage.transaction(async () => {
        await storage.creditBalance(s.payer, s.amount);
        await storage.addTransaction({
            id: `txn-${randomBytes(8).toString('hex')}`, gaii: s.payer, type: RETURNED_TYPE, amount: s.amount,
            counterpartyGaii: `${s.gaii} (${s.targetNode})`, trackingCode: returnCode(s.trackingCode), timestamp: new Date().toISOString(),
        });
    });
    return { ok: false, status: response.status, code: 'FEDERATION_ERROR', message: `Settlement rejected by peer: ${JSON.stringify(response.json ?? null)}. The morsels came back.`, returned: true };
}
