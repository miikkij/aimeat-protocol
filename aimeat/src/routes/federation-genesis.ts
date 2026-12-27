/**
 * @file src/routes/federation-genesis.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Cross-federation "genesis" routes — genesis peering CRUD, the aggregated
 *   cross-federation catalogue, signed catalogue ingest, cross-genesis memory read/routing with
 *   consent + caching, prefix subscriptions, network stats, and organism reputation.
 *
 * @structure
 *   - federationGenesisRouter(config, storage, peers, networkDirectory): mounts /v1/federation/genesis-* endpoints
 *   - peering: request/list/approve/suspend/remove (operator-only), cross-catalogue aggregation
 *   - genesis-catalogue-ingest: verifies active peer + Ed25519 signature, stores entries as __genesis__ memory
 *   - genesis-memory-read (POST/GET): forwards reads to peers or answers peer reads under federation consent
 *   - subscriptions + network-stats + /v1/organisms/:id/reputation
 * @version-history
 *   2026-12-26 — GET /v1/federation/genesis-peers: a status given twice answers 400 (security review, decision U3-9).
 *   2026-12-24 — A parameter given twice to GET /v1/federation/cross-catalogue answers 400 INVALID_INPUT and
 *     names it; it answered 500. GET /v1/federation/network-stats counts the servers and the public organisms
 *     for everybody, and all of it for the operator (Jouni, 2026-12-24).
 *   2026-12-23 — The cross-catalogue, the storing of a push and the memory read moved to
 *     services/genesis/: an entry is listed once, a peer has a maximum, a suspended or removed one is not
 *     listed, and a peer is believed about its own people only. While cross-federation is switched off
 *     the ingest, both memory reads and a new peering answer 403 CROSS_FEDERATION_OFF. A peering under
 *     this node's own id is refused. A private organism's reputation answers 404 to who is not in it. A
 *     failure is logged with its stack (carryError) (security review portion 48).
 *   2026-12-03 — The genesis catalogue ingest takes the genesis peer's ML-DSA-65 request signature:
 *     pinned from the first, required once pinned (services/federation/pq-peer.ts).
 *   2026-11-15 — POST /v1/federation/genesis-peer refuses a publicKey that is not an Ed25519 public
 *     key, or is a small-order one, with 400 INVALID_PEER_KEY (ed25519PublicKeyProblem; audit 2026-11 L056).
 *   2026-11-08 — GET /v1/federation/cross-catalogue lists a local CSM only when it is public as well as
 *     federable (secaudit2026nov08 round 14).
 *   2026-10-31 — An ingested entry is stored under genesisPeerKey, which never names the operator's
 *     subscription record, and GET /v1/federation/cross-catalogue lists catalogue entries only, not the
 *     cached answers of a local reader's genesis memory read (secaudit2026oct31w2 round 10).
 *   v1.11.0 — 2026-10-15 — GET /v1/federation/genesis-memory-read answers only an approved genesis peer on a request signed for this node (checkNodeRequest), and only keys a federation consent pattern covers (federationConsentCovers); the POST handler signs its fan-out (feature-list audit 166). The GET handler moved to federation-genesis-memory-read.ts, unchanged, to keep this file under 800 lines.
 *   v1.11.0 — 2026-10-11 — Cross-catalogue action pricing is the pacing amount, toll_morsels, with base_morsels as a deprecated mirror until 4.0.0; a 3.x genesis entry's base_morsels reads as toll_morsels (a morsel is pacing, not a price).
 *   v1.10.0 — 2026-10-10 — A genesis peer that has once sent a verified delivery proof is held to it: an ingest without one is refused whatever AIMEAT_FEDERATION_AUDIENCE_REQUIRED says (pinnedRefusal, deliveryProofAt; secaudit 2026-10-10 I21).
 *   v1.9.0 — 2026-10-06 — genesis-catalogue-ingest checks a delivery proof: this node named, sent inside five minutes, heard once (deliveryRefusal; secaudit 2026-10 last items, D3).
 *   v1.8.0 — 2026-10-05 — Requests to peer nodes go through peerFetch (utils/peer-fetch.ts): no redirect, a time limit, and the answer read under a ceiling (secaudit 2026-10, C6).
 *   v1.7.0 — 2026-10-05 — The operator routes ask requireOperator (askOperator with operator:admin), so the operator's agent holding operator:admin passes as on MCP (secaudit 2026-10, C2).
 *   v1.6.0 — 2026-09-29 — TARGET-082 review: what leave() keeps from a peer's memory read is counted
 *     in the answer (`withheld: { count, reason }`, no keys) and logged by key on this node.
 *   v1.5.0 — 2026-09-29 — A peer's memory read passes leaveToPeer, the classification component's
 *     leave for federation (TARGET-082), before anything is answered.
 *   v1.4.0 — 2026-09-08 — A genesis entry in the cross-catalogue is addressed by its memory key,
 *     with the remote id kept as remote_id; the stored value no longer overwrites the fields set
 *     by the handler.
 *   v1.3.0 — 2026-09-04 — POST genesis-memory-read requires memory:read. It had requireAuth alone, so
 *     any principal carrying the account name could make this node fan out one request per active
 *     genesis peer whatever it had been granted. Noted as an open question by
 *     check:federation-signatures on the day that gate was written, and closed here.
 *   v1.2.0 — 2026-09-04 — The genesis memory cache is one module, services/genesis-memory-cache.ts,
 *     because the two halves written out here disagreed: the write filed keys under
 *     `genesis-cache:` and the lookup listed the prefix `genesis:`, which a LIKE search does not
 *     match. The cache was written on every request and read on none, so `genesisMemoryCache` cost a
 *     storage write per result and saved nothing, in silence. `genesis:` is the surviving prefix
 *     because the GET below refuses to re-export keys under it.
 *   v1.1.0 — 2026-08-10 — Security audit: genesis catalogue ingest refuses a missing signature. The gate
 *     read `if (signature && ...)`, so omitting it wrote straight into the publicly served catalogue.
 *   v1.0.0 — 2026-07-13 — Header added; file pre-dates header standard
 */

