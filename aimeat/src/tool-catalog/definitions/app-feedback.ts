/**
 * @file src/tool-catalog/definitions/app-feedback.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The app feedback tools: a person's AI gives feedback on somebody's app, and the app's
 *   builders' AIs read it, answer it, set its status and raise it into the app's wish list.
 *
 *   ONE IMPLEMENTATION. Every tool calls services/app/feedback-ops.ts, the functions the REST
 *   endpoints under /v1/apps/:owner/:filename/feedback call, so the who-may test, the caps and the
 *   messages to the people are the same whichever interface is used.
 *
 *   NO NEW PERMISSION WORD. Giving and withdrawing feedback is `social:write`, the word for leaving a
 *   wish on somebody's app; reading and handling it is `app:write`, the word every build endpoint asks.
 * @structure appFeedbackTools — the five definitions
 * @usage imported by tool-catalog/definitions.ts into CLI_FALLBACK_TOOL_DEFINITIONS
 * @version-history
 *   2026-12-25 — Every entry says whether its answer can hold another account's text (othersText).
 *   v1.0.1 — 2026-12-13 — The word lists come from utils/app-feedback-words.ts, not from the service.
 *   v1.0.0 — 2026-12-12 — Initial (wish-sovelluksen-palautekanava-k-ytt-j-tai-agentti-antaa-palautet).
 */
import { z } from 'zod';
import { agentEverywhere, type AimeatToolDefinition } from './types.js';
import { FEEDBACK_KINDS, FEEDBACK_STATUSES } from '../../utils/app-feedback-words.js';
import { AI_PROVENANCE_TOOL_NOTE, aiProvenanceCatalogInput } from './ai-provenance-note.js';

const APP_FIELD = 'The app, as "owner/name", e.g. "alice/club" ("alice/club.html" works too). Just "name" is one of your own apps.';

