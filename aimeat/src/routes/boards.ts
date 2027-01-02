/**
 * @file src/routes/boards.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Public message-board API — create boards, post/reply/react, subscribe, and read with
 *   consent + moderation enforcement. New posts fan out to subscriber callback URLs via SSRF-safe
 *   fetch, and system/public boards are operator-gated.
 *
 * @structure
 *   - boardsRouter(config, storage): mounts the /v1/boards/* routes
 *   - POST /v1/boards + posts/reactions/replies/subscribe: create + interact (scope/role gated)
 *   - resolve(): identity resolution via resolveIdentity for owner-scoped writes
 *
 * @version-history
 *   2027-01-02 — A post says which app wrote it (`written_by_app`), to its author's own account.
 *   2027-01-02 — A post's limit is `max_toll_morsels`; `max_cost` is taken for one release (Core PACE-11).
 *   2026-12-28 — The read of one post and of its replies answer a person's own reply under a withheld post,
 *     with `parent_removed` (security review portion 85, C-8).
 *   2026-12-25 — GET /subscribers answers a board the caller has no relation to as a missing one
 *     (services/boards-read/known-to.ts; consumer accounts phase 1, row 7).
 *   2026-12-24 -- GET /v1/boards gives a board's reader list (allowed_gaiis) to its keeper's person and
 *     what acts for them, to those on it and to the operator (security review, item 32.5; Jouni, 2026-12-24).
 *   2026-12-24 -- PATCH visibility runs setBoardVisibilityAs: any agent of the board's owner holding
 *     social:write changes it (security review, item 32.6; Jouni, 2026-12-24).
 *   2026-12-22 — Security review portion 32. One post and the replies are read through posts-page.ts with
 *     the content risk marks; the replies come in pages. A closed board asks an app or agent social:read.
 *     Deleting a post, visibility and subscribers admit the person whose agent keeps the board, and a
 *     post's delete also the operator, on the trail. allowed_gaiis goes to the board's keeper, the
 *     people on it and the operator. POST posts takes the most morsels the writer accepts.
 *   2026-12-14 — GET /v1/boards/:id/posts answers 404 NOT_FOUND for a board that does not exist, as POST
 *     to it and aimeat_board_read do; it answered an empty page.
 *   2026-11-21 — A deleted post's content risk marks go with it (services/content-risk/risk-keys.ts); GET
 *     /v1/boards/:id/posts carries each post's content_risk to an AI reader (services/content/risk-read.ts).
 *   2026-11-14 — PATCH /v1/boards/:boardId/members passes its caller object (callerOf) to setBoardMembersAs.
 *   2026-11-14 — PATCH /v1/boards/:boardId/members calls services/boards/board-members.ts, which
 *     aimeat_board_members calls too: an agent of the board's owner holding social:members changes the
 *     reader list here as well (developer approval 2026-11-14).
 *   2026-11-13 — GET /v1/boards asks services/boards/board-list.ts and PATCH /v1/boards/:boardId/rules
 *     services/boards/board-rules.ts, which the MCP board tools call too; the answers are unchanged
 *     (structure programme 2026-11, unit 2b).
 *   2026-11-13 — GET /v1/boards/:boardId/posts reads the board, its gate and the page through
 *     services/boards-read/posts-page.ts, which aimeat_board_read calls too; the answers are unchanged
 *     (structure programme 2026-11, unit 2b).
 *   2026-10-21 — The board list and the three read routes ask isAnonymousPrincipal: the minted anonymous
 *     token carries no anonymous claim, so it was handed the member roster (owner_gaii, allowed_gaiis)
 *     and a 403 in place of the 401 (secaudit 2026-10, anonymous-claim-not-signed).
 *   v1.13.0 — 2026-10-18 — The posts, a post and its replies pass the caller's classification reader
 *     with the board's classification (classifiedBoardPosts; plan doc-mvdipuyqraas, L1.3): a board
 *     hidden from AI reads as empty to an AI, a post of it as absent.
 *   v1.12.0 — 2026-10-18 — POST /v1/boards and PATCH /v1/boards/:boardId/visibility ask the publish
 *     gate: a public board by an agent without publish:public is made private (or keeps its level)
 *     and the answer is 202 with `publish_request` (plan doc-mvcn6c7e4e5q, V4). The visibility
 *     change moved to services/board-visibility.ts unchanged, which the approval runs too.
 *   v1.11.0 — 2026-10-17 — A board at `organism:<id>` (plan doc-mvcn6c7e4e5q, V3.5): POST and PATCH
 *     visibility take it when the caller is an active member (else 400 NOT_ORGANISM_MEMBER, nothing
 *     written) and never federate it; GET /v1/boards lists it to members only; the posts, the single
 *     post and the replies ask boardReadRefusal with the session's auth. The single post read had its
 *     own copy of the read rule, and now asks the shared one.
 *   v1.10.0 — 2026-10-08 — POST /v1/boards/:boardId/posts and the replies route take ai_provenance
 *     and ai_provenance_id, as aimeat_board_post and aimeat_board_reply do, carry the session's
 *     scopes, and name the record in the answer (aiprov D5). A declaration the caller may not make
 *     is 403 SCOPE_DENIED, refused before a public board's price is charged.
 *   v1.9.1 — 2026-10-05 — The account holder in person is asked with isOwnerInPerson (utils/gaii.ts; secaudit 2026-10, C4).
 *   v1.9.0 — 2026-10-05 — Operator checks ask isOperatorCaller/operatorOverride: the operator's agent holding operator:admin passes as on MCP, and a pass in another person's account writes the operator trail (secaudit 2026-10, C2).
 *   v1.8.2 — 2026-09-26 — The board's owner in the members door comes from localAccountName, so a board
 *     a visitor from another node owns is never the local namesake's (secaudit 2026-09, F-1).
 *   v1.8.1 — 2026-09-24 — The federated test is isForeignPrincipal(), the one question (secaudit 2026-09, F-1).
 *   v1.8.0 — 2026-09-12 — GET /v1/boards says how many live notices each board carries and when the
 *     newest was written (storage.boardPostCounts, one grouped query for the listing). A listing is
 *     asked first which of its boards is alive, and answering it needed one request per board.
 *   v1.7.0 — 2026-09-06 — A REACTION CAN BE TAKEN BACK. DELETE /v1/boards/:b/posts/:p/react
 *     removes the caller's own mark and drops the emoji when nobody is left on it; 404 when there
 *     was nothing to remove, so an undo is never a quiet no-op. Nothing could withdraw a reaction
 *     before: add was written, remove was not, on the route, the service, both storage providers
 *     and all three tool surfaces — so a heart given by a mis-tap was permanent for everyone on
 *     this node. aimeat_board_react gained `remove`; the connector and the CLI dispatch were also
 *     sending the body key `emoji` where the schema says `reaction`, which had been failing every
 *     reaction made through those two surfaces.
 *   v1.6.0 — 2026-09-06 — A PERSON INSIDE AN APP MAY REACT. post, react, replies and subscribe
 *     asked for requireRole('agent'), which an app grant (role 'app') satisfies no more than an
 *     agent satisfies 'ecosystem' — so every reaction, reply and post from every hosted app was
 *     refused with "Role \"agent\" required", whoever was signed in. They now take
 *     requireExternalPrincipal(), the same widening memory's CRUD already carries, and the
 *     requireScope('social:*') beside each one is unchanged: the owner-approved scope is the
 *     fence, and an app granted memory:read alone is still refused at the same door
 *     (e2e-app-grants). Board CREATE, delete, rules and visibility stay agent/owner: those are
 *     governance, not the person's own interaction with a board they are reading.
 *   v1.5.0 — 2026-08-30 — The board's own rules: PATCH /v1/boards/:id/rules (keeper), rules on the
 *     board in every listing; PATCH /v1/boards/:id/posts/:postId takes a notice down as handled or
 *     moves its expiry; each posts listing carries `authors` (notices, thanks, since) and a single
 *     post its `author`, so a reader can see whom to trust; GET /posts/:postId/replies lists the
 *     replies under a notice (listPosts leaves them out, and nothing listed them), and each listed
 *     post says how many it has.
 *   v1.4.0 — 2026-08-30 — Boards reinstated as Core (RFC §27). A post flags have hidden is left out
 *     of the listing and refused on its own URL to everyone but its author and the board's owner
 *     (services/board-moderation.ts; the threshold was computed twice and enforced nowhere); the
 *     page cursor is the last post of the page as fetched, not as filtered; the anonymous-mode
 *     shared identity is not a principal on the post reads, as it already was not on GET /v1/boards.
 *   v1.3.0 — 2026-08-11 — GET /v1/boards/:boardId/posts/new?otk= is gone. RFC v4.0 deprecates
 *     one-time keys, and this door was a second implementation of posting that called
 *     storage.createPost directly: no board access check, so an OTK holder could post to a board
 *     they may not write to, no public-board price, no pre_board_post hook, no provenance stamp, no
 *     change event and no subscriber fan-out. It also ran outside the keyedBrowseEnabled flag the
 *     deprecation put the feature behind. POST /v1/boards/:boardId/posts is the remaining door.
 *   v1.2.0 — 2026-08-11 — August 2026 audit step 8. Create, subscribe, react, member roster and
 *     delete go through services/board-write.ts, which the MCP tools now call as well. Each of the
 *     five was written out here and again in src/mcp/boards.ts, and the copies had drifted: the
 *     tool's operator rule named public boards but not system ones, nothing bounded a board name or
 *     a reaction over MCP, federate was never set there, and a roster call carrying neither add nor
 *     remove reported success while changing nothing.
 *   v1.1.0 — 2026-08-01 — TARGET-058 Phase 9 step 0. The REST post/reply writes are stamped, the same
 *     act the MCP tools have been stamping since Phase 4. Leaving one door stamped and the other not
 *     would mean a post's label depended on which client wrote it, which is the sort of split a
 *     reader can neither see nor account for. These routes take no declaration — an agent that wants
 *     to state how content was made uses the MCP tool's `ai_provenance`, which is scope-gated — so
 *     what lands here is the node's own observation, with everything it did not witness `unstated`.
 *   Post body limit 500 → 200 000 — 2026-07-30 — 500 characters is a sentence, not a post.
 *   v1.0.0 — 2026-07-13 — Header added; file pre-dates header standard
 */
