/**
 * @file src/routes/federation-genesis-memory-read.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The answering half of a cross-genesis memory read: GET /v1/federation/genesis-memory-read,
 *   which an approved genesis peer calls when one of its members asks across federations. It answers
 *   only a request the peer signed for this node (checkNodeRequest against the key pinned on the
 *   genesis peering). What it answers is services/genesis/memory-read.ts: public records of this node's
 *   own people that their federation consent opens to the asking node, in pages. The asking half, POST
 *   /v1/federation/genesis-memory-read, stays in federation-genesis.ts and signs with
 *   genesisMemoryReadFields.
 * @structure registerGenesisMemoryReadAnswer(router, config, storage)
 * @version-history
 *   v1.2.0 — 2026-12-23 — The records come from answerGenesisRead: only this node's own people, a consent
 *     that names the asker and has not expired, never a copy, and in pages (`offset`, `truncated`,
 *     `next_offset`). Refused while cross-federation is switched off (security review portion 48).
 *   v1.1.0 — 2026-12-03 — The genesis peer's pinned ML-DSA-65 key goes to the check, so its request
 *     without its post-quantum signature is refused (services/signed-node-request.ts).
 *   v1.0.0 — 2026-10-15 — Moved out of federation-genesis.ts when the peer check and the consent
 *     pattern check made it pass 800 lines (feature-list audit 166).
 */
import type { Router } from 'express';
import type { AimeatConfig } from '../config.js';
import type { Storage } from '../storage/interface.js';
import { error, success } from '../middleware/envelope.js';
import { checkNodeRequest } from '../services/signed-node-request.js';
import { answerGenesisRead, genesisMemoryReadFields } from '../services/genesis/memory-read.js';
import { crossFederationOff } from '../services/genesis/peering.js';
import { leaveMemoriesToPeer } from '../services/classification-answer/exits.js';
import { carryError } from '../middleware/internal-error-text.js';

export function registerGenesisMemoryReadAnswer(router: Router, config: AimeatConfig, storage: Storage): void {
    // GET /v1/federation/genesis-memory-read — E.2: Local memory read handler for genesis peer queries
    // Responds to incoming genesis peer memory read requests
    router.get('/v1/federation/genesis-memory-read', async (req, res) => {
        try {
            const off = crossFederationOff(config);
            if (off) { res.status(off.status).json(error(config.nodeId, off.code, off.message)); return; }

            const text = (v: unknown): string | undefined => (typeof v === 'string' && v !== '' ? v : undefined);
            const gaii = text(req.query.gaii);
            const key = text(req.query.key);
            const prefix = text(req.query.prefix);

            if (!gaii && !key && !prefix) {
                res.status(400).json(error(config.nodeId, 'INVALID_INPUT', 'gaii, key, or prefix required'));
                return;
            }

            // Only an approved genesis peer is answered, on a request it signed for this node. The
            // route answered anyone who asked (feature-list audit 166); the POST handler in federation-genesis.ts signs.
            const asker = await checkNodeRequest(req.headers as Record<string, string | string[] | undefined>, {
                thisNodeId: config.nodeId,
                fields: genesisMemoryReadFields({ gaii, key, prefix }),
                keyOf: async (sourceNode) => {
                    const peer = await storage.getGenesisPeerByNodeId(sourceNode);
                    if (!peer || peer.status !== 'active' || !peer.publicKey) {
                        return { ok: false as const, status: 403, code: 'FORBIDDEN', message: 'Only an approved genesis peer can read memory from this node.' };
                    }
                    // With its pinned ML-DSA-65 key, so its post-quantum signature is required too.
                    return { publicKey: peer.publicKey, pqPublicKey: peer.pqPublicKey, pqPinnedAt: peer.pqPinnedAt };
                },
                missingMessage: 'A genesis memory read is signed by the asking genesis peer (x-source-node, x-timestamp, x-signature).',
                badSignatureMessage: 'The signature on this genesis memory read does not match the peer\'s key.',
            });
            if (!asker.ok) {
                res.status(asker.status).json(error(config.nodeId, asker.code, asker.message));
                return;
            }

            // Outside the signed fields, so a peer of either version is understood; it only picks which of
            // the records this peer may read come in this answer.
            const from = Number(text(req.query.offset) ?? 0);
            const page = await answerGenesisRead({ config, storage }, asker.nodeId, { gaii, key, prefix },
                Number.isInteger(from) && from > 0 ? from : 0);

            // Memory leaving this node for a peer asks the classification component first (TARGET-082).
            // What stays is counted in the answer, never named: the keys are logged on this node.
            const { kept: leaving, withheld } = await leaveMemoriesToPeer({ storage, config },
                page.results.map(r => ({ ...r, ownerGaii: r.gaii })), 'genesis-peer', 'genesis memory read');
            const sent = leaving.map(({ ownerGaii: _o, ...r }) => r);
            res.json(success(config.nodeId, {
                results: sent,
                total: sent.length,
                ...(withheld ? { withheld } : {}),
                ...(page.nextOffset !== undefined ? { truncated: true, next_offset: page.nextOffset } : {}),
            }));
        } catch (err) {
            res.status(500).json(carryError(error(config.nodeId, 'INTERNAL_ERROR', String(err)), err));
        }
    });
}
