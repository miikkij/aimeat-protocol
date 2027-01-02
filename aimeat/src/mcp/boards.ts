/**
 * @file boards.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description MCP board tools and resource registrations. Provides 8 tools for board
 *   management (list, create, set rules, subscribe, react, reply, manage members, delete) and 1
 *   resource template for reading board posts via the MCP resource protocol.
 * @structure
 *   - registerBoardsTools() — registers all board tools and resources on an McpServer instance
 * @usage
 *   import { registerBoardsTools } from './boards.js';
 *   registerBoardsTools(mcp, storage, config, getAgentGaii, emitResourceUpdated, emitResourceListChanged, scopes, caller);
 * @version-history
 *   2027-01-02 — The effective rules name the pacing amount `toll_morsels` and `toll_morsels_per_kb`, with
 *     the old names beside them for one release (Core PACE-11).
 *   2026-12-26 — The board-posts resource answers a missing board with NOT_FOUND and the next step.
 *   2026-12-24 — aimeat_board_list gives a board's reader list to the callers GET /v1/boards gives it to
 *     (security review, item 32.5; Jouni, 2026-12-24).
 *   2026-12-24 — aimeat_board_rules_set takes visibility and remove_post_id, so an agent changes and
 *     moderates its owner's boards here as over REST (security review, item 32.6; Jouni, 2026-12-24).
 *   2026-12-22 — The board-posts resource carries the content risk marks and names a missing permission
 *     (security review portion 32: F-a692785ccb, F-6e6b042596).
 *   2026-11-14 — aimeat_board_members passes the session's caller object to setBoardMembersAs.
 *   2026-11-14 — aimeat_board_members calls services/boards/board-members.ts, which PATCH
 *     /v1/boards/:id/members calls too (developer approval 2026-11-14).
 *   2026-11-13 — The aimeat://boards/{id} resource reads through services/boards-read/posts-page.ts, the
 *     read and the gate GET /v1/boards/:id/posts and aimeat_board_read ask: a reader holding the
 *     board owner's consent reads the posts there too, and a refused read writes the consent-denial
 *     row (structure programme 2026-11, unit 2b, phase B).
 *   2026-11-13 — aimeat_board_list and the resource's list ask services/boards/board-list.ts, and
 *     aimeat_board_rules_set calls services/boards/board-rules.ts, as GET /v1/boards and PATCH
 *     /v1/boards/:id/rules do (structure programme 2026-11, unit 2b).
 *   2026-11-13 — aimeat_board_create hands federate to createBoard, as POST /v1/boards does (unit 3b).
 *   2026-11-01 — aimeat_board_list and the board-posts resource treat the shared anonymous principal as
 *     GET /v1/boards and the board read routes do: public and system boards only, and no owner_gaii or
 *     allowed_gaiis in the list (secaudit2026oct31w2 round 11).
 *   2026-10-20 — Imports the MCP SDK v2 packages (@modelcontextprotocol/server, /node, /client) in place of @modelcontextprotocol/sdk, through the official codemod (SDK v2 migration step 4b).
 *   2026-10-20 — Tools register with mcp.registerTool(name, { description, inputSchema, annotations }, handler), the form the MCP SDK v2 keeps (plan doc-mvguy322f9se, step 3). No behaviour change.
 *   2026-10-18 — The aimeat://boards/{id} resource passes the posts through the session's
 *     classification reader with the board's classification (plan doc-mvdipuyqraas, L1.3).
 *   2026-10-18 — aimeat_board_create asks the publish gate with the session's caller and renders
 *     `publish_request` (plan doc-mvcn6c7e4e5q, V4).
 *   2026-10-17 — An organism board (`organism:<id>`, plan doc-mvcn6c7e4e5q V3.5): the list, the
 *     resource and every write hand the session's auth to the board services, which decide it by
 *     membership (boardVisibleToCaller); its default posting rule reads 'members'.
 *   2026-10-15 — The board-posts resource refuses a board not shared with the caller with
 *     resourceRefusal (ACCESS_DENIED and a next step) instead of the bare "Access denied"
 *     (feature-list audit #186).
 *   2026-10-08 — aimeat_board_reply hands the session's scopes to the reply service, so a declaration
 *     needs provenance:write in the session as well as on the grant.
 *   2026-10-05 — The caller is the session's CallerContext (services/caller-context.ts) instead of an object built here (secaudit 2026-10, C9).
 *   2026-10-05 — The input schemas are the catalog's: zodShapeFor(name) (secaudit 2026-10, M3).
 *   v1.8.0 -- 2026-10-05 -- Operator checks ask isOperatorCaller/operatorOverride: the operator's agent holding operator:admin passes as on MCP, and a pass in another person's account writes the operator trail (secaudit 2026-10, C2). aimeat_board_rules_set on another person's board asks operatorOverride, as PATCH /v1/boards/:id/rules does.
 *   v1.0.0 — 2026-03-21 — Initial creation: 7 tools + 1 resource for board management via MCP
 *   v1.1.0 -- 2026-05-29 -- Add tool annotations (title + read/destructive/idempotent/openWorld hints)
 *     from shared annotations.ts for Connectors Directory compliance.
 *   v1.2.0 -- 2026-05-30 -- MCP audit Phase 1: tool descriptions sourced from canonical catalog via descriptionFor().
 *   v1.3.0 -- 2026-08-01 -- TARGET-058 Phase 8b. aimeat_board_reply accepts an `ai_provenance`
 *     declaration and stamps the reply through provenanceForWrite(). Phase 4 froze it in the
 *     reviewed-without list as borderline; it is not borderline — a reply is text on a public board
 *     that a person reads, and aimeat_board_post next to it was stamped from the start.
 *   v1.4.0 -- 2026-08-11 -- August 2026 audit step 8. Create, subscribe, react, members and delete
 *     went through services/board-write.ts, which routes/boards.ts also calls. Each of the five used
 *     to build its own record and emit its own event here, and the copies had drifted: no bound on a
 *     board name or a reaction, the operator rule named public but not system, federate never set,
 *     and a roster call with neither add nor remove reported success while changing nothing.
 *   v1.6.0 -- 2026-09-13 -- A board's rules over MCP. aimeat_board_create takes `rules` and answers
 *     with the rules that apply, defaults included, and a sentence naming the post lifetime;
 *     aimeat_board_rules_set changes them under the keeper rule PATCH /v1/boards/:id/rules applies.
 *     Rules existed only over HTTP, so a board built by an agent ran on the node defaults and a
 *     catalogue board emptied itself seven days after launch with nothing at creation saying so.
 *   v1.5.0 -- 2026-08-30 -- The board-posts resource leaves out a post flags have hidden
 *     (services/board-moderation.ts), as the HTTP listing and aimeat_board_read do.
 *   v1.7.0 -- 2026-09-24 -- SECURITY (audit A8-1): the operator's reach on a board (deleting and
 *     setting the rules of another owner's board, the public-board ceiling) is asked of the agent
 *     through services/operator-principal.ts, so it takes operator:admin. It was read off the owner
 *     record, so every agent of an operator holding social:write carried it.
 *   v1.7.1 -- 2026-09-26 -- The caller's account name comes from localAccountName (utils/gaii.ts),
 *     which keeps a visitor from another node whole (secaudit 2026-09, F-1).
 */

