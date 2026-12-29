/**
 * @file src/tool-catalog/definitions/account-state.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The operator's two tools on the state of one account: read it, and keep the account read
 *   only. On the node's MCP endpoint (src/mcp/account-state.ts), the connector MCP and the CLI
 *   (src/tool-dispatch/tool-call-defs-admin-accounts.ts), the last two over GET
 *   /v1/admin/owners/:name/state and PUT /v1/admin/owners/:name/read-only.
 * @structure accountStateTools
 * @usage imported by tool-catalog/definitions.ts
 * @version-history
 *   v1.0.0 — 2026-12-27 — Initial (consumer accounts phase 7).
 */
import { z } from 'zod';
import { agentEverywhere, type AimeatToolDefinition } from './types.js';

export const accountStateTools = [
    {
        name: 'aimeat_admin_account_state',
        description: 'Operator-only. Where one account is: `state` is active, read_only (signs in, reads and exports, writes nothing), closed (nobody signs in) or deleted. Beside it: since when, set by whom, and the reason the person reads. deleted is answered only when this server keeps the names of deleted accounts; otherwise a deleted account is NOT_FOUND, like a name nobody had. An account that is closed and read only answers closed, with read_only_at set. Use it before you change an account, and after a call that gave no answer. Same as GET /v1/admin/owners/{name}/state.',
        caller: 'operator', othersText: 'none',
        visibility: agentEverywhere,
        annotations: { title: 'Admin: State of One Account', readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
        // GET /v1/admin/owners/:name/state asks requireOperator.
        scope: 'operator:admin',
        surfaces: ['admin'],
        input: {
            name: { type: 'string', required: true, description: 'The account name.' },
        },
    },
    {
        name: 'aimeat_admin_account_read_only',
        description: 'Operator-only. Keep one account read only, or let it write again, when the person you work for asks for it. With on: true the person signs in, reads, exports, ends a subscription, takes away an access they gave (an agent, a token, a share) and deletes the account, and nothing acting in the account\'s name writes: not the person, not their agents or apps. Their schedules and workflows wait. Nothing is deleted, and what others do with the account goes on, also what an outside program sends to its incoming webhook. on: false lifts it. Sending the same call again changes nothing and answers changed: false. The person sees each change in their account history. To stop sign-in too, use aimeat_admin_owner_disable. Refusals: NOT_FOUND (no such account), CONFLICT (the account runs this server). Same as PUT /v1/admin/owners/{name}/read-only.',
        caller: 'operator', othersText: 'none',
        visibility: agentEverywhere,
        annotations: { title: 'Admin: Keep an Account Read Only', readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
        // PUT /v1/admin/owners/:name/read-only asks requireOperator.
        scope: 'operator:admin',
        surfaces: ['admin'],
        input: {
            name: { type: 'string', required: true, description: 'The account name.' },
            on: { type: 'boolean', required: true, description: 'true keeps the account read only, false lets it write again.' },
            reason: { type: 'string', zod: z.string().max(300), description: 'One sentence the person reads when a write is refused, in their language. Left out, the reason already there stays.' },
        },
    },
] as const satisfies readonly AimeatToolDefinition[];
