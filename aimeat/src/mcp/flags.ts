/**
 * @file flags.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description MCP flags tool registration. Provides 1 tool for content moderation
 *   (reporting content for review). No resource — flag status is read-only and
 *   operator-managed. The write itself is services/content-review/report.ts, which POST /v1/flags
 *   calls as well; this file declares the tool and renders its answer.
 *
 *   The moderation review sits beside it (registerModerationReviewTools): the operator's flag list
 *   and decision, the content owner's appeal, and the appeals a moderator decides, each over the
 *   service function its REST route runs (services/moderation/review.ts).
 * @structure
 *   - registerFlagsTools() — registers the flag report tool on an McpServer instance
 *   - registerModerationReviewTools() — aimeat_admin_flags, _flag_review, aimeat_flag_appeal,
 *     aimeat_appeals, aimeat_appeal_review
 * @usage
 *   import { registerFlagsTools } from './flags.js';
 *   registerFlagsTools(mcp, storage, config, getAgentGaii, emitResourceUpdated, emitResourceListChanged);
 * @version-history
 *   2026-12-28 — aimeat_flag_report runs services/content-review/report.ts, which keeps whether the reporter could
 *     read the target (security review portion 85, A-9).
 *   2026-12-27 — The flag list opens for a moderator too, and a decision takes its reason (consumer accounts phase 5).
 *   v1.4.0 — 2026-11-19 — registerModerationReviewTools: the moderation review on MCP (feature audit
 *     2026-11-19, 4.4 item 3).
 *   2026-10-20 — Imports the MCP SDK v2 packages (@modelcontextprotocol/server, /node, /client) in place of @modelcontextprotocol/sdk, through the official codemod (SDK v2 migration step 4b).
 *   2026-10-20 — Tools register with mcp.registerTool(name, { description, inputSchema, annotations }, handler), the form the MCP SDK v2 keeps (plan doc-mvguy322f9se, step 3). No behaviour change.
 *   2026-10-05 — The input schemas are the catalog's: zodShapeFor(name) (secaudit 2026-10, M3).
 *   v1.0.0 — 2026-03-21 — Initial creation: 1 tool for content moderation reporting via MCP
 *   v1.1.0 -- 2026-05-29 -- Add tool annotations (title + read/destructive/idempotent/openWorld hints)
 *     from shared annotations.ts for Connectors Directory compliance.
 *   v1.2.0 -- 2026-05-30 -- MCP audit Phase 1: tool descriptions sourced from canonical catalog via descriptionFor().
 *   v1.3.0 — 2026-08-11 — August 2026 audit step 8: the write moves to services/moderation/flags.ts.
 *     The tool gains what the HTTP door had and it did not: `app`, `ai_provenance` and
 *     `undisclosed_ai` (the AI Act correction procedure), the organism's flagsEnabled setting, the
 *     flagCount bump on a flagged memory record, and the bounds on targetId and description.
 */

import { McpServer } from '@modelcontextprotocol/server';
import type { AimeatConfig } from '../config.js';
import type { Storage } from '../storage/interface.js';
import { annotationsFor } from './annotations.js';
import { descriptionFor } from '../tool-catalog/shape.js';
import { reportContent } from '../services/content-review/report.js';
import { zodShapeFor } from '../tool-catalog/zod-shape.js';
import type { CallerContext } from '../services/caller-context.js';
import { toolError } from './tool-error.js';
import { emitChange } from '../services/event-bus.js';
import { decideContent, readContent } from '../services/content-review/decide.js';
import { recordOperatorAction, operatorActor } from '../services/operator-record/access-audit.js';
import { changeModeratorRole } from '../services/operators.js';
import { closeMcpSessionsForGaii } from './session-registry.js';
import { tellStaffOfReport } from '../services/moderation/tell-staff.js';
import { moderatorCheck } from '../services/moderation/staff.js';
import {
    listFlagsForReview, reviewFlag, appealFlag, listAppealsFor, reviewAppeal, pageOf,
} from '../services/moderation/review.js';

/** What a tool of the moderation review answers a caller that neither runs nor moderates the node. */
const MODERATOR_REFUSAL = 'This is for an operator or a moderator of the node. Their agent needs the permission operator:admin or operator:moderate, which no wildcard includes.';

const text = (data: unknown) => ({ content: [{ type: 'text' as const, text: JSON.stringify(data) }] });

/**
 * The moderation review: aimeat_admin_flags (GET /v1/flags), aimeat_admin_flag_review (PUT
 * /v1/flags/:id), aimeat_flag_appeal (POST /v1/flags/:flagId/appeal), aimeat_appeals (GET
 * /v1/appeals) and aimeat_appeal_review (POST /v1/appeals/:id/review). Each runs the service
 * function its route runs, with the session's own credential, so who may decide is decided there.
 */
