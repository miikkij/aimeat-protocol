/**
 * @file src/routes/shell/require-owner-session.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The gate of the routes that are the person's own: the home, the shell's first load,
 *   the theme choice and the proactive settings.
 * @structure requireOwnerSession(nodeId)
 * @usage after requireAuth() in the route's middleware list: requireOwnerSession(config.nodeId)
 * @version-history
 *   v1.0.0 — 2026-12-27 — Moved from routes/home/welcome-mat.ts unchanged, so that routes/shell
 *     imports nothing of routes/home (folder boundaries, phase 5).
 */
import type { RequestHandler } from 'express';
import { isOwnerInPerson } from '../../utils/gaii.js';
import { error } from '../../middleware/envelope.js';

/**
 * The home is the PERSON's, so its routes need a person's session.
 *
 * requireRole('owner') is not that fence: an agent token inherits its owner's roles on this node
 * (the scope list is what fences an agent), so an agent would sail through it. The test for exactly
 * this is isOwnerInPerson (utils/gaii.ts): `owner` present, and no agent, ecosystem or app role, which
 * are the principals that act "as" an owner.
 *
 * It matters most on the welcome mat: the mat doubles as evidence that a human has an AI and
 * understands copy-paste, and an agent pasting it on their behalf would prove neither while
 * marking the gate passed.
 */
export function requireOwnerSession(nodeId: string): RequestHandler {
    return (req, res, next) => {
        // isOwnerInPerson also refuses a federated session: the home is the LOCAL person's, and a
        // visitor from another node whose name matches a local account has none here (secaudit
        // 2026-09: A3-1).
        if (!isOwnerInPerson(req.auth)) {
            res.status(403).json(error(nodeId, 'ACCESS_DENIED',
                'This is the account holder\'s own step. Sign in as yourself to do it.'));
            return;
        }
        next();
    };
}
