/**
 * @file src/services/boards/subscriptions.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A board subscription: made, ended with the app that made it, and listed for its holder.
 *   POST /v1/boards/:boardId/subscribe, aimeat_board_subscribe and GET /v1/boards/subscriptions call it.
 *   The delivery to it is services/boards/internal/subscribers.ts.
 *
 *   A subscription with a callback address makes the node send to that address for as long as it stands.
 *   So it asks more than following a board does: the permission to write on boards (an app or agent; the
 *   person in person holds it), an address this node may call (validateOutboundUrl, as the agent webhook
 *   asks), and a place under MAX_CALLBACKS_PER_ACCOUNT. A subscription an app made names the app's grant
 *   and ends with it (security review portion 32: F-ee6ca28349, F-1075ab1f88, F-c54bcf2440, C8).
 *   Subscriptions made before 2026-12-22 stay as they are.
 * @structure MAX_CALLBACKS_PER_ACCOUNT · CALLBACK_FAILURES_MAX · subscribeToBoard · endedWithApp · boardSubscriptionsOf
 * @usage const out = await subscribeToBoard({ storage, config }, { gaii, roles, auth: req.auth }, { boardId, callbackUrl, filters });
 * @version-history
 *   2026-12-25 — A board the caller has no relation to answers as a missing one (known-to.ts; consumer
 *     accounts phase 1, row 7).
 *   v1.0.0 — 2026-12-22 — subscribeToBoard moved from services/boards/write.ts, with the checks above.
 */
import { randomBytes } from 'node:crypto';
import { z } from 'zod';
import { INPUT_LIMITS } from '../../models/input-limits.js';
import type { Storage, BoardRecord, BoardSubscriptionRecord } from '../../storage/interface.js';
import { ownerGhiiOf } from '../../utils/gaii.js';
import { scopeIsCovered } from '../../utils/scope-coverage.js';
import { validateOutboundUrl } from '../../utils/url-validator.js';
import { credentialKind } from '../caller-facts.js';
import { emitChange } from '../event-bus.js';
import { serviceAsk } from '../permission-ask.js';
import { knowsBoard } from '../boards-read/known-to.js';
import { closedBoardScopeRefusal, isOpenBoard } from '../boards-read/read-scope.js';
import { boardVisibleToCaller, type BoardWriteCaller, type BoardWriteDeps, type BoardWriteRefusal } from './write.js';

/** The most callback addresses one account (the person and their agents and apps) has on one board. */
export const MAX_CALLBACKS_PER_ACCOUNT = 20;
/** Calls in a row an address does not take before the node stops calling it, as the agent webhook's. */
export const CALLBACK_FAILURES_MAX = 10;

const CALLBACK_WORD = 'social:write';

/** The filters as aimeat_board_subscribe declares them. */
const FiltersSchema = z.object({
    categories: z.array(z.string().max(INPUT_LIMITS.name)).max(100).optional(),
    tags: z.array(z.string().max(INPUT_LIMITS.name)).max(100).optional(),
});

export type BoardSubscribeResult = { ok: true; subscription: BoardSubscriptionRecord } | BoardWriteRefusal;

/** Did an app make this subscription, and is the app's grant gone? */
export async function endedWithApp(storage: Storage, sub: Pick<BoardSubscriptionRecord, 'appGrantId'>): Promise<boolean> {
    if (!sub.appGrantId) return false;
    const grant = await storage.getAppGrant(sub.appGrantId);
    return !grant || grant.revoked;
}

/** Why this caller may not have the node call this address, or null when it may. The number is asked at the write. */
async function callbackRefusal(deps: BoardWriteDeps, caller: BoardWriteCaller, url: unknown): Promise<BoardWriteRefusal | null> {
    const kind = caller.auth ? credentialKind(caller.auth) : 'owner';
    if (kind !== 'owner' && kind !== 'visitor' && !scopeIsCovered([...(caller.auth?.scopes ?? [])], CALLBACK_WORD)) {
        const ask = kind === 'agent' ? serviceAsk(caller.gaii, [CALLBACK_WORD], deps.config.baseUrl) : null;
        return {
            ok: false, status: 403, code: 'SCOPE_DENIED', scopeNeeded: [CALLBACK_WORD],
            message: `A callback_url makes this node send to that address, which needs the permission ${CALLBACK_WORD}. ${ask?.text ?? 'The person who uses this app allows it there.'} Without callback_url you can follow the board as you are.`,
        };
    }
    if (typeof url !== 'string' || url.length > INPUT_LIMITS.url) {
        return { ok: false, status: 400, code: 'INVALID_URL', message: `callback_url must be an address of at most ${INPUT_LIMITS.url} characters` };
    }
    // A name with no answer from DNS now is kept, as before 2026-12-22: the receiver may not be up yet, each
    // send checks the address again, and CALLBACK_FAILURES_MAX ends the calls to one that never answers.
    const check = await validateOutboundUrl(url);
    if (!check.valid && !check.reason?.startsWith('DNS resolution')) return { ok: false, status: 400, code: 'INVALID_URL', message: check.reason ?? 'URL is not allowed' };
    return null;
}

