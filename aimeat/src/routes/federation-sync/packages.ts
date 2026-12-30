/**
 * @file src/routes/federation-sync/packages.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Packages across a node boundary: pulling one in, and serving the signed statement
 *   that lets somebody else decide whether to.
 *
 *   TWO DOORS, OPPOSITE DIRECTIONS. The attestation door is public and read-only, and exists so an
 *   update check costs one small JSON read rather than a whole archive download. The pull door is
 *   this owner's own act on their own node, and everything it refuses is argued in
 *   services/packages/peer/package-pull.ts.
 * @structure registerFederationPackageRoutes(router, config, storage, peers)
 * @usage import { registerFederationPackageRoutes } from './federation-sync/packages.js';
 * @version-history
 *   2026-12-30 — A path parameter with a `%` in it is a text (routeText), not a 500 (security review portion 98).
 *   2026-12-24 — The attestation answers a repeated `version` with 400 and names it; it answered 500 (Jouni, 2026-12-24).
 *   2026-12-03 — POST /v1/federation/packages/pull takes `repository: true`: the package repository the node's
 *     settings name, the Apps view's install (wish-sovelluskatalogi-sovellukset-n-kym-oletusrepository-ja-asenn, B4).
 *   v1.3.0 — 2026-10-17 — The attestation passes the request's auth to package-read.ts and serves no
 *     'members' or 'organism:<id>' package: those stay on this node's own routes (plan V3.7).
 *   v1.2.0 — 2026-10-05 — Operator checks ask isOperatorCaller/operatorOverride: the operator's agent holding operator:admin passes as on MCP, and a pass in another person's account writes the operator trail (secaudit 2026-10, C2).
 *   v1.1.0 — 2026-09-28 — The attestation serves an entitled peer node's signed read of a private
 *     package on a node in the repository role (services/packages/sale/package-entitlements.ts).
 *     GET /v1/federation/peers/:nodeId/packages reads what a repository peer serves this node.
 *   v1.0.1 — 2026-09-12 — The pull caller stops carrying `sub`. It travelled three files to become
 *     the fallback identity resolveGhii took, and that fallback is gone: the helper composes the
 *     GHII from the node. wish-identity-gate-sees-resolveghii.
 *   v1.0.0 — 2026-09-05 — Initial.
 */
import { routeText } from '../../utils/uri-decode.js';
import type { Router } from 'express';
import type { AimeatConfig } from '../../config.js';
import type { Storage } from '../../storage/interface.js';
import type { PeerInfo } from '../../services/federation.js';
import { requireAuth, requireScope, optionalAuth } from '../../auth/middleware.js';
import { success, error } from '../../middleware/envelope.js';
import { singleQuery } from '../../middleware/single-query.js';
import { pullPackage, listRepositoryPackages } from '../../services/packages/peer/package-pull.js';
import { getPackageFor, getPackageVersionFor } from '../../services/packages/compose/package-read.js';
import { isOperatorCaller } from '../../services/operator/override.js';
import { attestationFor } from '../../services/packages/peer/package-attest-serve.js';
import { resolveNodeRead } from '../../services/packages/sale/package-entitlements.js';

