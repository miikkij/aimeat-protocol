/**
 * @file src/services/boards/post.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Posting to a board, once, for every surface that can post.
 *
 *   WHY THIS FILE EXISTS. `POST /v1/boards/:boardId/posts` loads the board and rules on the post
 *   before writing it. `aimeat_board_post` never loaded the board at all, so it had none of it:
 *
 *     - ACCESS. A private board takes posts from its owner only; a shared board from its owner, the
 *       same owner's other principals, and whoever is on `allowedGaiis`; a system board from an
 *       operator. Over MCP any agent holding `social:write` posted into any of them, including
 *       another owner's private board.
 *     - THE PACING. A public board takes morsels per post, scaled by length, and refuses with 402
 *       when the balance does not cover it. Over MCP it took none, so the brake on the one surface
 *       everybody reads applied only to the door nobody uses.
 *     - THE EXTENSION HOOK. `pre_board_post` lets an installed extension refuse a post. It never ran
 *       over MCP, so a moderation extension was advisory on the agent surface.
 *     - THE SHAPE. Title 1-256, body 1-200 000, category up to 64, at most 20 tags of 64. The tool
 *       took `z.string()` for both, so an empty post and an arbitrarily large one both stored.
 *
 *   One capability, one implementation, whatever the interface — CLAUDE.md, Backend.
 * @structure
 *   - BOARD_POST_LIMITS — the shape bounds, shared with the REST validator
 *   - createBoardPost() — access, hook, pacing, provenance, record; a refusal or the post
 *   - createBoardReply() — the same access rule, which neither door applied to a reply
 *   - boardPostToll() — the board's own pacing amount or the node's, plus the amount per kB
 *   - updateBoardPost() — a notice taken down as handled, or given more time
 * @usage
 *   const out = await createBoardPost({ storage, config }, caller, input);
 *   if (!out.ok) return renderRefusal(out);   // each door renders its own way
 * @version-history
 *   2027-01-02 — A post and a reply an app writes under its grant name the app (writtenByApp).
 *   2027-01-02 — The amount a post takes is called pacing: boardPostToll, maxTollMorsels and the code
 *     PACING_CHANGED (Core PACE-11). What a post takes is unchanged.
 *   2026-12-27 — removePostAsStaff, for the content review. On a node with moderation.binding_decisions an
 *     operator removes somebody else's post there, with a reason (consumer accounts phase 5, rows 7 and 10).
 *   2026-12-25 — A post, a reply and a change of a post on a board the caller has no relation to answer
 *     as on a missing board (known-to.ts; consumer accounts phase 1, row 7).
 *   2026-12-24 — ownPost asks managesBoard: any agent of the board's owner holding social:write moderates
 *     its posts (security review, item 32.6; Jouni, 2026-12-24).
 *   v1.8.0 — 2026-12-22 — Security review portion 32: a reply asks the pre_board_post hook, answers only
 *     a post its writer may read, and has a pace per account (F-b4ba54b93d, F-6f00d84816, F-353e343968);
 *     its notice carries the category and tags of the post above (C7). A post removed takes its replies
 *     with it (F-9b0e5ccff8), through deleteBoardPost, where the operator's act is on the trail
 *     (F-19c95a291d). A post lives at most a year at a time (F-26f9607327). maxCost: a higher price than
 *     the writer accepts is refused (F-b74aa5bba3).
 *   v1.7.0 — 2026-11-21 — A post or reply by someone other than the board's keeper goes to the content
 *     risk marks' shared-write point; a post taken down as handled takes its marks with it.
 *   v1.6.0 — 2026-11-08 — The posting rule 'anyone' admits only a caller that may read the board
 *     (boardReadRefusal). It asked nothing before, so any signed-in caller that knew a shared board's
 *     id posted and replied to it without being able to read it. A public board's 'anyone' is unchanged.
 *   v1.5.0 — 2026-10-17 — An organism board (`organism:<id>`) takes posts and replies from whoever may
 *     read it (services/board-read-access.ts organismBoardAdmits), narrowed by posting 'owner'. The
 *     caller carries the session's `auth` for it (plan doc-mvcn6c7e4e5q, V3.5).
 *   v1.4.0 — 2026-10-16 — createBoardPost writes the charge, its ledger line, the provenance record and
 *     the post in one transaction (QA audit E6-03).
 *   v1.3.0 — 2026-10-08 — createBoardPost asks provenanceDeclarationRefusal before it debits the
 *     public-board price: a declaration the session may not make cost the author the price of a post
 *     that was never written. The caller carries the session's scopes into both provenance calls.
 *     createBoardReply answers the same refusal as a 403 result instead of throwing it.
 *   v1.2.0 — 2026-08-30 — The board's own rules (RFC §27) decide who posts, which categories a
 *     notice may carry, how long it lives by default and what it costs; updateBoardPost() takes a
 *     notice down as handled or moves its expiry.
 *   v1.1.0 — 2026-08-30 — A reply inherits its parent's expiry; it used to carry none and outlived
 *     the notice it answered.
 *   v1.0.0 — 2026-08-11 — Initial (August 2026 audit step 3, option B: shared service, gate inside).
 */
