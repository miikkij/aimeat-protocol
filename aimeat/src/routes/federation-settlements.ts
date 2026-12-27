/**
 * @file src/routes/federation-settlements.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Express routes for signed cross-node morsel settlements — receives Ed25519-signed
 *   settlements from approved peers and initiates outbound settlements, with multi-hop relay-fee logic.
 *
 * @structure
 *   - federationSettlementsRouter(config, storage, peers): mounts /v1/federation/settle endpoints
 *   - POST /v1/federation/settle: validates addressing, positive amount, known active peer, and signature
 *   - uses buildHopSigningMessage / computeRelayFeeDistribution for relayed multi-hop settlements
 *
 * @version-history
 *   2026-12-23 — A tracking code belongs to the node that sent it: one that carries another node's id is refused, and two
 *     peers with the same code are both credited (services/federation-record/settle-code.ts). A code has a longest
 *     length, on both routes (security review portion 43, F-8b7cb52944, F-707d1268a3).
 *   2026-12-15 — The one-at-a-time section around the ceiling is withSettlementRoom (services/settlement/ceiling.ts), shared
 *     with the deliveries of work another server asked for (change-prover run of federation phase 5.3).
 *   2026-12-14 — POST /v1/federation/settle/outbound debits the calling operator's own account and
 *     writes a federation_settlement_out row before it sends, returns the morsels when the peer
 *     refuses, and does not debit twice for one tracking code (services/federation/settle-outbound.ts;
 *     federation phase 5, M2). It credited the peer from nothing until then. The amount is whole morsels.
 *   2026-11-05 — POST /v1/federation/settle declares the 'federation-peer' credential strategy: the body's
 *     checks, the peer (active or depeering, allowed to settle) and its signature, in the same order with
 *     the same refusals and the same log line (codebase analysis 2026-11-03, decision 2 of 2026-11-05).
 *   2026-10-31 — A settlement credits at most what is left of the daily ceiling (services/settlement-
 *     ceiling.ts): the node's ceiling on morsels added from nothing, or the ceiling or no limit the
 *     operator set for that peer. Past it the answer is 429 QUOTA_EXCEEDED with the reason, nothing is
 *     credited, the tracking code stays unused, and the refusal is recorded on the Security page and
 *     told to the operators (secaudit2026oct31w2 round 10, W2-4, ruling 3).
 *   2026-10-29 — The ledger row is written before the credit, in one transaction with it, and the
 *     database holds one federation_settlement row per identity and tracking code (migration 0122): a
 *     copy taken by another node process at the same moment answers 409 CONFLICT and credits nothing.
 *     An identity this node does not have answers 404 as before and leaves no row (secaudit2026oct26
 *     round 8c, federation-01).
 *   2026-10-27 — Copies of one settlement that arrive together credit once: the identity and tracking
 *     code are claimed in this process before the ledger lookup and released after the ledger row is
 *     written, so the second copy answers 409 CONFLICT as a later one does (secaudit2026oct26).
 *   2026-10-16 — POST /v1/federation/settle refuses a settlement whose signed timestamp is missing or
 *     more than five minutes from this node's clock (400 STALE_TIMESTAMP), after the signature and
 *     before anything is read or credited (QA audit S6-09).
 *   v1.4.0 — 2026-10-05 — Requests to peer nodes go through peerFetch (utils/peer-fetch.ts): no redirect, a time limit, and the answer read under a ceiling (secaudit 2026-10, C6).
 *   v1.3.0 — 2026-10-05 — The operator routes ask requireOperator (askOperator with operator:admin), so the operator's agent holding operator:admin passes as on MCP (secaudit 2026-10, C2).
 *   v1.2.0 — 2026-09-09 — The relay-share credit loop is gone: it looked a node id up with
 *     storage.getAgent (a GAII) and had never credited anyone. The distribution is still reported;
 *     who a relay share belongs to is docs/known_gaps.md GAP-001.
 *   v1.1.0 — 2026-08-10 — Security audit (June H-4, unchanged since June): the replay guard looks the
 *     tracking code up exactly instead of scanning the last fifty transactions, a window a busy
 *     account scrolls past, after which a validly signed settlement could be credited twice.
 *   v1.0.0 — 2026-07-13 — Header added; file pre-dates header standard
 */