import { McpServer, ResourceTemplate } from '@modelcontextprotocol/server';
import type { AimeatConfig } from '../config.js';
import type { Storage, BoardRecord } from '../storage/interface.js';
import { resolveOperatorAgentName } from '../services/operator/principal.js';
import { annotationsFor } from './annotations.js';
import { descriptionFor } from '../tool-catalog/shape.js';
import { createBoardReply, deleteBoardPost, boardPostToll, DEFAULT_TTL_HOURS } from '../services/boards/post.js';
import { setBoardVisibilityAs } from '../services/boards/visibility.js';
import { isOneBoardChange, ONE_BOARD_CHANGE } from '../tool-catalog/definitions/boards.js';
import { toolError } from './tool-error.js';
import { boardPostsPage } from '../services/boards-read/posts-page.js';
import {
    createBoard, reactToBoardPost, unreactToBoardPost,
    deleteBoardById, boardRulesBlock, type BoardWriteCaller,
} from '../services/boards/write.js';
import { subscribeToBoard } from '../services/boards/subscriptions.js';
import { setBoardMembersAs } from '../services/boards/board-members.js';
import { boardsVisibleTo } from '../services/boards/board-list.js';
import { boardListReader } from '../services/boards-read/keeper.js';
import { riskForRead, boardRiskItems, withRisk } from '../services/content/risk-read.js';
import { setBoardRulesAs } from '../services/boards/board-rules.js';
import { toDeclaredProvenance } from '../services/ai/provenance-input.js';
import { writeProvenanceEcho } from '../services/ai/provenance-result.js';
import { zodShapeFor } from '../tool-catalog/zod-shape.js';
import type { CallerContext } from '../services/caller-context.js';
import { resourceRefusal } from './resource-refusal.js';
import { isAnonymousPrincipal } from '../auth/anonymous-principal.js';
import { PACING_NAMES, withOldName } from '../services/morsel/pacing-names.js';

