/**
 * @file src/services/boards/write.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Every board write except the post, once, for every surface that performs it.
 *
 *   WHY THIS FILE EXISTS. src/mcp/boards.ts carried its own copy of five writes that
 *   src/routes/boards.ts also performs: creating a board, subscribing to one, reacting to a post,
 *   changing the member roster and deleting the board. Each copy built the record, minted the id and
 *   emitted the change event on its own, and the copies had drifted:
 *
 *     - THE SHAPE. The HTTP door runs BoardCreateSchema (name 1-128, description up to 10 000) and
 *       BoardReactionSchema (reaction 1-32) before the handler sees the body. The tool declared
 *       z.string() for all three, so a board with an empty name, and a reaction of ten thousand
 *       characters, both stored.
 *     - THE OPERATOR RULE. HTTP reserves `public` AND `system` boards to operators. The tool checked
 *       `public` alone. Its own parameter list has no `system`, so nothing leaked through the gap,
 *       but the rule was written twice and only one copy said all of it.
 *     - FEDERATE. HTTP stores the flag on create. The tool never set it, so a board made over MCP
 *       had the column missing rather than false, and `federate ?? false` was carrying it.
 *     - THE ROSTER CALL WITH NOTHING IN IT. HTTP answers 400 when neither `add` nor `remove` is
 *       given. The tool wrote the unchanged roster back and reported success.
 *     - THE EVENT. Both copies remembered emitChange('boards'), which is what keeps an open board
 *       page current without a reload. Holding it in one place is what stops the NEXT board write
 *       from being the one that forgets.
 *
 *   WHAT DID NOT MOVE IS AUTHORIZATION FOR THE MEMBER ROSTER, and that is deliberate. The HTTP route
 *   demands an owner session and rejects every agent session, even an operator's; the MCP tool
 *   accepts an agent session holding `social:members` and requires only that the agent's owner owns
 *   the board. Agents are first-class users here, so the two doors are answering a question about
 *   session type that only each door can answer. setBoardMembers() therefore takes a board that its
 *   caller has already authorized, and each door keeps its own check where a reader can see it.
 *
 *   One capability, one implementation, whatever the interface — CLAUDE.md, Backend.
 * @structure
 *   - BOARD_LIMITS — the bounds the HTTP schemas apply, named here so both doors share them
 *   - boardVisibleTo() — may this identity see the board at all
 *   - boardVisibleToCaller() — the same, with an organism board decided by membership
 *   - boardVisibilityRefusal() — may this caller give a board this visibility
 *   - createBoard() — shape, the operator rule, the record, the event
 *   - reactToBoardPost() — the reaction bound, the write, the event
 *   - setBoardMembers() — the roster arithmetic and the write, on an already-authorized board
 *   - deleteBoardById() — owner or operator, the delete, the event
 *   - normalizeBoardRules() / boardRulesBlock() / setBoardRules() — the board's own rules (RFC §27)
 * @usage
 *   const out = await createBoard({ storage, config }, caller, input);
 *   if (!out.ok) return renderRefusal(out);   // each door renders its own way
 * @version-history
 *   2027-01-02 -- A rule set names its pacing amount `toll_morsels`; `post_cost` is taken and answered
 *     beside it until config/pacing.ts PACING_NAMES_REMOVED_IN (Core PACE-11).
 *   2026-12-28 — deleteBoardById removes the mark of a cortex's board its account closed (closed-by-account.ts).
 *   2026-12-25 -- A board, and a name added to its reader list, are stored only while those accounts stand
 *     (security review portion 58, C1).
 *   2026-12-25 — deleteBoardById: a board the caller has no relation to answers as a missing one
 *     (known-to.ts; consumer accounts phase 1, row 7).
 *   2026-12-24 -- deleteBoardById asks managesBoard: any agent of the board's owner holding social:write
 *     deletes it (security review, item 32.6; Jouni, 2026-12-24).
 *   2026-12-22 -- Security review portion 32: the keeper is keeper.ts keepsBoard and an operator's delete
 *     is on the operator trail (C2, F-19c95a291d); a reader list serves a shared board only
 *     (F-27c769e8b8); ceilings for boards, reader lists and marks, counted again after the write
 *     (F-80bfd9c132, F-f1025f0931, F-53b220ffae, F-1236f8fbfc). subscribeToBoard moved to subscriptions.ts.
 *   2026-12-13 -- boardVisibleTo: the person sees a board their own agent keeps, in the list and when
 *     subscribing, as boardReadRefusal now reads it (security review M3, decision 4).
 *   2026-11-21 -- A deleted board's posts' content risk marks go with it (content-risk/risk-keys.ts).
 *   2026-11-13 -- A comment names services/cortex/activation.ts, where the cortex activation moved
 *     (structure programme 2026-11, unit 4).
 *   v1.10.0 -- 2026-10-20 -- setBoardMembers() deletes the subscription of an identity it takes off
 *     the roster that the board no longer serves. The delivery path asks the read rule again too
 *     (services/board-subscribers.ts; secaudit 2026-10, board-subscribers:notify-without-read-recheck).
 *   v1.9.0 -- 2026-10-18 -- createBoard refuses a level wider than the owner's default label allows
 *     with 409 LABEL_CAPS_AUDIENCE before the publish gate (plan doc-mvdipuyqraas, L3.5).
 *   v1.8.0 -- 2026-10-18 -- A new board's name and description meet the detection rules written for
 *     boards (classifyContainerAfterWrite; plan doc-mvdipuyqraas, L1.6).
 *   v1.7.0 -- 2026-10-18 -- createBoard without a visibility takes visibility.board_default (code
 *     default public; plan doc-mvcn6c7e4e5q, V5.3), before the publish gate is asked.
 *   v1.6.0 -- 2026-10-18 -- createBoard takes `publishGate`, the door's caller (plan doc-mvcn6c7e4e5q,
 *     V4): a public board by an agent without publish:public, or an app grant when the gate covers
 *     apps, is made private and the answer carries `publishRequest`. fileBoardAsk() files it, for the
 *     visibility change in services/board-visibility.ts too.
 *   v1.5.0 -- 2026-10-17 -- A board at `organism:<id>` (plan doc-mvcn6c7e4e5q, V3.5): create checks
 *     it with boardVisibilityRefusal (the caller's owner an active member, else 400 before the write)
 *     and stores it never federated; subscribe and react ask boardVisibleToCaller, which decides an
 *     organism board with services/audience.ts. BoardWriteCaller carries the session's `auth` for it.
 *   v1.4.1 -- 2026-09-24 -- publicBoardCeiling() takes the boards the same act deletes first
 *     (`leaving`), so a cortex redeploy can ask it before it tears the old activation down.
 *   v1.4.0 -- 2026-09-14 -- publicBoardCeiling() counts under the owner GHII and takes the number of
 *     boards the caller is about to open. It counted with isSameOwner(), which answers the empty
 *     string for the bare account name the cortex door passes, so that door's ceiling had never
 *     fired; and asking one board at a time cannot bound an activation that opens several.
 *   v1.3.0 -- 2026-09-13 -- A board reaction counts once per person: a mark the owner or any of their
 *     agents already gave is the caller's mark (react answers ok without a second entry, un-react takes
 *     it back). It counted per identity, so an owner and their agent were two votes.
 *   v1.2.0 -- 2026-09-06 -- Review item 3.3: the public-board ceiling is publicBoardCeiling(),
 *     exported, because a limit enforced only where a board is BORN is not a limit -- the
 *     visibility flip and cortex activation both got past it.
 *   v1.1.0 — 2026-08-30 — Boards are Core again (RFC §27). A board carries its own rules (who
 *     posts, categories, default lifetime, price), checked here for both doors. Any account may open
 *     a public board, up to config.boardPublicPerOwnerMax; a system board stays the operator's.
 *   v1.0.0 — 2026-08-11 — Initial (August 2026 audit step 8, the boards unit): the five board writes
 *     the MCP tools were performing against storage directly.
 */
