/**
 * @file mcp/core-boards.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The node MCP's two board tools: read a board, post to one.
 *
 *   PURE EXTRACTION from core.ts, following the road core-storage.ts, core-datapackage.ts and
 *   core-admin.ts already took. core.ts sat at EXACTLY the 800-line cap, which means the next person
 *   to add anything pays for the split whoever they are; this is that payment, and boards are the
 *   cleanest unit to move — a self-contained pair at the end of the tool list, depending on nothing
 *   the rest of the file holds beyond storage, config and the caller's identity.
 * @structure registerCoreBoardTools(mcp, deps, caller)
 * @usage registerCoreBoardTools(mcp, { storage, config, agentGaii }, caller);
 * @version-history
 *   2027-01-02 — aimeat_board_read says which app wrote a post, to its author's own account.
 *   2027-01-02 — aimeat_board_post takes max_toll_morsels; max_cost is taken for one release (Core PACE-11).
 *   2026-12-28 — aimeat_board_read with post_id answers a person's own reply under a withheld post, with
 *     parent_removed (security review portion 85, C-8).
 *   2026-12-22 — aimeat_board_read takes post_id (the replies under a post, in pages) and cursor, and its
 *     limit is held to 1-100; aimeat_board_post takes max_cost (security review portion 32,
 *     F-ea477821ed, F-c533ab8e8f, F-b74aa5bba3).
 *   2026-11-21 — aimeat_board_read carries each post's content_risk and leaves a held post's words out.
 *   2026-11-13 — aimeat_board_read calls services/boards-read/posts-page.ts, the board read, the gate and
 *     the page GET /v1/boards/:boardId/posts runs (structure programme 2026-11, unit 2b).
 *   2026-11-13 — aimeat_board_post hands ttl_hours to createBoardPost, as the route does (unit 3b).
 *   2026-11-01 — aimeat_board_read asks boardReadRefusal with no reader for the shared anonymous
 *     principal, as the REST read routes do, so a private board naming it is refused (secaudit2026oct31w2 round 11).
 *   2026-10-20 — Imports the MCP SDK v2 packages (@modelcontextprotocol/server, /node, /client) in place of @modelcontextprotocol/sdk, through the official codemod (SDK v2 migration step 4b).
 *   2026-10-20 — Tools register with mcp.registerTool(name, { description, inputSchema, annotations }, handler), the form the MCP SDK v2 keeps (plan doc-mvguy322f9se, step 3). No behaviour change.
 *   2026-10-18 — aimeat_board_read passes the posts through the session's classification reader with
 *     the board's classification (classifiedBoardPosts; plan doc-mvdipuyqraas, L1.3).
 *   2026-10-17 — Both tools hand the session's auth to the board services, which decide an organism
 *     board (`organism:<id>`) by membership (plan doc-mvcn6c7e4e5q, V3.5).
 *   2026-10-08 — aimeat_board_post hands the session's scopes to the post service, which refuses a
 *     declaration the session may not make before it debits the board's price.
 *   2026-10-05 — The caller is the session's CallerContext (services/caller-context.ts) instead of an object built here (secaudit 2026-10, C9).
 *   2026-10-05 — The input schemas are the catalog's: zodShapeFor(name) (secaudit 2026-10, M3).
 *   v1.0.0 — 2026-09-03 — Extracted from core.ts (max-file-lines). No behaviour change.
 */
import type { McpServer } from '@modelcontextprotocol/server';
import type { AimeatConfig } from '../config.js';
import type { Storage } from '../storage/interface.js';
import { descriptionFor, shapeResponse, jsonContent } from '../tool-catalog/shape.js';
import { annotationsFor } from './annotations.js';
import { toDeclaredProvenance } from '../services/ai/provenance-input.js';
import { writeProvenanceEcho, readProvenanceMany } from '../services/ai/provenance-result.js';
import { createBoardPost } from '../services/boards/post.js';
import { boardPostsPage, boardRepliesPage, writtenByAppFor } from '../services/boards-read/posts-page.js';
import { zodShapeFor } from '../tool-catalog/zod-shape.js';
import type { CallerContext } from '../services/caller-context.js';
import { isAnonymousPrincipal } from '../auth/anonymous-principal.js';
import { riskForRead, boardRiskItems, withRisk } from '../services/content/risk-read.js';
import { PACING_NAMES, takeAmount } from '../services/morsel/pacing-names.js';