import { randomBytes, randomUUID } from 'node:crypto';
import type { AimeatConfig } from '../../config.js';
import type { Storage, BoardPostRecord, BoardRecord } from '../../storage/interface.js';
import { executeHooks } from '../hooks/hooks.js';
import { provenanceForWrite, provenanceDeclarationRefusal } from '../ai-provenance/provenance.js';
import { isSameOwner, ownerGhiiOf } from '../../utils/gaii.js';
import { appOfWrite } from '../app-record/app-space-identity.js';
import { contentRiskAfterWrite, contentRiskMessageText } from '../content/risk-intake.js';
import { dropPersonRiskEntry } from '../content-risk/risk-keys.js';
import { emitChange } from '../event-bus.js';
import { notifyBoardSubscribers } from './internal/subscribers.js';
import { boardOrganismAudience, organismBoardAdmits, boardReadRefusal } from '../boards-read/read-access.js';
import { keepsBoard, managesBoard, operatorActsOnBoard, wrotePost, type BoardSessionAuth } from '../boards-read/keeper.js';
import { knowsBoard } from '../boards-read/known-to.js';
import { postForReader } from '../boards-read/posts-page.js';
import { isOperatorCaller } from '../operator/override.js';
import { BOARD_RULE_LIMITS } from './write.js';
import { accountLimiter } from '../account/limits.js';
import { PACING_NAMES, pacingChangedCode } from '../morsel/pacing-names.js';
import { insufficientMorselsMessage } from '../../commerce/pacing-pack.js';

/** The bounds BoardPostSchema applies on the HTTP door, named here so both doors share them. */
export const BOARD_POST_LIMITS = {
    titleMax: 256,
    bodyMax: 200_000,
    categoryMax: 64,
    tagsMax: 20,
    tagMax: 64,
} as const;

export interface BoardPostCaller {
    /** The resolved identity that authors the post. */
    gaii: string;
    roles: string[];
    /** The session's own scopes, when the caller has them: a provenance declaration needs
     *  provenance:write there as well as on the grant. */
    scopes?: readonly string[];
    /** The session's auth: an organism board is decided on it (services/audience.ts), and an operator's
     *  act on another person's board. */
    auth?: BoardSessionAuth | null;
}

export interface BoardPostInput {
    boardId: string;
    title: string;
    body: string;
    category?: string;
    tags?: string[];
    ttlHours?: number;
    /** The most the caller accepts for this post, in morsels: the pacing amount they read. A higher one is refused. */
    maxTollMorsels?: number;
    /** The request named it by its old name, so a refusal names and codes it as that caller knows it. */
    limitUnderOldName?: boolean;
    declaredProvenanceId?: string;
    declaredProvenance?: Parameters<typeof provenanceForWrite>[1]['declared'];
    /** Which road this came down, for the provenance record. */
    pipeline: string;
}

export type BoardPostResult =
    | { ok: true; post: BoardPostRecord; charged: number }
    | { ok: false; status: number; code: string; message: string };

/** Default lifetime of a post when the caller names none: seven days, as the route has always used. */
export const DEFAULT_TTL_HOURS = 168;