import { randomBytes } from 'node:crypto';
import type { AimeatConfig } from '../../config.js';
import type { Storage, BoardPostRecord, BoardRecord, BoardRules } from '../../storage/interface.js';
import { isSameOwner, ownerGhiiOf } from '../../utils/gaii.js';
import { INPUT_LIMITS } from '../../models/input-limits.js';
import { dropPersonRiskPrefix } from '../content-risk/risk-keys.js';
import { logger } from '../../utils/logger.js';
import { accountsNow } from '../account/late-write.js';
import { emitChange } from '../event-bus.js';
import { forgetBoardClosed } from './closed-by-account.js';
import { parseAudience, audienceAllows, formatAudience } from '../audience.js';
import { keepsBoard, managesBoard, operatorActsOnBoard, type BoardSessionAuth } from '../boards-read/keeper.js';
import { boardOrganismAudience, organismBoardAdmits } from '../boards-read/read-access.js';
import { knowsBoard } from '../boards-read/known-to.js';
import { isOpenBoard } from '../boards-read/read-scope.js';
import { isRaiseToPublic } from '../publishing/publish-gate.js';
import { publishAskOf, type PublishAsk } from '../publish-requests/ask.js';
import { fileAskForDoor, type DoorAsk, type PublishGateInput } from '../publish-requests/door.js';
import { boardVisibilityDefault } from '../content-defaults.js';
import { classifyContainerAfterWrite } from '../classification/classify-on-write.js';
import { boardTarget } from '../classification/containers.js';
import { audienceCapOf, audienceOfVisibility, capByOf, capRefusalOf } from '../classification/audience-cap.js';
import { PACING_NAMES, takeAmount, withOldName } from '../morsel/pacing-names.js';

/** The bounds BoardRulesSchema applies on the HTTP door. */
export const BOARD_RULE_LIMITS = {
    categoriesMax: 20,
    categoryMax: 64,
    ttlHoursMax: 8760,
    tollMorselsMax: 100_000,
} as const;