import { Router } from 'express';
import { randomBytes } from 'node:crypto';
import type { AimeatConfig } from '../config.js';
import type { Storage } from '../storage/interface.js';
import { requireAuth, requireOperator } from '../auth/middleware.js';
import { success, error } from '../middleware/envelope.js';
import { logger } from '../utils/logger.js';
import type { PeerInfo } from '../services/federation.js';
import { verify } from '../auth/keypair.js';
import { acceptCredential } from '../auth/credential-strategies.js';
import { badInput, bodyOf, signedJson } from '../auth/credential-strategies-node.js';
import { callerOf } from '../middleware/caller.js';
import { sendOutboundSettlement } from '../services/federation/settle-outbound.js';
import type { RouteManifest } from '../types/route-manifest.js';
import { buildHopSigningMessage, computeRelayFeeDistribution } from '../types/route-manifest.js';
import type { RelayFeeDistribution } from '../types/route-manifest.js';
import { SETTLEMENT_CODE_MAX, OUTBOUND_CODE_MAX, otherNodeOfCode, settlementLedgerCode, peerText } from '../services/federation-record/settle-code.js';
import { emitChange } from '../services/event-bus.js';
import { NONCE_WINDOW_MS } from '../services/request/nonce.js';
import { isUniqueViolation } from './agent-tasks/dedupe.js';
import { settlementRoom, recordRefusedSettlement, settlementRefusalMessage, withSettlementRoom } from '../services/settlement/ceiling.js';

/** Thrown inside the settlement transaction when the credited identity is not on this node, to roll the ledger row back. */
class NoSuchAccount extends Error {}

