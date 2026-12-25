/**
 * @file src/tool-catalog/definitions/app-transfer.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The tools for moving an app to another owner and for what an account's erasure does to
 *   its apps (services/app/transfer/, app space phase 3). On all three surfaces: the node's MCP
 *   endpoint (src/mcp/app-transfer.ts), the connector MCP and the CLI dispatch
 *   (src/tool-dispatch/tool-call-defs-app-transfer.ts), the last two over routes/apps/transfer.ts.
 * @structure appTransferTools
 * @usage imported by tool-catalog/definitions.ts
 * @version-history
 *   2026-12-25 — Every entry says whether its answer can hold another account's text (othersText).
 *   2026-12-17 — offered_at on the accept; OFFER_CHANGED, `repeated` and the offer limit described
 *     (security review portion 25, F-fdcc8dfd91, F-fec0967db1, F-c6dc170c3b).
 *   v1.3.0 — 2026-12-16 — The erasure plan's `outside` also names the data map's `elsewhere` rows that have left.
 *   v1.2.0 — 2026-12-15 — The erasure plan's `outside`: data an app keeps outside this server.
 *   v1.1.0 — 2026-12-08 — keep_organism on the offer; the erasure plan's `organism` (app space phase 3b).
 *   v1.0.0 — 2026-12-08 — Initial (app space phase 3).
 */
import { z } from 'zod';
import { agentEverywhere, type AimeatToolDefinition } from './types.js';

export const appTransferTools = [
    {
        name: 'aimeat_app_transfer',
        description: 'Move an app to another owner on this node. An app is never pushed on anyone: the owner offers it to a named account, the recipient reads what moves and accepts or declines, and the offer expires after the operator\'s apps.transfer_offer_days (14 by default). What moves: the versions, the app\'s own space, its settings, tools, agent face, data map and audit log, its design spec, roadmap and plan, its roster and build levels, the people registered to it, its address and origin, its icon and screenshots, its compliance documents (marked for the new owner to review). What stays with the former owner: their own memory, keys, agents and skills, and the receipts of sales (buyers keep what they bought). What stops: every grant people gave the app is revoked and each person is told the new owner and asked again; push devices; open roster invitations; new sales until the new owner connects their own payment account. `choices` at the offer: `domains` (remove, the default, or move the app\'s own domains), `opening` (end, the default, or keep the operator\'s internet opening on a closed node), `formerOwner` (none, the default, or keep the former owner as a collaborator at drafter, publisher or full). Actions: `preview` (what a move would change), `offer` (needs `to`), `cancel`, `accept`, `decline`, `list` (your incoming and outgoing offers; an operator also gets the apps in operator custody, which any operator gives on with `offer`). An organism\'s app (aimeat_app_organism) is offered only by an owner or admin of the organism, never by its responsible person alone; it stays in the organism by default, so the recipient must be a member and the grants move with it, and `keep_organism: false` moves it out. `accept` names the offer you read with `offered_at`; an offer changed since is refused OFFER_CHANGED. The same offer made again changes nothing and tells nobody again (`repeated`); a changed offer tells the recipient. Refused: FORBIDDEN, ORGANISM_APP, NOT_A_MEMBER, RECIPIENT_NOT_FOUND, FILENAME_TAKEN (the recipient already has an app of that name: at the offer when you may see that app, otherwise at the accept), OFFER_STALE, OFFER_CHANGED, NOT_FOUND, RATE_LIMITED (10 offers a minute). Same as /v1/apps/{appId}/transfer and GET /v1/me/app-offers.',
        caller: 'agent', othersText: 'always',
        visibility: agentEverywhere,
        annotations: { title: 'Move App To Another Owner', readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: false },
        scope: 'app:write',
        surfaces: ['agent', 'appdev'],
        input: {
            action: { type: 'string', required: true, enum: ['preview', 'offer', 'cancel', 'accept', 'decline', 'list'], description: 'What to do.' },
            app_id: { type: 'string', description: 'The app\'s stable id (stable_id of aimeat_app_get). Every action but list.' },
            to: { type: 'string', description: 'With offer: the account name the app goes to.' },
            choices: {
                type: 'object', description: 'With offer: { domains?: "remove" | "move", opening?: "end" | "keep", formerOwner?: "none" | "drafter" | "publisher" | "full" }.',
                zod: z.object({
                    domains: z.enum(['remove', 'move']).optional(),
                    opening: z.enum(['end', 'keep']).optional(),
                    formerOwner: z.enum(['none', 'drafter', 'publisher', 'full']).optional(),
                }).strict(),
            },
            note: { type: 'string', description: 'With offer: your words to the recipient, at most 500 characters.', zod: z.string().max(500) },
            keep_organism: { type: 'boolean', description: 'With offer of an organism\'s app: true (the default) keeps it in the organism, so the recipient must be a member and the grants move with it; false moves it out of the organism, unbinding it at the accept.' },
            offered_at: { type: 'string', description: 'With accept: the offered_at of the offer you read (from preview or list). When the owner changed the offer since, the accept is refused OFFER_CHANGED and nothing moves; read it again. Without it, only an offer never changed is accepted.', zod: z.string().max(64) },
        },
    },
    {
        name: 'aimeat_owner_erasure_plan',
        description: 'What deleting your account would do to each of your apps, and why, before you decide. Per app: `will` is delete, operator (an operator account holds it until it is given to someone), give (the operator holds it until the named account accepts) or organism (the app belongs to an organism: it goes to the account named in `organism.holder`, the organism\'s oldest owner, until the organism names a new responsible person, whatever you choose); `chosen` false means the default, which follows the app\'s other users (someone else signed in opened it in 90 days, or holds a grant, a roster membership or a registration in it): with users it goes to the operator, without them it is deleted. `apps` tries your choices: { "<file name>": "delete" | "operator" | { "give": "<account>" } }; send the same object with the erasure (DELETE /v1/owners/{name}, signed in yourself). `outside` (when present) lists the data the app\'s data map keeps outside this server, on an outside service such as a Microservices Central or on another node, with its address in `at`, and the data the map says has already left (`where` "elsewhere", such as an application\'s files published on a Central, with `controlled_by` and `deletion`): the erasure does not reach it, so it is deleted there. `legal_records` says how this node treats the records a law asks to keep of the apps it deletes: keep (the node holds them), operator-holds, or export-and-consent (the erasure then needs legal_records_consent { exported: true, accepts_duty: true }). Same as GET /v1/me/erasure-plan.',
        caller: 'agent', othersText: 'none',
        visibility: agentEverywhere,
        annotations: { title: 'Account Erasure Plan', readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
        scope: 'memory:read',
        surfaces: ['agent'],
        input: {
            apps: { type: 'object', description: 'Your choices to try, per file name: "delete", "operator" or { "give": "<account>" }.', zod: z.record(z.string(), z.unknown()) },
        },
    },
] as const satisfies readonly AimeatToolDefinition[];
