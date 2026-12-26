/**
 * @file src/tool-catalog/definitions/app-organism.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The tool for an organism's app (services/app/organism-binding/, app space phase 3b). On
 *   all three surfaces: the node's MCP endpoint (src/mcp/app-organism.ts), the connector MCP and the
 *   CLI dispatch (src/tool-dispatch/tool-call-defs-app-organism.ts), the last two over
 *   routes/apps/organism.ts.
 * @structure appOrganismTools
 * @usage imported by tool-catalog/definitions.ts
 * @version-history
 *   2026-12-26 — aimeat_app_organism is `always`: status and list answer the asker's note.
 *   2026-12-25 — Every entry says whether its answer can hold another account's text (othersText).
 *   v1.1.0 — 2026-12-08 — list without organism_id: every organism of the caller's (app space phase 4).
 *   v1.0.0 — 2026-12-08 — Initial (app space phase 3b).
 */
import { z } from 'zod';
import { agentEverywhere, type AimeatToolDefinition } from './types.js';

export const appOrganismTools = [
    {
        name: 'aimeat_app_organism',
        description: 'Make an app belong to an organism (a company, a team), so that it stays the organism\'s when people change. Neither side binds alone: the app\'s owner asks and an owner or admin of the organism accepts, or an owner or admin of the organism asks and the app\'s owner accepts; a person who is both binds at once. The app\'s owner must be a member. Once bound, the owner is the app\'s responsible person (pays for it, its contact on the legal pages, which name the organism); the organism\'s owners and admins build it at the full level, decide who else builds it (one of the organism\'s groups at a level they name), and are the only ones who give it to another owner (aimeat_app_transfer), unbind it or delete it. When the responsible person leaves the organism, the app stays the organism\'s and waits in custody (paid calls, sales and AI stopped) until the organism gives it to a member; when they delete their account, the organism\'s oldest owner holds it the same way. Deleting or archiving the organism unbinds its apps, which stay with their responsible people. Its app spaces count against the organism\'s own ceiling, quota.app_space_organism_mb. Actions: `status` (the app\'s organism, responsible person, custody, builders and an open request), `bind` (needs `organism_id`), `accept`, `decline`, `cancel` (withdraw your own request), `unbind`, `builders` (`group` and `level`, or group null for none), `keep` (the holder of an app in custody, an owner or admin of the organism, keeps it as its responsible person), `list` (with `organism_id`: the organism\'s apps, its open requests, whether you manage it and its use of the shared ceiling; without it: the same for every organism of yours that has apps or requests). Refused: FORBIDDEN, ORGANISM_APP (only the organism\'s owners and admins do that), NOT_A_MEMBER, ALREADY_BOUND, REQUEST_OPEN, REQUEST_STALE, APP_IN_CUSTODY, NOT_BOUND, NOT_FOUND. Same as /v1/apps/{appId}/organism, GET /v1/organisms/{id}/app-bindings and GET /v1/me/organism-apps.',
        caller: 'agent', othersText: 'always',
        visibility: agentEverywhere,
        annotations: { title: 'Organism App', readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: false },
        scope: 'app:write',
        surfaces: ['agent', 'appdev'],
        input: {
            action: { type: 'string', required: true, enum: ['status', 'bind', 'accept', 'decline', 'cancel', 'unbind', 'builders', 'keep', 'list'], description: 'What to do.' },
            app_id: { type: 'string', description: 'The app\'s stable id (stable_id of aimeat_app_get). Every action but list.' },
            organism_id: { type: 'string', description: 'With bind: the organism the app is bound to. With list: the organism whose apps to read; leave it out for all of yours.' },
            group: { type: 'string', description: 'With builders: the id of one of the organism\'s groups (aimeat_organism_groups), or null for none.', zod: z.string().max(128).nullable() },
            level: { type: 'string', enum: ['drafter', 'publisher', 'full'], description: 'With builders: the build level the group gets. Default drafter.' },
            note: { type: 'string', description: 'With bind: your words to the other side, at most 500 characters.', zod: z.string().max(500) },
        },
    },
] as const satisfies readonly AimeatToolDefinition[];
