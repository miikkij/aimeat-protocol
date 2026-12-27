/**
 * @file src/routes/shell/shell.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description GET /v1/shell: the reads the SPA shell makes on every page load of a signed-in person,
 *   answered in one response, so the first load costs one request instead of eight.
 *
 *   WHY. A signed-in page load asked the header's eight reads one by one (the profile, the open-items
 *   count, the theme choice, the notifications, what waits, the header links, the wallet and, for the
 *   operator, the node update). On WebKit each request is one more chance of the intermittent stall
 *   the Safari sweep of 2026-12-01 measured, and every one of them is the same on every page.
 *
 *   HOW. A route that the shell reads registers its answer here as a part: the same function its own
 *   handler calls, keyed by the path the client asks (registerShellPart). This route runs every part
 *   for the caller and returns the answers that are 200, keyed by that path. A part that refuses or
 *   fails is left out, and the client then asks that route itself and gets its real answer; so this
 *   route never says anything a part's own route would not, and it decides nothing on its own. The
 *   client (public/js/shell-prime.js) hands each answer to the first apiGet() of that path.
 *
 *   The route takes the account holder in person (requireOwnerSession), which is the only principal
 *   the SPA shell has. Under that gate every part's own gate passes except the operator's, which its
 *   part asks itself. The parts are kept per Storage instance, because a test process may mount more
 *   than one node.
 * @structure registerShellPart(storage, path, part) · shellRouter(config, storage) · sendAnswer(res, answer)
 * @usage app.use(shellRouter(config, storage)) in server-bootstrap/routes-loader.ts; each route that
 *   the shell reads calls registerShellPart() when its router is built.
 * @version-history
 *   2026-12-02 — Initial.
 */
import { Router, type Request, type Response } from 'express';
import type { AimeatConfig } from '../../config.js';
import type { Storage } from '../../storage/interface.js';
import { requireAuth } from '../../auth/middleware.js';
import { requireOwnerSession } from './require-owner-session.js';
import { success } from '../../middleware/envelope.js';
import { logger } from '../../utils/logger.js';

/** A route's answer as its handler sends it: the status and the envelope. */
export interface ShellAnswer { status: number; body: unknown }

/** A route's answer for this request, or null when the route would not answer this caller. */
export type ShellPart = (req: Request) => Promise<ShellAnswer | null>;

// process-local: filled once when the routers are built; every process builds its own routers.
const partsByStorage = new WeakMap<Storage, Map<string, ShellPart>>();

/**
 * Register the answer of `path` (as the client asks it, query included) for GET /v1/shell. The part
 * must be the same function the route's own handler sends, so both give the same body.
 */
export function registerShellPart(storage: Storage, path: string, part: ShellPart): void {
    let parts = partsByStorage.get(storage);
    if (!parts) { parts = new Map(); partsByStorage.set(storage, parts); }
    parts.set(path, part);
}

/** Send an answer a part built: the route's own handler uses this, so the two cannot differ. */
export function sendAnswer(res: Response, answer: ShellAnswer): void {
    res.status(answer.status).json(answer.body);
}

export function shellRouter(config: AimeatConfig, storage: Storage): Router {
    const router = Router();

    router.get('/v1/shell', requireAuth(), requireOwnerSession(config.nodeId), async (req, res) => {
        const parts = [...(partsByStorage.get(storage) ?? new Map<string, ShellPart>())];
        const answers: Record<string, unknown> = {};
        await Promise.all(parts.map(async ([path, part]) => {
            try {
                const answer = await part(req);
                if (answer && answer.status === 200) answers[path] = answer.body;
            } catch (err) {
                // The client asks this route itself when its part is missing, and gets the real error there.
                logger.warn('shell: a part failed and is left out', { path, error: String(err) });
            }
        }));
        res.json(success(config.nodeId, { parts: answers }));
    });

    return router;
}
