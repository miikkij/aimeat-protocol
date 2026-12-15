/**
 * @file federation-sync.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Federation sync routes — memory replication, catalogue sync,
 *   trust advisories, cross-node query routing, GAII resolution,
 *   cross-node work submission, and cross-node template sharing.
 *
 *   Handler groups are extracted into sibling modules under ./federation-sync/ (registered in the
 *   original declaration order): messaging (replicate/message/broadcast/receipt/storage-grant),
 *   catalogue-trust (catalogue-sync/trust-advisory), routing (route/resolve/cross-node-work),
 *   templates (templates/templates-sync/memory-list).
 *
 * @version-history
 *   2026-12-15 — POST /v1/federation/work: a step of work between two servers over a direct link (federation phase 5.3).
 *   v1.0.0 — 2026-03-15 — Initial federation sync routes
 *   v1.1.0 — 2026-03-20 — Add federation template endpoints (GET /v1/federation/templates, POST /v1/federation/templates/sync)
 *   v1.2.0 — 2026-05-22 — Add POST /v1/federation/memory/list for peer-to-peer memory browsing
 *   v1.3.0 — 2026-06-19 — Trust advisory: a `suspend` demotes a member peer back to the visiting
 *     tier (strips elevated flags); `ban` now also purges the peer from storage (Phase B).
 *   v1.4.0 — 2026-07-13 — Split handler groups into ./federation-sync/* siblings (max-file-lines); order/behaviour preserved
 *   v1.5.0 — 2026-10-20 — POST /v1/federation/retract (./federation-sync/retract.ts): a peer removes a
 *     replica it sent here when the record stopped being eligible (secaudit 2026-10).
 *   v1.6.0 — 2026-10-26 — POST /v1/federation/message/reaction (./federation-sync/message-reactions.ts):
 *     an acknowledgement mark on a direct message, given on another node.
 *   v1.7.0 — 2026-12-13 — POST /v1/federation/account-notice (./federation-sync/account-notice.ts): a peer's
 *     person was erased, closed or opened again, and their member account here follows (federation phase 2).
 *   v1.8.0 — 2026-12-13 — POST /v1/federation/forward, /act and /membership-notice
 *     (./federation-sync/member-act.ts): a tool call a home node forwards to a member-account node
 *     (federation phase 3).
 */

import { Router } from 'express';
import type { AimeatConfig } from '../config.js';
import type { Storage } from '../storage/interface.js';
import type { PeerInfo } from '../services/federation.js';
import { registerMessagingRoutes } from './federation-sync/messaging.js';
import { registerRetractRoute } from './federation-sync/retract.js';
import { registerCatalogueTrustRoutes } from './federation-sync/catalogue-trust.js';
import { registerRoutingRoutes } from './federation-sync/routing.js';
import { registerTemplatesRoutes } from './federation-sync/templates.js';
import { registerFederationPackageRoutes } from './federation-sync/packages.js';
import { registerMessageReactionFederationRoute } from './federation-sync/message-reactions.js';
import { registerWorkFederationRoute } from './federation-sync/work.js';
import { registerAccountNoticeRoute } from './federation-sync/account-notice.js';
import { registerMemberActRoutes } from './federation-sync/member-act.js';

export function federationSyncRouter(config: AimeatConfig, storage: Storage, peers: Map<string, PeerInfo>): Router {
    const router = Router();

    // Register handler groups in the original declaration order (Express matches top-to-bottom).
    registerMessagingRoutes(router, config, storage, peers);
    // The way back from a replicate: no path prefix is shared with anything above, so the order is
    // for reading rather than for matching.
    registerRetractRoute(router, config, storage, peers);
    registerCatalogueTrustRoutes(router, config, storage, peers);
    registerRoutingRoutes(router, config, storage, peers);
    registerTemplatesRoutes(router, config, storage, peers);
    // After templates: /v1/federation/packages/* shares no path prefix with anything above, so the
    // order is for reading rather than for matching.
    registerFederationPackageRoutes(router, config, storage, peers);
    // A mark on a direct message from another node (./federation-sync/message-reactions.ts).
    registerMessageReactionFederationRoute(router, config, storage, peers);
    // A step of work between two servers over a direct link (./federation-sync/work.ts, federation phase 5.3).
    registerWorkFederationRoute(router, config, storage, peers);
    // A peer's person changed, and their member account here follows (./federation-sync/account-notice.ts).
    registerAccountNoticeRoute(router, config, storage, peers);
    // A home node's forwarded tool call, and the membership map it routes by (./federation-sync/member-act.ts).
    registerMemberActRoutes(router, config, storage, peers);

    return router;
}