export function registerFederationPackageRoutes(
    router: Router,
    config: AimeatConfig,
    storage: Storage,
    peers: Map<string, PeerInfo>,
): void {
    // GET /v1/federation/packages/:groupId/attestation — what this node says about a package,
    // signed, without the archive.
    //
    // Public, on exactly the terms the export door is public: a public package is readable by
    // anyone and a private one answers 404 to everyone but its author. It carries no component
    // CONTENT, only the digests, so it says what a package is without handing it over.
    router.get('/v1/federation/packages/:groupId/attestation', optionalAuth(), singleQuery(config.nodeId, 'version'), async (req, res) => {
        const groupId = routeText(req.params.groupId);
        const version = req.query.version as string | undefined;

        // An entitled peer's signed read of a private package, on the repository's terms
        // (services/packages/sale/package-entitlements.ts), exactly as the export endpoint serves it.
        const nodeRead = await resolveNodeRead(storage, config, peers, req.headers, groupId, version);
        if (nodeRead.kind === 'refused') {
            res.status(nodeRead.status).json(error(config.nodeId, nodeRead.code, nodeRead.message));
            return;
        }
        const read = nodeRead.kind === 'served' ? nodeRead.pkg : version
            ? await getPackageVersionFor(storage, groupId, version, req.auth)
            : await getPackageFor(storage, groupId, req.auth);
        // The federation endpoints serve public packages (and a private one to its author or an
        // entitled peer, as before). A members or organism package stays on this node's own routes.
        const pkg = read && (nodeRead.kind === 'served' || read.visibility === 'public' || read.visibility === 'private') ? read : null;

        if (!pkg) {
            res.status(404).json(error(config.nodeId, 'NOT_FOUND', `Package not found: ${groupId}`));
            return;
        }

        const doc = await attestationFor(storage, config, pkg);
        if (!doc) {
            res.status(503).json(error(config.nodeId, 'NO_NODE_KEY',
                'This node has no key of its own yet, so it cannot sign a statement about anything.'));
            return;
        }

        res.json(success(config.nodeId, doc));
    });

    // GET /v1/federation/peers/:nodeId/packages — what a peer that is a package repository serves
    // this node: its public packages and the private ones this node is entitled to
    // (services/packages/peer/package-pull.ts listRepositoryPackages). Pull one with POST /v1/federation/packages/pull.
    router.get('/v1/federation/peers/:nodeId/packages', requireAuth(), requireScope('packages:write'), async (req, res) => {
        if (!config.packageFederationEnabled) {
            res.status(403).json(error(config.nodeId, 'PACKAGE_FEDERATION_DISABLED',
                'This node does not exchange packages with other nodes. An operator turns it on with AIMEAT_PACKAGE_FEDERATION_ENABLED.'));
            return;
        }
        const out = await listRepositoryPackages({ storage, config, peers }, req.params.nodeId as string);
        if (!out.ok) { res.status(out.status).json(error(config.nodeId, out.code, out.message)); return; }
        res.json(success(config.nodeId, { node: out.node, packages: out.packages }));
    });

    // POST /v1/federation/packages/pull — take a package published on another node.
    //
    // Owner-level rather than operator-level: what it creates is this owner's package, under this
    // owner's quota and group id. The one operator gate is inside, on the branch that pulls from an
    // address rather than from a peer this node already knows.
    router.post('/v1/federation/packages/pull', requireAuth(), requireScope('packages:write'), async (req, res) => {
        const { group_id: groupId, node_id: nodeId, source_url: sourceUrl, trust, version, repository } = req.body ?? {};
        if (repository !== undefined && typeof repository !== 'boolean') {
            res.status(400).json(error(config.nodeId, 'INVALID_INPUT', 'repository is true (the package repository named in this node\'s settings) or left out.'));
            return;
        }

        const out = await pullPackage({ storage, config, peers }, {
            owner: req.auth!.owner,
            isOperator: await isOperatorCaller(storage, req.auth),
        }, { groupId, nodeId, sourceUrl, trust, version, repository: repository === true });

        if (!out.ok) {
            res.status(out.status).json(error(config.nodeId, out.code, out.message));
            return;
        }

        if (!out.applied) {
            // Not an error: the node already holds this version or a newer one. Saying so in the
            // success envelope is what makes a repeated pull safe to run on a schedule.
            res.json(success(config.nodeId, {
                applied: false,
                reason: out.reason,
                upstream: out.upstream,
            }));
            return;
        }

        res.status(201).json(success(config.nodeId, {
            applied: true,
            package: out.package,
            upstream: out.upstream,
        }, [
            {
                description: 'Install it',
                method: 'POST',
                url: `/v1/packages/${encodeURIComponent(out.package.packageGroupId)}/install`,
            },
        ]));
    });
}
