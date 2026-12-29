/**
 * @file src/mcp/account-restore.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description aimeat_admin_account_restore for the operator's AI: compare one account with a backup of the
 *   server, bring back what is gone, and read what was found and done. The same service as the three routes
 *   under /v1/admin/owners/:name/restore (services/node-backup/account-restore.ts).
 * @structure registerAccountRestoreTool(mcp, storage, config, caller)
 * @usage registerAccountRestoreTool(mcp, storage, config, caller); in mcp/register-all.ts
 * @version-history
 *   v1.0.0 — 2026-12-29 — Initial (consumer accounts phase 7).
 */
import { McpServer } from '@modelcontextprotocol/server';
import type { AimeatConfig } from '../config.js';
import type { Storage } from '../storage/interface.js';
import type { CallerContext } from '../services/caller-context.js';
import { RESTORE_KINDS, accountRestoreView, startAccountCheck, startAccountRestore } from '../services/node-backup/account-restore.js';
import { operatorActor } from '../services/operator-record/access-audit.js';
import { OPERATOR_AGENT_REFUSAL } from '../services/owner/lifecycle.js';
import { descriptionFor } from '../tool-catalog/shape.js';
import { zodShapeFor } from '../tool-catalog/zod-shape.js';
import { annotationsFor } from './annotations.js';
import { toolError } from './tool-error.js';

export function registerAccountRestoreTool(mcp: McpServer, storage: Storage, config: AimeatConfig, caller: () => CallerContext): void {
    const ctx = { storage, config };
    const text = (data: unknown) => ({ content: [{ type: 'text' as const, text: JSON.stringify(data) }] });

    mcp.registerTool('aimeat_admin_account_restore', {
        description: descriptionFor('aimeat_admin_account_restore'), inputSchema: zodShapeFor('aimeat_admin_account_restore'),
        annotations: annotationsFor('aimeat_admin_account_restore'),
    }, async ({ name, action, backup, password, missing, missing_ids, replace_ids, state, kind, offset, limit }) => {
        const who = caller();
        if (!(await who.operator())) return toolError('FORBIDDEN', OPERATOR_AGENT_REFUSAL);
        if (action === undefined || action === 'status') {
            const view = await accountRestoreView(ctx, name, {
                state: state as 'missing' | 'changed' | undefined, kind: kind as (typeof RESTORE_KINDS)[number] | undefined, offset: offset ?? 0, limit: limit ?? 100,
            });
            return view ? text(view) : toolError('NOT_FOUND', `There is no account named ${name} on this server.`);
        }
        if (!backup) return toolError('INVALID_INPUT', 'Name the backup: its id from aimeat_admin_backup.');
        const actor = operatorActor(who.principal);
        const out = action === 'compare'
            ? await startAccountCheck(ctx, actor, { owner: name, backup, password })
            : await startAccountRestore(ctx, actor, { owner: name, backup, password }, { missing: missing_ids ?? (missing as 'all' | 'none' | undefined), replace: replace_ids });
        return out.ok ? text({ started: true, owner: name, backup: out.id }) : toolError(out.code, out.message);
    });
}
