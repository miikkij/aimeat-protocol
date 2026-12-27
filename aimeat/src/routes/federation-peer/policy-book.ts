/**
 * @file src/routes/federation-peer/policy-book.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Network-policy (genesis-defined federation rules) + federation-book (operator phone-book)
 *   routes — policy get/put/pull with signature verification, node-card, book get/rebuild/pull. Extracted from federation-peer.ts to satisfy max-file-lines.
 * @version-history
 *   v1.3.0 — 2026-12-26 — The policy PUT stores no visiting permission caps: nothing applied them (security review, decision U4-14).
 *   v1.2.0 — 2026-12-23 — The policy pull takes a document only from a peer whose link stands, compares versions within one issuer and refuses a version that jumps too far (409 VERSION_JUMP); both pulls take `replace: true`; the PUT refuses a policy_version that is no whole number (services/federation/primary-doc.ts; security review portion 46, F-5e601c1af5, F-1b589842f7).
 *   v1.1.2 — 2026-10-07 — The policy pull takes source_url only as a string and strips its trailing slashes in one pass (stripTrailingSlashes), not with a regex that runs in quadratic time (code scanning alert 1703).
 *   v1.1.1 — 2026-10-05 — The policy pull goes through safeFetch and reads under a ceiling (secaudit 2026-10, C6).
 *   v1.1.0 — 2026-10-05 — The operator routes ask requireOperator (askOperator with operator:admin), so the operator's agent holding operator:admin passes as on MCP (secaudit 2026-10, C2).
 *   v1.0.0 — 2026-07-13 — Extracted from federation-peer.ts (max-file-lines)
 */

import type { Router } from 'express';
import type { AimeatConfig } from '../../config.js';
import type { Storage } from '../../storage/interface.js';
import { requireAuth, requireOperator } from '../../auth/middleware.js';
import { success, error } from '../../middleware/envelope.js';
import type { PeerInfo } from '../../services/federation.js';
import { sign, verify } from '../../auth/keypair.js';
import { validateOutboundUrl, safeFetch, stripTrailingSlashes } from '../../utils/url-validator.js';
import { readJson } from '../../utils/read-capped.js';
import { emitChange } from '../../services/event-bus.js';
import { nextVersion, primaryIssuer, versionGate } from '../../services/federation/primary-doc.js';
import { logger } from '../../utils/logger.js';
import {
    getActivePolicy, storeActivePolicy, coercePolicy, policySignString,
    type NetworkPolicyDoc,
} from '../../services/federation/network-policy.js';
import {
    buildNodeCard, assembleBook, getActiveBook, pullBook,
} from '../../services/federation/book.js';