export const appFeedbackTools = [
    {
        name: 'aimeat_app_feedback_send',
        description: 'Give feedback on somebody\'s app straight to its author, in the person\'s name: a fault, a wish, a question or a thank-you. Use it when the person says something about an app they use that its author should hear ("tell the author the save button does nothing", "ask them to add dark mode"). Write the feedback in the person\'s own words and show it to them before you send it. It arrives in the author\'s Messages as a thread, and the author\'s answer and every change to it (read, raised into the wish list, fixed in a version, declined) come back to the person in the same thread. Works only on an app whose owner turned feedback on; FEEDBACK_OFF says it is not. One person holds at most ten open items on one app and gives at most twenty a day.' + AI_PROVENANCE_TOOL_NOTE,
        caller: 'agent', othersText: 'none',
        visibility: agentEverywhere,
        annotations: { title: 'App feedback: give', destructiveHint: false, idempotentHint: false, openWorldHint: false },
        scope: 'social:write',
        surfaces: ['agent'],
        input: {
            app: { type: 'string', required: true, description: APP_FIELD },
            kind: { type: 'string', enum: FEEDBACK_KINDS, description: 'bug (something does not work), wish (something to add or change), question, or praise. Default bug.' },
            text: { type: 'string', required: true, description: 'The feedback in the person\'s own words, 3 to 4000 characters. Say what they did, what happened and what they expected.' },
            context: {
                type: 'object',
                description: 'What the person saw, shown to them before sending: version (the app version), view (where in the app), lang (the language the app was in), browser. All optional.',
                zod: z.object({
                    version: z.number().int().positive().optional(),
                    view: z.string().max(300).optional(),
                    lang: z.string().max(20).optional(),
                    browser: z.string().max(300).optional(),
                }),
            },
            ...aiProvenanceCatalogInput,
        },
    },
    {
        name: 'aimeat_app_feedback_list',
        description: 'Has any feedback come in on my apps? Without `app`: the open feedback on every app of the owner\'s, with counts per app. With `app`: every item on that one app (yours or one you hold a development right on), each with its kind, the person\'s words, what they saw, its status, whether it has lain untouched long enough to be stale, and the Messages thread it travels in. Read it before you answer or change an item, and tell the person what waits for them in plain words.',
        caller: 'agent', othersText: 'named',
        visibility: agentEverywhere,
        annotations: { title: 'App feedback: read', readOnlyHint: true },
        scope: 'app:write',
        surfaces: ['agent', 'appdev'],
        input: {
            app: { type: 'string', description: `${APP_FIELD} Leave it out for every app of the owner's.` },
            status: { type: 'string', enum: ['open', 'all', ...FEEDBACK_STATUSES], description: 'open (the default: new, read, being worked on, or fixed in the next version), all, or one status.' },
        },
    },
    {
        name: 'aimeat_app_feedback_update',
        description: 'Handle one feedback item on an app you build: set its status, answer it, or both. The person who gave it is told in their Messages thread with the author, in their language, with your answer after the node\'s line. Statuses: read (you have seen it), working (being done), fixed (with `version`: a published version, "next" when the fix is in the draft, in which case the next publish stamps the version and tells the person; left out means the live version), declined (say why in `reply`), duplicate (with `duplicate_of`), new (reopen). Marking an item fixed takes the wish it was raised into off the app\'s wish list.' + AI_PROVENANCE_TOOL_NOTE,
        caller: 'agent', othersText: 'named',
        visibility: agentEverywhere,
        annotations: { title: 'App feedback: handle', destructiveHint: false, idempotentHint: true, openWorldHint: false },
        scope: 'app:write',
        surfaces: ['agent', 'appdev'],
        input: {
            app: { type: 'string', required: true, description: APP_FIELD },
            id: { type: 'string', required: true, description: 'The item id from aimeat_app_feedback_list, e.g. "fb-1a2b3c4d5e".' },
            status: { type: 'string', enum: FEEDBACK_STATUSES, description: 'The new status. Leave it out to answer only.' },
            reply: { type: 'string', description: 'Your answer to the person, at most 2000 characters. Sent into the thread.' },
            version: { type: 'string', description: 'For fixed: a published version number such as "7", or "next" for the next publish. Left out: the live version.' },
            duplicate_of: { type: 'string', description: 'For duplicate: the id of the item this one repeats.' },
            ...aiProvenanceCatalogInput,
        },
    },
    {
        name: 'aimeat_app_feedback_to_roadmap',
        description: 'Raise one feedback item into the app\'s wish list (the wanted half of its roadmap), where the people who build the app keep what they mean to do. `what` is the wish in one sentence; left out, the person\'s own words are the wish. The person who gave it is told it is on the list, and marking the item fixed later takes the wish off. ALREADY_RAISED says it is there already.',
        caller: 'agent', othersText: 'named',
        visibility: agentEverywhere,
        annotations: { title: 'App feedback: raise into the wish list', destructiveHint: false, idempotentHint: false, openWorldHint: false },
        scope: 'app:write',
        surfaces: ['agent', 'appdev'],
        input: {
            app: { type: 'string', required: true, description: APP_FIELD },
            id: { type: 'string', required: true, description: 'The item id from aimeat_app_feedback_list.' },
            what: { type: 'string', description: 'The wish in one sentence, at most 600 characters. Left out: the item\'s own words.' },
        },
    },
    {
        name: 'aimeat_app_feedback_withdraw',
        description: 'Take back one feedback item: the person their own, or the app\'s owner any item on their app. The Messages thread stays with both of them. Use it when the person says their feedback no longer holds.',
        caller: 'agent', othersText: 'none',
        visibility: agentEverywhere,
        annotations: { title: 'App feedback: withdraw', destructiveHint: true, idempotentHint: true, openWorldHint: false },
        scope: 'social:write',
        surfaces: ['agent'],
        input: {
            app: { type: 'string', required: true, description: APP_FIELD },
            id: { type: 'string', required: true, description: 'The item id, from the answer that sent it or from aimeat_app_feedback_list.' },
        },
    },
] as const satisfies readonly AimeatToolDefinition[];