const POSTING_RULES = ['owner', 'members', 'anyone'] as const;

/**
 * A board's rules as the keeper sent them (snake_case on the wire), checked and in record shape.
 * An empty object, or nothing, means the node's defaults; null on an update means the same.
 */
export function normalizeBoardRules(raw: unknown): { ok: true; rules?: BoardRules } | BoardWriteRefusal {
    if (raw === undefined || raw === null) return { ok: true };
    if (typeof raw !== 'object' || Array.isArray(raw)) {
        return { ok: false, status: 400, code: 'VALIDATION_ERROR', message: 'rules must be an object' };
    }
    const r = raw as Record<string, unknown>;
    const rules: BoardRules = {};
    if (r.posting !== undefined) {
        if (!(POSTING_RULES as readonly unknown[]).includes(r.posting)) {
            return { ok: false, status: 400, code: 'VALIDATION_ERROR', message: 'rules.posting must be "owner", "members" or "anyone"' };
        }
        rules.posting = r.posting as BoardRules['posting'];
    }
    if (r.categories !== undefined) {
        const cats = Array.isArray(r.categories) ? r.categories.map(c => String(c).trim()).filter(Boolean) : null;
        if (!cats || cats.length > BOARD_RULE_LIMITS.categoriesMax || cats.some(c => c.length > BOARD_RULE_LIMITS.categoryMax)) {
            return { ok: false, status: 400, code: 'VALIDATION_ERROR', message: `rules.categories must be at most ${BOARD_RULE_LIMITS.categoriesMax} names of ${BOARD_RULE_LIMITS.categoryMax} characters` };
        }
        if (cats.length) rules.categories = [...new Set(cats)];
    }
    const ttl = r.default_ttl_hours ?? r.defaultTtlHours;
    if (ttl !== undefined) {
        const n = Number(ttl);
        if (!Number.isFinite(n) || n <= 0 || n > BOARD_RULE_LIMITS.ttlHoursMax) {
            return { ok: false, status: 400, code: 'VALIDATION_ERROR', message: `rules.default_ttl_hours must be between 0 and ${BOARD_RULE_LIMITS.ttlHoursMax}` };
        }
        rules.defaultTtlHours = n;
    }
    const toll = takeAmount(r, PACING_NAMES.boardPost);
    if (!toll.ok) return toll;
    if (toll.value !== undefined) {
        const n = Number(toll.value);
        if (!Number.isInteger(n) || n < 0 || n > BOARD_RULE_LIMITS.tollMorselsMax) {
            return { ok: false, status: 400, code: 'VALIDATION_ERROR', message: `rules.${toll.used} must be a whole number of morsels from 0 to ${BOARD_RULE_LIMITS.tollMorselsMax}` };
        }
        rules.postCost = n;
    }
    return Object.keys(rules).length ? { ok: true, rules } : { ok: true };
}

/** The rules on the wire: snake_case, and absent when the board runs on the node's defaults. */
export function boardRulesBlock(board: Pick<BoardRecord, 'rules'>): Record<string, unknown> | undefined {
    const r = board.rules;
    if (!r) return undefined;
    return {
        ...(r.posting ? { posting: r.posting } : {}),
        ...(r.categories ? { categories: r.categories } : {}),
        ...(r.defaultTtlHours !== undefined ? { default_ttl_hours: r.defaultTtlHours } : {}),
        ...(r.postCost !== undefined ? withOldName(PACING_NAMES.boardPost, r.postCost) : {}),
    };
}

/** The bounds BoardCreateSchema and BoardReactionSchema apply on the HTTP door. */
export const BOARD_LIMITS = {
    nameMax: 128,
    descriptionMax: 10_000,
    reactionMax: 32,
    /** Different marks one person gives one post, as on a direct message (services/message/reactions.ts). */
    reactionsPerPerson: 20,
    /** Boards of every level one account keeps. The public ones have the lower ceiling of their own
     *  (config.boardPublicPerOwnerMax). An organism's board is made by the organism and is not refused here. */
    boardsPerAccount: 500,
    /** Names on one board's reader list, and in one change of it. A larger group is an organism's board. */
    membersMax: 500,
} as const;

export interface BoardWriteDeps {
    storage: Storage;
    config: AimeatConfig;
}

export interface BoardWriteCaller {
    /** The resolved identity performing the write. */
    gaii: string;
    roles: string[];
    /** The session's auth: an organism board is decided on it (services/audience.ts), and the
     *  operator's act on another person's board. Without it, an organism board admits its keeper alone. */
    auth?: BoardSessionAuth | null;
}

export interface BoardWriteRefusal {
    ok: false;
    status: number;
    code: string;
    message: string;
    /** The permission words a SCOPE_DENIED asks for, for the envelope that names where to allow them. */
    scopeNeeded?: string[];
}

const VISIBILITIES: readonly string[] = ['private', 'shared', 'public', 'system'];

