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
 *   v1.0.0 — 2026-12-08 — Initial (app space phase 3).
 */
import { z } from 'zod';
import { agentEverywhere, type AimeatToolDefinition } from './types.js';

export const appTransferTools = [
    {
        name: 'aimeat_app_transfer',
        description: 'Move an app to another owner on this node. An app is never pushed on anyone: the owner offers it to a named account, the recipient reads what moves and accepts or declines, and the offer expires after the operator\'s apps.transfer_offer_days (14 by default). What moves: the versions, the app\'s own space, its settings, tools, agent face, data map and audit log, its design spec, roadmap and plan, its roster and build levels, the people registered to it, its address and origin, its icon and screenshots, its compliance documents (marked for the new owner to review). What stays with the former owner: their own memory, keys, agents and skills, and the receipts of sales (buyers keep what they bought). What stops: every grant people gave the app is revoked and each person is told the new owner and asked again; push devices; open roster invitations; new sales until the new owner connects their own payment account. `choices` at the offer: `domains` (remove, the default, or move the app\'s own domains), `opening` (end, the default, or keep the operator\'s internet opening on a closed node), `formerOwner` (none, the default, or keep the former owner as a collaborator at drafter, publisher or full). Actions: `preview` (what a move would change), `offer` (needs `to`), `cancel`, `accept`, `decline`, `list` (your incoming and outgoing offers; with `custody` true an operator also lists the apps in operator custody, which any operator gives on with `offer`). Refused: FORBIDDEN, RECIPIENT_NOT_FOUND, FILENAME_TAKEN (the recipient already has an app of that name), OFFER_STALE, NOT_FOUND. Same as /v1/apps/{appId}/transfer and GET /v1/me/app-offers.',
        caller: 'agent',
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
            custody: { type: 'boolean', description: 'With list, for an operator: also the apps in operator custody.' },
        },
    },
    {
        name: 'aimeat_owner_erasure_plan',
        description: 'What deleting your account would do to each of your apps, and why, before you decide. Per app: `will` is delete, operator (an operator account holds it until it is given to someone) or give (the operator holds it until the named account accepts); `chosen` false means the default, which follows the app\'s other users (someone else signed in opened it in 90 days, or holds a grant, a roster membership or a registration in it): with users it goes to the operator, without them it is deleted. `apps` tries your choices: { "<file name>": "delete" | "operator" | { "give": "<account>" } }; send the same object with the erasure (DELETE /v1/owners/{name}, signed in yourself). `legal_records` says how this node treats the records a law asks to keep of the apps it deletes: keep (the node holds them), operator-holds, or export-and-consent (the erasure then needs legal_records_consent { exported: true, accepts_duty: true }). Same as GET /v1/me/erasure-plan.',
        caller: 'agent',
        visibility: agentEverywhere,
        annotations: { title: 'Account Erasure Plan', readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
        scope: 'memory:read',
        surfaces: ['agent'],
        input: {
            apps: { type: 'object', description: 'Your choices to try, per file name: "delete", "operator" or { "give": "<account>" }.', zod: z.record(z.string(), z.unknown()) },
        },
    },
] as const satisfies readonly AimeatToolDefinition[];
