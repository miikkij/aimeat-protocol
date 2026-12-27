/**
 * @file src/services/boards/internal/subscribers.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Telling a board's subscribers that a post landed.
 *
 *   It moved out of routes/boards.ts because the MCP door could not reach it there: the function was
 *   a closure inside workBoardRouter, so `aimeat_board_post` wrote the post and nobody heard about
 *   it. A subscriber is an agent that asked to be told — the whole point is that it does not poll —
 *   so a post made through a tool call was invisible to every one of them until they looked.
 *
 *   Fire-and-forget by design: a subscriber whose callback is down must not fail the post. The
 *   outbound call goes through safeFetch, which validates the URL and re-validates redirects, because
 *   the callback URL is supplied by the subscriber and a redirect bounce is otherwise an SSRF.
 *
 *   THE READ RULE IS ASKED AT DELIVERY, NOT ONLY AT SUBSCRIBE. A subscription row is a standing
 *   request, never standing authorization: between the subscribe and the post, the keeper can take
 *   the subscriber off the roster, an organism can drop its owner, or the board's level can narrow.
 *   Until 2026-10-20 none of those stopped the delivery, so a principal whose GET of the posts
 *   answered 403 still received every new post's board id, post id, author, title and category.
 *
 *   ONE SUBSCRIBER AT A TIME, EACH ON ITS OWN (security review portion 32). An error while one
 *   subscriber is handled stops that one and no other. The outbound calls share CALLBACK_SLOTS, given
 *   out in turn between the accounts that receive them, and one account's addresses are called at most
 *   CALLBACKS_PER_MINUTE times a minute, so posts on a board cannot make this node send without a
 *   bound. An address that fails CALLBACK_FAILURES_MAX times in a row is not called again until its
 *   holder subscribes again.
 *
 *   WHAT WAITS AND WHAT ENDS. The subscription of a deactivated account, and of an app or agent whose
 *   permission to read boards was taken away, gets nothing and stays: both can be given back. The
 *   subscription of an identity that may no longer read the board, of an app whose permissions the
 *   person ended, and of an ecosystem app that is gone, is deleted.
 * @structure
 *   - notifyBoardSubscribers() — one call per post, returns immediately
 *   - deliverBoardPost() — the same, answered when every delivery has ended (the tests await it)
 *   - boardSubscriberAdmitted() — the read rule for one stored subscription
 * @usage notifyBoardSubscribers({ storage, config }, boardId, { id, authorGaii, title, category, tags });
 * @version-history
 *   2026-12-22 — Each subscriber on its own, a bound on the calls, a deactivated account waits, an ended
 *     app's subscription ends, a post its reader is not shown is not announced, and a failing address is
 *     no longer called (security review portion 32: F-ee6ca28349, F-1075ab1f88, F-f84abc7e2e,
 *     F-c54bcf2440, F-387fdb6ded, F-9c4ff74ac5).
 *   2026-12-16 — A subscriber that is a member account of a person of another server: the person's home gets each
 *     new post as a copy, through the member account's copy path (federation phase B.2).
 *   2026-10-20 — Every delivery asks boardVisibleToCaller for the subscriber, and a subscription
 *     that no longer passes is deleted instead of delivered (secaudit 2026-10,
 *     board-subscribers:notify-without-read-recheck).
 *   v1.0.0 — 2026-08-11 — Extracted from routes/boards.ts so both doors notify (August 2026 audit,
 *     the side-effect sweep).
 */
import type { BoardRecord, BoardSubscriptionRecord, Storage } from '../../../storage/interface.js';
import { safeFetch } from '../../../utils/url-validator.js';
import { logger } from '../../../utils/logger.js';
import { localAccountOf, ownerGhiiOf } from '../../../utils/gaii.js';
import { boardVisibleToCaller } from '../write.js';
import { randomUUID } from 'node:crypto';
import type { AimeatConfig } from '../../../config.js';
import { homeOfMemberAccount, forwardToHome } from '../../federation/member-account/forward-home.js';
import { deactivatedSince } from '../../account/deactivated.js';
import { accountLimiter } from '../../account/limits.js';
import { SlotPool } from '../../process/slot-pool.js';
import type { BoardSessionAuth } from '../../boards-read/keeper.js';
import { postForReader } from '../../boards-read/posts-page.js';
import { closedBoardScopeRefusal, isOpenBoard } from '../../boards-read/read-scope.js';
import { callbackStopped, endedWithApp } from '../subscriptions.js';

