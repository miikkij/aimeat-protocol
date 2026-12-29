/**
 * @file src/tool-catalog/definitions/account-restore.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The operator's tool that brings the content of one account back from a backup of the server. On
 *   the node's MCP endpoint (src/mcp/account-restore.ts), the connector MCP and the CLI
 *   (src/tool-dispatch/tool-call-defs-admin-accounts.ts), the last two over GET and POST
 *   /v1/admin/owners/:name/restore and POST /v1/admin/owners/:name/restore/compare.
 * @structure accountRestoreTools
 * @usage imported by tool-catalog/definitions.ts
 * @version-history
 *   v1.0.0 — 2026-12-29 — Initial (consumer accounts phase 7).
 */
import { z } from 'zod';
import { agentEverywhere, type AimeatToolDefinition } from './types.js';

const ids = z.array(z.string().min(1).max(256)).max(5000);

export const accountRestoreTools = [
    {
        name: 'aimeat_admin_account_restore',
        description: 'Operator-only. Bring what one person lost back from a backup of this server, while the server runs. Other accounts are not touched, and nothing is deleted. '
            + 'First action "compare" with `backup` (an id from aimeat_admin_backup), then "status" until `running` is null: `comparison` counts what is `missing` from the account and what is `changed`, lists the items with their `id`, and says in `left_out` what a restore never brings back and why (secrets, permissions, removed agents, moderated content). '
            + 'Then action "restore". Without more it brings back everything missing and replaces nothing. `missing: "none"` or `missing_ids` brings back less. `replace_ids` replaces the named changed items with the backup\'s content: show the person\'s changed items to the operator and let them choose, because the present content of a file or an app\'s row is lost; a record keeps it as an earlier version. '
            + 'Read "status" again: `last_restore` says what came back, `not_written` what did not and why. Sending a restore again brings back nothing twice. What was public in the backup is public again. '
            + 'Refusals: NOT_FOUND (no such account; a deleted account is not restored), NO_SUCH_BACKUP, OTHER_SERVER (only a backup this server made), PASSWORD_REQUIRED, BACKUP_RUNNING (one job at a time); and in `last_problem`: NOT_IN_BACKUP, OTHER_ACCOUNT (the name belonged to somebody else then). '
            + 'Same as GET and POST /v1/admin/owners/{name}/restore and POST /v1/admin/owners/{name}/restore/compare.',
        caller: 'operator', othersText: 'always',
        visibility: agentEverywhere,
        annotations: { title: 'Admin: Restore One Account', readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
        // The three routes ask requireOperator.
        scope: 'operator:admin',
        surfaces: ['admin'],
        input: {
            name: { type: 'string', required: true, description: 'The account name.' },
            action: { type: 'string', enum: ['status', 'compare', 'restore'], description: '"status" (the default) reads, "compare" compares the account with the backup, "restore" brings content back.' },
            backup: { type: 'string', zod: z.string().min(1).max(200), description: 'For compare and restore: the backup\'s id.' },
            password: { type: 'string', zod: z.string().min(1).max(256), description: 'For compare and restore: the backup\'s password, when it has one.' },
            missing: { type: 'string', enum: ['all', 'none'], description: 'For restore: bring back everything that is missing (the default) or nothing of it.' },
            missing_ids: { type: 'array', description: 'For restore: bring back only these missing items (at most 5000 ids from the comparison).', zod: ids },
            replace_ids: { type: 'array', description: 'For restore: replace these changed items with the backup\'s content (at most 5000 ids from the comparison).', zod: ids },
            state: { type: 'string', enum: ['missing', 'changed'], description: 'For status: list only these items.' },
            kind: { type: 'string', enum: ['app', 'app_data', 'memory', 'chat', 'workspace', 'file', 'message', 'bookkeeping', 'link'], description: 'For status: list only items of this kind.' },
            offset: { type: 'number', zod: z.number().int().min(0), description: 'For status: how many items to pass over.' },
            limit: { type: 'number', zod: z.number().int().min(1).max(500), description: 'For status: how many items to list, 1 to 500. Default 100.' },
        },
    },
] as const satisfies readonly AimeatToolDefinition[];
