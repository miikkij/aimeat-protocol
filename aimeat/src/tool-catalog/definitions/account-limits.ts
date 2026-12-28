/**
 * @file src/tool-catalog/definitions/account-limits.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The operator's two tools on the limits of one account: read them and set them. On the
 *   node's MCP endpoint (src/mcp/account-limits.ts), the connector MCP and the CLI
 *   (src/tool-dispatch/tool-call-defs-admin-accounts.ts), the last two over GET and PUT
 *   /v1/admin/owners/:name/limits.
 * @structure accountLimitTools
 * @usage imported by tool-catalog/definitions.ts
 * @version-history
 *   v1.1.0 — 2026-12-28 — The descriptions name `warnings` and `node_wide`.
 *   v1.0.0 — 2026-12-27 — Initial (consumer accounts phase 6).
 */
import { agentEverywhere, type AimeatToolDefinition } from './types.js';

export const accountLimitTools = [
    {
        name: 'aimeat_admin_account_limits',
        description: 'Operator-only. How much one account may hold and use: memory, files, app space, agents, schedules, extensions, cortexes, apps, new people it writes to in a day, and its AI amount per month. For each limit `node` is the server\'s setting, `own` is the number given to this account (null when it has none) and `effective` is the one in force (null is no limit). In agents, schedules, apps and new_people_per_day 0 means no limit; in ai_monthly_usd 0 means no monthly amount. When `quota_per_account` is false, memory_mb, memory_keys and files_mb hold for the person, each agent and each app separately, and when it is true for the whole account together. `warnings` names extensions or cortexes when this account\'s own number is at least `node_wide`, the number all accounts together can have while the server counts it itself: this account can then use it up, and nobody else can install. Change them with aimeat_admin_account_limits_set. Same as GET /v1/admin/owners/{name}/limits.',
        caller: 'operator', othersText: 'none',
        visibility: agentEverywhere,
        annotations: { title: 'Admin: Limits of One Account', readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
        // GET /v1/admin/owners/:name/limits asks requireOperator.
        scope: 'operator:admin',
        surfaces: ['admin'],
        input: {
            name: { type: 'string', required: true, description: 'The account name.' },
        },
    },
    {
        name: 'aimeat_admin_account_limits_set',
        description: 'Operator-only. Give one account limits of its own, larger or smaller than the server\'s, when the person you work for asks for it. In `limits` a number is this account\'s own, null gives it the server\'s setting again, and a limit you leave out stays as it is. A smaller number deletes nothing: the account adds no more until it is under it. The person sees the change in their account history. All values are checked first, so one wrong value changes nothing. Answers the limits as aimeat_admin_account_limits does; the numbers are stored also when `warnings` is not empty, so tell the person what each warning says. Refusals: NOT_FOUND (no such account), VALIDATION_ERROR (says what the limit takes). Same as PUT /v1/admin/owners/{name}/limits.',
        caller: 'operator', othersText: 'none',
        visibility: agentEverywhere,
        annotations: { title: 'Admin: Set Limits of One Account', readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
        // PUT /v1/admin/owners/:name/limits asks requireOperator.
        scope: 'operator:admin',
        surfaces: ['admin'],
        input: {
            name: { type: 'string', required: true, description: 'The account name.' },
            limits: { type: 'object', required: true, description: 'Any of memory_mb, memory_keys, files_mb, app_space_mb, agents, schedules, extensions, cortexes, apps, new_people_per_day, ai_monthly_usd, each a number or null. Example: { "agents": 40, "files_mb": null }.' },
        },
    },
] as const satisfies readonly AimeatToolDefinition[];