/**
 * The rules a board actually runs on, defaults filled in: what an author meets when posting. The
 * lifetime is said out loud because a board used as a catalogue emptied itself a week after launch, and
 * nothing an agent read at creation mentioned the week.
 *
 * `rules` on a board is what its keeper SET, and it is absent when they set nothing, which is the
 * case that bit. The pacing amount is boardPostToll's own answer for an empty post, so the board's
 * amount and the node's base amount are read from one place.
 */
function effectiveBoardRules(board: BoardRecord, config: AimeatConfig): Record<string, unknown> {
    const r = board.rules ?? {};
    const defaultPosting = board.visibility === 'public' ? 'anyone'
        : board.visibility === 'shared' || board.visibility.startsWith('organism:') ? 'members'
        : board.visibility === 'system' ? 'operators' : 'owner';
    const toll = boardPostToll(board, config, 0);
    return {
        posting: r.posting ?? defaultPosting,
        // Empty means any category, or none, is accepted.
        categories: r.categories ?? [],
        default_ttl_hours: r.defaultTtlHours ?? DEFAULT_TTL_HOURS,
        ...withOldName(PACING_NAMES.boardPost, toll),
        ...withOldName(PACING_NAMES.boardPostPerKb, toll > 0 ? config.boardPostCostPerKb : 0),
    };
}

/** One sentence an agent reads at creation, so the lifetime is never a discovery. */
function lifetimeNote(effective: Record<string, unknown>): string {
    const hours = effective.default_ttl_hours as number;
    const span = hours % 24 === 0 ? `${hours / 24} day${hours === 24 ? '' : 's'}` : `${hours} hours`;
    return `A post on this board is removed ${span} after it is written unless the post names its own lifetime. `
        + 'Change it with aimeat_board_rules_set.';
}