import { Router, type Request, type Response } from 'express';
import type { AimeatConfig } from '../config.js';
import type { Storage, BoardPostRecord, BoardRecord } from '../storage/interface.js';
import { requireAuth, requireRole, requireScope, requireExternalPrincipal } from '../auth/middleware.js';
import { success, error } from '../middleware/envelope.js';
import { isAnonymousPrincipal } from '../auth/anonymous-principal.js';
import { BoardCreateSchema, BoardPostSchema, BoardPostUpdateSchema, BoardReactionSchema, BoardReplySchema, validateBody } from '../models/schemas.js';
import { emitChange } from '../services/event-bus.js';
import { createBoardPost, createBoardReply, deleteBoardPost, updateBoardPost } from '../services/boards/post.js';
import { boardPostForReader, boardPostsPage, boardRepliesPage, writtenByAppFor } from '../services/boards-read/posts-page.js';
import { boardsVisibleTo } from '../services/boards/board-list.js';
import { setBoardRulesAs } from '../services/boards/board-rules.js';
import { setBoardMembersAs } from '../services/boards/board-members.js';
import { boardListReader, keepsBoard, operatorActsOnBoard } from '../services/boards-read/keeper.js';
import { knowsBoard } from '../services/boards-read/known-to.js';
import { boardSubscriptionsOf, callbackStopped, subscribeToBoard } from '../services/boards/subscriptions.js';
import {
  createBoard, reactToBoardPost, unreactToBoardPost, deleteBoardById, boardRulesBlock,
} from '../services/boards/write.js';
import { setBoardVisibilityAs } from '../services/boards/visibility.js';
import { denyScope403 } from '../auth/deny.js';
import { callerOf } from '../middleware/caller.js';
import { rolesWithOperator } from '../services/operator/override.js';
import { resolveIdentity } from '../utils/gaii.js';
import { riskForRead, boardRiskItems, withRisk } from '../services/content/risk-read.js';
import {
  loadServedProvenance, loadServedProvenanceMany, provenanceItemBlock, setProvenanceHeaders,
} from '../services/ai/provenance-marks.js';
import { toDeclaredProvenance } from '../services/ai/provenance-input.js';
import { PACING_NAMES, takeAmount } from '../services/morsel/pacing-names.js';