import { Router, type Response } from 'express';
import type { AimeatConfig } from '../config.js';
import type { Storage } from '../storage/interface.js';
import { hasSession, optionalAuth, requireAuth, requireOperator, requireScope } from '../auth/middleware.js';
import { callerOf } from '../middleware/caller.js';
import { singleQuery } from '../middleware/single-query.js';
import { success, error } from '../middleware/envelope.js';
import { carryError } from '../middleware/internal-error-text.js';
import type { PeerInfo } from '../services/federation.js';
import type { ServiceSummary } from '../utils/service-summary.js';
import { verify, ed25519PublicKeyProblem } from '../auth/keypair.js';
import { deliveryRefusal, pinnedRefusal, genesisPeerProofPin } from '../services/signed-node-request.js';
import { registerGenesisMemoryReadAnswer } from './federation-genesis-memory-read.js';
import { emitChange } from '../services/event-bus.js';
import { createGenesisPeeringService, crossFederationOff, GenesisPeeringRefused } from '../services/genesis/peering.js';
import { ensureGenesisAgent, forgetEndedGenesisPeer, storePeerEntries } from '../services/genesis/catalogue-entries.js';
import { PeerStoreBusy } from '../services/federation/peer-store-turn.js';
import { crossCatalogueEntries } from '../services/genesis/cross-catalogue.js';
import { askGenesisPeer } from '../services/genesis/memory-read.js';
import { selfNodeIdMessage } from '../services/federation-record/peer-gate.js';
import { createOrganismReputationService } from '../services/organism/operations/reputation.js';
import { organismShownTo } from '../services/organism-read/member.js';
import { cacheGenesisResults, findCachedGenesis, GENESIS_SUBSCRIPTION_TAG } from '../services/genesis/memory-cache.js';
import { logger } from '../utils/logger.js';
import { genesisPinnable, pqPeerRefusal } from '../services/federation/pq-peer.js';
import type { PqSignedRequest } from '../auth/pq-request.js';