/**
 * May this identity see the board at all? Public and system boards are open; a private board is its
 * owner's alone; a shared board also serves that owner's other principals and everyone on the
 * roster. An organism board is its keeper's here, because the membership answer is asynchronous:
 * boardVisibleToCaller is the full rule.
 *
 * This is the plain visibility rule, without the consent fallback boardReadRefusal() adds for
 * reading posts. Subscribing has always asked the plain question, on both doors.
 */
export function boardVisibleTo(
    board: Pick<BoardRecord, 'visibility' | 'ownerGaii' | 'allowedGaiis'>,
    gaii: string,
): boolean {
    if (isOpenBoard(board) || board.ownerGaii === gaii) return true;
    if (boardOrganismAudience(board.visibility)) return false;
    // The person sees a board their own agent keeps (keeper.ts). The keeper's other identities and the
    // reader list are asked on a shared board only, as boardReadRefusal asks them (F-27c769e8b8).
    if (keepsBoard(board, gaii)) return true;
    return board.visibility === 'shared' && (isSameOwner(board.ownerGaii, gaii) || board.allowedGaiis.includes(gaii));
}

/** boardVisibleTo, with an organism board decided by membership (organismBoardAdmits). */
export async function boardVisibleToCaller(
    storage: Storage,
    board: Pick<BoardRecord, 'visibility' | 'ownerGaii' | 'allowedGaiis'>,
    caller: Pick<BoardWriteCaller, 'gaii' | 'auth'>,
): Promise<boolean> {
    if (boardOrganismAudience(board.visibility)) return organismBoardAdmits(storage, board, caller.gaii, caller.auth);
    return boardVisibleTo(board, caller.gaii);
}

/**
 * May this caller react on the board? Who may see it, and on a board that is not an organism's,
 * also the keeper's other identities (see reactToBoardPost). An organism board asks membership only.
 */
async function mayReactOn(storage: Storage, board: BoardRecord | null, caller: BoardWriteCaller): Promise<boolean> {
    if (!board) return false;
    if (boardOrganismAudience(board.visibility)) return boardVisibleToCaller(storage, board, caller);
    return boardVisibleTo(board, caller.gaii) || isSameOwner(board.ownerGaii, caller.gaii);
}

/**
 * Is `visibility` a level this caller may give a board? The four named levels pass here (the
 * operator and quota rules are asked where each applies). `organism:<id>` passes only when the
 * caller is in that organism, as services/audience.ts decides, and comes back in its stored form.
 * Asked before anything is written, by create and by PATCH /v1/boards/:id/visibility.
 */
export async function boardVisibilityRefusal(
    storage: Storage,
    visibility: unknown,
    caller: Pick<BoardWriteCaller, 'auth'>,
): Promise<{ ok: true; visibility: BoardRecord['visibility'] } | BoardWriteRefusal> {
    if (typeof visibility === 'string' && VISIBILITIES.includes(visibility)) {
        return { ok: true, visibility: visibility as BoardRecord['visibility'] };
    }
    const audience = parseAudience(visibility);
    if (audience?.level !== 'organism') {
        return { ok: false, status: 400, code: 'VALIDATION_ERROR', message: 'visibility must be "private", "shared", "public", "system" or "organism:<organism id>"' };
    }
    if (!(await audienceAllows(storage, audience, caller.auth))) {
        return {
            ok: false, status: 400, code: 'NOT_ORGANISM_MEMBER',
            message: 'You can share a board only with an organisation you are an active member of. Join it first, or choose another visibility.',
        };
    }
    return { ok: true, visibility: formatAudience(audience) as BoardRecord['visibility'] };
}

/**
 * How many public boards this account may keep, asked wherever a board BECOMES public.
 *
 * IT LIVED INSIDE createBoard() AND NOWHERE ELSE, which made it a ceiling on one door rather than on
 * the catalogue. PATCH /v1/boards/:id/visibility wrote straight to storage, so ten private boards
 * flipped to public got past a limit of ten; and cortex activation created its board-template boards
 * with `storage.createBoard` directly, defaulting to public, so activating cortexes was an unbounded
 * way to fill the same list. Found by the 2026-09-06 review as item 3.3.
 *
 * `null` when the move is allowed — including every move that is not INTO public, and every move by
 * an operator, for whom the count has never applied.
 *
 * THE COUNT KEYS ON THE OWNER GHII, because a ceiling is a RIGHT and a right has one coordinate
 * (utils/gaii.ts, ownerCoordinate). It used to key on `isSameOwner`, which reads the owner out of
 * `name@node` and answers the empty string for a bare account name — and the cortex door hands it a
 * bare account name, because CortexCaller.gaii is `req.auth!.sub` and an owner session's `sub` is
 * the account name. So `alice` was compared against the `alice@node` her own boards carry, matched
 * nothing, counted zero, and the ceiling the 2026-09-06 review added to the cortex path had never
 * once fired for an owner session. Measured 2026-09-14: ten public boards held, `mine` came back 0.
 * A bare name is this node's account, which is what resolveIdentity would have made of it.
 */