export function registerCoreBoardTools(
  mcp: McpServer,
  { storage, config, agentGaii }: { storage: Storage; config: AimeatConfig; agentGaii: string },
  /** The session's caller (services/caller-context.ts): the author of a post. */
  caller: () => CallerContext,
): void {
// ── Tool 11: aimeat_board_read ──
mcp.registerTool(
    'aimeat_board_read',
    {
        description: descriptionFor('aimeat_board_read'),
        inputSchema: zodShapeFor('aimeat_board_read'),
        annotations: annotationsFor('aimeat_board_read'),
    },
    async ({ board_id, post_id, category, cursor, limit, response_format }) => {
        // Load the board and rule on it. This tool used to list the posts and nothing else, so
        // it never had a visibility to rule on: any MCP session read another owner's PRIVATE
        // board, and no consent-denial row existed to show it happened. The MCP RESOURCE for the
        // same board filtered on visibility, so the two doors to one board disagreed.
        // The shared anonymous principal is not a principal here, as on the REST read routes
        // (routes/boards.ts): a private board answers it AUTH_REQUIRED, whatever its allowed list says.
        const reader = isAnonymousPrincipal({ sub: agentGaii }) ? undefined : agentGaii;
        const who = { reader, viewer: agentGaii, auth: caller().auth };
        if (post_id) {
            // The replies under one post, a page at a time, as GET /v1/boards/:id/posts/:postId/replies.
            const thread = await boardRepliesPage({ storage, config }, who, board_id, post_id, { cursor, limit });
            if ('missing' in thread) return { content: [{ type: 'text' as const, text: thread.missing === 'board' ? `Board not found: ${board_id}` : `Post not found: ${post_id}` }], isError: true };
            if ('refusal' in thread) return { content: [{ type: 'text' as const, text: `${thread.refusal.code}: ${thread.refusal.message}` }], isError: true };
            // The caller's own reply under a withheld post comes as `post`, as on the route.
            const shown = thread.ownReply ? [thread.ownReply] : thread.replies;
            const made = await readProvenanceMany(storage, config, shown.map(p => p.aiProvenanceId));
            const marks = await riskForRead({ storage, config }, caller(), boardRiskItems(thread.board, shown));
            const items = shown.map((p, i) => withRisk({
                id: p.id, author_gaii: p.authorGaii, ...writtenByAppFor(reader, p), body: p.body, reactions: p.reactions,
                ttl_expires_at: p.ttlExpiresAt, created_at: p.createdAt, ...made(p.aiProvenanceId),
            } as Record<string, unknown>, marks.items[i] ?? null, ['body']));
            return jsonContent(shapeResponse('aimeat_board_read', response_format, {
                post_id,
                ...(thread.ownReply ? { parent_removed: true, post: items[0] } : {}),
                replies: thread.ownReply ? [] : items,
                ...(thread.cursor ? { cursor: thread.cursor } : {}),
            }));
        }
        // The board read, its gate (boardReadRefusal), the page, the hiding rule (a post flags have
        // hidden is left out for everyone but its author and the board's owner) and the board's
        // classification are services/boards-read/posts-page.ts, which GET /v1/boards/:id/posts calls.
        const read = await boardPostsPage({ storage, config }, who, board_id, { category, cursor, limit });
        if ('missing' in read) return { content: [{ type: 'text' as const, text: `Board not found: ${board_id}` }], isError: true };
        if ('refusal' in read) return { content: [{ type: 'text' as const, text: `${read.refusal.code}: ${read.refusal.message}` }], isError: true };
        const posts = read.posts;
        // TARGET-058: an agent asked to summarise a board has to be able to say which posts a
        // model wrote. One query for the page — see readProvenanceMany's N+1 note.
        const provFor = await readProvenanceMany(storage, config, posts.map(p => p.aiProvenanceId));
        // The content risk marks travel with each post, each with its own warning line; a held post's
        // words are left out (services/content/risk-read.ts).
        const rr = await riskForRead({ storage, config }, caller(), boardRiskItems(read.board, posts));
        return jsonContent(shapeResponse('aimeat_board_read', response_format, posts.map((p, i) => withRisk({
            id: p.id,
            author_gaii: p.authorGaii,
            ...writtenByAppFor(reader, p),
            title: p.title,
            body: p.body,
            category: p.category,
            tags: p.tags,
            reactions: p.reactions,
            ttl_expires_at: p.ttlExpiresAt,
            created_at: p.createdAt,
            ...provFor(p.aiProvenanceId),
        } as Record<string, unknown>, rr.items[i] ?? null, ['title', 'body']))));
    },
);

// ── Tool 12: aimeat_board_post ──
mcp.registerTool(
    'aimeat_board_post',
    {
        description: descriptionFor('aimeat_board_post'),
        inputSchema: zodShapeFor('aimeat_board_post'),
        annotations: annotationsFor('aimeat_board_post'),
    },
    async ({ board_id, title, body, category, ai_provenance, ai_provenance_id, ttl_hours, max_toll_morsels, max_cost }) => {
        const limit = takeAmount({ max_toll_morsels, max_cost }, PACING_NAMES.postLimit);
        if (!limit.ok) return { content: [{ type: 'text' as const, text: `${limit.code}: ${limit.message}` }], isError: true };
        // ONE implementation (services/boards/post.ts). This tool never loaded the board, so it
        // had no access check, no pacing on a public board, no pre_board_post hook and no bound
        // on title or body. Any agent holding social:write posted into any board on the node,
        // including another owner's private one, for free.
        const session = caller();
        const posted = await createBoardPost({ storage, config }, {
            gaii: session.principal,
            roles: [...session.roles],
            scopes: session.scopes,
            auth: session.auth,
        }, {
            boardId: board_id, title, body, category,
            // The post's own lifetime, as POST /v1/boards/:boardId/posts takes it (unit 3b).
            ...(ttl_hours !== undefined ? { ttlHours: ttl_hours } : {}),
            maxTollMorsels: limit.value as number | undefined, limitUnderOldName: limit.used !== PACING_NAMES.postLimit.name,
            declaredProvenanceId: ai_provenance_id,
            declaredProvenance: toDeclaredProvenance(ai_provenance),
            pipeline: 'mcp.board_post',
        });
        if (!posted.ok) {
            return { content: [{ type: 'text' as const, text: `${posted.code}: ${posted.message}` }], isError: true };
        }
        const post = posted.post;
        const provenanceId = post.aiProvenanceId;
        return {
            content: [{ type: 'text' as const, text: JSON.stringify({
                id: post.id, board_id, title, posted: true,
                ...(await writeProvenanceEcho(storage, config, provenanceId)),
            }) }],
        };
    },
);
}
