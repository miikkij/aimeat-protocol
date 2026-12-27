/**
 * @file src/routes/home/state.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description GET /v1/home/state — where this account stands on the new path, in one call
 *   (aimeat_remake/06-koti-feed-suostumus.md). The home view renders entirely from this: which
 *   step is open, which are named but not yet reachable, and whether the home exists at all.
 *
 *   The answer also carries what the UI needs to ASK when the branch is undecided — the app
 *   options built from the tool table itself, so the picker can never drift from the list the
 *   branch decision reads.
 * @structure registerHomeStateRoutes(router, ctx): GET /v1/home/state
 * @usage Registered from src/routes/home.ts.
 * @version-history
 *   v1.5.0 — 2026-12-26 — The response carries `view`: which view of the signed-in pages this account
 *     sees and whether it may choose (services/home-record/view.ts; Jouni, 2026-12-26).
 *   v1.4.1 — 2026-11-09 — The state, the rooms, the playbooks and the journey are read in one read
 *     scope, so the agent list and the onboarding records are read once for the whole answer.
 *   v1.4.0 — 2026-10-01 — The response carries `journey`: the seven stages of the path and what the
 *     person said they want (services/situation/journey-state.ts), for every account, initialized or not.
 *   v1.3.0 — 2026-09-18 — `client_options` carries the two apps behind a shared name when the
 *     pending question is which-variant.
 *   v1.2.0 — 2026-09-09 — Next actions lead to connection instructions and useful work.
 *   v1.1.0 — 2026-08-19 — The response carries `playbooks`: the named outcomes this node can
 *     actually deliver (services/home-playbooks.ts), each with its prompt, step count and whatever
 *     live proof the node has. Only for a finished home.
 *   v1.0.0 — 2026-08-07 — Initial (remake phase 3).
 */
import type { Router } from 'express';
import { requireAuth, requireRole } from '../../auth/middleware.js';
import { success } from '../../middleware/envelope.js';
import { readHomeState, HOME_STEPS } from '../../services/home/state.js';
import { aiClientQuestionOptions, aiClientVariantOptions, resolveAiClient, decideBranch } from '../../services/ai/tool-branch.js';
import { openRooms } from '../../services/home/rooms.js';
import { openPlaybooks } from '../../services/home/playbooks.js';
import { readJourney } from '../../services/situation/journey-state.js';
import { readHomeView } from '../../services/home-record/view.js';
import { resolveIdentity } from '../../utils/gaii.js';
import type { HomeRouteCtx } from './welcome-mat.js';
import { requireOwnerSession } from '../shell/require-owner-session.js';
import { runInReadScope } from '../../storage/read-scope/read-scope.js';

export function registerHomeStateRoutes(router: Router, ctx: HomeRouteCtx): void {
    const { config, storage } = ctx;

    /**
     * GET /v1/home/state
     *
     * Owner role: this is the person's own home. An agent asking where its owner stands in
     * onboarding would be reading the owner's progress, which is theirs and not the agent's.
     */
    router.get('/v1/home/state', requireAuth(), requireRole('owner'), requireOwnerSession(config.nodeId), async (req, res) => {
        const owner = req.auth!.owner;
        const lang = typeof req.query.lang === 'string' ? req.query.lang : undefined;
        // One read scope for the whole answer: the state, the rooms and the journey read the same
        // agent list and onboarding records, once (the journey read them again outside it).
        const { state, rooms, playbooks, journey, view } = await runInReadScope(async () => {
            const state = await readHomeState(storage, config, owner);

            // Only the rooms that are really there. The view renders what it is given and never
            // decides for itself which doors exist (E11).
            // The mailbox room asks about THIS account, so the resolved GHII goes in — never
            // req.auth!.sub, which is a bare owner name on an owner session (Rule 10).
            const rooms = state.initialized
                ? await openRooms(storage, config, resolveIdentity(req.auth!, config.nodeId))
                : [];

            // The playbooks this node can actually deliver, once the AI connection is verified.
            const playbooks = state.initialized ? await openPlaybooks(storage, config) : [];

            // The seven stages and the person's own words, so the page draws the same path their AI
            // reads in its handbook (services/situation/journey-state.ts).
            const journey = await readJourney(storage, config, owner, state);
            const view = await readHomeView(storage, config, resolveIdentity(req.auth!, config.nodeId));
            return { state, rooms, playbooks, journey, view };
        });

        // Re-derive the pending question from what is known, rather than storing it: the answer
        // to "what should I ask next" is a function of the state, and a stored copy would survive
        // the state changing underneath it.
        const decision = !state.initialized && state.mat.done
            ? decideBranch(resolveAiClient(state.ai?.client ?? null),
                state.branch ? { clientAnswer: state.ai?.client ?? undefined } : {})
            : null;
        const question = state.branch ? null : decision?.branch === 'ask' ? decision.question : null;

        res.json(success(config.nodeId, {
            state,
            journey,
            view,
            rooms,
            playbooks,
            /** The connection prerequisite shared by every surface. */
            steps: HOME_STEPS,
            /** What still needs asking, if anything. */
            question,
            /** Built from the tool table itself — never a second hardcoded list. */
            client_options: question === 'which-client' ? aiClientQuestionOptions(config, { lang })
                // One name, two apps (Gemini, Microsoft Copilot): the answer goes back in the same
                // `client` field, as the option's id.
                : question === 'which-variant' && decision?.branch === 'ask' && decision.family
                    ? aiClientVariantOptions(decision.family, { lang })
                    : null,
        }, nextActions(state.step)));
    });
}

/** The one thing to do next, as a hint. One action, because the view shows one action. */
function nextActions(step: string | null) {
    if (step === 'first-agent' || step === 'hello-mcp') {
        return [{ description: 'Choose your AI and follow its connection instructions', method: 'GET' as const, url: '/v1/ai-tools' }];
    }
    return [{ description: 'Choose a useful task and see your results at home', method: 'GET' as const, url: '/v1/home' }];
}
