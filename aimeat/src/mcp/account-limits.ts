/**
 * @file src/mcp/account-limits.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The limits of one account, for the operator's AI: aimeat_admin_account_limits reads them,
 *   aimeat_admin_account_limits_set changes them. The same service as GET and PUT
 *   /v1/admin/owners/:name/limits (services/operator/account-limits.ts).
 * @structure registerAccountLimitTools(mcp, storage, config, caller)
 * @usage registerAccountLimitTools(mcp, storage, config, caller); in mcp/register-all.ts
 * @version-history
 *   v1.0.0 — 2026-12-27 — Initial (consumer accounts phase 6).
 */
import { McpServer } from '@modelcontextprotocol/server';
import type { AimeatConfig } from '../config.js';
import type { Storage } from '../storage/interface.js';
import type { CallerContext } from '../services/caller-context.js';
import { accountLimitsView, setAccountLimits, type AccountLimitsAnswer } from '../services/operator/account-limits.js';
import { operatorActor } from '../services/operator-record/access-audit.js';
import { OPERATOR_AGENT_REFUSAL } from '../services/owner/lifecycle.js';
import { descriptionFor } from '../tool-catalog/shape.js';
import { zodShapeFor } from '../tool-catalog/zod-shape.js';
import { annotationsFor } from './annotations.js';
import { toolError } from './tool-error.js';

const answer = (out: AccountLimitsAnswer) => out.ok
    ? { content: [{ type: 'text' as const, text: JSON.stringify(out.view) }] }
    : toolError(out.code, out.message);

export function registerAccountLimitTools(mcp: McpServer, storage: Storage, config: AimeatConfig, caller: () => CallerContext): void {
    const deps = { storage, config };

    mcp.registerTool('aimeat_admin_account_limits', {
        description: descriptionFor('aimeat_admin_account_limits'), inputSchema: zodShapeFor('aimeat_admin_account_limits'),
        annotations: annotationsFor('aimeat_admin_account_limits'),
    }, async ({ name }) => {
        if (!(await caller().operator())) return toolError('FORBIDDEN', OPERATOR_AGENT_REFUSAL);
        return answer(await accountLimitsView(deps, name));
    });

    mcp.registerTool('aimeat_admin_account_limits_set', {
        description: descriptionFor('aimeat_admin_account_limits_set'), inputSchema: zodShapeFor('aimeat_admin_account_limits_set'),
        annotations: annotationsFor('aimeat_admin_account_limits_set'),
    }, async ({ name, limits }) => {
        const who = caller();
        if (!(await who.operator())) return toolError('FORBIDDEN', OPERATOR_AGENT_REFUSAL);
        return answer(await setAccountLimits(deps, operatorActor(who.principal), name, limits));
    });
}
