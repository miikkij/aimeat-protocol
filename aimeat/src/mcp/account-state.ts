/**
 * @file src/mcp/account-state.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The state of one account, for the operator's AI: aimeat_admin_account_state reads it,
 *   aimeat_admin_account_read_only keeps the account read only or lets it write again. The same service as
 *   GET /v1/admin/owners/:name/state and PUT /v1/admin/owners/:name/read-only
 *   (services/operator/account-state.ts).
 * @structure registerAccountStateTools(mcp, storage, config, caller)
 * @usage registerAccountStateTools(mcp, storage, config, caller); in mcp/register-all.ts
 * @version-history
 *   v1.0.0 — 2026-12-27 — Initial (consumer accounts phase 7).
 */
import { McpServer } from '@modelcontextprotocol/server';
import type { AimeatConfig } from '../config.js';
import type { Storage } from '../storage/interface.js';
import type { CallerContext } from '../services/caller-context.js';
import { accountStateView, setAccountReadOnly, type AccountStateAnswer } from '../services/operator/account-state.js';
import { operatorActor } from '../services/operator-record/access-audit.js';
import { OPERATOR_AGENT_REFUSAL } from '../services/owner/lifecycle.js';
import { descriptionFor } from '../tool-catalog/shape.js';
import { zodShapeFor } from '../tool-catalog/zod-shape.js';
import { annotationsFor } from './annotations.js';
import { toolError } from './tool-error.js';

const answer = (out: AccountStateAnswer) => out.ok
    ? { content: [{ type: 'text' as const, text: JSON.stringify({ ...out.view, ...(out.changed === undefined ? {} : { changed: out.changed }) }) }] }
    : toolError(out.code, out.message);

export function registerAccountStateTools(mcp: McpServer, storage: Storage, config: AimeatConfig, caller: () => CallerContext): void {
    const deps = { storage, config };

    mcp.registerTool('aimeat_admin_account_state', {
        description: descriptionFor('aimeat_admin_account_state'), inputSchema: zodShapeFor('aimeat_admin_account_state'),
        annotations: annotationsFor('aimeat_admin_account_state'),
    }, async ({ name }) => {
        if (!(await caller().operator())) return toolError('FORBIDDEN', OPERATOR_AGENT_REFUSAL);
        return answer(await accountStateView(deps, name));
    });

    mcp.registerTool('aimeat_admin_account_read_only', {
        description: descriptionFor('aimeat_admin_account_read_only'), inputSchema: zodShapeFor('aimeat_admin_account_read_only'),
        annotations: annotationsFor('aimeat_admin_account_read_only'),
    }, async ({ name, on, reason }) => {
        const who = caller();
        if (!(await who.operator())) return toolError('FORBIDDEN', OPERATOR_AGENT_REFUSAL);
        return answer(await setAccountReadOnly(deps, operatorActor(who.principal), name, { on, reason }));
    });
}
