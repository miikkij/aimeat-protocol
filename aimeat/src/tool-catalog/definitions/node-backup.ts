/**
 * @file src/tool-catalog/definitions/node-backup.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Catalog metadata for aimeat_admin_backup (mcp/node-backup.ts): the backups of the whole
 *   server, the same as GET and POST /v1/admin/backups.
 * @structure nodeBackupTools
 * @usage imported by catalog/definitions.ts into CLI_FALLBACK_TOOL_DEFINITIONS
 * @version-history
 *   2026-12-25 — Every entry says whether its answer can hold another account's text (othersText).
 *   v1.0.0 — 2026-12-24 — Initial.
 */
import { agentEverywhere, type AimeatToolDefinition } from './types.js';

export const nodeBackupTools = [
    {
        name: 'aimeat_admin_backup',
        description: 'Operator-only. The backups of this server. One backup is one file with the whole server in it: the database (every account, record, organism, app and message), the stored files, the server\'s key and its settings, and it restores, also on a new machine. '
            + 'Action "list" (the default) answers `backups` (id, when it was made, kind: made here, uploaded, or kept by a restore of what it replaced; size; whether it has a password), `running` (the job that runs now and how far it is), `last_problem`, `last_restore` and `page`. '
            + 'Action "make" makes a backup in the background while the server works on. The backup stays in the backup folder on the server; ask with "list" until `running` is null, then tell the operator it is there. '
            + 'Downloading a backup and putting one back are the operator\'s own acts on `page`: give them that address. Advise them to keep a copy off the server, because a backup on the same disk is lost with the disk. '
            + 'Same as GET and POST /v1/admin/backups.',
        caller: 'operator', othersText: 'none',
        visibility: agentEverywhere,
        annotations: { title: 'Admin: Backup', readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
        scope: 'operator:admin',
        surfaces: ['admin'],
        input: {
            action: { type: 'string', enum: ['list', 'make'], description: '"list" (the default) or "make".' },
        },
    },
] as const satisfies readonly AimeatToolDefinition[];