/** How long a subscriber's callback has to answer before the delivery is abandoned. */
const CALLBACK_TIMEOUT_MS = 10_000;
/** Callback calls this process has open at once, over every board. */
const CALLBACK_SLOTS = 50;
/** Calls to the addresses of one account in a minute. Ten a second is above any board's own pace. */
const CALLBACKS_PER_MINUTE = 600;

const callbackSlots = new SlotPool(CALLBACK_SLOTS);
const callbackPace = accountLimiter('limit:board-callback', { windowMs: 60_000, max: CALLBACKS_PER_MINUTE }, (max, s) =>
    `The addresses of this account were called ${max} times in the last minute, the most this node calls them. Calls go out again in ${s} seconds.`);

interface Deps { storage: Storage; config: AimeatConfig }
/** The post as the callback names it. */
export interface NotifiedPost { id: string; authorGaii: string; title: string; category?: string; tags: string[] }

/**
 * May this stored subscriber still read the board? The same rule subscribing asked
 * (boardVisibleToCaller), with the session facts rebuilt from the subscriber's own identity: an
 * organism board is decided on the stored membership, and an identity of another node belongs to no
 * organism here, so localAccountOf answers null for it and audience.ts refuses.
 */
export function boardSubscriberAdmitted(
    storage: Storage,
    board: Pick<BoardRecord, 'visibility' | 'ownerGaii' | 'allowedGaiis'>,
    gaii: string,
): Promise<boolean> {
    return boardVisibleToCaller(storage, board, { gaii, auth: subscriberSession(gaii) });
}

function subscriberSession(gaii: string): BoardSessionAuth {
    const owner = localAccountOf(gaii);
    return { sub: gaii, ...(owner ? { owner } : {}) };
}

/**
 * The session this subscriber would read the board with, rebuilt from what is stored about it, or null
 * when it was made by something that no longer exists: an app whose grant ended, an ecosystem app that
 * is gone or disconnected.
 */
async function subscriberAuth(storage: Storage, sub: BoardSubscriptionRecord): Promise<BoardSessionAuth | null> {
    const base = subscriberSession(sub.gaii);
    if (sub.appGrantId) {
        const grant = await storage.getAppGrant(sub.appGrantId);
        if (await endedWithApp(storage, sub)) return null;
        return { ...base, roles: ['app'], scopes: grant?.scopes ?? [], app_grant: sub.appGrantId };
    }
    if (sub.gaii.startsWith('eco:')) {
        const eco = await storage.getEcosystemApp(sub.gaii);
        if (!eco || eco.status === 'revoked') return null;
        return { ...base, roles: ['ecosystem'], scopes: eco.scopes };
    }
    if (sub.gaii.includes('#')) {
        return { ...base, roles: ['agent'], scopes: (await storage.getAgent(sub.gaii))?.defaultScopes ?? [] };
    }
    return { ...base, roles: ['owner'] };
}

/** Do the subscriber's filters let this post through? A stored filter of another shape is no filter. */
function passesFilters(sub: BoardSubscriptionRecord, post: NotifiedPost): boolean {
    const categories = Array.isArray(sub.filters?.categories) ? sub.filters.categories : [];
    const tags = Array.isArray(sub.filters?.tags) ? sub.filters.tags : [];
    if (categories.length && post.category && !categories.includes(post.category)) return false;
    return !tags.length || tags.some(t => post.tags.includes(t));
}

