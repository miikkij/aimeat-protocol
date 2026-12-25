/**
 * @file src/services/realtime/removal.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Who a participant of a realtime room is to the node, and what a removal by the room's
 *   maker means afterwards (security review, items 32.3 and 32.4; Jouni, 2026-12-24).
 *
 *   WHO. A participant's chosen name is the app's word. The node itself knows one of two things: the
 *   account of the credential the socket came with (a person's own session, an app in their name and
 *   their agent are one account), or, without an account, only where the connection came from: the
 *   network address and the browser's description of itself. The second is kept as a short digest in
 *   this process and is never sent to anyone.
 *
 *   AFTER A REMOVAL. The account cannot come back while the room lives. A connection without an account
 *   from the same place is refused for REENTRY_WAIT_MS only, because the phones of one hall share one
 *   address and may be of one model. The account that made the room is never kept out of it: removing
 *   one of its own connections closes that connection. An erased account's name may be registered again
 *   by someone else, so the erasure takes the name off every room's removals (letBackIn).
 * @structure PeerWho · NOBODY · whoJoins() · RoomRemovals · newRemovals() · REMOVED_CLOSE · REENTRY_WAIT_MS ·
 *   mayManageRoom() · isMakers() · keepOut() · isKeptOut() · letBackIn()
 * @usage
 *   if (isKeptOut(room.removals, who)) { ws.close(REMOVED_CLOSE.code, REMOVED_CLOSE.reason); return null; }
 * @version-history
 *   2026-12-25 — mayRemoveParticipants is mayManageRoom: closing the room asks it too (security review,
 *     item E4).
 *   2026-12-24 — Initial (security review, items 32.3 and 32.4).
 */
import { createHash } from 'node:crypto';
import { isAnonymousPrincipal } from '../../auth/anonymous-principal.js';
import { isSameOwner, ownerCoordinate } from '../../utils/gaii.js';

/** Who a participant is to the node: the account's name, or the digest of where the connection came from. */
export interface PeerWho {
  /** The account (`alice@node-id`) behind the socket's credential; null for a participant without an account. */
  account: string | null;
  /** The digest of the network address and User-Agent; null when the caller of joinRoom does not know it. */
  trace: string | null;
}

/** A participant the node knows nothing about. */
export const NOBODY: PeerWho = { account: null, trace: null };

/** The credential a socket was opened with, as the upgrade verified it. */
type SocketAuth = { sub: string; owner: string; roles: string[]; federated?: boolean; homeNode?: string };

/**
 * Who opens this socket. `auth` is the verified credential, or null when it came with none; the node's
 * shared anonymous agent is no account. `clientKey` is upgradeClientKey()'s answer for the request.
 */
export function whoJoins(auth: SocketAuth | null, nodeId: string, clientKey: string, userAgent: string | undefined): PeerWho {
  return {
    account: auth && !isAnonymousPrincipal(auth) ? ownerCoordinate(auth, nodeId) : null,
    trace: createHash('sha256').update(`${clientKey}\n${userAgent ?? ''}`).digest('base64url').slice(0, 22),
  };
}

/** Whom the maker removed from one room: accounts for the room's life, connections without one until a time. */
export interface RoomRemovals { accounts: Set<string>; traces: Map<string, number> }

export function newRemovals(): RoomRemovals {
  return { accounts: new Set(), traces: new Map() };
}

/** What a removed participant's socket is closed with, and one that tries to come back. */
export const REMOVED_CLOSE = { code: 4410, reason: 'removed_from_room' } as const;

/** How long a connection without an account is refused after a removal from the same place. */
export const REENTRY_WAIT_MS = 15 * 60_000;

/** Is `account` the one whose room this is? An encrypted chat room without a maker is nobody's. */
export function isMakers(createdBy: string, account: string | null): boolean {
  return account !== null && createdBy.includes('@') && isSameOwner(createdBy, account);
}

/**
 * May this caller remove a participant of a room, or close the room? The person who made it, and every
 * agent and app that acts for that person, each with the permission that makes a room (`social:write`).
 */
export function mayManageRoom(createdBy: string, caller: { principal: string; has(word: string): boolean }): boolean {
  return isMakers(createdBy, caller.principal) && caller.has('social:write');
}

/** What the removed participant meets when it tries again. */
export type Reentry = 'blocked' | 'limited' | 'open';

/**
 * Keep a removed participant out: its account for the room's life, and a connection without an account
 * from the same place for REENTRY_WAIT_MS, so the account does not come straight back as nobody.
 */
export function keepOut(removals: RoomRemovals, createdBy: string, who: PeerWho, now = Date.now()): Reentry {
  if (isMakers(createdBy, who.account)) return 'open';
  for (const [trace, until] of removals.traces) if (until <= now) removals.traces.delete(trace);
  if (who.trace) removals.traces.set(who.trace, now + REENTRY_WAIT_MS);
  if (who.account) { removals.accounts.add(who.account); return 'blocked'; }
  return who.trace ? 'limited' : 'open';
}

/** Was whoever opens this socket removed from the room, and not let back yet? */
export function isKeptOut(removals: RoomRemovals, who: PeerWho, now = Date.now()): boolean {
  if (who.account) return removals.accounts.has(who.account);
  return who.trace !== null && (removals.traces.get(who.trace) ?? 0) > now;
}

/** Forget the removals of an erased account: whoever registers its name next was removed from nothing. */
export function letBackIn(rooms: Iterable<{ removals: RoomRemovals }>, account: string): void {
  for (const room of rooms) room.removals.accounts.delete(account);
}