/**
 * May this caller put text on this board? A post and a reply ask the same question.
 *
 * A private board is its owner's alone. On a shared or public board the board's own posting rule
 * decides, and its default is what the visibility always meant: a shared board takes posts from its
 * keeper, the keeper's other principals and the roster; a public one from anyone signed in. A
 * keeper may narrow either to 'owner' (an announcements board) or a public one to 'members'.
 * An organism board takes posts from whoever may read it; 'owner' narrows it to the keeper.
 *
 * 'anyone' means anyone who may READ the board (services/boards-read/read-access.ts boardReadRefusal).
 * On a public board that is every signed-in caller; on a shared board it is the keeper, the
 * keeper's other principals, the roster and a caller the consent layer admits. Until 2026-11-08
 * the 'anyone' rule asked nothing, so a caller that knew a shared board's id posted to a board it
 * could not read.
 */
async function boardPostAccessRefusal(
    deps: { storage: Storage; config: AimeatConfig },
    board: Pick<BoardRecord, 'id' | 'visibility' | 'ownerGaii' | 'allowedGaiis' | 'rules'>,
    caller: BoardPostCaller,
): Promise<{ ok: false; status: number; code: string; message: string } | null> {
    const { storage } = deps;
    if (boardOrganismAudience(board.visibility)) {
        if (!(await organismBoardAdmits(storage, board, caller.gaii, caller.auth))) {
            return { ok: false, status: 403, code: 'ACCESS_DENIED', message: 'This board is for the members of one organisation. Ask to join it to post here.' };
        }
        if (board.rules?.posting === 'owner' && !keepsBoard(board, caller.gaii)) {
            return { ok: false, status: 403, code: 'ACCESS_DENIED', message: 'Only the keeper of this board publishes on it. Ask the keeper if you have something for the board.' };
        }
        return null;
    }
    if (board.visibility === 'system' && !caller.roles.includes('operator')) {
        return { ok: false, status: 403, code: 'ACCESS_DENIED', message: 'Only operators can post to system boards' };
    }
    if (board.visibility === 'private' && !keepsBoard(board, caller.gaii)) {
        return { ok: false, status: 403, code: 'ACCESS_DENIED', message: 'Cannot post to this private board' };
    }
    if (board.visibility === 'shared' || board.visibility === 'public') {
        const posting = board.rules?.posting ?? (board.visibility === 'public' ? 'anyone' : 'members');
        const own = board.ownerGaii === caller.gaii || isSameOwner(board.ownerGaii, caller.gaii);
        if (posting === 'owner' && !own) {
            return { ok: false, status: 403, code: 'ACCESS_DENIED', message: 'Only the keeper of this board publishes on it. You can read it, reply is closed too; ask the keeper if you have something for the board.' };
        }
        if (posting === 'members' && !own && !board.allowedGaiis.includes(caller.gaii)) {
            return { ok: false, status: 403, code: 'ACCESS_DENIED', message: 'You are not invited to this board' };
        }
        if (posting === 'anyone' && !own) {
            const unreadable = await boardReadRefusal(deps, caller.gaii, board, caller.auth);
            if (unreadable) {
                return { ok: false, status: unreadable.status, code: unreadable.code, message: 'Anyone who can read this board may post on it, and you cannot read it. Ask its keeper to add you to the member list.' };
            }
        }
    }
    return null;
}

/** The morsels one post on this board takes from its author: the board's own amount, or the node's, plus the amount per kB. A board at 0 takes none. */
export function boardPostToll(board: Pick<BoardRecord, 'visibility' | 'rules'>, config: Pick<AimeatConfig, 'boardPostBaseCost' | 'boardPostCostPerKb'>, bodyLength: number): number {
    if (board.visibility !== 'public') return 0;
    const base = board.rules?.postCost ?? config.boardPostBaseCost;
    if (base === 0) return 0;
    return base + Math.ceil((bodyLength / 1000) * config.boardPostCostPerKb);
}

/**
 * Write one board post. The order is the route's order, and every step in it is a step the MCP tool
 * did not have.
 */