export function federationGenesisRouter(config: AimeatConfig, storage: Storage, peers: Map<string, PeerInfo>, networkDirectory?: Map<string, ServiceSummary>): Router {
    const router = Router();
    const genesisPeeringService = createGenesisPeeringService(config, storage);

    /** Answer a failure of this node. The reason and its stack go to the log and the caller reads a
     *  sentence with the request id (middleware/internal-error-text.ts). */
    const failed = (res: Response, err: unknown): void => {
        res.status(500).json(carryError(error(config.nodeId, 'INTERNAL_ERROR', String(err)), err));
    };

    // ── Phase 3.4: Genesis Peering ──

    // POST /v1/federation/genesis-peer — Request genesis peering (operator only)
    router.post('/v1/federation/genesis-peer', requireAuth(), requireOperator(storage), async (req, res) => {
        try {
            const off = crossFederationOff(config);
            if (off) { res.status(off.status).json(error(config.nodeId, off.code, off.message)); return; }
            const { genesisNodeId, genesisUrl, publicKey } = req.body ?? {};
            if (!genesisNodeId || !genesisUrl || !publicKey) {
                res.status(400).json(error(config.nodeId, 'VALIDATION_ERROR', 'Missing: genesisNodeId, genesisUrl, publicKey'));
                return;
            }
            // A genesis peer under this node's own id would push into this node's own catalogue as itself;
            // every other admission of a peer refuses it the same way (peer-gate.ts).
            if (genesisNodeId === config.nodeId) {
                res.status(400).json(error(config.nodeId, 'SELF_NODE_ID', selfNodeIdMessage(config.nodeId)));
                return;
            }
            // Every catalogue ingest and memory read from this genesis peer is verified against this
            // key, so it gets the check POST /v1/federation/peers makes: text that is not an Ed25519
            // key never verifies, and a small-order key verifies a forged signature (audit 2026-11 L056).
            // A genesis peer is created once (a second request is 409), so no stored key is re-checked.
            const keyProblem = ed25519PublicKeyProblem(publicKey);
            if (keyProblem) {
                res.status(400).json(error(config.nodeId, 'INVALID_PEER_KEY', keyProblem));
                return;
            }
            const peer = await genesisPeeringService.requestPeering(genesisNodeId, genesisUrl, publicKey);
            res.status(201).json(success(config.nodeId, {
                peer,
                semantic: {
                    '@context': { schema: 'https://schema.org/' },
                    '@type': 'schema:Organization',
                    'schema:memberOf': 'aimeat:CrossFederation',
                },
            }));
            emitChange('federation');
        } catch (err) {
            if (!(err instanceof GenesisPeeringRefused)) { failed(res, err); return; }
            res.status(409).json(error(config.nodeId, 'CONFLICT', String(err)));
        }
    });

    // GET /v1/federation/genesis-peers — List genesis peers (operator only)
    router.get('/v1/federation/genesis-peers', requireAuth(), requireOperator(storage), singleQuery(config.nodeId, 'status'), async (req, res) => {
        try {
            const status = req.query.status as string | undefined;
            const genesisPeers = await storage.listGenesisPeers(status ? { status } : undefined);
            res.json(success(config.nodeId, {
                peers: genesisPeers,
                total: genesisPeers.length,
                semantic: {
                    '@context': { schema: 'https://schema.org/' },
                    '@type': 'schema:ItemList',
                    'schema:itemListElement': 'schema:Organization',
                },
            }));
        } catch (err) {
            failed(res, err);
        }
    });

    // PUT /v1/federation/genesis-peer/:id/approve — Approve genesis peering
    router.put('/v1/federation/genesis-peer/:id/approve', requireAuth(), requireOperator(storage), async (req, res) => {
        try {
            const id = req.params.id as string;
            const peer = await genesisPeeringService.approvePeering(id);
            if (!peer) {
                res.status(404).json(error(config.nodeId, 'NOT_FOUND', 'Genesis peer not found'));
                return;
            }
            res.json(success(config.nodeId, { peer }));
            emitChange('federation');
        } catch (err) {
            failed(res, err);
        }
    });

    // DELETE /v1/federation/genesis-peer/:id — Remove genesis peering
    router.delete('/v1/federation/genesis-peer/:id', requireAuth(), requireOperator(storage), async (req, res) => {
        try {
            const id = req.params.id as string;
            const removed = await genesisPeeringService.removePeering(id);
            if (!removed) {
                res.status(404).json(error(config.nodeId, 'NOT_FOUND', 'Genesis peer not found'));
                return;
            }
            res.json(success(config.nodeId, { removed: true }));
            emitChange('federation');
        } catch (err) {
            failed(res, err);
        }
    });

    // GET /v1/federation/cross-catalogue — E.4: Enhanced cross-federation catalogue
    // Aggregates local CSMs + federated actions + genesis entries with filtering
    router.get('/v1/federation/cross-catalogue', singleQuery(config.nodeId, 'service_type', 'location', 'keyword', 'source'), async (req, res) => {
        try {
            const serviceType = req.query.service_type as string | undefined;
            const location = req.query.location as string | undefined;
            const keyword = req.query.keyword as string | undefined;
            const sourceFilter = req.query.source as string | undefined; // 'local' | 'federated' | 'genesis' | 'network' | undefined (all)

            const entries = await crossCatalogueEntries({ config, storage, peers, networkDirectory }, {
                serviceType, location, keyword, source: sourceFilter,
            });

            // The active genesis peers, none while cross-federation is switched off.
            const activePeers = config.crossFederationEnabled ? await storage.listGenesisPeers({ status: 'active' }) : [];
            const peerSummary = activePeers.map(p => ({
                node_id: p.genesisNodeId,
                url: p.genesisUrl,
                status: p.status,
                last_sync_at: p.lastSyncAt,
                catalogue_hash: p.catalogueHash,
            }));

            res.json(success(config.nodeId, {
                entries,
                total: entries.length,
                genesis_peers: peerSummary,
                catalogue_hash: await (async () => {
                    const { computeCatalogueHash: computeHash } = await import('../utils/catalogue-hash.js');
                    return computeHash(storage);
                })(),
                filters: {
                    service_type: serviceType ?? null,
                    location: location ?? null,
                    keyword: keyword ?? null,
                    source: sourceFilter ?? null,
                },
            }));
        } catch (err) {
            failed(res, err);
        }
    });

    // POST /v1/federation/genesis-catalogue-ingest — Receive catalogue push from genesis peer
    router.post('/v1/federation/genesis-catalogue-ingest', async (req, res) => {
        try {
            const off = crossFederationOff(config);
            if (off) { res.status(off.status).json(error(config.nodeId, off.code, off.message)); return; }
            const { source_node, entries: ingestEntries, csms: ingestCsms, catalogue_hash, signature } = req.body ?? {};

            if (!source_node || typeof source_node !== 'string') {
                res.status(400).json(error(config.nodeId, 'INVALID_INPUT', 'source_node required'));
                return;
            }

            // Verify the source is an active genesis peer
            const genesisPeer = await storage.getGenesisPeerByNodeId(source_node);
            if (!genesisPeer || genesisPeer.status !== 'active') {
                res.status(403).json(error(config.nodeId, 'FORBIDDEN', 'Source is not an active genesis peer'));
                return;
            }

            // SECURITY (audit, the July F-series): this used to read `if (signature && ...)`, so a
            // caller who simply omitted the signature skipped verification and wrote straight into
            // the catalogue this node serves publicly. The absent signature is a refusal now.
            if (!signature || !genesisPeer.publicKey) {
                res.status(401).json(error(config.nodeId, 'UNAUTHORIZED',
                    'Genesis catalogue ingest requires a signature from a genesis peer with a known public key'));
                return;
            }
            const payload = JSON.stringify({ source_node, entries: ingestEntries, csms: ingestCsms, catalogue_hash });
            const isValid = await verify(genesisPeer.publicKey, payload, signature);
            if (!isValid) {
                res.status(401).json(error(config.nodeId, 'UNAUTHORIZED', 'Invalid signature on genesis catalogue ingest'));
                return;
            }
            // The post-quantum half: pinned from the first, required once pinned (services/federation/pq-peer.ts).
            const pinnable = genesisPinnable(storage, genesisPeer);
            const pq = await pqPeerRefusal(req as PqSignedRequest, pinnable.peer, { save: pinnable.save });
            if (pq) {
                res.status(pq.status).json(error(config.nodeId, pq.code, pq.message));
                return;
            }
            // Nothing above says when it was sent, so the delivery proof does (secaudit 2026-10, D3); a peer that sent one is held to it (2026-10-10 I21).
            const undelivered = await pinnedRefusal(genesisPeerProofPin(storage, genesisPeer), req.body, provenSince => deliveryRefusal({
                sourceNode: source_node, signed: payload, body: req.body, publicKey: genesisPeer.publicKey,
                thisNodeId: config.nodeId, provenSince,
            }));
            if (undelivered) {
                res.status(undelivered.status).json(error(config.nodeId, undelivered.code, undelivered.message));
                return;
            }

            const entries: unknown = ingestEntries ?? [];
            const csms: unknown = ingestCsms ?? [];
            if (!Array.isArray(entries) || !Array.isArray(csms)) {
                res.status(400).json(error(config.nodeId, 'INVALID_INPUT', 'entries and csms are lists'));
                return;
            }

            // What the peer lists as its own, up to the maximum per peer (services/genesis/catalogue-entries.ts).
            const { stored, leftOut } = await storePeerEntries({ config, storage }, genesisPeer.genesisNodeId, [...entries, ...csms], 'pushed');

            // Update peer sync metadata
            const now = new Date().toISOString();
            const hash = typeof catalogue_hash === 'string' ? catalogue_hash.slice(0, 200) : '';
            const kept = await storage.updateGenesisPeer(genesisPeer.id, { lastSyncAt: now, catalogueHash: hash, updatedAt: now });
            // The operator removed the peering while this ran: what was stored goes with it.
            if (!kept) await forgetEndedGenesisPeer(storage, genesisPeer.genesisNodeId);

            res.json(success(config.nodeId, {
                stored,
                ...(leftOut > 0 ? { left_out: leftOut } : {}),
                catalogue_hash: catalogue_hash ?? null,
            }));
            emitChange('federation');
        } catch (err) {
            if (!(err instanceof PeerStoreBusy)) { failed(res, err); return; }
            res.setHeader('Retry-After', err.retryAfterSec);
            res.status(err.status).json(error(config.nodeId, err.code, err.message));
        }
    });

    /**
     * POST /v1/federation/genesis-memory-read — ask the genesis peers for memory and aggregate what
     * they answer. E.2, cross-genesis memory routing.
     *
     * requireScope('memory:read') since 2026-09-04. It had requireAuth alone, which admitted any
     * principal carrying the account name whatever it was granted — including an app-grant token
     * holding one unrelated scope — and each call fans out one outbound request per active genesis
     * peer. Nothing discloses more than it should: the ANSWERING side (the GET below) returns a record
     * only when visibility is public and the owner has a federation consent. What the word adds is
     * that reaching across the genesis network is something the owner granted rather than something
     * any credential of theirs can do. An owner session bypasses scopes, so nothing a person does
     * changes.
     */
    router.post('/v1/federation/genesis-memory-read', requireAuth(), requireScope('memory:read'), async (req, res) => {
        try {
            const off = crossFederationOff(config);
            if (off) { res.status(off.status).json(error(config.nodeId, off.code, off.message)); return; }
            const { target_gaii, key, prefix, target_scope } = req.body ?? {};

            if ((!target_gaii && !key && !prefix) || [target_gaii, key, prefix].some(v => v && typeof v !== 'string')) {
                res.status(400).json(error(config.nodeId, 'INVALID_INPUT', 'target_gaii, key, or prefix required'));
                return;
            }

            // Only process genesis-scoped requests
            if (target_scope !== 'genesis') {
                res.status(400).json(error(config.nodeId, 'INVALID_INPUT', 'target_scope must be "genesis"'));
                return;
            }

            const activePeers = await storage.listGenesisPeers({ status: 'active' });
            if (activePeers.length === 0) {
                res.json(success(config.nodeId, { results: [], total: 0, peers_queried: 0 }));
                return;
            }

            // Check local genesis cache first (if enabled)
            if (config.genesisMemoryCache && key) {
                try {
                    const val = await findCachedGenesis(storage, key, target_gaii);
                    if (val) {
                        res.json(success(config.nodeId, {
                            results: [{
                                key: val.key,
                                value: val.value,
                                source_genesis: val.source_genesis,
                                source_node: val.source_node,
                                cached: true,
                            }],
                            total: 1,
                            peers_queried: 0,
                            from_cache: true,
                        }));
                        return;
                    }
                } catch (err) {
                    // Cache miss — proceed to query peers
                  logger.warn('POST /v1/federation/genesis-memory-read: continuing after a suppressed failure', { error: String(err) });
                }
            }

            // Forward to genesis peers. Each answers for its own people only, and is believed about them
            // only (services/genesis/memory-read.ts).
            const answers = await Promise.all(activePeers.map(peer =>
                askGenesisPeer({ config, storage }, peer, { gaii: target_gaii, key, prefix })));
            const results = answers.flatMap(a => a.results);
            const peersQueried = answers.filter(a => a.queried).length;

            // Optionally cache results. The key and the prefix live in services/genesis/memory-cache.ts
            // with the lookup above, because they were written out separately here once and disagreed.
            if (config.genesisMemoryCache && results.length > 0) {
                await cacheGenesisResults(storage, results, config.genesisMemoryCacheTtlHours, (cacheKey, err) => {
                    // A cache write failure is not an answer failure: the caller already has its data.
                    logger.warn('POST /v1/federation/genesis-memory-read: continuing after a suppressed failure', { key: cacheKey, error: String(err) });
                });
            }

            res.json(success(config.nodeId, {
                results,
                total: results.length,
                peers_queried: peersQueried,
                from_cache: false,
            }));
        } catch (err) {
            failed(res, err);
        }
    });

    registerGenesisMemoryReadAnswer(router, config, storage);

    // PUT /v1/federation/genesis-peer/:id/subscriptions — E.3: Set memory prefix subscriptions
    router.put('/v1/federation/genesis-peer/:id/subscriptions', requireAuth(), requireOperator(storage), async (req, res) => {
        try {
            const id = req.params.id as string;
            const { prefixes } = req.body ?? {};

            if (!Array.isArray(prefixes)) {
                res.status(400).json(error(config.nodeId, 'INVALID_INPUT', 'prefixes array required'));
                return;
            }

            const peer = await storage.getGenesisPeer(id);
            if (!peer) {
                res.status(404).json(error(config.nodeId, 'NOT_FOUND', 'Genesis peer not found'));
                return;
            }

            // Store subscription preferences as memory
            const now = new Date().toISOString();
            const subscriptionKey = `genesis:${peer.genesisNodeId}:subscriptions`;

            await ensureGenesisAgent(storage);

            await storage.setMemory({
                key: subscriptionKey,
                ownerGaii: '__genesis__',
                value: { prefixes, updated_at: now },
                visibility: 'public',
                tags: [GENESIS_SUBSCRIPTION_TAG],
                ttlHours: null,
                version: 1,
                createdAt: now,
                updatedAt: now,
            });

            res.json(success(config.nodeId, {
                peer_id: id,
                peer_node_id: peer.genesisNodeId,
                subscribed_prefixes: prefixes,
            }));
            emitChange('federation');
        } catch (err) {
            failed(res, err);
        }
    });

    // GET /v1/federation/genesis-peer/:id/subscriptions — E.3: Get memory prefix subscriptions
    router.get('/v1/federation/genesis-peer/:id/subscriptions', requireAuth(), requireOperator(storage), async (req, res) => {
        try {
            const id = req.params.id as string;
            const peer = await storage.getGenesisPeer(id);
            if (!peer) {
                res.status(404).json(error(config.nodeId, 'NOT_FOUND', 'Genesis peer not found'));
                return;
            }

            const subscriptionKey = `genesis:${peer.genesisNodeId}:subscriptions`;
            const record = await storage.getMemory('__genesis__', subscriptionKey);

            const subscriptions = record
                ? (record.value as { prefixes?: string[] }).prefixes ?? []
                : [];

            res.json(success(config.nodeId, {
                peer_id: id,
                peer_node_id: peer.genesisNodeId,
                subscribed_prefixes: subscriptions,
            }));
        } catch (err) {
            failed(res, err);
        }
    });

    // GET /v1/federation/network-stats — Network statistics. Anybody reads how many servers and public
    // organisms there are; the operator reads the private organisms, the accounts and the agents too.
    router.get('/v1/federation/network-stats', optionalAuth(), async (req, res) => {
        try {
            const operator = hasSession(req) && await callerOf(req, config.nodeId, storage).operator();
            const stats = await genesisPeeringService.getNetworkStats(operator ? 'operator' : 'public');
            // One address with two answers: a shared cache keeps neither the operator's nor one for the other.
            res.vary('Authorization');
            res.vary('Cookie');
            if (operator) res.setHeader('Cache-Control', 'private, no-store');
            res.json(success(config.nodeId, { stats }));
        } catch (err) {
            failed(res, err);
        }
    });

    // PUT /v1/federation/genesis-peer/:id/suspend — Suspend genesis peering
    router.put('/v1/federation/genesis-peer/:id/suspend', requireAuth(), requireOperator(storage), async (req, res) => {
        try {
            const id = req.params.id as string;
            const peer = await genesisPeeringService.suspendPeering(id);
            if (!peer) {
                res.status(404).json(error(config.nodeId, 'NOT_FOUND', 'Genesis peer not found'));
                return;
            }
            res.json(success(config.nodeId, { peer }));
            emitChange('federation');
        } catch (err) {
            failed(res, err);
        }
    });

    // ── Phase 3.4: Organism Reputation ──

    const organismReputationService = createOrganismReputationService(config, storage);

    // GET /v1/organisms/:id/reputation — Get organism reputation score
    // A private organism answers a caller who is not in it as a missing one, as GET /v1/organisms/:id does.
    router.get('/v1/organisms/:id/reputation', optionalAuth(), async (req, res) => {
        try {
            const id = req.params.id as string;
            const shown = await organismShownTo(storage, id, { owner: req.auth?.owner });
            const reputation = shown.ok ? await organismReputationService.calculateReputation(id) : null;
            if (!reputation) {
                res.status(404).json(error(config.nodeId, 'NOT_FOUND', `Organism not found: ${id}`));
                return;
            }
            res.json(success(config.nodeId, {
                reputation,
                semantic: {
                    '@context': { schema: 'https://schema.org/' },
                    '@type': 'schema:Rating',
                    'schema:ratingValue': reputation.score,
                    'schema:bestRating': 100,
                    'schema:worstRating': 0,
                },
            }));
        } catch (err) {
            failed(res, err);
        }
    });

    return router;
}