/** Subscribe an identity to a board's new posts. */
export async function subscribeToBoard(
    deps: BoardWriteDeps,
    caller: BoardWriteCaller,
    input: { boardId: string; callbackUrl?: unknown; filters?: unknown },
): Promise<BoardSubscribeResult> {
    const { storage } = deps;

    const board = await storage.getBoard(input.boardId);
    if (!board || !(await knowsBoard(deps, board, caller))) {
        return { ok: false, status: 404, code: 'NOT_FOUND', message: `Board not found: ${input.boardId}` };
    }
    if (!(await boardVisibleToCaller(storage, board, caller))) {
        return { ok: false, status: 403, code: 'ACCESS_DENIED', message: 'You do not have access to this board' };
    }
    const filters = FiltersSchema.nullish().safeParse(input.filters);
    if (!filters.success) {
        return { ok: false, status: 400, code: 'VALIDATION_ERROR', message: `filters takes categories and tags, each a list of at most 100 texts of ${INPUT_LIMITS.name} characters` };
    }
    const wantsCallback = input.callbackUrl !== undefined && input.callbackUrl !== null && input.callbackUrl !== '';
    if (wantsCallback) {
        const refused = await callbackRefusal(deps, caller, input.callbackUrl);
        if (refused) return refused;
    }

    // A row whose app is gone, or whose address the node stopped calling, is what this call replaces.
    const existing = await storage.getBoardSubscription(input.boardId, caller.gaii);
    if (existing && !(await endedWithApp(storage, existing)) && !(wantsCallback && callbackStopped(existing))) {
        return { ok: false, status: 409, code: 'CONFLICT', message: 'Already subscribed to this board' };
    }

    const record: BoardSubscriptionRecord = {
        id: `sub-${randomBytes(8).toString('hex')}`,
        boardId: input.boardId,
        gaii: caller.gaii,
        ...(wantsCallback ? { callbackUrl: input.callbackUrl as string } : {}),
        ...(filters.data ? { filters: filters.data } : {}),
        ...(caller.auth?.app_grant ? { appGrantId: caller.auth.app_grant } : {}),
        createdAt: new Date().toISOString(),
    };
    const subscription = wantsCallback
        ? await storage.createBoardCallback(record, ownerGhiiOf(caller.gaii), MAX_CALLBACKS_PER_ACCOUNT)
        : await storage.transaction(async () => ((await storage.holdBoard(input.boardId)) ? storage.createBoardSubscription(record) : null));
    // The board was deleted since it was read: a row stored now would stay on a board that is gone.
    if (!subscription) {
        return { ok: false, status: 404, code: 'NOT_FOUND', message: `Board not found: ${input.boardId}` };
    }
    if (subscription === 'full') {
        return {
            ok: false, status: 409, code: 'CALLBACK_LIMIT',
            message: `This account already has ${MAX_CALLBACKS_PER_ACCOUNT} callback addresses on this board, the most one account may have. Unsubscribe one of its agents to add another, or subscribe without callback_url and read the board.`,
        };
    }

    // A subscription changes what the board view says about itself, so the open page hears it.
    emitChange('boards');
    return { ok: true, subscription };
}

/** Has the node stopped calling this subscription's address? */
export function callbackStopped(sub: Pick<BoardSubscriptionRecord, 'callbackUrl' | 'failureCount'>): boolean {
    return !!sub.callbackUrl && (sub.failureCount ?? 0) >= CALLBACK_FAILURES_MAX;
}

/** One subscription as its holder reads it: the board only while they may still see it. */
export interface HeldBoardSubscription { sub: BoardSubscriptionRecord; board: BoardRecord | null; app?: string }

/**
 * The caller's own subscriptions. A board they may no longer read comes without its record, so its name
 * and text do not follow a reader who lost the access; the row goes at the next post.
 */
export async function boardSubscriptionsOf(deps: BoardWriteDeps, caller: BoardWriteCaller): Promise<HeldBoardSubscription[]> {
    const { storage } = deps;
    const closed = await closedBoardScopeRefusal(deps, caller.auth);
    return Promise.all((await storage.listSubscriptionsByAgent(caller.gaii)).map(async sub => {
        const board = await storage.getBoard(sub.boardId);
        const seen = !!board && (isOpenBoard(board) || !closed) && await boardVisibleToCaller(storage, board, caller);
        const grant = sub.appGrantId ? await storage.getAppGrant(sub.appGrantId) : null;
        return { sub, board: seen ? board : null, ...(grant ? { app: grant.appName || grant.app } : {}) };
    }));
}