export async function createBoardPost(
    deps: { storage: Storage; config: AimeatConfig },
    caller: BoardPostCaller,
    input: BoardPostInput,
): Promise<BoardPostResult> {
    const { storage, config } = deps;

    const board = await storage.getBoard(input.boardId);
    if (!board || !(await knowsBoard(deps, board, caller, { denied: true }))) {
        return { ok: false, status: 404, code: 'NOT_FOUND', message: `Board not found: ${input.boardId}` };
    }

    // Shape, before anything is charged or written.
    const title = String(input.title ?? '').trim();
    const body = String(input.body ?? '');
    if (!title || title.length > BOARD_POST_LIMITS.titleMax) {
        return { ok: false, status: 400, code: 'VALIDATION_ERROR', message: `title must be 1-${BOARD_POST_LIMITS.titleMax} characters` };
    }
    if (!body || body.length > BOARD_POST_LIMITS.bodyMax) {
        return { ok: false, status: 400, code: 'VALIDATION_ERROR', message: `body must be 1-${BOARD_POST_LIMITS.bodyMax} characters` };
    }
    if (input.category && input.category.length > BOARD_POST_LIMITS.categoryMax) {
        return { ok: false, status: 400, code: 'VALIDATION_ERROR', message: `category must be at most ${BOARD_POST_LIMITS.categoryMax} characters` };
    }
    const tags = Array.isArray(input.tags) ? input.tags : [];
    if (tags.length > BOARD_POST_LIMITS.tagsMax || tags.some(t => String(t).length > BOARD_POST_LIMITS.tagMax)) {
        return { ok: false, status: 400, code: 'VALIDATION_ERROR', message: `at most ${BOARD_POST_LIMITS.tagsMax} tags of ${BOARD_POST_LIMITS.tagMax} characters` };
    }
    // A post lives at most as long as a board's own default may be (F-26f9607327).
    if (input.ttlHours !== undefined) {
        const refused = lifetimeRefusal(input.ttlHours);
        if (refused) return refused;
    }
    const limit = input.maxTollMorsels;
    const limitName = input.limitUnderOldName ? PACING_NAMES.postLimit.old[0] : PACING_NAMES.postLimit.name;
    if (limit !== undefined && !(Number.isFinite(limit) && limit >= 0)) {
        return { ok: false, status: 400, code: 'VALIDATION_ERROR', message: `${limitName} must be a number of morsels, 0 or more` };
    }
    // A board that names its categories takes a notice under one of them or under none.
    const allowedCategories = board.rules?.categories;
    if (input.category && allowedCategories?.length && !allowedCategories.includes(input.category)) {
        return { ok: false, status: 400, code: 'VALIDATION_ERROR', message: `This board files notices under ${allowedCategories.join(', ')}. Pick one of those as the category, or leave it out.` };
    }

    // An installed extension may refuse the post. Advisory on one surface is not a moderation rule.
    const hook = await executeHooks(config, storage, 'pre_board_post', { board_id: input.boardId, author_gaii: caller.gaii });
    if (!hook.allowed) {
        return { ok: false, status: 403, code: 'HOOK_REJECTED', message: hook.reason ?? 'Post denied by extension hook' };
    }

    // Who may post here — the same question a REPLY asks, which is why it is its own function.
    const denied = await boardPostAccessRefusal(deps, board, caller);
    if (denied) return denied;

    // The provenance refusal, BEFORE the pacing is debited (invariant 14). provenanceForWrite below
    // throws the same refusal; when that was the first place it was asked, the author paid for a post
    // that was never written.
    const provenanceRefused = await provenanceDeclarationRefusal(storage, {
        principal: caller.gaii, declaredId: input.declaredProvenanceId, declared: input.declaredProvenance,
        enabled: config.aiProvenance, scopes: caller.scopes,
    });
    if (provenanceRefused) {
        return { ok: false, status: 403, code: provenanceRefused.code, message: provenanceRefused.message };
    }

    // A public board takes morsels, scaled by length. This is the brake on the one surface everybody
    // reads, and it applied only to the HTTP door. The board's own amount, when its keeper set one,
    // replaces the node's base amount; a board at 0 takes none.
    const charged = boardPostToll(board, config, body.length);
    // The keeper may change the amount between the writer reading it and posting. A writer that says what
    // it accepts is not charged more; one that says nothing is paced at what holds (F-b74aa5bba3).
    if (limit !== undefined && charged > limit) {
        // A caller of the old name reads the sentence it knows too: a script may take the amount out of it.
        const message = input.limitUnderOldName
            ? `This post costs ${charged} morsels here now, and you accepted at most ${limit}. Nothing was posted or charged. Post again with ${limitName} ${charged} to accept the price.`
            : `This post takes ${charged} morsels of pacing here now, and you accepted at most ${limit}. Nothing was posted and no pacing was taken. Post again with ${limitName} ${charged} to accept it.`;
        return { ok: false, status: 409, code: pacingChangedCode(input.limitUnderOldName === true), message };
    }
    // The charge, its ledger line, the provenance record and the post in ONE transaction: written
    // apart, a failed post write after the debit charged the author for a post that was never stored
    // (QA audit E6-03). A provenance refusal thrown inside rolls the charge back too.
    const post = await storage.transaction(async () => {
        // Deleted since it was read above: nothing is charged and nothing is stored.
        if (!(await storage.holdBoard(input.boardId))) return 'no board' as const;
        if (charged > 0) {
            const debited = await storage.debitBalance(caller.gaii, charged);
            if (!debited) {
                return null;
            }
            await storage.addTransaction({
                id: `tx-${randomUUID()}`,
                gaii: caller.gaii,
                type: 'spent',
                amount: -charged,
                timestamp: new Date().toISOString(),
            });
        }

        // The hash covers title + body together, which is the unit a reader sees.
        const aiProvenanceId = await provenanceForWrite(storage, {
            principal: caller.gaii,
            scopes: caller.scopes,
            content: `${title}\n\n${body}`,
            declaredId: input.declaredProvenanceId,
            declared: input.declaredProvenance,
            pipeline: input.pipeline,
            surface: { visibility: board.visibility === 'public' ? 'public' : 'private', humanAudience: true },
            labelPolicy: config.aiLabelPublic,
            nodeId: config.nodeId,
            baseUrl: config.baseUrl,
            enabled: config.aiProvenance,
        });

        const writtenByApp = await appOfWrite(storage, config.nodeId);
        const hours = input.ttlHours ?? board.rules?.defaultTtlHours ?? DEFAULT_TTL_HOURS;
        return storage.createPost({
            id: `post-${randomBytes(8).toString('hex')}`,
            boardId: input.boardId,
            authorGaii: caller.gaii,
            title,
            body,
            category: input.category,
            tags,
            ttlExpiresAt: new Date(Date.now() + hours * 3600_000).toISOString(),
            reactions: {},
            createdAt: new Date().toISOString(),
            ...(aiProvenanceId ? { aiProvenanceId } : {}),
            ...(writtenByApp ? { writtenByApp } : {}),
        });
    });
    if (post === 'no board') return { ok: false, status: 404, code: 'NOT_FOUND', message: `Board not found: ${input.boardId}` };
    if (!post) {
        return { ok: false, status: 402, code: 'INSUFFICIENT_MORSELS', message: insufficientMorselsMessage(config, charged) };
    }
    // A shared write when someone other than the board's keeper posts: its content risk marks are
    // written beside it, off this call (content/risk-intake.ts decides whether it is a shared write).
    contentRiskAfterWrite(deps, { kind: 'board', owner: ownerGhiiOf(board.ownerGaii), boardId: input.boardId, id: post.id },
        { point: 'shared-write', writer: caller.gaii, text: contentRiskMessageText(post.title, post.body), ...(post.ttlExpiresAt ? { expiresAt: post.ttlExpiresAt } : {}) });

    // The two things that happen BESIDES the write, and both lived in the HTTP route so the tool
    // surface had neither. A board open in a browser listens on the 'boards' domain, so without the
    // event an agent's post did not appear until somebody reloaded; and a subscriber is an agent
    // that asked to be told precisely so it need not poll, so a post made through a tool call was
    // invisible to every one of them. Both belong to POSTING, not to the door it came through.
    emitChange('boards');
    notifyBoardSubscribers(deps, input.boardId, {
        id: post.id,
        authorGaii: caller.gaii,
        title: post.title,
        category: post.category,
        tags: post.tags ?? [],
    });

    return { ok: true, post, charged };
}