/**
 * The account a principal's public boards are counted under: the owner GHII, with a bare account
 * name read as an account on this node. `agent#alice@node`, `alice@node` and `alice` are one.
 */
function boardAccountOf(principal: string, nodeId: string): string {
    return ownerGhiiOf(principal.includes('@') ? principal : `${principal}@${nodeId}`);
}

export async function publicBoardCeiling(
    deps: BoardWriteDeps,
    caller: BoardWriteCaller,
    visibility: string | undefined,
    /**
     * How many public boards the caller is about to open. One by default, which is every door that
     * creates a board. A cortex activation asks about all of its board-templates at once, because
     * it has to know BEFORE it writes the first of them — see services/cortex/activation.ts. 0 asks
     * after the write, when the new board is in the count: requests side by side all passed the
     * question before it (F-1236f8fbfc).
     */
    wanted = 1,
    /**
     * Boards the same act deletes before it opens the new ones, so they do not count as held: a
     * cortex redeploy tears its old activation down first, and it is asked before that teardown.
     */
    leaving: ReadonlySet<string> = new Set(),
): Promise<BoardWriteRefusal | null> {
    if (visibility !== 'public') return null;
    if (caller.roles.includes('operator')) return null;
    const { storage, config } = deps;
    const account = boardAccountOf(caller.gaii, config.nodeId);
    const mine = (await storage.listBoards({ visibility: 'public' }))
        .filter(b => boardAccountOf(b.ownerGaii, config.nodeId) === account && !leaving.has(b.id)).length;
    if (mine + wanted <= config.boardPublicPerOwnerMax) return null;
    return {
        ok: false, status: 403, code: 'BOARD_QUOTA',
        message: wanted > 1
            ? `You keep ${mine} public boards and this would open ${wanted} more, over the ${config.boardPublicPerOwnerMax} one account may have here. Delete some first.`
            : `You already keep ${mine - 1 + wanted} public boards, the most one account may here. Delete one to open another.`,
    };
}

/**
 * May this account keep `wanted` more boards of any level? Asked with 1 before a board is made and with 0
 * after, when it is counted already: two requests at the same moment both pass the first question, and the
 * one that reads last takes its board back (F-1236f8fbfc, F-80bfd9c132). An operator is not counted.
 */
async function boardCountRefusal(deps: BoardWriteDeps, caller: BoardWriteCaller, wanted: number): Promise<BoardWriteRefusal | null> {
    if (caller.roles.includes('operator')) return null;
    const held = await deps.storage.countBoardsOfAccount(boardAccountOf(caller.gaii, deps.config.nodeId));
    if (held + wanted <= BOARD_LIMITS.boardsPerAccount) return null;
    return {
        ok: false, status: 403, code: 'BOARD_LIMIT',
        message: `This account already keeps ${BOARD_LIMITS.boardsPerAccount} boards, the most one account may. Delete one to open another.`,
    };
}

/** A reader list as sent: texts within the length of an identity, at most BOARD_LIMITS.membersMax of them. */
function readerNames(raw: unknown, field: string): { ok: true; names: string[] } | BoardWriteRefusal {
    if (raw === undefined || raw === null) return { ok: true, names: [] };
    const names = Array.isArray(raw) ? raw.map(String) : null;
    if (!names || names.length > BOARD_LIMITS.membersMax || names.some(n => n.length > INPUT_LIMITS.id)) {
        return {
            ok: false, status: 400, code: 'VALIDATION_ERROR',
            message: `${field} takes at most ${BOARD_LIMITS.membersMax} names of ${INPUT_LIMITS.id} characters. For a larger group, share the board with an organisation.`,
        };
    }
    return { ok: true, names };
}

export type BoardCreateResult = { ok: true; board: BoardRecord } | BoardWriteRefusal;

export interface BoardCreateInput {
    name: string;
    /** One of the four levels, or `organism:<id>` (boardVisibilityRefusal decides); absent: visibility.board_default. */
    visibility?: string;
    description?: string;
    allowedGaiis?: string[];
    federate?: boolean;
    /** The board's own rules, as sent (see normalizeBoardRules). */
    rules?: unknown;
    /** The door's caller: a public board by one the node asks the owner about is made private. */
    publishGate?: PublishGateInput;
}

