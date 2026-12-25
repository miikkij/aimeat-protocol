/**
 * @file src/mcp/connections-waiting.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description MCP tool aimeat_connection_waiting: the posts that wait on the owner's connected
 *   accounts, and the answer to one. It calls the two service functions the REST routes
 *   (routes/connections/waiting.ts) call, so who may answer and what an answer does are the same.
 * @structure registerConnectionWaitingTools(mcp, storage, config, caller)
 * @usage registerConnectionWaitingTools(mcp, storage, config, caller);
 * @version-history
 *   v1.0.0 — 2026-12-25 — Initial (security review, decisions of portions 53 and 54).
 */
import type { McpServer } from '@modelcontextprotocol/server';
import type { AimeatConfig } from '../config.js';
import type { Storage } from '../storage/interface.js';
import type { CallerContext } from '../services/caller-context.js';
import { listWaitingPosts, readWaitingPost } from '../services/connections/waiting-posts.js';
import { answerFields, answerWaitingPost } from '../services/connections/waiting-send.js';
import { descriptionFor } from '../tool-catalog/shape.js';
import { zodShapeFor } from '../tool-catalog/zod-shape.js';
import { annotationsFor } from './annotations.js';
import { toolError } from './tool-error.js';

type TextResult = { content: { type: 'text'; text: string }[]; isError?: boolean };

export function registerConnectionWaitingTools(
    mcp: McpServer, storage: Storage, config: AimeatConfig, caller: () => CallerContext,
): void {
    const ok = (obj: unknown): TextResult => ({ content: [{ type: 'text', text: JSON.stringify(obj) }] });
    const deps = { storage, config };

    mcp.registerTool('aimeat_connection_waiting', { description: descriptionFor('aimeat_connection_waiting'),
        inputSchema: zodShapeFor('aimeat_connection_waiting'),
        annotations: annotationsFor('aimeat_connection_waiting') },
        async ({ attempt_id, decision, fingerprint, limit, cursor }): Promise<TextResult> => {
            if (!decision && !fingerprint) {
                const read = attempt_id
                    ? await readWaitingPost(deps, caller(), attempt_id)
                    : await listWaitingPosts(deps, caller(), { limit, cursor });
                return read.ok ? ok(read.data) : toolError(read.code, read.reason);
            }
            if (!attempt_id || !decision || !fingerprint) {
                return toolError('INVALID_INPUT', 'An answer names the post (attempt_id), what to do (decision: approve or refuse) and the fingerprint the list gave with the post you read.');
            }
            const out = await answerWaitingPost(deps, caller(), attempt_id, { decision, fingerprint });
            if (!out.ok) return toolError(out.code, out.details ? `${out.reason} ${JSON.stringify(out.details)}` : out.reason);
            return ok(answerFields(out));
        });
}