type PostRefusal = { ok: false; status: number; code: string; message: string; retryAfterSec?: number };

/** Why a post may not live `hours`, or null when it may. */
function lifetimeRefusal(hours: number): PostRefusal | null {
    if (Number.isFinite(hours) && hours > 0 && hours <= BOARD_RULE_LIMITS.ttlHoursMax) return null;
    return { ok: false, status: 400, code: 'VALIDATION_ERROR', message: `ttl_hours must be more than 0 and at most ${BOARD_RULE_LIMITS.ttlHoursMax} (a year). Extend the post later to keep it longer.` };
}

/**
 * A post this caller may change or remove: its author (with the person whose agent they are), whoever
 * manages the board (keeper.ts managesBoard), or an operator, whose `action` is then on the operator trail.
 */
async function ownPost(
    deps: { storage: Storage; config: AimeatConfig }, caller: BoardPostCaller,
    at: { boardId: string; postId: string }, action: string, refusal: string,
): Promise<{ ok: true; board: BoardRecord; post: BoardPostRecord } | PostRefusal> {
    const post = await deps.storage.getPost(at.boardId, at.postId);
    if (!post) return { ok: false, status: 404, code: 'NOT_FOUND', message: `Post not found: ${at.postId}` };
    const board = await deps.storage.getBoard(at.boardId);
    if (!board) return { ok: false, status: 404, code: 'NOT_FOUND', message: `Board not found: ${at.boardId}` };
    // Its author keeps their post on a board that closed; anyone else outside the board meets no post.
    if (!wrotePost(post, caller.gaii) && !(await knowsBoard(deps, board, caller))) {
        return { ok: false, status: 404, code: 'NOT_FOUND', message: `Post not found: ${at.postId}` };
    }
    if (deps.config.bindingDecisions && !wrotePost(post, caller.gaii) && !managesBoard(board, caller)
        && caller.auth?.sub && await isOperatorCaller(deps.storage, { ...caller.auth, sub: caller.auth.sub })) {
        return { ok: false, status: 400, code: 'REASON_REQUIRED', message: 'On this server an operator decides about somebody else\'s post with a reason its author reads: POST /v1/moderation/decisions, or aimeat_admin_content_decide, with type "board_post" and the post id.' };
    }
    if (!wrotePost(post, caller.gaii) && !managesBoard(board, caller)
        && !(await operatorActsOnBoard(deps, caller.auth, board, action))) {
        return { ok: false, status: 403, code: 'ACCESS_DENIED', message: refusal };
    }
    return { ok: true, board, post };
}