/** Create one board. The order is the HTTP route's order: shape, then who may open one, then write. */
export async function createBoard(
    deps: BoardWriteDeps,
    caller: BoardWriteCaller,
    input: BoardCreateInput,
): Promise<BoardCreateResult & DoorAsk> {
    const { storage } = deps;

    const name = String(input.name ?? '').trim();
    if (!name || name.length > BOARD_LIMITS.nameMax) {
        return { ok: false, status: 400, code: 'VALIDATION_ERROR', message: `name must be 1-${BOARD_LIMITS.nameMax} characters` };
    }
    if (input.description && input.description.length > BOARD_LIMITS.descriptionMax) {
        return { ok: false, status: 400, code: 'VALIDATION_ERROR', message: `description must be at most ${BOARD_LIMITS.descriptionMax} characters` };
    }
    // No visibility named: the node's starting level (plan V5.3), decided before the publish gate,
    // so a default of public asks the owner as an explicit public does.
    const level = await boardVisibilityRefusal(storage, input.visibility ?? boardVisibilityDefault(deps.config), caller);
    if (!level.ok) return level;
    let visibility = level.visibility;
    // A new board carries its owner's default label, whose cap holds its level (plan doc-mvdipuyqraas, L3.5).
    if (input.publishGate) {
        const capped = capRefusalOf(await audienceCapOf(deps, { scope: caller.gaii }, audienceOfVisibility(visibility), {
            by: capByOf(input.publishGate.caller), where: 'board create',
        }));
        if (capped) return capped;
    }
    // The publish gate (plan doc-mvcn6c7e4e5q, V4), before the first write: asked by a caller the
    // node asks the owner about, the board is made private and the request is filed once it exists.
    let ask: Extract<PublishAsk, { kind: 'ask' }> | null = null;
    if (input.publishGate && isRaiseToPublic(undefined, visibility)) {
        const asked = publishAskOf(deps, input.publishGate.caller, input.publishGate.app);
        if (asked.kind === 'refused') return { ok: false, status: asked.status, code: asked.code, message: asked.message };
        if (asked.kind === 'ask') { ask = asked; visibility = 'private'; }
    }
    // An organisation's board stays on this node: its readers are the organism's members here.
    const organismBoard = boardOrganismAudience(visibility) !== null;
    const rules = normalizeBoardRules(input.rules);
    if (!rules.ok) return rules;

    // A board the node itself speaks through is the operator's to create. A board everyone can read
    // was too, until 2026-08-30: a notice board a person keeps for their street or their club is the
    // shape RFC §27 exists for, so any account may open one, up to a count. The price on a public
    // post keeps the flood out of the board; this keeps the flood out of the catalogue.
    const operator = caller.roles.includes('operator');
    if (visibility === 'system' && !operator) {
        return { ok: false, status: 403, code: 'ACCESS_DENIED', message: 'Only operators can create system boards' };
    }
    const readers = readerNames(input.allowedGaiis, 'allowed_gaiis');
    if (!readers.ok) return readers;
    const accounts = await accountsNow(storage, caller.gaii, readers.names);
    const ceiling = await publicBoardCeiling(deps, caller, visibility) ?? await boardCountRefusal(deps, caller, 1);
    if (ceiling) return ceiling;

    const board = await accounts.write(() => storage.createBoard({
        id: `board-${randomBytes(8).toString('hex')}`,
        name,
        description: input.description,
        visibility,
        ownerGaii: caller.gaii,
        allowedGaiis: [...new Set(readers.names)],
        federate: input.federate === true && !organismBoard,
        createdAt: new Date().toISOString(),
        ...(rules.rules ? { rules: rules.rules } : {}),
    }));
    // Counted again with this board in it: requests side by side all passed the count above.
    const over = await publicBoardCeiling(deps, caller, visibility, 0) ?? await boardCountRefusal(deps, caller, 0);
    if (over) {
        await storage.deleteBoard(board.id);
        return over;
    }

    // A board list open in a browser listens on the 'boards' domain. Without this the new board
    // waits for a reload.
    emitChange('boards');
    // The detection rules written for boards read its name and description (plan doc-mvdipuyqraas, L1.6).
    classifyContainerAfterWrite(deps, boardTarget(board), board.name, board.description);
    if (ask && input.publishGate) return { ok: true, board, ...(await fileBoardAsk(deps, input.publishGate, ask, board)) };
    return { ok: true, board };
}

/** File the request to make the board public, once it exists at the level it has (plan doc-mvcn6c7e4e5q, V4). */
export function fileBoardAsk(
    deps: BoardWriteDeps, gate: PublishGateInput, ask: Extract<PublishAsk, { kind: 'ask' }>, board: Pick<BoardRecord, 'id' | 'name' | 'visibility'>,
): Promise<DoorAsk> {
    // A board has no version: its name is what the owner reads in the request, and an approval of a
    // board renamed since is outdated (apply-board.ts).
    return fileAskForDoor(deps, gate, ask.requester, {
        kind: 'board', target: { board_id: board.id, name: board.name },
        title: `the board ${board.name}`, name: board.name,
        change: { field: 'visibility', from: board.visibility, to: 'public' },
    }, board.visibility);
}

export type BoardReactionResult = { ok: true } | BoardWriteRefusal;

/** Who gave this mark on the post. The mark is what a reader typed, so only the record's own keys count. */
function holdersOf(post: Pick<BoardPostRecord, 'reactions'>, reaction: string): string[] {
    return post.reactions && Object.hasOwn(post.reactions, reaction) ? post.reactions[reaction] : [];
}