/** Does this subscriber hear about the post, and is its address to be called? A copy to another node goes from here. */
async function isToBeCalled(deps: Deps, board: BoardRecord, sub: BoardSubscriptionRecord, post: NotifiedPost): Promise<boolean> {
    const { storage, config } = deps;
    // Don't notify the author of their own post
    if (sub.gaii === post.authorGaii) return false;
    const auth = await subscriberAuth(storage, sub);
    // Who may read the board is decided again here, because a subscription outlives the
    // access it was made under and no path that ends that access removes the row.
    if (!auth || !(await boardSubscriberAdmitted(storage, board, sub.gaii))) {
        await storage.deleteBoardSubscription(sub.boardId, sub.gaii, sub.id);
        logger.info('Board subscription dropped', {
            boardId: sub.boardId, gaii: sub.gaii, why: auth ? 'the subscriber may no longer read the board' : 'what made it no longer exists',
        });
        return false;
    }
    if (!passesFilters(sub, post)) return false;
    if (await deactivatedSince(storage, sub.gaii)) return false;
    // The post is announced to whoever a read of it would show it to, and to nobody else: the permission
    // to read closed boards, the board's classification, and the posts above a reply.
    if (!isOpenBoard(board) && await closedBoardScopeRefusal(deps, auth)) return false;
    if (!('post' in await postForReader(deps, { viewer: sub.gaii, auth }, board, post.id))) return false;

    // A subscriber that is a member account of a person of another server (or its agent): the
    // person's home gets the notice as a copy, as a message to the member account reaches them
    // (federation phase B.2, member-account/forward-home.ts).
    const account = ownerGhiiOf(sub.gaii);
    const home = await homeOfMemberAccount(storage, account);
    if (home) {
        void forwardToHome({ storage, config }, account, home, {
            id: randomUUID(), senderGhii: ownerGhiiOf(post.authorGaii),
            subject: `New post on the board ${board.name}`,
            body: `${post.title}\n\nBoard ${board.name} (${board.id}) on ${config.nodeId}, post ${post.id}${post.category ? `, ${post.category}` : ''}.`,
            createdAt: new Date().toISOString(),
        });
    }
    if (!sub.callbackUrl || callbackStopped(sub)) return false;
    const turn = callbackPace.here(sub.gaii);
    if (!turn.ok) logger.warn('Board callback not sent', { boardId: board.id, gaii: sub.gaii, reason: turn.message });
    return turn.ok;
}

/** The one outbound call, and what it says about the address. */
async function callBack(storage: Storage, boardId: string, sub: BoardSubscriptionRecord, post: NotifiedPost): Promise<void> {
    const lane = ownerGhiiOf(sub.gaii);
    await callbackSlots.acquire(lane);
    let failed: string | null = null;
    try {
        const res = await safeFetch(sub.callbackUrl!, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                event: 'board.new_post',
                board_id: boardId,
                post_id: post.id,
                author_gaii: post.authorGaii,
                title: post.title,
                category: post.category,
                timestamp: new Date().toISOString(),
            }),
            signal: AbortSignal.timeout(CALLBACK_TIMEOUT_MS),
        });
        if (!res.ok) failed = `the address answered ${res.status}`;
        // The answer's text is not read; a body left open keeps the connection.
        void res.body?.cancel().catch((err: unknown) => logger.debug('Board callback answer not closed', { boardId, error: String(err) }));
    } catch (err) {
        failed = String(err);
    } finally {
        callbackSlots.release(lane);
    }
    if (failed) logger.warn('Board subscription notification failed', { boardId, gaii: sub.gaii, error: failed });
    // A good call writes only when there are failures to clear.
    if (failed || sub.failureCount) await storage.recordBoardCallback(boardId, sub.gaii, !failed);
}

/** Tell every subscriber of the board, and answer when each has been told or given up on. Never rejects. */
export async function deliverBoardPost(deps: Deps, boardId: string, post: NotifiedPost): Promise<void> {
    try {
        const [board, subs] = await Promise.all([deps.storage.getBoard(boardId), deps.storage.listBoardSubscriptions(boardId)]);
        if (!board) return;
        const calls: Promise<void>[] = [];
        for (const sub of subs) {
            const failed = (err: unknown): void => {
                logger.warn('A board subscriber could not be told about a post', { boardId, gaii: sub.gaii, error: String(err) });
            };
            // Decided one after another, called side by side.
            try {
                if (await isToBeCalled(deps, board, sub, post)) calls.push(callBack(deps.storage, boardId, sub, post).catch(failed));
            } catch (err) {
                failed(err);
            }
        }
        await Promise.all(calls);
    } catch (err) {
        logger.warn('notifyBoardSubscribers: ignore', { boardId, error: String(err) });
    }
}

export function notifyBoardSubscribers(deps: Deps, boardId: string, post: NotifiedPost): void {
    void deliverBoardPost(deps, boardId, post);
}
