/**
 * @file src/routes/home/feed.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description GET /v1/home/feed — what has happened on this account (aimeat_remake/
 *   06-koti-feed-suostumus.md, phase 6), and POST /v1/home/room — which of the four rooms the
 *   person went into first.
 *
 *   The feed is the ACCOUNT HOLDER's own (K1). Not public: nothing here needs moderation,
 *   visibility rules or a retraction, and making it public later is its own decision. Readable by
 *   the person and by anything they granted `memory:read` — see the route.
 * @structure registerHomeFeedRoutes(router, ctx): GET /v1/home/feed, POST /v1/home/room
 * @usage Registered from src/routes/home.ts.
 * @version-history
 *   v1.4.0 — 2026-12-26 — `?results=1`: for the owner in person, a finished task's row says the first
 *     sentence of its result in `data.result`.
 *   v1.3.0 — 2026-11-02 — GET /v1/home/feed answers homeFeedAnswer (services/home-feed.ts), the answer aimeat_home_feed gives too.
 *   v1.2.1 — 2026-10-22 — The reader comes from accountEventReader: an app grant that existed before v1.2.0, held memory:read and not task:read, keeps the title and reason while its token covers what it held then (services/account-event-task-keep.ts; the developer's ruling, 2026-10-22).
 *   v1.2.0 — 2026-10-22 — GET /v1/home/feed passes its reader to readHomeFeed: a task row's title and decline reason reach only the owner in person, an app grant holding task:read and the task's own agent. Every other reader with memory:read keeps every row, its kind, time, link and agent name, and the answer carries a `note` when fields were taken out (secaudit 2026-10, v89).
 *   v1.1.0 — 2026-08-17 — GET /v1/home/feed is gated on `memory:read` rather than restricted to an
 *     owner session. Whether an agent may read its owner's own history is the owner's decision, and
 *     the node's job is to give them a word for it, not to answer it for them. POST /v1/home/room is
 *     unchanged: it records which room the PERSON went into first, and an agent claiming that on
 *     their behalf would write a fiction into the funnel the operator reads.
 *   v1.0.0 — 2026-08-07 — Initial (remake phases 6–7).
 */
import type { Router } from 'express';
import { requireAuth, requireRole, requireScope } from '../../auth/middleware.js';
import { success, error } from '../../middleware/envelope.js';
import { homeFeedAnswer } from '../../services/home/feed.js';
import { withTaskResults } from '../../services/home/feed-results.js';
import { ONBOARDING_KEYS, recordOnboardingEvent, type OnboardingRoom } from '../../services/onboarding/funnel.js';
import { ROOMS, openRooms } from '../../services/home/rooms.js';
import { resolveIdentity } from '../../utils/gaii.js';
import type { HomeRouteCtx } from './welcome-mat.js';
import { requireOwnerSession } from '../shell/require-owner-session.js';
import { callerOf } from '../../middleware/caller.js';
import { accountEventReader } from '../../services/account/event-task-keep.js';

export function registerHomeFeedRoutes(router: Router, ctx: HomeRouteCtx): void {
    const { config, storage } = ctx;

    /**
     * GET /v1/home/feed
     *
     * The account holder's own record, readable by the account holder AND by anything they have
     * given `memory:read` to — their agents, and an app they approved for it.
     *
     * It used to be owner-session-only, on the reasoning that an agent reading its owner's history
     * was reading something that was not its business. That is the owner's call to make, not the
     * node's: an agent exists to act for the person, "what has happened lately" is the most ordinary
     * question they will ask it, and chat is this product's primary interface. What the node owes
     * them is a WORD they can grant or withhold, and `memory:read` is the honest one — every row
     * here is derived from the owner's own `onboarding.*` memory records and their GHII. Nothing new
     * is exposed: a principal holding that scope could already read the markers directly.
     */
    router.get('/v1/home/feed', requireAuth(), requireScope('memory:read'),
        async (req, res) => {
            // The rows that derive from agent_tasks carry a task's title and decline reason, which
            // only the readers the task route admits see; every other reader keeps the row
            // (services/account/event-view.ts, secaudit 2026-10, v89).
            // An app grant that existed before that rule keeps reading them (services/account/event-task-keep.ts).
            // "An agent is knocking" is live state, read in the same answer (services/home/feed.ts).
            const reader = await accountEventReader(callerOf(req, config.nodeId, storage), req.auth!, storage, config.nodeId);
            const answer = await homeFeedAnswer(storage, config, req.auth!.owner, reader);
            // What each finished task said, for the person's own home (services/home/feed-results.ts).
            if (req.query.results === '1' && reader.inPerson) {
                answer.items = await withTaskResults(storage, reader.principal, answer.items);
            }
            res.json(success(config.nodeId, answer));
        });

    /**
     * POST /v1/home/room
     * Body: { room: 'create' | 'organise' | 'monetise' | 'company' }
     *
     * Records which room the person went into FIRST. Write-once on purpose: the question it answers
     * is "what did they come here to do", and a value that follows them around would answer
     * "where were they last" instead — which nobody asked.
     */
    router.post('/v1/home/room', requireAuth(), requireRole('owner'),
        requireOwnerSession(config.nodeId), async (req, res) => {
            const owner = req.auth!.owner;
            const room = (req.body ?? {}).room as OnboardingRoom;
            const known = ROOMS.find(r => r.id === room);
            if (!known) {
                res.status(400).json(error(config.nodeId, 'INVALID_INPUT',
                    `room must be one of: ${ROOMS.map(r => r.id).join(', ')}`));
                return;
            }
            // A room whose destination is not on this node is not enterable. Recording an entry
            // into a place that does not exist would put a step in the funnel that cannot happen.
            const open = await openRooms(storage, config, resolveIdentity(req.auth!, config.nodeId));
            if (!open.some(r => r.id === room)) {
                res.status(409).json(error(config.nodeId, 'ROOM_CLOSED',
                    'That room is not open on this node yet.'));
                return;
            }
            const recorded = await recordOnboardingEvent(storage, config, owner,
                ONBOARDING_KEYS.roomEntered, { room });
            res.json(success(config.nodeId, { recorded, room, url: known.url }));
        });
}