/**
 * React to a post.
 *
 * The board is loaded and the READ rule applied, which is a change from how both doors behaved until
 * 2026-08-15. Before that neither door loaded the board, so a reaction landed on any post whose ids
 * the caller knew — a principal holding social:write could write their own GAII onto a post on a
 * private board they cannot read, post to or reply on, and could use the 200-versus-404 answer to
 * probe which post ids exist there. That was recorded as a known state rather than decided, and it is
 * decided now (E2E test-quality audit finding A30).
 *
 * The READ rule and not the POST rule, and the difference is the whole blast radius: boardVisibleTo
 * leaves public and system boards open to everyone, so reacting on a public board — the normal case,
 * and the only one any caller in this repo performs — is untouched. What closes is the private and
 * shared case, where reacting was a write onto somebody else's surface.
 */
export async function reactToBoardPost(
    deps: BoardWriteDeps,
    caller: BoardWriteCaller,
    input: { boardId: string; postId: string; reaction: string },
): Promise<BoardReactionResult> {
    const { storage } = deps;

    const reaction = String(input.reaction ?? '');
    if (!reaction || reaction.length > BOARD_LIMITS.reactionMax) {
        return { ok: false, status: 400, code: 'VALIDATION_ERROR', message: `reaction must be 1-${BOARD_LIMITS.reactionMax} characters` };
    }

    // 404 rather than 403 for a board the caller cannot see: the same answer a post that does not
    // exist gets, so the refusal does not become the probe it was closing.
    //
    // The same-owner clause is not decoration, and the E2E suite is what found it: boardVisibleTo
    // grants same-owner access only for `shared` boards, so on a PRIVATE board it refuses the
    // owner's own second agent — which is one person's two agents on one person's board, and
    // exactly the arrangement this node is built around. isSameOwner is the test the rest of the
    // codebase makes for that, so it is the test here.
    const board = await storage.getBoard(input.boardId);
    const mayReact = await mayReactOn(storage, board, caller);
    if (!mayReact) {
        return { ok: false, status: 404, code: 'NOT_FOUND', message: 'Post not found' };
    }

    // One vote per PERSON (decided 2026-09-13). A person's agents act in their name, so a mark already
    // given by the owner or by any of their agents is this caller's mark too: answered ok, not stored
    // twice. Compared on the owner GHII, node included, so a namesake on another node is someone else.
    const post = await storage.getPost(input.boardId, input.postId);
    if (!post) {
        return { ok: false, status: 404, code: 'NOT_FOUND', message: 'Post not found' };
    }
    const person = ownerGhiiOf(caller.gaii);
    if (holdersOf(post, reaction).some(g => ownerGhiiOf(g) === person)) {
        return { ok: true };
    }

    // Every listing carries a post's marks to every reader, so one person gives one post a bounded
    // number of different ones. Counted with the write, on the row as it is then (F-53b220ffae).
    const stored = await storage.addReaction(input.boardId, input.postId, reaction, caller.gaii, BOARD_LIMITS.reactionsPerPerson);
    if (stored === 'limit') {
        return {
            ok: false, status: 409, code: 'REACTION_LIMIT',
            message: `${BOARD_LIMITS.reactionsPerPerson} different marks on one post is the most one person may give. Take one back to give another.`,
        };
    }
    if (!stored) {
        return { ok: false, status: 404, code: 'NOT_FOUND', message: 'Post not found' };
    }

    emitChange('boards');
    return { ok: true };
}

/**
 * Take one's own reaction back. Nothing could until 2026-09-06: a heart given by a mis-tap was
 * permanent on every surface, because add was written and remove never was.
 *
 * The read rule is the one above, deliberately: whoever may react may un-react, and a caller who
 * cannot see the board gets the same 404 a missing post gets, so the refusal does not become the
 * probe it closes. Removal touches only THIS caller's own mark — there is no door here for taking
 * away somebody else's, and the storage layer is what enforces that, not this function.
 */
export async function unreactToBoardPost(
    deps: BoardWriteDeps,
    caller: BoardWriteCaller,
    input: { boardId: string; postId: string; reaction: string },
): Promise<BoardReactionResult> {
    const { storage } = deps;

    const reaction = String(input.reaction ?? '');
    if (!reaction || reaction.length > BOARD_LIMITS.reactionMax) {
        return { ok: false, status: 400, code: 'VALIDATION_ERROR', message: `reaction must be 1-${BOARD_LIMITS.reactionMax} characters` };
    }

    const board = await storage.getBoard(input.boardId);
    const mayReact = await mayReactOn(storage, board, caller);
    if (!mayReact) {
        return { ok: false, status: 404, code: 'NOT_FOUND', message: 'Post not found' };
    }

    // The person's mark, whichever of their identities gave it (the owner may take back the heart
    // their agent gave, and the other way round). Their own identity's mark first.
    const post = await storage.getPost(input.boardId, input.postId);
    const holders = post ? holdersOf(post, reaction) : [];
    const person = ownerGhiiOf(caller.gaii);
    const mark = holders.find(g => g === caller.gaii) ?? holders.find(g => ownerGhiiOf(g) === person) ?? caller.gaii;
    const removed = await storage.removeReaction(input.boardId, input.postId, reaction, mark);
    if (!removed) {
        return { ok: false, status: 404, code: 'NOT_FOUND', message: 'No such reaction from you on that post' };
    }

    emitChange('boards');
    return { ok: true };
}

