/**
 * @file src/tool-catalog/definitions/ecosystem-apps.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description aimeat_ecosystem_app_list and aimeat_ecosystem_app_revoke: the outside applications
 *   (ecosystem apps) connected to the owner's account, for the owner's own AI. On all three
 *   surfaces: the node's MCP endpoint (src/mcp/ecosystem-apps.ts), the connector MCP and the CLI
 *   dispatch (src/tool-dispatch/tool-call-defs-ecosystem.ts), the last two over GET
 *   /v1/ecosystem-apps and DELETE /v1/ecosystem-apps/:app. One implementation:
 *   services/ecosystem/owner-apps.ts. Both ask account:security, the word GET /v1/access/overview
 *   asks, which no wildcard carries: an outside app is a key to the account.
 * @structure ecosystemAppTools
 * @usage imported by tool-catalog/definitions.ts
 * @version-history
 *   2026-12-25 — Every entry says whether its answer can hold another account's text (othersText).
 *   2026-12-25 — The removal names what the providers did not end (security review, decisions of portions 53 and 54).
 *   2026-12-25 — The removal's description says what ends with the app and what stays (security review portion 54).
 *   2026-12-25 — aimeat_ecosystem_app_revoke takes `capability` and `answer` (security review, item E2.3).
 *   2026-12-24 — The list carries `data_map`, what each app says it keeps and sends elsewhere.
 *   v1.0.0 — 2026-11-19 — Initial: an AI could not say which outside apps read the owner's data, nor
 *     remove one (feature audit 2026-11-19, 4.4 item 2).
 */
import { agentEverywhere, type AimeatToolDefinition } from './types.js';

export const ecosystemAppTools = [
    {
        name: 'aimeat_ecosystem_app_list',
        description: 'List the outside applications (ecosystem apps) connected to your owner\'s account: programs outside this node that your owner approved to read or write their data, such as a help desk or a CRM. Each has `app` (its name), `display_name`, `scopes` (what it may do), `data_areas` (the organisms and other areas it may reach), `data_map` (what it says it keeps and, in `leaves`, sends elsewhere; null when it said nothing), `status`, `created_at` and `last_seen` (when it last called). Use it when the person asks which outside apps can read their data. Remove one with aimeat_ecosystem_app_revoke. Needs account:security, which your owner gives you on its own.',
        caller: 'agent', othersText: 'always',
        visibility: agentEverywhere,
        annotations: { title: 'List Outside Apps', readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
        // The word GET /v1/ecosystem-apps admits an agent with, as GET /v1/access/overview does.
        scope: 'account:security',
        surfaces: ['agent', 'admin'],
        input: {},
    },
    {
        name: 'aimeat_ecosystem_app_revoke',
        description: 'Remove one outside application (ecosystem app) from your owner\'s account, when the person tells you to; or, with `capability` and `answer` together, decide what another account\'s capability may have that app do, and remove nothing. aimeat_ecosystem_app_list shows each app\'s `capability_approvals`; one without approvedAt waits. answer read: the question, with the action asked for and what the call sent; read it before you answer, and send its `action` with your answer. allow: that capability may ask this app for that action from now on. decline: the question is dropped and the one who asked is told. withdraw: what was allowed is taken back. A question your own call caused is not yours to answer (OWN_QUESTION); one that changed since you read it takes no answer (APPROVAL_CHANGED): read it again. Removing: the app is told first, every sign-in it holds ends at once, and the accounts it connected, its event subscriptions, its record, its automation rule, its schedules and its waiting advisories are deleted (`removed` counts them). What it stored stays (`data_kept`), and an app the person approves under the same name later can read it: say so to the person. The incoming webhooks it made stay too and keep working: the answer names them in `receivers_kept`; say so to the person. `provider_access_left` names the connected accounts whose access this server could not end at the provider: tell the person to remove it in that service\'s own settings, except where the reason is still_used, which another connection of theirs needs. Connecting the app again needs a new approval, which offers to delete what was stored. Refusals: NOT_FOUND (no such app on this account). Needs account:security.',
        caller: 'agent', othersText: 'none',
        visibility: agentEverywhere,
        annotations: { title: 'Remove an Outside App', readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: true },
        // The word DELETE /v1/ecosystem-apps/:app admits an agent with.
        scope: 'account:security',
        surfaces: ['agent', 'admin'],
        input: {
            app: { type: 'string', required: true, description: 'The app\'s name (`app` from aimeat_ecosystem_app_list).' },
            capability: { type: 'string', description: 'The capability\'s id, to answer its question instead of removing the app. Always with answer.' },
            answer: { type: 'string', enum: ['read', 'allow', 'decline', 'withdraw'], description: 'What to do with that capability\'s question or approval. Always with capability.' },
            action: { type: 'string', description: 'With allow or decline: the action you read in the question. The answer then counts for that question only.' },
            registrant: { type: 'string', description: 'With allow or decline: the account the question named, when two accounts ask.' },
        },
    },
] as const satisfies readonly AimeatToolDefinition[];
