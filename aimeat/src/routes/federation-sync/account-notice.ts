/**
 * @file src/routes/federation-sync/account-notice.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description POST /v1/federation/account-notice: a peer tells this node that the account of one of
 *   its own people was erased, closed or opened again, and this node does the same to the member
 *   account it holds for that person (federation phase 2, decision P1: "erasure spreads").
 *
 *   The peer, its signature and the rule that a node speaks only for its own people are the
 *   'account-notice' credential strategy (src/auth/credential-strategies-node.ts, verified by
 *   services/federation/member-account/notice.ts accountNoticeRefusal). Only the member account whose
 *   manager is that very node is touched (applyAccountNotice). The answer says `done: applied` or
 *   `done: none` (no member account here, or a closing this node's own operator made), so the home
 *   can confirm an erasure to the person; it never names the local account.
 * @structure registerAccountNoticeRoute(router, config, storage, peers)
 * @version-history
 *   2026-12-23 — `account_created_at` (security review portion 46).
 *   v1.0.0 — 2026-12-13 — Initial (federation phase 2, member accounts).
 */

import type { Router } from 'express';
import type { AimeatConfig } from '../../config.js';
import type { Storage } from '../../storage/interface.js';
import { success, error } from '../../middleware/envelope.js';
import { logger } from '../../utils/logger.js';
import type { PeerInfo } from '../../services/federation.js';
import { acceptCredential, credentialOf } from '../../auth/credential-strategies.js';
import { z } from 'zod';
import { validateBody } from '../../models/schemas.js';
import { rateLimit } from '../../middleware/rate-limit.js';
import { ACCOUNT_NOTICE_ACTIONS } from '../../services/federation/member-account/notice.js';
import { applyAccountNotice } from '../../services/federation/member-account/apply-notice.js';

/**
 * `{ghii, action}`: the person's home GHII and what happened to their account there. `account_created_at` comes
 * with a late notice whose name another person holds at the home by now, and says whose account is meant.
 */
const NoticeBody = z.object({
    ghii: z.string().min(3).max(320), action: z.enum(ACCOUNT_NOTICE_ACTIONS), account_created_at: z.string().max(40).optional(),
}).strict();

export function registerAccountNoticeRoute(router: Router, config: AimeatConfig, storage: Storage, peers: Map<string, PeerInfo>): void {
    const nodeRate = rateLimit(() => ({ max: 120, windowMs: 60_000 }));
    router.post('/v1/federation/account-notice', nodeRate, validateBody(NoticeBody, config.nodeId), acceptCredential('account-notice', { config, peers }), async (req, res) => {
        const notice = credentialOf(req, 'account-notice');
        try {
            const applied = await applyAccountNotice(storage, config, notice);
            res.json(success(config.nodeId, { taken: true, action: notice.action, done: applied.done === 'none' ? 'none' : 'applied' }));
        } catch (err) {
            logger.warn('An account notice could not be applied', { home: notice.ghii, action: notice.action, error: (err as Error).message });
            res.status(500).json(error(config.nodeId, 'NOTICE_NOT_APPLIED', 'The notice was received but could not be applied here. Send it again later.'));
        }
    });
}
