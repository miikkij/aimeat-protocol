/**
 * @file src/mcp/work-dispute.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description aimeat_work_dispute on the node MCP: the two parties' side of a dispute about work. It holds
 *   no logic of its own: every action calls the function of services/disputes/moves.ts that its
 *   /v1/work/:tc route calls, with the session's caller. A call without one of the route's permission
 *   words answers SCOPE_DENIED with the address where the owner allows it (mcp/scope-denied-answer.ts).
 * @structure registerWorkDisputeTool(mcp, config, storage, caller)
 * @usage registerWorkDisputeTool(mcp, config, storage, caller);   // from registerAllServerTools
 * @version-history
 *   v1.0.0 — 2026-12-23 — Initial (security review portion 43, F-db2aa86e9b).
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
import { checkWorkDisputeInput, WORK_DISPUTE_READ_WORDS, WORK_DISPUTE_WRITE_WORDS } from '../tool-catalog/definitions/work-dispute.js';
import { requiredScopeForAction } from '../tool-catalog/action-scopes.js';
import { mayActForPartyAccount } from '../utils/gaii.js';
import { toolAnswerBudgetChars } from '../models/answer-budget.js';
import {
    openDispute, readDispute, counterDispute, redeliver, acceptFault, offerPartial,
    acceptRedelivery, acceptPartial, rejectPartial, withdrawDispute, escalate,
    type MoveContext, type MoveResult,
} from '../services/disputes/moves.js';

const TOOL = 'aimeat_work_dispute';

interface Args { tracking_code: string; reason?: string; output?: unknown; refund_morsels?: number; message?: string; offer?: number }

/** action → the route's own function. The required fields are checked before (checkWorkDisputeInput). */
const MOVES: Record<string, (ctx: MoveContext, a: Args, operator: () => Promise<boolean>) => Promise<MoveResult>> = {
    read: (ctx, a, operator) => readDispute(ctx, a.tracking_code, operator),
    open: (ctx, a) => openDispute(ctx, a.tracking_code, a.reason!),
    counter: (ctx, a) => counterDispute(ctx, a.tracking_code, a.reason!),
    redeliver: (ctx, a) => redeliver(ctx, a.tracking_code, a.output),
    accept_fault: (ctx, a) => acceptFault(ctx, a.tracking_code),
    offer_partial: (ctx, a) => offerPartial(ctx, a.tracking_code, a.refund_morsels!, a.message),
    accept_redelivery: (ctx, a) => acceptRedelivery(ctx, a.tracking_code),
    accept_partial: (ctx, a) => acceptPartial(ctx, a.tracking_code, a.offer),
    reject_partial: (ctx, a) => rejectPartial(ctx, a.tracking_code, a.offer),
    withdraw: (ctx, a) => withdrawDispute(ctx, a.tracking_code),
    escalate: (ctx, a) => escalate(ctx, a.tracking_code),
};

export function registerWorkDisputeTool(
    mcp: McpServer, config: AimeatConfig, storage: Storage,
    /** The session's caller (services/caller-context.ts). */
    caller: () => CallerContext,
): void {
    mcp.registerTool(TOOL, {
        description: descriptionFor(TOOL), inputSchema: zodShapeFor(TOOL), annotations: annotationsFor(TOOL),
    }, async (args) => {
        const input = args as Record<string, unknown>;
        const checked = checkWorkDisputeInput(input);
        if (!checked.ok) return toolError('INVALID_INPUT', checked.message);
        const { action } = checked;
        const who = caller();
        const words = action === 'read' ? WORK_DISPUTE_READ_WORDS : WORK_DISPUTE_WRITE_WORDS;
        if (!words.some(w => who.has(w))) {
            const word = requiredScopeForAction(TOOL, action) ?? words[0];
            return { content: [{ type: 'text' as const, text: scopeDeniedText(TOOL, [word], { baseUrl: config.baseUrl, agentGaii: who.principal }) }], isError: true as const };
        }
        const ctx: MoveContext = {
            storage, config, me: who.principal,
            isParty: identity => mayActForPartyAccount(who.auth, identity, config.nodeId),
        };
        const out = await MOVES[action]!(ctx, input as unknown as Args, () => who.operator('operator:admin'));
        return out.ok ? { content: [{ type: 'text' as const, text: withinBudget(out.data, toolAnswerBudgetChars(config)) }] } : toolError(out.code, out.message);
    });
}

/**
 * The answer as text. A thread whose replaced deliveries make it longer than one tool answer may be keeps
 * every message and names those deliveries as left out, so nothing is cut in silence.
 */
function withinBudget(data: Record<string, unknown>, budget: number): string {
    const whole = JSON.stringify(data);
    if (whole.length <= budget || !Array.isArray(data.messages)) return whole;
    const messages = (data.messages as { data?: Record<string, unknown> }[]).map(m => (m.data && 'replaced_output' in m.data
        ? { ...m, data: { ...m.data, replaced_output: null, replaced_output_left_out: `${JSON.stringify(m.data.replaced_output).length} characters; GET /v1/work/${String(data.tracking_code)}/dispute has it` } }
        : m));
    return JSON.stringify({ ...data, messages });
}