/** Remove a post with the replies under it, and the content risk marks of each (content-risk/risk-keys.ts; F-9b0e5ccff8). */
async function removePost(deps: { storage: Storage }, board: BoardRecord, postId: string): Promise<void> {
    const { storage } = deps;
    await storage.transaction(async () => {
        for (const id of await storage.deletePostThread(board.id, postId)) {
            await dropPersonRiskEntry(storage, ownerGhiiOf(board.ownerGaii), `board:${board.id}:${id}`);
        }
    });
    emitChange('boards');
}

/** Remove a post for a moderator of the node (services/content-review/kinds.ts), who has been admitted already. False: no such post. */
export async function removePostAsStaff(deps: { storage: Storage }, boardId: string, postId: string): Promise<boolean> {
    const board = await deps.storage.getBoard(boardId);
    if (!board || !(await deps.storage.getPost(boardId, postId))) return false;
    await removePost(deps, board, postId);
    return true;
}

/** Delete a post. Its author, the board's keeper or an operator may. */
export async function deleteBoardPost(
    deps: { storage: Storage; config: AimeatConfig }, caller: BoardPostCaller, input: { boardId: string; postId: string },
): Promise<{ ok: true; postId: string } | PostRefusal> {
    const found = await ownPost(deps, caller, input, 'post removed', 'Only the author or board owner can delete this post');
    if (!found.ok) return found;
    await removePost(deps, found.board, input.postId);
    return { ok: true, postId: input.postId };
}