export function federationSettlementsRouter(config: AimeatConfig, storage: Storage, peers: Map<string, PeerInfo>): Router {
    const router = Router();

    /**
     * Settlements being applied right now, keyed by the credited identity and the tracking code. The
     * duplicate lookup below reads the ledger, and the ledger row is written after the credit, so two
     * copies of one settlement arriving together both read "not yet" and both credited. The claim is
     * taken synchronously before the lookup and released after the row is written, so the second copy
     * answers 409 as a later one does (secaudit2026oct26, settle duplicate-check-not-atomic-with-credit).
     */
    const settling = new Set<string>();

    /**
     * The ceiling's room is read and the credit written one at a time in this process, together with
     * the deliveries of work another server asked for (withSettlementRoom), so two that arrive
     * together cannot both take the last of it.
     */
    const oneAtATime = withSettlementRoom;

    // ── P1-11: Signed Federation Settlements ──

    // POST /v1/federation/settle — Receive a signed settlement from a peer node
    // Used for cross-node morsel transfers (e.g., work completed on a remote node
    // that needs to credit/debit morsels on this node). The request must be
    // cryptographically signed by the sending node's Ed25519 private key.
    //
    // The sending node is an active peer entitled to move balances here, and it signed the settlement:
    // the 'federation-peer' credential strategy (src/auth/credential-strategies-node.ts), after the
    // body's checks. This is the only unauthenticated door on the node that credits money, so the word
    // is checked BEFORE the replay lookup and long before the credit. `depeering` still passes: money
    // already owed must land while a link is being taken down.
    router.post('/v1/federation/settle', acceptCredential('federation-peer', {
        config, peers, storage, capability: 'allowSettlement', acceptStatuses: ['active', 'depeering'], node: (req) => bodyOf(req).from_node,
        before: (req) => {
            const { from_node, to_node, gaii, amount, tracking_code, signature } = bodyOf(req);
            // Validate required fields
            if (!from_node || !to_node || !gaii || amount === undefined || !tracking_code || !signature) {
                return badInput('from_node, to_node, gaii, amount, tracking_code, and signature are required');
            }
            // Verify this settlement is addressed to us
            if (to_node !== config.nodeId) return badInput(`Settlement addressed to ${to_node}, but this node is ${config.nodeId}`);
            // Validate amount is a positive number
            if (typeof amount !== 'number' || amount <= 0 || !Number.isFinite(amount)) return badInput('amount must be a positive finite number');
            return null;
        },
        // The cryptographic signature
        signed: signedJson('from_node', 'to_node', 'gaii', 'amount', 'tracking_code', 'reason', 'timestamp'),
        forged: 'Invalid signature on settlement request',
        onForged: (req) => {
            const { from_node, tracking_code } = bodyOf(req);
            logger.warn(`Invalid settlement signature from node ${peerText(from_node)} for tracking code ${peerText(tracking_code)}`);
        },
    }), async (req, res) => {
        const {
            from_node,
            to_node,
            gaii,
            amount,
            tracking_code,
            reason,
            timestamp: settlementTimestamp,
        } = req.body ?? {};
        // The peer and its signature verified (credentialOf(req, 'federation-peer')); nothing below reads them.

        // The signed send time inside five minutes (Core 2026-11 FED-08; QA audit S6-09). The sender
        // signs a fresh timestamp each time (outbound route below), so a settlement signed long ago
        // with a tracking code not used yet is refused here rather than credited. The tracking code
        // stays the single-use value.
        const settledAt = Date.parse(String(settlementTimestamp ?? ''));
        if (!Number.isFinite(settledAt) || Math.abs(Date.now() - settledAt) > NONCE_WINDOW_MS) {
            res.status(400).json(error(config.nodeId, 'STALE_TIMESTAMP',
                'The settlement\'s timestamp is missing, invalid, or more than five minutes from this node\'s clock. The sending node signs it again with the current time.'));
            return;
        }

        // A code belongs to the node that sent it (services/federation-record/settle-code.ts).
        const code = String(tracking_code);
        if (code.length > SETTLEMENT_CODE_MAX) {
            res.status(400).json(error(config.nodeId, 'INVALID_INPUT', `tracking_code is at most ${SETTLEMENT_CODE_MAX} characters.`));
            return;
        }
        const otherNode = otherNodeOfCode(code, from_node, [config.nodeId, ...[...peers.values()].map(p => p.nodeId)]);
        if (otherNode) {
            res.status(400).json(error(config.nodeId, 'INVALID_INPUT',
                `This tracking code carries the id of ${otherNode}, and ${from_node} sent it. A node sends its own codes; nothing was credited.`));
            return;
        }

        const claim = `${from_node}\n${String(gaii)}\n${code}`;
        if (settling.has(claim)) {
            res.status(409).json(error(config.nodeId, 'CONFLICT',
                `Settlement already processed for tracking code ${tracking_code}`));
            return;
        }
        settling.add(claim);
        // Every answer below is sent after the ledger row is written or after a refusal, so the claim
        // ends when the answer has gone, whichever way the handler ends (a thrown error included).
        res.once('close', () => { settling.delete(claim); });

        // Prevent replay attacks: look the tracking code up EXACTLY.
        //
        // SECURITY (audit, the June H-4 finding, unchanged since June): this used to read
        // `getTransactions(gaii)`, whose limit defaults to 50, and scan that window. On any account
        // with fifty newer transactions the original settlement had scrolled out of it, so a
        // replayed settlement — still validly signed, so it passes every check above — was credited
        // a second time. An indexed lookup by (gaii, trackingCode, type) has no window to fall out of.
        if ((await settlementLedgerCode(storage, gaii, from_node, code)).duplicate) {
            res.status(409).json(error(config.nodeId, 'CONFLICT',
                `Settlement already processed for tracking code ${tracking_code}`));
            return;
        }

        // F.3: Route manifest verification and relay fee distribution
        const routeManifest = req.body.route_manifest as RouteManifest | undefined;
        let relayDistribution: RelayFeeDistribution | null = null;

        if (routeManifest && routeManifest.hops.length > 0) {
            // Verify signature chain contiguity
            let chainValid = true;
            for (let i = 0; i < routeManifest.hops.length; i++) {
                const hop = routeManifest.hops[i];
                const prevSig = i > 0 ? routeManifest.hops[i - 1].signature : '';
                const expectedMessage = buildHopSigningMessage(hop.node_id, hop.received_at, hop.forwarded_to, prevSig);

                // Look up peer key for this hop node
                const hopPeer = [...peers.values()].find(p => p.nodeId === hop.node_id);
                if (hopPeer?.publicKey) {
                    const hopValid = await verify(hopPeer.publicKey, expectedMessage, hop.signature);
                    if (!hopValid) {
                        chainValid = false;
                        logger.warn(`Route manifest hop ${i} signature invalid for node ${hop.node_id}`);
                        break;
                    }
                }

                // Verify contiguity
                if (i < routeManifest.hops.length - 1) {
                    if (hop.forwarded_to !== routeManifest.hops[i + 1].node_id) {
                        chainValid = false;
                        logger.warn(`Route manifest contiguity broken at hop ${i}`);
                        break;
                    }
                }
            }

            if (chainValid) {
                // Compute relay fee distribution. It is REPORTED in the response and credited to
                // nobody: a share names a relay NODE, and no principal on this node stands for
                // another node's share (the loop that used to sit here looked a node id up with
                // storage.getAgent, which takes a GAII, and so never credited anything). Who a
                // relay share belongs to, and how it reaches the relay's own node, is an open
                // protocol question: docs/known_gaps.md GAP-001.
                const networkFee = Math.floor(amount * 0.1); // 10% network fee
                relayDistribution = computeRelayFeeDistribution(networkFee, routeManifest.hops);
            } else {
                logger.warn(`Route manifest verification failed for settlement ${peerText(code)}`);
            }
        }

        // The daily ceiling on what a peer's settlements add (services/settlement/ceiling.ts; ruling 3 of
        // 2026-10-31, secaudit2026oct31w2 round 10): the room is read and the credit written one
        // settlement at a time in this process, so two that arrive together cannot both take the last
        // of it. A refusal credits nothing, leaves the tracking code unused, and is recorded and told.
        const credited = Math.floor(amount);
        const outcome = await oneAtATime(async (): Promise<'settled' | 'refused' | 'no-account' | 'duplicate'> => {
            const room = await settlementRoom(config, storage, from_node, credited);
            if (!room.ok) {
                await recordRefusedSettlement(config, storage, {
                    fromNode: from_node, gaii: String(gaii), amount: credited, trackingCode: String(tracking_code),
                    reason: typeof reason === 'string' ? reason : undefined, room,
                });
                res.status(429).json(error(config.nodeId, 'QUOTA_EXCEEDED', settlementRefusalMessage(room, credited)));
                return 'refused';
            }
            // Record the settlement, then credit, in one transaction. The ledger row goes first: the
            // database holds one federation_settlement row per identity and tracking code (Postgres
            // 0122, SQLite schema-settlement-once.ts), so a copy another node process took at the same
            // moment fails here and credits nothing. An identity this node does not have rolls the row back.
            // The row it fails on can be another node's settlement with the same code, written at that
            // moment: then the code is read again and filed under this sender.
            for (let turn = 0; ; turn++) {
                const filed = await settlementLedgerCode(storage, gaii, from_node, code);
                if (filed.duplicate) return 'duplicate';
                try {
                    await storage.transaction(async () => {
                        await storage.addTransaction({
                            id: `txn-${randomBytes(8).toString('hex')}`,
                            gaii,
                            type: 'federation_settlement',
                            amount: credited,
                            counterpartyGaii: from_node,
                            trackingCode: filed.ledgerCode,
                            timestamp: new Date().toISOString(),
                        });
                        if (!await storage.creditBalance(gaii, credited)) throw new NoSuchAccount();
                    });
                    return 'settled';
                } catch (err) {
                    if (err instanceof NoSuchAccount) return 'no-account';
                    if (!isUniqueViolation(err)) throw err;
                    if (turn > 0) return 'duplicate';
                }
            }
        });
        if (outcome === 'refused') return;
        if (outcome === 'no-account') {
            res.status(404).json(error(config.nodeId, 'NOT_FOUND',
                `Agent ${gaii} not found on this node`));
            return;
        }
        if (outcome === 'duplicate') {
            res.status(409).json(error(config.nodeId, 'CONFLICT',
                `Settlement already processed for tracking code ${tracking_code}`));
            return;
        }

        logger.info(`Federation settlement applied: ${amount} morsels to ${peerText(gaii)} from node ${from_node} (tc: ${peerText(code)})`);

        res.json(success(config.nodeId, {
            settled: true,
            from_node,
            to_node,
            gaii,
            amount: credited,
            tracking_code,
            relay_distribution: relayDistribution,
        }));
        emitChange('federation');
    });

    // POST /v1/federation/settle/outbound — Send a signed settlement to a peer node (operator only)
    // This endpoint allows operators to initiate a settlement to credit morsels on a remote node.
    router.post('/v1/federation/settle/outbound', requireAuth(), requireOperator(storage), async (req, res) => {
        const { target_node, gaii, amount, tracking_code, reason } = req.body ?? {};

        if (!target_node || !gaii || amount === undefined || !tracking_code) {
            res.status(400).json(error(config.nodeId, 'INVALID_INPUT',
                'target_node, gaii, amount, and tracking_code are required'));
            return;
        }

        // Whole morsels: the receiving node credits Math.floor(amount), so a fraction would leave here and arrive nowhere.
        if (typeof amount !== 'number' || amount <= 0 || !Number.isSafeInteger(amount)) {
            res.status(400).json(error(config.nodeId, 'INVALID_INPUT', 'amount must be a positive whole number of morsels'));
            return;
        }

        // Refused before the debit: the receiving node would refuse a longer code after it.
        if (String(tracking_code).length > OUTBOUND_CODE_MAX) {
            res.status(400).json(error(config.nodeId, 'INVALID_INPUT', `tracking_code is at most ${OUTBOUND_CODE_MAX} characters.`));
            return;
        }

        // The morsels leave the calling operator's own account, in one transaction with a ledger row,
        // and come back when the peer refuses (services/federation/settle-outbound.ts; phase 5, M2).
        const caller = callerOf(req, config.nodeId, storage);
        try {
            const out = await sendOutboundSettlement({ config, storage, peers }, {
                payer: caller.ownerGhii, targetNode: String(target_node), gaii: String(gaii), amount,
                trackingCode: String(tracking_code), reason: typeof reason === 'string' ? reason : undefined,
            });
            if (!out.ok) {
                res.status(out.status).json(error(config.nodeId, out.code, out.message));
                return;
            }
            res.json(success(config.nodeId, {
                sent: true, status: out.status, debited: out.debited, payer: caller.ownerGhii,
                target_node, gaii, amount, tracking_code, wire_tracking_code: out.wireTrackingCode, response_data: out.response ?? null,
            }));
            emitChange('federation');
            emitChange('wallet');
        } catch (err) {
            res.status(502).json(error(config.nodeId, 'FEDERATION_ERROR',
                `Failed to send settlement to ${target_node}: ${err instanceof Error ? err.message : 'unknown error'}`));
        }
    });

    return router;
}