export type BoardMembersResult = { ok: true; board: BoardRecord } | BoardWriteRefusal;

/**
 * Apply an add/remove pair to a board's member roster.
 *
 * Takes the board record rather than its id because the caller has already loaded it to authorize
 * the change, and the two doors authorize this one differently on purpose: HTTP demands an owner
 * session, the MCP tool accepts an agent of the board's owner holding `social:members`.
 */
export async function setBoardMembers(
    deps: BoardWriteDeps,
    board: BoardRecord,
    changes: { add?: unknown; remove?: unknown },
): Promise<BoardMembersResult> {
    const { storage } = deps;

    if (!changes.add && !changes.remove) {
        return { ok: false, status: 400, code: 'INVALID_INPUT', message: 'Provide "add" and/or "remove" arrays' };
    }

    // A list is taken as before: a value that is no list changes nothing.
    const add = readerNames(Array.isArray(changes.add) ? changes.add : [], 'add');
    if (!add.ok) return add;
    const remove = readerNames(Array.isArray(changes.remove) ? changes.remove : [], 'remove');
    if (!remove.ok) return remove;

    // The store adds and removes on the list as it is at the write, so a removal made at the same
    // moment as an add stays a removal (F-1236f8fbfc). A name added is held against its account's erasure.
    const accounts = await accountsNow(storage, null, add.names);
    const updated = await accounts.write(() => storage.changeBoardMembers(board.id, { add: add.names, remove: remove.names, max: BOARD_LIMITS.membersMax }));
    if (updated === 'full') {
        return {
            ok: false, status: 409, code: 'MEMBER_LIMIT',
            message: `A board's reader list holds at most ${BOARD_LIMITS.membersMax} names. Remove some first, or share the board with an organisation.`,
        };
    }
    if (!updated) {
        return { ok: false, status: 500, code: 'INTERNAL', message: 'Failed to update board members' };
    }

    // A standing subscription is not standing access: an identity taken off the roster that the
    // board no longer serves loses its subscription with it. Delivery asks the read rule again
    // anyway (services/boards/internal/subscribers.ts), so this keeps the stored rows honest rather than
    // being the only check.
    const shutOut = remove.names.filter(gaii => !boardVisibleTo(updated, gaii));
    await storage.deleteBoardSubscriptionsOf(updated.id, shutOut)
        .catch(err => logger.warn('Board subscriptions of removed members could not be deleted', { boardId: updated.id, count: shutOut.length, error: String(err) }));

    // Who may read a shared board is what this changes, so the members list on screen must hear it.
    emitChange('boards');
    return { ok: true, board: updated };
}

export type BoardRulesResult = { ok: true; board: BoardRecord } | BoardWriteRefusal;

/**
 * Replace a board's own rules. The caller has already established that `caller` keeps the board;
 * this checks the shape and writes. `raw` null returns the board to the node's defaults.
 */
export async function setBoardRules(
    deps: BoardWriteDeps,
    board: BoardRecord,
    raw: unknown,
): Promise<BoardRulesResult> {
    const { storage } = deps;
    const rules = normalizeBoardRules(raw);
    if (!rules.ok) return rules;
    const updated = await storage.updateBoardRules(board.id, rules.rules ?? null);
    if (!updated) {
        return { ok: false, status: 500, code: 'INTERNAL', message: 'Failed to update board rules' };
    }
    emitChange('boards');
    return { ok: true, board: updated };
}

export type BoardDeleteResult = { ok: true; boardId: string } | BoardWriteRefusal;

/** Delete a board. Whoever manages it may (keeper.ts managesBoard), and so may an operator, whose act is a line in the operator trail (F-19c95a291d). */
export async function deleteBoardById(
    deps: BoardWriteDeps,
    caller: BoardWriteCaller,
    boardId: string,
): Promise<BoardDeleteResult> {
    const { storage } = deps;

    const board = await storage.getBoard(boardId);
    if (!board || !(await knowsBoard(deps, board, caller))) {
        return { ok: false, status: 404, code: 'NOT_FOUND', message: `Board not found: ${boardId}` };
    }
    if (!managesBoard(board, caller) && !(await operatorActsOnBoard(deps, caller.auth, board, 'delete'))) {
        return { ok: false, status: 403, code: 'ACCESS_DENIED', message: 'Only the board owner or operator can delete this board' };
    }

    await storage.deleteBoard(boardId);
    await forgetBoardClosed(storage, deps.config.nodeId, board);
    // Its posts' content risk marks go with it (content-risk/risk-keys.ts).
    await dropPersonRiskPrefix(storage, ownerGhiiOf(board.ownerGaii), `board:${boardId}:`);
    emitChange('boards');
    return { ok: true, boardId };
}
