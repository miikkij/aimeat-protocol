/**
 * @file src/mcp/node-backup.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description aimeat_admin_backup on the node's MCP: the list of the server's backups and a new one,
 *   through the functions GET and POST /v1/admin/backups call (services/node-backup/desk.ts). The
 *   backup stays on the server. Downloading it and putting it back are the operator's own acts on the
 *   Maintenance page, whose address the answer gives.
 * @structure registerNodeBackupTool · nodeBackupAnswer
 * @usage registerNodeBackupTool(mcp, config, caller) from mcp/core-admin.ts
 * @version-history
 *   v1.0.0 — 2026-12-24 — Initial: the node backup that holds everything and restores.
 */
import type { McpServer } from '@modelcontextprotocol/server';
import type { AimeatConfig } from '../config.js';
import type { CallerContext } from '../services/caller-context.js';
import { annotationsFor } from './annotations.js';
import { descriptionFor } from '../tool-catalog/shape.js';
import { zodShapeFor } from '../tool-catalog/zod-shape.js';
import { toolError } from './tool-error.js';
import { backupsView, startBackup } from '../services/node-backup/desk.js';
import { operatorActor, recordOperatorNodeAct } from '../services/operator-record/access-audit.js';

export function registerNodeBackupTool(mcp: McpServer, config: AimeatConfig, caller: () => CallerContext): void {
    mcp.registerTool('aimeat_admin_backup', {
        description: descriptionFor('aimeat_admin_backup'), inputSchema: zodShapeFor('aimeat_admin_backup'),
        annotations: annotationsFor('aimeat_admin_backup'),
    }, async (args) => {
        const c = caller();
        if (!(await c.operator('operator:admin'))) return toolError('FORBIDDEN', 'The backups are for the operator of this server, with operator:admin.');
        const text = (data: unknown) => ({ content: [{ type: 'text' as const, text: JSON.stringify(data) }] });
        const page = `${config.baseUrl}/v1/admin?tab=maintenance`;
        if ((args as { action?: unknown }).action !== 'make') return text({ ...await backupsView(config), page });
        const out = startBackup(config);
        if (!out.ok) return toolError(out.code, out.message);
        recordOperatorNodeAct({ ...operatorActor(c.principal), area: 'backup', action: 'make', meta: { backup: out.id } });
        return text({ started: true, id: out.id, page });
    });
}