export type BoardPostUpdateResult =
    | { ok: true; resolved: true; postId: string }
    | { ok: true; resolved: false; post: BoardPostRecord }
    | { ok: false; status: number; code: string; message: string };

/**
 * What happens to a notice after it is up: its author, or the board's keeper, takes it down as
 * handled (the bike is sold, the cat is home) or gives it more time. Taking it down is a delete:
 * a handled notice has nothing left to say, and the board does not keep an archive of it.
 */
export async function updateBoardPost(
    deps: { storage: Storage; config: AimeatConfig },
    caller: BoardPostCaller,
    input: { boardId: string; postId: string; ttlHours?: number; resolved?: boolean },
): Promise<BoardPostUpdateResult> {
    const { storage } = deps;
    // Asked before the operator's act is written to the trail: a call that changes nothing leaves no line.
    const hours = Number(input.ttlHours);
    if (input.resolved !== true) {
        if (!Number.isFinite(hours) || hours <= 0) {
            return { ok: false, status: 400, code: 'VALIDATION_ERROR', message: 'Provide ttl_hours to extend the notice, or resolved: true to take it down' };
        }
        const refused = lifetimeRefusal(hours);
        if (refused) return refused;
    }
    const found = await ownPost(deps, caller, input, input.resolved === true ? 'post removed' : 'post extended',
        'Only the author or the board keeper can change this notice. To answer it, reply instead.');
    if (!found.ok) return found;
    const { board, post } = found;

    if (input.resolved === true) {
        await removePost(deps, board, input.postId);
        return { ok: true, resolved: true, postId: input.postId };
    }
    const ttlExpiresAt = new Date(Date.now() + hours * 3600_000).toISOString();
    await storage.updatePostExpiry(input.boardId, input.postId, ttlExpiresAt);
    emitChange('boards');
    return { ok: true, resolved: false, post: { ...post, ttlExpiresAt } };
}

export type BoardReplyResult = { ok: true; reply: BoardPostRecord } | PostRefusal;

/** Replies one account writes in a minute, on every surface and board together. A person, or an agent
 *  answering a day's notices one by one, stays far under it; a loop does not. */
export const REPLIES_PER_MINUTE = 60;
const replyPace = accountLimiter('limit:board-reply', { windowMs: 60_000, max: REPLIES_PER_MINUTE }, (max, s) =>
    `This account has written ${max} replies in the last minute, which is the most one account may write. Try again in ${s} seconds.`);

/**
 * Reply to a post on a board.
 *
 * Two things were wrong with this being written out twice. Neither copy applied the board's ACCESS
 * rule — both checked only that the parent post exists — so a reply could land on a board the
 * replier may not post to, which the post path has always refused. And the MCP copy stamped the
 * provenance with `visibility: 'public'` unconditionally, so a reply on a PRIVATE board carried a
 * public-surface label; the HTTP copy read the board and got it right.
 *
 * The hash covers the BODY alone. The "Re: …" title is generated here, and hashing our own prefix
 * would describe bytes the author never wrote.
 */