export function boardsRouter(config: AimeatConfig, storage: Storage): Router {
  const router = Router();
  const resolve = (req: Express.Request) => resolveIdentity(req.auth!, config.nodeId);
  /** The record a post or reply carries, named in the answer: the writer's own, in full. */
  const writtenProvenance = async (id: string | undefined) => (id
    ? { ai_provenance_id: id, ...provenanceItemBlock(await loadServedProvenance(storage, config, id, { full: true })) }
    : {});

  /** Who a read is asked about. The shared anonymous identity is not a principal here. */
  const readerOf = (req: Request): string | undefined =>
    ((req.auth && !isAnonymousPrincipal(req.auth)) ? resolveIdentity(req.auth, config.nodeId) : undefined);
  const textQuery = (value: unknown): string | undefined => (typeof value === 'string' && value ? value : undefined);
  /** The content risk marks of the posts read, for a reader that is not the person in person. */
  const riskOf = async (req: Request, gaii: string | undefined, board: BoardRecord, posts: BoardPostRecord[]) => (gaii
    ? riskForRead({ storage, config }, callerOf(req, config.nodeId, storage), boardRiskItems(board, posts))
    : { items: posts.map(() => null), warning: null });
  /** A refusal as its service gave it. A missing permission names where the person allows it. */
  const refuse = (req: Request, res: Response, out: { status: number; code: string; message: string; scopeNeeded?: string[]; retryAfterSec?: number }): void => {
    if (out.scopeNeeded) {
      denyScope403(req, res, out.scopeNeeded, out.message);
      return;
    }
    if (out.retryAfterSec !== undefined) res.setHeader('Retry-After', out.retryAfterSec);
    res.status(out.status).json(error(config.nodeId, out.code, out.message));
  };

  // POST /v1/boards — create a board (agent auth; system boards require operator)
  router.post('/v1/boards', requireAuth(), requireRole('agent'), requireScope('social:write'), validateBody(BoardCreateSchema, config.nodeId), async (req, res) => {
    // services/boards/write.ts — the same create aimeat_board_create makes. The operator rule, the
    // record and the change event were written out here and again on the tool, and the tool's copy
    // reserved public boards to operators while leaving system boards out of the sentence.
    const { name, visibility, allowed_gaiis, description, federate, rules } = req.body ?? {};
    const out = await createBoard({ storage, config }, {
      gaii: resolve(req),
      roles: await rolesWithOperator(storage, req.auth),
      auth: req.auth,
    }, {
      name, visibility, description, allowedGaiis: allowed_gaiis, federate, rules,
      // A public board asks the node's publish gate (plan doc-mvcn6c7e4e5q, V4).
      publishGate: { caller: callerOf(req, config.nodeId, storage), ...(req.auth?.app ? { app: req.auth.app } : {}) },
    });
    if (!out.ok) {
      res.status(out.status).json(error(config.nodeId, out.code, out.message));
      return;
    }
    const board = out.board;

    // 202 when the board was made private and making it public waits for the owner.
    res.status(out.publishRequest ? 202 : 201).json(success(config.nodeId, {
      id: board.id,
      name: board.name,
      visibility: board.visibility,
      federate: board.federate ?? false,
      rules: boardRulesBlock(board),
      created_at: board.createdAt,
      ...(out.publishRequest ? { publish_request: out.publishRequest } : {}),
      ...(out.warnings ? { warnings: out.warnings } : {}),
    }, [
      { description: 'Post to this board', method: 'POST', url: `/v1/boards/${board.id}/posts` },
      { description: 'View posts', method: 'GET', url: `/v1/boards/${board.id}/posts` },
    ]));
  });

  // GET /v1/boards — list boards (public boards no auth, private/shared need auth)
  router.get('/v1/boards', async (req, res) => {
    // The shared anonymous identity (global optionalAuth in anonymous mode) is NOT a real
    // principal — treat it as anonymous so the owner_gaii/allowed_gaiis (board member roster)
    // fields below are never handed to the anon internet.
    const gaii = readerOf(req);

    // Which boards this caller sees is services/boards/board-list.ts, which aimeat_board_list asks
    // too: an organism board by membership, every other level from the record alone.
    const visible = await boardsVisibleTo({ storage, config }, { gaii, auth: req.auth });

    // Whether anyone has ever used a board is the first thing a listing is asked, and answering it
    // per board meant one request each — 57 of them on this installation. One grouped query.
    const counts = await storage.boardPostCounts(visible.map(b => b.id));
    // Who is given a board's reader list; for everybody else the field is not in the answer (keeper.ts).
    const readerListOf = await boardListReader(storage, { gaii, auth: req.auth });

    res.json(success(config.nodeId, {
      boards: visible.map(b => ({
        id: b.id,
        name: b.name,
        description: b.description,
        visibility: b.visibility,
        semantic: b.semantic,
        federate: b.federate ?? false,
        rules: boardRulesBlock(b),
        created_at: b.createdAt,
        posts: counts[b.id]?.posts ?? 0,
        ...(counts[b.id]?.lastAt ? { last_post_at: counts[b.id].lastAt } : {}),
        ...(gaii ? { owner_gaii: b.ownerGaii, allowed_gaiis: readerListOf(b) } : {}),
      })),
      total: visible.length,
    }));
  });

  // PATCH /v1/boards/:boardId/rules — the board's own rules (keeper only)
  router.patch('/v1/boards/:boardId/rules', requireAuth(), requireRole('agent'), requireScope('social:write'), async (req, res) => {
    const boardId = req.params.boardId as string;
    // The board read, the keeper rule and the write are services/boards/board-rules.ts, which
    // aimeat_board_rules_set calls too.
    const out = await setBoardRulesAs({ storage, config }, { gaii: resolve(req), auth: req.auth }, boardId, (req.body ?? {}).rules ?? null);
    if (!out.ok) {
      res.status(out.status).json(error(config.nodeId, out.code, out.message));
      return;
    }
    res.json(success(config.nodeId, { id: out.board.id, rules: boardRulesBlock(out.board) }));
  });

  // PATCH /v1/boards/:boardId/posts/:postId — take a notice down as handled, or give it more time
  router.patch('/v1/boards/:boardId/posts/:postId', requireAuth(), requireRole('agent'), requireScope('social:write'), validateBody(BoardPostUpdateSchema, config.nodeId), async (req, res) => {
    const { ttl_hours, resolved } = req.body ?? {};
    const out = await updateBoardPost({ storage, config }, {
      gaii: resolve(req),
      roles: await rolesWithOperator(storage, req.auth),
      auth: req.auth,
    }, { boardId: req.params.boardId as string, postId: req.params.postId as string, ttlHours: ttl_hours, resolved });
    if (!out.ok) {
      res.status(out.status).json(error(config.nodeId, out.code, out.message));
      return;
    }
    if (out.resolved) {
      res.json(success(config.nodeId, { resolved: true, post_id: out.postId }));
      return;
    }
    res.json(success(config.nodeId, { id: out.post.id, board_id: out.post.boardId, ttl_expires_at: out.post.ttlExpiresAt }));
  });

  // PATCH /v1/boards/:boardId/visibility — update board visibility (owner only)
  //
  // `social:write` because this is a write and POST /v1/boards beside it has always said so, and the
  // public-board ceiling below because a limit enforced only where a board is BORN is not a limit:
  // ten private boards flipped to public got past a maximum of ten.
  router.patch('/v1/boards/:boardId/visibility', requireAuth(), requireRole('agent'), requireScope('social:write'), async (req, res) => {
    const boardId = req.params.boardId as string;
    // The board read, who may change it, the level, the organisation and federation rules, the
    // public-board ceiling and the publish gate live in services/boards/visibility.ts, which
    // aimeat_board_rules_set and an approved publish request run too.
    const { visibility: requested, federate } = req.body ?? {};
    const out = await setBoardVisibilityAs({ storage, config }, { gaii: resolve(req), roles: await rolesWithOperator(storage, req.auth), auth: req.auth }, boardId, {
      visibility: requested, federate,
      publishGate: { caller: callerOf(req, config.nodeId, storage), ...(req.auth?.app ? { app: req.auth.app } : {}) },
    });
    if (!out.ok) {
      res.status(out.status).json(error(config.nodeId, out.code, out.message));
      return;
    }
    // 202 when the board kept its level and making it public waits for the owner.
    res.status(out.publishRequest ? 202 : 200).json(success(config.nodeId, {
      id: out.board.id, visibility: out.board.visibility, federate: out.board.federate ?? false,
      ...(out.publishRequest ? { publish_request: out.publishRequest } : {}),
      ...(out.warnings ? { warnings: out.warnings } : {}),
    }));
  });

  // ── Update board members ───────────────────────────────
  router.patch('/v1/boards/:boardId/members', requireAuth(), async (req, res) => {
    const boardId = req.params.boardId as string;
    // The board read, who may change its readers (the owner or the operator in person, or an agent of
    // the owner holding social:members; never a visitor from another node, whose owner NAME could
    // match a local account) and the roster write: services/boards/board-members.ts, which
    // aimeat_board_members calls too (developer approval 2026-11-14).
    const { add, remove } = req.body ?? {};
    const out = await setBoardMembersAs({ storage, config }, callerOf(req, config.nodeId, storage), boardId, { add, remove });
    if (!out.ok) {
      res.status(out.status).json(error(config.nodeId, out.code, out.message));
      return;
    }

    res.json(success(config.nodeId, {
      board_id: out.board.id,
      allowed_gaiis: out.board.allowedGaiis,
    }));
  });

  // GET /v1/boards/subscriptions — list agent's own subscriptions
  // Must be registered before :boardId routes to avoid matching "subscriptions" as a boardId
  // Reading which boards I follow is my own read, not board governance.
  router.get('/v1/boards/subscriptions', requireAuth(), requireExternalPrincipal(), requireScope('social:read'), async (req, res) => {
    // A board the caller may no longer read comes without its name and text; `app` names the app that
    // made the subscription, and `callback_paused` an address the node stopped calling
    // (services/boards/subscriptions.ts).
    const held = await boardSubscriptionsOf({ storage, config }, { gaii: resolve(req), roles: await rolesWithOperator(storage, req.auth), auth: req.auth });
    const enriched = held.map(({ sub: s, board, app }) => ({
      id: s.id,
      board_id: s.boardId,
      name: board?.name ?? s.boardId,
      description: board?.description ?? '',
      visibility: board?.visibility ?? 'private',
      callback_url: s.callbackUrl,
      ...(callbackStopped(s) ? { callback_paused: true } : {}),
      ...(app ? { app } : {}),
      filters: s.filters,
      created_at: s.createdAt,
    }));
    res.json(success(config.nodeId, {
      subscriptions: enriched,
      total: enriched.length,
    }));
  });

  // POST /v1/boards/:boardId/posts — post to a board (any scoped principal: agent, GEAI or app)
  router.post('/v1/boards/:boardId/posts', requireAuth(), requireExternalPrincipal(), requireScope('social:write'), validateBody(BoardPostSchema, config.nodeId), async (req, res) => {
    // The whole post — access, the extension hook, the public-board pacing, the provenance stamp, the
    // record, the SSE event and the subscriber fan-out — is services/boards/post.ts, which
    // aimeat_board_post also calls. It used to be written out here, and the tool surface then had a
    // thinner copy of it: no board load at all, so no access check, no pacing and no hook. The event
    // and the subscriber notification were the last two pieces still living only on this door.
    const { title, body, category, tags, ttl_hours, ai_provenance, ai_provenance_id } = req.body ?? {};
    const limit = takeAmount(req.body ?? {}, PACING_NAMES.postLimit);
    if (!limit.ok) {
      res.status(limit.status).json(error(config.nodeId, limit.code, limit.message));
      return;
    }
    const out = await createBoardPost({ storage, config }, {
      gaii: resolve(req),
      roles: await rolesWithOperator(storage, req.auth),
      auth: req.auth,
      scopes: req.auth!.scopes ?? [],
    }, {
      boardId: req.params.boardId as string,
      title, body, category, tags, ttlHours: ttl_hours,
      maxTollMorsels: limit.value as number | undefined, limitUnderOldName: limit.used !== PACING_NAMES.postLimit.name,
      // How the post was made, as aimeat_board_post takes it (aiprov D5). The service refuses a
      // declaration the caller may not make before it charges the board's price.
      declaredProvenanceId: ai_provenance_id,
      declaredProvenance: toDeclaredProvenance(ai_provenance),
      pipeline: 'rest.board_post',
    });
    if (!out.ok) {
      res.status(out.status).json(error(config.nodeId, out.code, out.message));
      return;
    }
    const post = out.post;
    res.status(201).json(success(config.nodeId, {
      id: post.id,
      board_id: post.boardId,
      title: post.title,
      category: post.category,
      ttl_expires_at: post.ttlExpiresAt,
      created_at: post.createdAt,
      ...(await writtenProvenance(post.aiProvenanceId)),
    }, [
      { description: 'View this post', method: 'GET', url: `/v1/boards/${post.boardId}/posts` },
    ]));
  });
  router.get('/v1/boards/:boardId/posts', async (req, res) => {
    const boardId = req.params.boardId as string;
    // The anonymous-mode shared identity is not a principal here, the same rule GET /v1/boards
    // applies: with it, a private board answered 403 instead of 401 and consent was consulted on
    // behalf of a pseudo-identity.
    const gaii = readerOf(req);

    // The board read, who may read it (services/boards-read/read-access.ts), the page and its limit, the
    // flags and the classification are services/boards-read/posts-page.ts, which aimeat_board_read calls too.
    // A page is `limit` live posts; the cursor for the next page is the last of them, cut before the flags.
    const read = await boardPostsPage({ storage, config }, { reader: gaii, viewer: gaii, auth: req.auth }, boardId,
      { category: textQuery(req.query.category), cursor: textQuery(req.query.cursor), limit: req.query.limit });
    if ('missing' in read) {
      // A board that does not exist is named, as POST to its posts and aimeat_board_read name it. It
      // answered an empty page, which a caller read as a quiet board (CLI/MCP parity suite, 2026-12-14).
      res.status(404).json(error(config.nodeId, 'NOT_FOUND', `Board not found: ${boardId}`));
      return;
    }
    if ('refusal' in read) {
      refuse(req, res, read.refusal);
      return;
    }
    const { posts } = read;
    // Who the posters are, for the reader deciding whom to trust: notices published, thanks received,
    // since when. One grouped query for the page's distinct authors.
    const authors = await storage.boardAuthorStanding([...new Set(posts.map(p => p.authorGaii))]);
    const replyCounts = await storage.replyCounts(boardId, posts.map(p => p.id));

    // TARGET-058: how each post was made, in ONE query for the page. The caller has already passed
    // the board read gate above, which is the authorization argument — provenance travels with the
    // content it describes. A page of human-written posts costs an empty map.
    const provById = await loadServedProvenanceMany(storage, config, posts.map(p => p.aiProvenanceId));
    // The content risk marks travel with each post to an AI reader (a credential that is not the person
    // in person); a held post's words are left out (services/content/risk-read.ts).
    const rr = await riskOf(req, gaii, read.board, posts);

    res.json(success(config.nodeId, {
      ...(rr.warning ? { content_risk_warning: rr.warning } : {}),
      posts: posts.map((p, i) => withRisk({
        id: p.id,
        author_gaii: p.authorGaii,
        ...writtenByAppFor(gaii, p),
        title: p.title,
        body: p.body,
        category: p.category,
        tags: p.tags,
        reactions: p.reactions,
        replies: replyCounts[p.id] ?? 0,
        semantic: p.semantic,
        ttl_expires_at: p.ttlExpiresAt,
        created_at: p.createdAt,
        ...provenanceItemBlock(p.aiProvenanceId ? provById.get(p.aiProvenanceId) : undefined),
      } as Record<string, unknown>, rr.items[i] ?? null, ['title', 'body'])),
      total: posts.length,
      cursor: read.cursor,
      authors,
    }));
  });

  // GET /v1/boards/:boardId/posts/:postId — read single post (Tier 0 for public)
  router.get('/v1/boards/:boardId/posts/:postId', async (req, res) => {
    const boardId = req.params.boardId as string;
    const postId = req.params.postId as string;
    // The same steps as the posts listing (services/boards-read/posts-page.ts): the board's read rule, the
    // classification and the flags, asked of the post and of the posts it answers.
    const gaii = readerOf(req);
    const read = await boardPostForReader({ storage, config }, { reader: gaii, viewer: gaii, auth: req.auth }, boardId, postId);
    if ('missing' in read) {
      res.status(404).json(error(config.nodeId, 'NOT_FOUND', read.missing === 'board' ? `Board not found: ${boardId}` : `Post not found: ${postId}`));
      return;
    }
    if ('refusal' in read) {
      refuse(req, res, read.refusal);
      return;
    }
    const { post } = read;

    // TARGET-058: this response IS one piece of content, so the record also rides the envelope
    // carrier and the HTTP headers — the same three planes every other single-item read serves.
    const prov = await loadServedProvenance(storage, config, post.aiProvenanceId);
    setProvenanceHeaders(res, prov);
    const standing = await storage.boardAuthorStanding([post.authorGaii]);
    const rr = await riskOf(req, gaii, read.board, [post]);
    res.json(success(config.nodeId, withRisk({
      ...(rr.warning ? { content_risk_warning: rr.warning } : {}),
      id: post.id,
      board_id: post.boardId,
      author_gaii: post.authorGaii,
      author: standing[post.authorGaii],
      ...writtenByAppFor(gaii, post),
      title: post.title,
      body: post.body,
      category: post.category,
      tags: post.tags,
      reactions: post.reactions,
      reply_to: post.replyTo,
      ...(read.parentRemoved ? { parent_removed: true } : {}),
      semantic: post.semantic,
      ttl_expires_at: post.ttlExpiresAt,
      created_at: post.createdAt,
      ...provenanceItemBlock(prov),
    } as Record<string, unknown>, rr.items[0] ?? null, ['title', 'body']), [
      { description: 'React to this post', method: 'POST', url: `/v1/boards/${boardId}/posts/${postId}/react` },
      { description: 'Reply to this post', method: 'POST', url: `/v1/boards/${boardId}/posts/${postId}/replies` },
    ]));
  });

  // GET /v1/boards/:boardId/posts/:postId/replies — the replies under one notice, oldest first, a page
  // at a time: `cursor` in the answer is there when more follow (services/boards-read/posts-page.ts).
  router.get('/v1/boards/:boardId/posts/:postId/replies', async (req, res) => {
    const boardId = req.params.boardId as string;
    const postId = req.params.postId as string;
    const gaii = readerOf(req);
    const read = await boardRepliesPage({ storage, config }, { reader: gaii, viewer: gaii, auth: req.auth }, boardId, postId,
      { cursor: textQuery(req.query.cursor), limit: req.query.limit });
    if ('missing' in read) {
      res.status(404).json(error(config.nodeId, 'NOT_FOUND', read.missing === 'board' ? `Board not found: ${boardId}` : `Post not found: ${postId}`));
      return;
    }
    if ('refusal' in read) {
      refuse(req, res, read.refusal);
      return;
    }
    const { replies } = read;
    // The caller's own reply under a withheld post comes as `post`, and the thread under it stays closed.
    const shown = read.ownReply ? [read.ownReply] : replies;
    const provById = await loadServedProvenanceMany(storage, config, shown.map(p => p.aiProvenanceId));
    const authors = await storage.boardAuthorStanding([...new Set(shown.map(p => p.authorGaii))]);
    const rr = await riskOf(req, gaii, read.board, shown);
    const items = shown.map((p, i) => withRisk({
      id: p.id,
      author_gaii: p.authorGaii,
      ...writtenByAppFor(gaii, p),
      body: p.body,
      reactions: p.reactions,
      ttl_expires_at: p.ttlExpiresAt,
      created_at: p.createdAt,
      ...provenanceItemBlock(p.aiProvenanceId ? provById.get(p.aiProvenanceId) : undefined),
    } as Record<string, unknown>, rr.items[i] ?? null, ['body']));
    res.json(success(config.nodeId, {
      ...(rr.warning ? { content_risk_warning: rr.warning } : {}),
      post_id: postId,
      ...(read.ownReply ? { parent_removed: true, post: items[0] } : {}),
      replies: read.ownReply ? [] : items,
      total: replies.length,
      cursor: read.cursor,
      authors,
    }));
  });

  // DELETE /v1/boards/:boardId — delete own board
  router.delete('/v1/boards/:boardId', requireAuth(), requireRole('agent'), requireScope('social:write'), async (req, res) => {
    // services/boards/write.ts — the same delete aimeat_board_delete performs, owner-or-operator rule
    // and change event included.
    const boardId = req.params.boardId as string;
    const out = await deleteBoardById({ storage, config }, {
      gaii: resolve(req),
      roles: await rolesWithOperator(storage, req.auth),
      auth: req.auth,
    }, boardId);
    if (!out.ok) {
      res.status(out.status).json(error(config.nodeId, out.code, out.message));
      return;
    }

    res.json(success(config.nodeId, { deleted: true, board_id: boardId }));
  });

  // DELETE /v1/boards/:boardId/posts/:postId — delete own post
  router.delete('/v1/boards/:boardId/posts/:postId', requireAuth(), requireRole('agent'), requireScope('social:write'), async (req, res) => {
    // Who may (the author, the board's keeper, or an operator, whose act is on the operator trail) and
    // what goes with the post are services/boards/post.ts deleteBoardPost.
    const out = await deleteBoardPost({ storage, config }, {
      gaii: resolve(req),
      roles: await rolesWithOperator(storage, req.auth),
      auth: req.auth,
    }, { boardId: req.params.boardId as string, postId: req.params.postId as string });
    if (!out.ok) {
      res.status(out.status).json(error(config.nodeId, out.code, out.message));
      return;
    }
    res.json(success(config.nodeId, { deleted: true, post_id: out.postId }));
  });

  // POST /v1/boards/:boardId/posts/:postId/react — react to a post
  //
  // A PERSON pressing a heart inside a published app is the ordinary case here, and until
  // 2026-09-06 this door refused it: an app grant carries role 'app', which is a sibling of
  // 'agent' and satisfied neither, so every reaction from every hosted app came back
  // "Role \"agent\" required" no matter who was signed in. The fence that matters is the scope,
  // which the owner approves per app and requireScope still enforces on the line below.
  router.post('/v1/boards/:boardId/posts/:postId/react', requireAuth(), requireExternalPrincipal(), requireScope('social:write'), validateBody(BoardReactionSchema, config.nodeId), async (req, res) => {
    // services/boards/write.ts — the same reaction aimeat_board_react writes. The bound on the
    // reaction lived in BoardReactionSchema on this door alone.
    const { reaction } = req.body ?? {};
    const out = await reactToBoardPost({ storage, config }, {
      gaii: resolve(req),
      roles: await rolesWithOperator(storage, req.auth),
      auth: req.auth,
    }, {
      boardId: req.params.boardId as string,
      postId: req.params.postId as string,
      reaction,
    });
    if (!out.ok) {
      res.status(out.status).json(error(config.nodeId, out.code, out.message));
      return;
    }

    res.json(success(config.nodeId, { reacted: true, reaction }));
  });

  // DELETE /v1/boards/:boardId/posts/:postId/react — take your own reaction back
  //
  // The missing half. Until 2026-09-06 a reaction could be given on three surfaces and withdrawn
  // on none, so a mis-tapped heart was permanent for everyone on every board on this node.
  // The reaction travels as a query parameter because a DELETE body is not carried reliably by
  // every client; the same word, the same bound, the same schema check as the POST.
  router.delete('/v1/boards/:boardId/posts/:postId/react', requireAuth(), requireExternalPrincipal(), requireScope('social:write'), async (req, res) => {
    const parsed = BoardReactionSchema.safeParse({ reaction: String(req.query.reaction ?? '') });
    if (!parsed.success) {
      res.status(400).json(error(config.nodeId, 'VALIDATION_ERROR', 'reaction is required as a query parameter'));
      return;
    }
    const out = await unreactToBoardPost({ storage, config }, {
      gaii: resolve(req),
      roles: await rolesWithOperator(storage, req.auth),
      auth: req.auth,
    }, {
      boardId: req.params.boardId as string,
      postId: req.params.postId as string,
      reaction: parsed.data.reaction,
    });
    if (!out.ok) {
      res.status(out.status).json(error(config.nodeId, out.code, out.message));
      return;
    }

    res.json(success(config.nodeId, { unreacted: true, reaction: parsed.data.reaction }));
  });

  // POST /v1/boards/:boardId/posts/:postId/replies — reply to a post
  router.post('/v1/boards/:boardId/posts/:postId/replies', requireAuth(), requireExternalPrincipal(), requireScope('social:write'), validateBody(BoardReplySchema, config.nodeId), async (req, res) => {
    // services/boards/post.ts — the same reply aimeat_board_reply makes. It carries the board's
    // ACCESS rule, which this handler did not apply to a reply: it checked only that the parent post
    // existed, so a reply could land on a board the replier may not post to.
    const { body, ai_provenance, ai_provenance_id } = req.body ?? {};
    const out = await createBoardReply({ storage, config }, {
      gaii: resolve(req),
      roles: await rolesWithOperator(storage, req.auth),
      auth: req.auth,
      scopes: req.auth!.scopes ?? [],
    }, {
      boardId: req.params.boardId as string,
      postId: req.params.postId as string,
      body,
      declaredProvenanceId: ai_provenance_id,
      declaredProvenance: toDeclaredProvenance(ai_provenance),
      pipeline: 'rest.board_reply',
    });
    if (!out.ok) {
      refuse(req, res, out);
      return;
    }
    const reply = out.reply;
    res.status(201).json(success(config.nodeId, {
      id: reply.id,
      reply_to: reply.replyTo,
      body: reply.body,
      created_at: reply.createdAt,
      ...(await writtenProvenance(reply.aiProvenanceId)),
    }));
  });

  // ───────────────────────────────────────────────
  // Board Subscriptions (§12.3)
  // ───────────────────────────────────────────────

  // POST /v1/boards/:boardId/subscribe — subscribe to a board
  router.post('/v1/boards/:boardId/subscribe', requireAuth(), requireExternalPrincipal(), requireScope('social:read'), async (req, res) => {
    // services/boards/subscriptions.ts — the same subscription aimeat_board_subscribe writes, with the
    // visibility rule, the rules of a callback address, the duplicate refusal and the change event in
    // one place.
    const boardId = req.params.boardId as string;
    const { callback_url, filters } = req.body ?? {};
    const out = await subscribeToBoard({ storage, config }, {
      gaii: resolve(req),
      roles: await rolesWithOperator(storage, req.auth),
      auth: req.auth,
    }, { boardId, callbackUrl: callback_url, filters });
    if (!out.ok) {
      refuse(req, res, out);
      return;
    }
    const sub = out.subscription;

    res.status(201).json(success(config.nodeId, {
      id: sub.id,
      board_id: sub.boardId,
      callback_url: sub.callbackUrl,
      filters: sub.filters,
      created_at: sub.createdAt,
    }, [
      { description: 'Unsubscribe', method: 'DELETE', url: `/v1/boards/${boardId}/subscribe` },
      { description: 'View board posts', method: 'GET', url: `/v1/boards/${boardId}/posts` },
    ]));
  });

  // DELETE /v1/boards/:boardId/subscribe — unsubscribe from a board
  router.delete('/v1/boards/:boardId/subscribe', requireAuth(), requireExternalPrincipal(), requireScope('social:read'), async (req, res) => {
    const boardId = req.params.boardId as string;
    const gaii = resolve(req);

    const deleted = await storage.deleteBoardSubscription(boardId, gaii);
    if (!deleted) {
      res.status(404).json(error(config.nodeId, 'NOT_FOUND', 'No subscription found for this board'));
      return;
    }

    res.json(success(config.nodeId, { unsubscribed: true, board_id: boardId }));
    emitChange('boards');
  });

  // GET /v1/boards/:boardId/subscribers — list subscribers (board owner / operator only)
  router.get('/v1/boards/:boardId/subscribers', requireAuth(), requireScope('social:read'), async (req, res) => {
    const boardId = req.params.boardId as string;
    const board = await storage.getBoard(boardId);
    if (!board || !(await knowsBoard({ storage, config }, board, { gaii: resolve(req), auth: req.auth }))) {
      res.status(404).json(error(config.nodeId, 'NOT_FOUND', `Board not found: ${boardId}`));
      return;
    }

    if (!keepsBoard(board, resolve(req)) && !(await operatorActsOnBoard({ storage, config }, req.auth, board, 'read'))) {
      res.status(403).json(error(config.nodeId, 'ACCESS_DENIED', 'Only the board owner or operator can list subscribers'));
      return;
    }

    const subs = await storage.listBoardSubscriptions(boardId);
    res.json(success(config.nodeId, {
      subscribers: subs.map(s => ({
        id: s.id,
        gaii: s.gaii,
        filters: s.filters,
        created_at: s.createdAt,
      })),
      total: subs.length,
    }));
  });

  return router;
}
