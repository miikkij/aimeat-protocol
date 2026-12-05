/**
 * @file src/mcp/mandate.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description aimeat_mandate on the node MCP. It holds no logic of its own: every action calls the
 *   function of services/mandate/ that the REST routes /v1/mandates call, with the session's caller,
 *   so the permission words, the feature switch and the rule that only the owner in person signs are
 *   the ones REST runs. An MCP session is never the owner in person, so no action here signs.
 *   checkMandateInput (the catalog's one table) runs first, as on the CLI dispatch.
 * @structure registerMandateTool(mcp, config, storage, caller)
 * @usage registerMandateTool(mcp, config, storage, caller);   // from registerCoreDataPackageTools
 * @version-history
 *   v1.0.0 — 2026-12-05 — Initial (NextGen 2026-12, feature 4).
 */
import type { McpServer } from '@modelcontextprotocol/server';
import type { AimeatConfig } from '../config.js';
import type { Storage } from '../storage/interface.js';
import type { CallerContext } from '../services/caller-context.js';
import { annotationsFor } from './annotations.js';
import { descriptionFor } from '../tool-catalog/shape.js';
import { zodShapeFor } from '../tool-catalog/zod-shape.js';
import { toolError } from './tool-error.js';
import { scopeDeniedText } from './scope-denied-answer.js';
import { checkMandateInput, MANDATE_ACTIONS } from '../tool-catalog/definitions/mandate.js';
import { MandateError } from '../services/mandate/types.js';
import { listMandates, prepareMandate, withdrawMandate } from '../services/mandate/manage.js';
import { checkShownMandate, presentMandate } from '../services/mandate/present.js';

const PREPARE_FIELDS = ['agent', 'what', 'valid_until', 'permissions', 'in_name_of', 'limit'] as const;

export function registerMandateTool(
    mcp: McpServer, config: AimeatConfig, storage: Storage,
    /** The session's caller (services/caller-context.ts). */
    caller: () => CallerContext,
): void {
    const deps = { storage, config };
    mcp.registerTool('aimeat_mandate', {
        description: descriptionFor('aimeat_mandate'), inputSchema: zodShapeFor('aimeat_mandate'),
        annotations: annotationsFor('aimeat_mandate'),
    }, async (args) => {
        const a = Object.fromEntries(Object.entries(args as Record<string, unknown>).filter(([, v]) => v !== undefined));
        const checked = checkMandateInput(a);
        if (!checked.ok) return toolError('INVALID_INPUT', checked.message);
        const c = caller();
        const mandate = typeof a.mandate === 'string' ? a.mandate : '';
        try {
            const out = await (async (): Promise<Record<string, unknown>> => {
                switch (checked.action) {
                    case 'prepare': return prepareMandate(deps, c, Object.fromEntries(PREPARE_FIELDS.filter(f => a[f] !== undefined).map(f => [f, a[f]])));
                    case 'list': return listMandates(deps, c, typeof a.agent === 'string' ? { agent: a.agent } : {});
                    case 'withdraw': return withdrawMandate(deps, c, mandate);
                    case 'check': return checkShownMandate(deps, c, mandate, a.presenter);
                    case 'present': return presentMandate(deps, c, mandate, a.audience);
                    default: throw new MandateError(400, 'INVALID_INPUT', `Unknown action "${checked.action}".`);
                }
            })();
            return { content: [{ type: 'text' as const, text: JSON.stringify(out) }] };
        } catch (err) {
            if (!(err instanceof MandateError)) throw err;
            if (err.code === 'SCOPE_DENIED') {
                const word = MANDATE_ACTIONS[checked.action].scope;
                return { content: [{ type: 'text' as const, text: scopeDeniedText('aimeat_mandate', [word], { baseUrl: config.baseUrl, agentGaii: c.principal }) }], isError: true as const };
            }
            return toolError(err.code, err.message);
        }
    });
}