export async function createBoardReply(
    deps: { storage: Storage; config: AimeatConfig },
    caller: BoardPostCaller,
    input: {
        boardId: string;
        postId: string;
        body: string;
        declaredProvenanceId?: string;
        declaredProvenance?: Parameters<typeof provenanceForWrite>[1]['declared'];
        pipeline: string;
    },
): Promise<BoardReplyResult> {
    const { storage, config } = deps;

    const parent = await storage.getPost(input.boardId, input.postId);
    if (!parent) return { ok: false, status: 404, code: 'NOT_FOUND', message: 'Post not found' };

    const board = await storage.getBoard(input.boardId);
    if (!board) return { ok: false, status: 404, code: 'NOT_FOUND', message: `Board not found: ${input.boardId}` };
    if (!(await knowsBoard(deps, board, caller, { denied: true }))) return { ok: false, status: 404, code: 'NOT_FOUND', message: 'Post not found' };

    // A reply is a post. Who may post here is the same question, and neither door was asking it.
    const denied = await boardPostAccessRefusal(deps, board, caller);
    if (denied) return denied;
    // It answers a post its writer may read: one that flags have hidden, or that the board's
    // classification keeps from them, takes no reply from them either (F-353e343968).
    const above = await postForReader(deps, { viewer: caller.gaii, auth: caller.auth }, board, input.postId);
    if ('missing' in above) return { ok: false, status: 404, code: 'NOT_FOUND', message: 'Post not found' };
    if ('refusal' in above) return { ok: false, ...above.refusal };

    const body = String(input.body ?? '');
    if (!body || body.length > BOARD_POST_LIMITS.bodyMax) {
        return { ok: false, status: 400, code: 'VALIDATION_ERROR', message: `body must be 1-${BOARD_POST_LIMITS.bodyMax} characters` };
    }
    // Counted per account after the shape, so a reply that was never one is not counted (F-b4ba54b93d).
    const turn = await replyPace(caller.gaii);
    if (!turn.ok) return { ok: false, status: 429, code: turn.code, message: turn.message, retryAfterSec: turn.retryAfterSec };

    // The same hook a post asks, with the post it answers: a moderation action that refuses posts
    // refuses replies too (F-6f00d84816). `reply_to` is absent on a post.
    const hookResult = await executeHooks(config, storage, 'pre_board_post', {
        board_id: input.boardId, author_gaii: caller.gaii, reply_to: input.postId,
    });
    if (!hookResult.allowed) {
        return { ok: false, status: 403, code: 'HOOK_REJECTED', message: hookResult.reason || 'Reply blocked by hook' };
    }
    // Answered as a refusal rather than thrown, so the REST route says 403 instead of 500.
    const provenanceRefused = await provenanceDeclarationRefusal(storage, {
        principal: caller.gaii, declaredId: input.declaredProvenanceId, declared: input.declaredProvenance,
        enabled: config.aiProvenance, scopes: caller.scopes,
    });
    if (provenanceRefused) {
        return { ok: false, status: 403, code: provenanceRefused.code, message: provenanceRefused.message };
    }

    const aiProvenanceId = await provenanceForWrite(storage, {
        principal: caller.gaii,
        scopes: caller.scopes,
        content: body,
        declaredId: input.declaredProvenanceId,
        declared: input.declaredProvenance,
        pipeline: input.pipeline,
        surface: { visibility: board.visibility === 'public' ? 'public' : 'private', humanAudience: true },
        labelPolicy: config.aiLabelPublic,
        nodeId: config.nodeId,
        baseUrl: config.baseUrl,
        enabled: config.aiProvenance,
    });

    // A reply lives as long as the notice it answers. Until 2026-08-30 it carried no expiry at all,
    // so replies outlived their parents and the TTL sweep never reached them.
    const writtenByApp = await appOfWrite(storage, config.nodeId);
    const reply = await storage.createReply({
        id: `reply-${randomBytes(8).toString('hex')}`,
        boardId: input.boardId,
        authorGaii: caller.gaii,
        title: `Re: ${parent.title}`.slice(0, BOARD_POST_LIMITS.titleMax),
        body,
        tags: [],
        reactions: {},
        replyTo: input.postId,
        ...(parent.ttlExpiresAt ? { ttlExpiresAt: parent.ttlExpiresAt } : {}),
        createdAt: new Date().toISOString(),
        ...(aiProvenanceId ? { aiProvenanceId } : {}),
        ...(writtenByApp ? { writtenByApp } : {}),
    });
    // Deleted since it was read above.
    if (!reply) return { ok: false, status: 404, code: 'NOT_FOUND', message: 'Post not found' };
    contentRiskAfterWrite(deps, { kind: 'board', owner: ownerGhiiOf(board.ownerGaii), boardId: input.boardId, id: reply.id },
        { point: 'shared-write', writer: caller.gaii, text: contentRiskMessageText(reply.title, reply.body), ...(reply.ttlExpiresAt ? { expiresAt: reply.ttlExpiresAt } : {}) });

    emitChange('boards');
    // A follower's filters read the notice the reply is under; the stored reply carries neither (C7).
    notifyBoardSubscribers(deps, input.boardId, {
        id: reply.id, authorGaii: caller.gaii, title: reply.title, category: parent.category, tags: parent.tags,
    });
    return { ok: true, reply };
}