export function registerModerationReviewTools(
    mcp: McpServer,
    storage: Storage,
    config: AimeatConfig,
    caller: () => CallerContext,
): void {
    const deps = { storage, config };

    mcp.registerTool('aimeat_admin_flags', {
        description: descriptionFor('aimeat_admin_flags'), inputSchema: zodShapeFor('aimeat_admin_flags'),
        annotations: annotationsFor('aimeat_admin_flags'),
    }, async ({ status, target_type, page, per_page }) => {
        // GET /v1/flags asks requireModerator: the same check.
        if (!(await moderatorCheck(storage, caller().auth)).ok) return toolError('FORBIDDEN', MODERATOR_REFUSAL);
        const paging = pageOf(page, per_page);
        const flags = await listFlagsForReview(storage, { status, targetType: target_type, ...paging });
        return text({ flags, page: paging.page, per_page: paging.perPage });
    });

    mcp.registerTool('aimeat_admin_flag_review', {
        description: descriptionFor('aimeat_admin_flag_review'), inputSchema: zodShapeFor('aimeat_admin_flag_review'),
        annotations: annotationsFor('aimeat_admin_flag_review'),
    }, async ({ flag_id, status, reason }) => {
        const out = await reviewFlag(deps, caller().auth, flag_id, status, { reason });
        if (!out.ok) return toolError(out.code, out.message);
        emitChange('flags');
        return text(out.flag);
    });

    // ── One piece of content: opened, and decided about (routes/moderation/moderation.ts) ──
    const review = { ...deps, closeMcpSessions: closeMcpSessionsForGaii };
    mcp.registerTool('aimeat_admin_content', {
        description: descriptionFor('aimeat_admin_content'), inputSchema: zodShapeFor('aimeat_admin_content'),
        annotations: annotationsFor('aimeat_admin_content'),
    }, async ({ type, id }) => {
        const out = await readContent(review, caller().auth, type, id);
        return out.ok ? text(out.item) : toolError(out.code, out.message);
    });

    mcp.registerTool('aimeat_admin_content_decide', {
        description: descriptionFor('aimeat_admin_content_decide'), inputSchema: zodShapeFor('aimeat_admin_content_decide'),
        annotations: annotationsFor('aimeat_admin_content_decide'),
    }, async ({ type, id, act, reason, category }) => {
        const out = await decideContent(review, caller().auth, { type, id, act, reason, category });
        if (!out.ok) return toolError(out.code, out.message);
        return text({ ...out, ok: undefined });
    });

    mcp.registerTool('aimeat_admin_moderator_set', {
        description: descriptionFor('aimeat_admin_moderator_set'), inputSchema: zodShapeFor('aimeat_admin_moderator_set'),
        annotations: annotationsFor('aimeat_admin_moderator_set'),
    }, async ({ owner, on }) => {
        // POST /v1/admin/roles/grant and /revoke with role "moderator": the same check, change and trail.
        const who = caller();
        if (!(await who.operator())) return toolError('FORBIDDEN', 'Only an operator gives or takes the moderator role. Their agent needs the permission operator:admin, which no wildcard includes.');
        const action = on ? 'grant' : 'revoke';
        const outcome = await changeModeratorRole(storage, action, owner);
        if (outcome === 'no-account') return toolError('NOT_FOUND', `Owner not found: ${owner}`);
        if (outcome !== 'changed') return toolError('CONFLICT', on ? `${owner} has the moderator role already.` : `${owner} does not have the moderator role.`);
        await recordOperatorAction(storage, config, { ...operatorActor(who.principal), ownerOf: `${owner}@${config.nodeId}`, area: 'role', action, subject: 'moderator' });
        emitChange('config');
        return text({ owner, role: 'moderator', on });
    });

    mcp.registerTool('aimeat_flag_appeal', {
        description: descriptionFor('aimeat_flag_appeal'), inputSchema: zodShapeFor('aimeat_flag_appeal'),
        annotations: annotationsFor('aimeat_flag_appeal'),
    }, async ({ flag_id, reason }) => {
        const out = await appealFlag(deps, caller().auth, flag_id, reason);
        if (!out.ok) return toolError(out.code, out.message);
        emitChange('appeals');
        return text(out.appeal);
    });

    mcp.registerTool('aimeat_appeals', {
        description: descriptionFor('aimeat_appeals'), inputSchema: zodShapeFor('aimeat_appeals'),
        annotations: annotationsFor('aimeat_appeals'),
    }, async ({ status, page, per_page }) => {
        const paging = pageOf(page, per_page);
        const out = await listAppealsFor(deps, caller().auth, { status, ...paging });
        if (!out.ok) return toolError(out.code, out.message);
        return text({ appeals: out.appeals, total: out.total, page: paging.page, per_page: paging.perPage });
    });

    mcp.registerTool('aimeat_appeal_review', {
        description: descriptionFor('aimeat_appeal_review'), inputSchema: zodShapeFor('aimeat_appeal_review'),
        annotations: annotationsFor('aimeat_appeal_review'),
    }, async ({ appeal_id, decision, note }) => {
        const out = await reviewAppeal(deps, caller().auth, appeal_id, { decision, note });
        if (!out.ok) return toolError(out.code, out.message);
        emitChange('appeals');
        return text(out.appeal);
    });
}

export function registerFlagsTools(
    mcp: McpServer,
    storage: Storage,
    config: AimeatConfig,
    getAgentGaii: () => string,
    _emitResourceUpdated: (agentGaii: string, uri: string) => void,
    _emitResourceListChanged: (agentGaii: string) => void,
): void {
    const agentGaii = getAgentGaii();

    // ── Tool 1: aimeat_flag_report ──
    mcp.registerTool(
        'aimeat_flag_report',
        {
            description: descriptionFor('aimeat_flag_report'),
            inputSchema: zodShapeFor('aimeat_flag_report'),
            annotations: annotationsFor('aimeat_flag_report'),
        },
        async ({ target_type, target_id, reason, description }) => {
            const out = await reportContent({ storage, config }, agentGaii, {
                targetType: target_type,
                targetId: target_id,
                reason,
                description,
            });

            if (!out.ok) {
                return {
                    content: [{ type: 'text' as const, text: out.message }],
                    isError: true,
                };
            }

            void tellStaffOfReport({ storage, config });
            return {
                content: [{
                    type: 'text' as const,
                    text: JSON.stringify({
                        flag_id: out.flag.id,
                        status: 'submitted',
                        target_type: out.flag.targetType,
                        target_id: out.flag.targetId,
                        reason: out.flag.reason,
                    }),
                }],
            };
        },
    );
}
