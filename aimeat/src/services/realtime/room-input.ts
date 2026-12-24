/**
 * @file src/services/realtime/room-input.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The one check of what a caller sends to make a realtime room (POST /v1/realtime/rooms),
 *   and the one shape of a peer's name in a room.
 *
 *   WHY. A room's name, app type and tags are held in memory and answered to every caller of the
 *   public room list, and its place count decides who may join. Each field therefore has a type and a
 *   length here, so one room cannot make the list fail or grow for everybody (security review
 *   portion 32, F-8d91edb635, F-b82fcabb52).
 *
 *   WHAT STAYS. A max_peers over the node's own limit is lowered to it by the manager, as before; a
 *   field sent as null counts as not sent; and a whole number written as text ("8", what a form field
 *   gives) is read as that number, because rooms are made that way today.
 * @structure ROOM_NAME_MAX · ROOM_TAGS_MAX · ROOM_TAG_LENGTH_MAX · readRoomInput(body) · PEER_NAME_MAX · peerNameOf(raw)
 * @usage
 *   const input = readRoomInput(req.body);
 *   if (!input.ok) { res.status(400).json(error(nodeId, 'INVALID_INPUT', input.message)); return; }
 * @version-history
 *   2026-12-24 — show_accounts, true or false (security review, item 32.3; Jouni, 2026-12-24).
 *   2026-12-22 — Initial (security review portion 32).
 */

/** The most characters of a room's `name` and `app_type`. */
export const ROOM_NAME_MAX = 200;
/** The most tags one room has, and the most characters of one tag. */
export const ROOM_TAGS_MAX = 32;
export const ROOM_TAG_LENGTH_MAX = 100;

export interface RoomInput {
  appType: string;
  name: string;
  maxPeers?: number;
  isPublic?: boolean;
  openToVisitors: boolean;
  showAccounts: boolean;
  tags?: string[];
}

export type RoomInputAnswer = { ok: true; input: RoomInput } | { ok: false; message: string };

/** A whole number, also one written as text; undefined when it is neither. */
function wholeNumber(raw: unknown): number | undefined {
  const n = typeof raw === 'string' && /^\d{1,9}$/.test(raw) ? Number(raw) : raw;
  return typeof n === 'number' && Number.isInteger(n) ? n : undefined;
}

function refused(message: string): RoomInputAnswer {
  return { ok: false, message };
}

/** Read the body of a room creation, or say which field is wrong and what it takes. */
export function readRoomInput(body: unknown): RoomInputAnswer {
  const { app_type, name, max_peers, is_public, open_to_visitors, show_accounts, tags } = (body ?? {}) as Record<string, unknown>;
  if (!app_type || typeof app_type !== 'string') return refused('app_type is required');
  if (!name || typeof name !== 'string') return refused('name is required');
  if (app_type.length > ROOM_NAME_MAX) return refused(`app_type is ${app_type.length} characters; use at most ${ROOM_NAME_MAX}`);
  if (name.length > ROOM_NAME_MAX) return refused(`name is ${name.length} characters; use at most ${ROOM_NAME_MAX}`);
  if (open_to_visitors !== undefined && typeof open_to_visitors !== 'boolean') return refused('open_to_visitors is true or false');
  if (show_accounts !== undefined && show_accounts !== null && typeof show_accounts !== 'boolean') return refused('show_accounts is true or false');
  if (is_public !== undefined && is_public !== null && typeof is_public !== 'boolean') return refused('is_public is true or false');

  let maxPeers: number | undefined;
  if (max_peers !== undefined && max_peers !== null) {
    maxPeers = wholeNumber(max_peers);
    if (maxPeers === undefined || maxPeers < 1) return refused('max_peers is a whole number, 1 or more; leave it out for the node\'s own limit');
  }

  let tagList: string[] | undefined;
  if (tags !== undefined && tags !== null) {
    if (!Array.isArray(tags) || tags.some(t => typeof t !== 'string')) return refused('tags is a list of strings');
    if (tags.length > ROOM_TAGS_MAX) return refused(`tags has ${tags.length} entries; use at most ${ROOM_TAGS_MAX}`);
    if ((tags as string[]).some(t => t.length > ROOM_TAG_LENGTH_MAX)) return refused(`one tag is at most ${ROOM_TAG_LENGTH_MAX} characters`);
    tagList = tags as string[];
  }

  return {
    ok: true,
    input: {
      appType: app_type, name, openToVisitors: open_to_visitors === true, showAccounts: show_accounts === true,
      ...(maxPeers !== undefined ? { maxPeers } : {}),
      ...(typeof is_public === 'boolean' ? { isPublic: is_public } : {}),
      ...(tagList ? { tags: tagList } : {}),
    },
  };
}

/** The most characters of a peer's name; a longer one is cut, never refused. */
export const PEER_NAME_MAX = 128;

/**
 * The name a peer goes by in its room, from `?nick=` or a `set-name` message: text of at most
 * PEER_NAME_MAX characters, or null when there is no name in it. The app chooses the name for its
 * player, so it says nothing about who is signed in (F-712aa16731).
 */
export function peerNameOf(raw: unknown): string | null {
  const text = typeof raw === 'number' ? String(raw) : raw;
  if (typeof text !== 'string' || !text) return null;
  // A cut through a surrogate pair leaves half a character; it goes too.
  return text.length <= PEER_NAME_MAX ? text : text.slice(0, PEER_NAME_MAX).replace(/[\uD800-\uDBFF]$/, '');
}