export function registerPolicyBookRoutes(router: Router, config: AimeatConfig, storage: Storage, peers: Map<string, PeerInfo>): void {
    // ── Network policy (genesis-defined federation rules) ──

    // GET /v1/federation/network-policy — public: the active signed policy doc (peers fetch + verify this).
    router.get('/v1/federation/network-policy', async (_req, res) => {
        const policy = await getActivePolicy(storage);
        res.json(success(config.nodeId, { policy }));
    });

    // PUT /v1/federation/network-policy — author the network policy (operator). Signed with the node key.
    router.put('/v1/federation/network-policy', requireAuth(), requireOperator(storage), async (req, res) => {
        const asked: unknown = req.body?.policy_version;
        if (asked !== undefined && asked !== null && (!Number.isSafeInteger(asked) || (asked as number) < 0)) {
            res.status(400).json(error(config.nodeId, 'INVALID_INPUT', 'policy_version is a whole number, 0 or more. Leave it out for the next version.'));
            return;
        }
        const incoming = coercePolicy(req.body ?? {});
        const current = await getActivePolicy(storage);
        const doc: NetworkPolicyDoc = {
            ...incoming,
            // No longer a setting (network-policy.ts SIGNED_VISITING_CAPS): a body that still sends it saves
            // the rest, and a policy saved again here loses it.
            visiting_permission_caps: undefined,
            policy_version: Math.max(incoming.policy_version || 0, nextVersion(current.policy_version)),
            issued_by: config.nodeId,
            issued_at: new Date().toISOString(),
            signature: undefined,
        };
        const nodeKey = await storage.getNodeKey();
        if (nodeKey) doc.signature = await sign(nodeKey.privateKey, policySignString(doc));
        await storeActivePolicy(storage, doc);
        res.json(success(config.nodeId, { policy: doc }));
        emitChange('federation');
    });

    // POST /v1/federation/network-policy/pull — fetch the policy from this node's genesis and apply it
    // (operator). The doc is signature-verified against the genesis peer's known public key and only
    // applied if its policy_version is newer than the local one.
    router.post('/v1/federation/network-policy/pull', requireAuth(), requireOperator(storage), async (req, res) => {
        const bodySource: unknown = req.body?.source_url;
        const source = (typeof bodySource === 'string' && bodySource) || config.genesisUrl;
        if (!source) {
            res.status(400).json(error(config.nodeId, 'INVALID_INPUT', 'No genesis/source URL configured'));
            return;
        }
        const urlCheck = await validateOutboundUrl(source);
        if (!urlCheck.valid) {
            res.status(400).json(error(config.nodeId, 'INVALID_URL', urlCheck.reason ?? 'source URL failed validation'));
            return;
        }
        let doc: NetworkPolicyDoc;
        try {
            // safeFetch: the source URL comes from the request or the config, is checked above, and every
            // redirect hop is checked again; the policy is read under a ceiling (secaudit 2026-10, C6).
            const resp = await safeFetch(`${stripTrailingSlashes(source)}/v1/federation/network-policy`, { signal: AbortSignal.timeout(config.federationTimeoutMs ?? 5_000) });
            if (!resp.ok) { res.status(502).json(error(config.nodeId, 'FETCH_FAILED', `Source returned ${resp.status}`)); return; }
            const body = await readJson(resp, 1024 * 1024) as { data?: { policy?: unknown } };
            doc = coercePolicy(body?.data?.policy);
        } catch (e) {
            res.status(502).json(error(config.nodeId, 'FETCH_FAILED', e instanceof Error ? e.message : 'fetch failed'));
            return;
        }

        // The issuer is a peer whose link stands, and its signature is verified with that peer's key.
        const issuer = primaryIssuer(config, peers, doc.issued_by, source);
        if (!issuer.ok) {
            res.status(issuer.status).json(error(config.nodeId, issuer.code, issuer.message));
            return;
        }
        const sigOk = doc.signature ? await verify(issuer.peer.publicKey, policySignString(doc), doc.signature).catch(err => { logger.warn('source: continuing after a suppressed failure', { error: String(err) }); return false; }) : false;
        if (!sigOk) {
            res.status(401).json(error(config.nodeId, 'INVALID_SIGNATURE', 'Policy signature verification failed'));
            return;
        }

        const current = await getActivePolicy(storage);
        const head = (p: NetworkPolicyDoc) => ({ issued_by: p.issued_by, issued_at: p.issued_at, version: p.policy_version });
        const gate = versionGate(head(current), head(doc), { replace: req.body?.replace === true });
        if (gate === 'not_newer') {
            res.json(success(config.nodeId, { applied: false, reason: 'not_newer', current_version: current.policy_version }));
            return;
        }
        if (gate !== 'take') {
            res.status(409).json(error(config.nodeId, 'VERSION_JUMP', `The policy was not taken. Its version is ${doc.policy_version}, and this node holds version ${current.policy_version}. `
                + 'A version that far ahead would keep every later policy out. Pull it with "replace": true if that version is right.'));
            return;
        }
        await storeActivePolicy(storage, doc);
        res.json(success(config.nodeId, { applied: true, policy_version: doc.policy_version }));
        emitChange('federation');
    });

    // ── Federation book (operator phone-book: GHIIs + resources + version + settings) ──

    // GET /v1/federation/node-card — public: this node's card (descriptor + operators + resources).
    router.get('/v1/federation/node-card', async (_req, res) => {
        const card = await buildNodeCard(config, storage);
        res.json(success(config.nodeId, card));
    });

    // GET /v1/federation/book — public: the active book (primary = authoritative; leaf = cached mirror).
    router.get('/v1/federation/book', async (_req, res) => {
        const book = await getActiveBook(storage);
        res.json(success(config.nodeId, {
            book: book ?? { book_version: 0, issued_by: config.nodeId, issued_at: new Date(0).toISOString(), nodes: [] },
            is_primary: !config.genesisUrl,
        }));
    });

    // POST /v1/federation/book/rebuild — primary reassembles the book from peers' node-cards (operator).
    router.post('/v1/federation/book/rebuild', requireAuth(), requireOperator(storage), async (_req, res) => {
        const book = await assembleBook(config, storage, peers);
        res.json(success(config.nodeId, { book, nodes: book.nodes.length }));
        emitChange('federation');
    });

    // POST /v1/federation/book/pull — leaf mirrors the book from its genesis: fetch + verify + version-gate.
    router.post('/v1/federation/book/pull', requireAuth(), requireOperator(storage), async (req, res) => {
        const source: unknown = req.body?.source_url;
        const r = await pullBook(config, storage, peers, typeof source === 'string' && source ? source : undefined, { replace: req.body?.replace === true });
        if (!r.ok) {
            res.status(r.status).json(error(config.nodeId, r.code ?? 'FETCH_FAILED', r.message ?? 'pull failed'));
            return;
        }
        res.json(success(config.nodeId, { applied: r.applied, reason: r.reason, book_version: r.book_version, nodes: r.nodes }));
        emitChange('federation');
    });
}