export function registerBoardsTools(
    mcp: McpServer,
    storage: Storage,
    config: AimeatConfig,
    getAgentGaii: () => string,
    emitResourceUpdated: (agentGaii: string, uri: string) => void,
    emitResourceListChanged: (agentGaii: string) => void,
    /** This session's granted scopes: the operator's reach is asked of them. */
    scopes: readonly string[] = [],
    /** The session's caller (services/caller-context.ts). */
    caller: () => CallerContext,
): void {
    const agentGaii = getAgentGaii();

    /** Whether THIS AGENT may use the operator's reach: an operator account's agent holding
     *  operator:admin (services/operator/principal.ts). The account alone is not enough. */
    async function isOperator(): Promise<boolean> {
        return (await resolveOperatorAgentName(storage, agentGaii, scopes)) !== null;
    }

    // The shared anonymous principal is not a member: GET /v1/boards and the board read routes treat it
    // as signed out (routes/boards.ts), so it sees public and system boards only, without the roster.
    const anonymous = isAnonymousPrincipal({ sub: agentGaii });

    /** The boards this agent can see, in order: services/boards/board-list.ts, which GET /v1/boards
     *  asks too. The anonymous principal is asked as a caller with no identity. */
    const listReader = () => ({ gaii: anonymous ? undefined : agentGaii, auth: caller().auth });
    function visibleBoards(): Promise<BoardRecord[]> {
        return boardsVisibleTo({ storage, config }, listReader());
    }

    /**
     * The caller the board services rule on. An MCP token carries roles ['agent'] and nothing else,
     * so the operator role is added here for an agent the operator ticked operator:admin for, and
     * for no other: a rule written against roles would otherwise see every agent of an operator as
     * the operator.
     */
    async function boardCaller(): Promise<BoardWriteCaller> {
        return { gaii: agentGaii, roles: (await isOperator()) ? ['agent', 'operator'] : ['agent'], auth: caller().auth };
    }

    // ── Resource: board posts ──
    mcp.registerResource(
        'board-posts',
        new ResourceTemplate('aimeat://boards/{boardId}', {
            list: async () => {
                const visible = await visibleBoards();
                return {
                    resources: visible.map(b => ({
                        uri: `aimeat://boards/${encodeURIComponent(b.id)}`,
                        name: b.name,
                        mimeType: 'application/json',
                        description: `Board: ${b.name} (${b.visibility})`,
                    })),
                };
            },
        }),
        { mimeType: 'application/json', description: 'Board posts' },
        async (uri, variables) => {
            const boardId = decodeURIComponent(variables.boardId as string);
            // The board read, who may read it (boardReadRefusal: a reader holding the owner's consent
            // for the board passes, and a refused read writes the consent-denial row), the hiding rule
            // and the board's classification: services/boards-read/posts-page.ts, the same read
            // GET /v1/boards/:id/posts and aimeat_board_read run. The resource keeps its own refusal.
            const read = await boardPostsPage({ storage, config }, { reader: anonymous ? undefined : agentGaii, viewer: agentGaii, auth: caller().auth },
                boardId, { limit: 50 });
            // One sentence for a board that is missing and for one the caller may not know of.
            if ('missing' in read) return resourceRefusal(uri, 'NOT_FOUND', 'Board not found. List the boards you can read to find its id.');
            if ('refusal' in read) {
                // A missing permission is said as the rule says it; the others keep the resource's sentence.
                if (read.refusal.code === 'SCOPE_DENIED') return resourceRefusal(uri, read.refusal.code, read.refusal.message);
                return resourceRefusal(uri, 'ACCESS_DENIED', 'This board is not shared with you, so its posts cannot be read here. '
                    + 'Ask the board\'s owner to let you in, or list the boards you can read instead.');
            }
            const posts = read.posts;
            // The content risk marks travel here as on aimeat_board_read; a held post's words are left out.
            const rr = await riskForRead({ storage, config }, caller(), boardRiskItems(read.board, posts));
            return {
                contents: [{
                    uri: uri.toString(),
                    text: JSON.stringify(posts.map((p, i) => withRisk({
                        id: p.id,
                        author_gaii: p.authorGaii,
                        title: p.title,
                        body: p.body,
                        category: p.category,
                        reactions: p.reactions,
                        reply_to: p.replyTo,
                        created_at: p.createdAt,
                    } as Record<string, unknown>, rr.items[i] ?? null, ['title', 'body']))),
                    mimeType: 'application/json',
                }],
            };
        },
    );

    // ── Tool 1: aimeat_board_list ──
    mcp.registerTool(
        'aimeat_board_list',
        {
            description: descriptionFor('aimeat_board_list'),
            inputSchema: zodShapeFor('aimeat_board_list'),
            annotations: annotationsFor('aimeat_board_list'),
        },
        async () => {
            const visible = await visibleBoards();
            // Who is given a board's reader list: services/boards-read/keeper.ts, as GET /v1/boards asks it.
            const readerListOf = await boardListReader(storage, listReader());
            return {
                content: [{
                    type: 'text' as const,
                    text: JSON.stringify(visible.map(b => ({
                        id: b.id,
                        name: b.name,
                        description: b.description,
                        visibility: b.visibility,
                        ...(anonymous ? {} : { owner_gaii: b.ownerGaii, allowed_gaiis: readerListOf(b) }),
                        created_at: b.createdAt,
                    }))),
                }],
            };
        },
    );

    // ── Tool 2: aimeat_board_create ──
    mcp.registerTool(
        'aimeat_board_create',
        {
            description: descriptionFor('aimeat_board_create'),
            inputSchema: zodShapeFor('aimeat_board_create'),
            annotations: annotationsFor('aimeat_board_create'),
        },
        async ({ name, visibility, description, allowed_gaiis, rules, federate }) => {
            // services/boards/write.ts — the same create POST /v1/boards performs. The operator rule
            // lived here as "public requires operator" while the route reserves system boards too,
            // the name and description had no bound at all, and federate was never set.
            // `rules` goes to the same normalizer the HTTP body does. This tool did not take it, so a
            // board built over MCP ran on the defaults and its posts were gone after seven days.
            const out = await createBoard({ storage, config }, await boardCaller(), {
                name, visibility, description, allowedGaiis: allowed_gaiis, rules,
                // createBoard keeps an organisation's board unfederated, as for POST /v1/boards.
                ...(federate !== undefined ? { federate } : {}),
                // A public board asks the node's publish gate, as POST /v1/boards does.
                publishGate: { caller: caller() },
            });
            if (!out.ok) return { content: [{ type: 'text' as const, text: `${out.code}: ${out.message}` }], isError: true };
            const board = out.board;

            emitResourceListChanged(agentGaii);

            const effective = effectiveBoardRules(board, config);
            return {
                content: [{
                    type: 'text' as const,
                    text: JSON.stringify({
                        id: board.id,
                        name: board.name,
                        visibility: board.visibility,
                        rules: boardRulesBlock(board) ?? null,
                        effective_rules: effective,
                        note: lifetimeNote(effective),
                        created_at: board.createdAt,
                        ...(out.publishRequest ? { publish_request: out.publishRequest } : {}),
                        ...(out.warnings ? { warnings: out.warnings } : {}),
                    }),
                }],
            };
        },
    );

    // ── Tool: aimeat_board_rules_set ──
    mcp.registerTool(
        'aimeat_board_rules_set',
        {
            description: descriptionFor('aimeat_board_rules_set'),
            inputSchema: zodShapeFor('aimeat_board_rules_set'),
            annotations: annotationsFor('aimeat_board_rules_set'),
        },
        async ({ board_id, rules, visibility, remove_post_id }) => {
            if (!isOneBoardChange({ rules, visibility, remove_post_id })) return toolError('INVALID_INPUT', ONE_BOARD_CHANGE);
            const done = (v: unknown) => ({ content: [{ type: 'text' as const, text: JSON.stringify(v) }] });
            if (remove_post_id !== undefined) {
                // The delete DELETE /v1/boards/:id/posts/:postId runs (services/boards/post.ts).
                const removed = await deleteBoardPost({ storage, config }, await boardCaller(), { boardId: board_id, postId: remove_post_id });
                return removed.ok ? done({ deleted: true, post_id: removed.postId }) : toolError(removed.code, removed.message);
            }
            if (visibility !== undefined) {
                // The change PATCH /v1/boards/:id/visibility runs, publish gate included.
                const changed = await setBoardVisibilityAs({ storage, config }, await boardCaller(), board_id, { visibility, publishGate: { caller: caller() } });
                return changed.ok
                    ? done({ id: changed.board.id, visibility: changed.board.visibility, federate: changed.board.federate ?? false,
                        ...(changed.publishRequest ? { publish_request: changed.publishRequest } : {}), ...(changed.warnings ? { warnings: changed.warnings } : {}) })
                    : toolError(changed.code, changed.message);
            }
            // The board read, the keeper rule (services/boards-read/keeper.ts, or an operator, whose act is
            // on the operator trail) and the write are
            // services/boards/board-rules.ts, which PATCH /v1/boards/:id/rules calls too.
            const out = await setBoardRulesAs({ storage, config }, { gaii: agentGaii, auth: caller().auth }, board_id, rules);
            if (!out.ok) return { content: [{ type: 'text' as const, text: `${out.code}: ${out.message}` }], isError: true };

            const effective = effectiveBoardRules(out.board, config);
            return {
                content: [{
                    type: 'text' as const,
                    text: JSON.stringify({
                        id: out.board.id,
                        rules: boardRulesBlock(out.board) ?? null,
                        effective_rules: effective,
                        note: lifetimeNote(effective),
                    }),
                }],
            };
        },
    );

    // ── Tool 3: aimeat_board_subscribe ──
    mcp.registerTool(
        'aimeat_board_subscribe',
        {
            description: descriptionFor('aimeat_board_subscribe'),
            inputSchema: zodShapeFor('aimeat_board_subscribe'),
            annotations: annotationsFor('aimeat_board_subscribe'),
        },
        async ({ board_id, callback_url, filters }) => {
            // services/boards/subscriptions.ts — the same subscription POST /v1/boards/:id/subscribe writes,
            // with the same visibility rule, the same duplicate refusal and the same change event.
            const out = await subscribeToBoard({ storage, config }, await boardCaller(), {
                boardId: board_id, callbackUrl: callback_url, filters,
            });
            if (!out.ok) return { content: [{ type: 'text' as const, text: `${out.code}: ${out.message}` }], isError: true };
            const sub = out.subscription;

            return {
                content: [{
                    type: 'text' as const,
                    text: JSON.stringify({
                        subscription_id: sub.id,
                        board_id: sub.boardId,
                    }),
                }],
            };
        },
    );

    // ── Tool 4: aimeat_board_react ──
    mcp.registerTool(
        'aimeat_board_react',
        {
            description: descriptionFor('aimeat_board_react'),
            inputSchema: zodShapeFor('aimeat_board_react'),
            annotations: annotationsFor('aimeat_board_react'),
        },
        async ({ board_id, post_id, emoji, remove }) => {
            // services/boards/write.ts — the same reaction POST /v1/boards/:b/posts/:p/react writes,
            // and with remove the same withdrawal its DELETE makes. The route runs
            // BoardReactionSchema over it first; this tool declared z.string(), so an empty
            // reaction and a ten-thousand-character one both stored.
            const write = remove ? unreactToBoardPost : reactToBoardPost;
            const out = await write({ storage, config }, await boardCaller(), {
                boardId: board_id, postId: post_id, reaction: emoji,
            });
            if (!out.ok) return { content: [{ type: 'text' as const, text: `${out.code}: ${out.message}` }], isError: true };

            emitResourceUpdated(agentGaii, `aimeat://boards/${encodeURIComponent(board_id)}`);

            return {
                content: [{
                    type: 'text' as const,
                    text: JSON.stringify({ success: true }),
                }],
            };
        },
    );

    // ── Tool 5: aimeat_board_reply ──
    mcp.registerTool(
        'aimeat_board_reply',
        {
            description: descriptionFor('aimeat_board_reply'),
            inputSchema: zodShapeFor('aimeat_board_reply'),
            annotations: annotationsFor('aimeat_board_reply'),
        },
        async ({ board_id, post_id, body, ai_provenance, ai_provenance_id }) => {
            // The whole reply is services/boards/post.ts: the board's ACCESS rule (which neither door
            // applied to a reply — both checked only that the parent post existed), the body bound,
            // the provenance stamp with the board's REAL visibility (this tool stamped every reply
            // 'public', so one on a private board carried a public-surface label), the record, the
            // change event and the subscriber fan-out.
            const session = caller();
            const out = await createBoardReply({ storage, config }, { gaii: session.principal, roles: [...session.roles], scopes: session.scopes, auth: session.auth }, {
                boardId: board_id, postId: post_id, body,
                declaredProvenanceId: ai_provenance_id,
                declaredProvenance: toDeclaredProvenance(ai_provenance),
                pipeline: 'mcp.board_reply',
            });
            if (!out.ok) return { content: [{ type: 'text' as const, text: `${out.code}: ${out.message}` }], isError: true };
            const reply = out.reply;

            emitResourceUpdated(agentGaii, `aimeat://boards/${encodeURIComponent(board_id)}`);

            return {
                content: [{
                    type: 'text' as const,
                    text: JSON.stringify({
                        id: reply.id,
                        board_id: reply.boardId,
                        reply_to: reply.replyTo,
                        title: reply.title,
                        created_at: reply.createdAt,
                        ...(await writeProvenanceEcho(storage, config, reply.aiProvenanceId ?? undefined)),
                    }),
                }],
            };
        },
    );

    // ── Tool 6: aimeat_board_members ──
    mcp.registerTool(
        'aimeat_board_members',
        {
            description: descriptionFor('aimeat_board_members'),
            inputSchema: zodShapeFor('aimeat_board_members'),
            annotations: annotationsFor('aimeat_board_members'),
        },
        async ({ board_id, add, remove }) => {
            // The board read, who may change its readers (an agent of the board's owner holding
            // social:members acts for its owner) and the roster write: services/boards/board-members.ts,
            // which PATCH /v1/boards/:id/members calls too (developer approval 2026-11-14).
            const out = await setBoardMembersAs({ storage, config }, caller(), board_id, { add, remove });
            if (!out.ok && out.code === 'NOT_FOUND') return { content: [{ type: 'text' as const, text: 'Board not found' }], isError: true };
            if (!out.ok && out.message === 'Only the board owner can manage members') return { content: [{ type: 'text' as const, text: out.message }], isError: true };
            if (!out.ok) return { content: [{ type: 'text' as const, text: `${out.code}: ${out.message}` }], isError: true };
            const updated = out.board;

            return {
                content: [{
                    type: 'text' as const,
                    text: JSON.stringify({
                        board_id: updated.id,
                        allowed_gaiis: updated.allowedGaiis,
                    }),
                }],
            };
        },
    );

    // ── Tool 7: aimeat_board_delete ──
    mcp.registerTool(
        'aimeat_board_delete',
        {
            description: descriptionFor('aimeat_board_delete'),
            inputSchema: zodShapeFor('aimeat_board_delete'),
            annotations: annotationsFor('aimeat_board_delete'),
        },
        async ({ board_id }) => {
            // services/boards/write.ts — the same delete DELETE /v1/boards/:id performs, with the
            // same owner-or-operator rule and the same change event.
            const out = await deleteBoardById({ storage, config }, await boardCaller(), board_id);
            if (!out.ok) return { content: [{ type: 'text' as const, text: `${out.code}: ${out.message}` }], isError: true };

            emitResourceListChanged(agentGaii);

            return {
                content: [{
                    type: 'text' as const,
                    text: JSON.stringify({ deleted: true }),
                }],
            };
        },
    );
}
