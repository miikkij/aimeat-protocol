/**
 * @file src/services/realtime/upgrade-guards.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The limits the realtime WebSocket upgrade applies before a socket joins a room
 *   (index-start.ts), in one place (secaudit2026oct26):
 *   - realtimeMaxPayload: the largest frame the socket library receives. Its default is 100 MiB,
 *     received whole before the room's own size check (realtime.max_message_size_bytes, counted in
 *     characters). The limit is three bytes for each character the check allows, plus a margin, so
 *     every frame the check lets through still arrives; a larger one closes the socket with 1009.
 *   - upgradeClientKey: who an anonymous echat upgrade is counted as. The upgrade runs outside
 *     Express, so it read the socket address, which behind the documented same-host proxy is the
 *     proxy's for every visitor. It now applies the Express app's own trust-proxy rule, as req.ip
 *     does, and folds IPv6 to its /64 as the HTTP limiters do.
 *   - EchatDoor: the room an echat upgrade joins, signed in or anonymous. Echat rooms are at most
 *     realtime.echat_max_rooms together (0 is no separate limit), inside realtime.max_rooms,
 *     so they cannot take every room the node's apps use; and a room made for an upgrade whose
 *     handshake then failed is closed when its socket closes, instead of waiting an hour for the
 *     idle reaper.
 *   - visitorMayJoin: may an upgrade that carries no credential join this room? Only a room its
 *     creator opened to visitors, on a node whose operator allows visitor rooms and that does not
 *     keep its content to signed-in accounts. The setting is read at each upgrade.
 *   - maySeePeers: who is given a room's peers over HTTP: the callers the socket would admit.
 * @structure realtimeMaxPayload(limitChars) · upgradeClientKey(request, trust) · visitorMayJoin · maySeePeers · EchatDoor
 * @usage
 *   realtimeWss.options.maxPayload = realtimeMaxPayload(config.realtimeMaxMessageSizeBytes);
 *   const key = upgradeClientKey(request, app.get('trust proxy fn'));
 *   const { room, settle } = await echatDoor.open(roomName, openerKey);
 *   if (!visitorMayJoin(realtimeManager.getRoom(roomId), config, signedInOnly(config))) refuse401();
 * @version-history
 *   2026-12-22 — security review portion 32: maySeePeers (F-a385eb190e); one caller opens at most half
 *     of the echat rooms and never fewer than ten (F-aecb1a79eb); realtimeMaxPayload moved to
 *     ./peer-socket.ts, where the federation relay reads it too.
 *   2026-12-11 — EchatDoor serves the signed-in echat upgrade too (index-start.ts); its room limit
 *     counts every echat room. Comments only.
 *   2026-12-04 — visitorMayJoin: a room its creator opened to visitors admits a connection without a
 *     credential (wish-reaaliaikahuoneen-luoja-saa-avata-huoneen-kirjautumattomille).
 *   2026-10-27 — Initial (secaudit2026oct26: realtimeWss:no-maxPayload, echat-rate-key-socket-address,
 *     getOrCreateRoomByName:anonymous-room-cap-exhaustion).
 */
import type { IncomingMessage } from 'node:http';
import type { AimeatConfig } from '../../config.js';
import { ipRateKey } from '../../middleware/rate-limit.js';
import { logger } from '../../utils/logger.js';
import type { RealtimeManager, RealtimeRoom } from './manager.js';
import { ECHAT_ANONYMOUS_CREATOR } from './internal/yjs.js';

export { realtimeMaxPayload } from './internal/peer-socket.js';

/** Express's compiled trust-proxy function (app.get('trust proxy fn')): is the address at hop `i` a trusted proxy? */
export type TrustProxyFn = (address: string, hop: number) => boolean;

/**
 * The address an upgrade is counted as: the socket address, then each X-Forwarded-For entry from the
 * nearest, for as long as the one before is a trusted proxy (the walk proxy-addr does for req.ip).
 * With no trusted proxy it is the socket address, as before. IPv6 is folded to its /64 (ipRateKey).
 */
export function upgradeClientKey(request: Pick<IncomingMessage, 'socket' | 'headers'>, trust?: TrustProxyFn | null): string {
  const socketAddress = request.socket.remoteAddress ?? '';
  const header = request.headers['x-forwarded-for'];
  const forwarded = (Array.isArray(header) ? header.join(',') : header ?? '')
    .split(',').map(s => s.trim()).filter(Boolean).reverse();
  const hops = [socketAddress, ...forwarded];
  let client = socketAddress;
  if (trust) {
    for (let i = 0; i < hops.length; i++) {
      client = hops[i];
      if (i === hops.length - 1 || !trust(hops[i], i)) break;
    }
  }
  return ipRateKey(client || undefined);
}

/**
 * May a connection that carries no credential join `room` as a visitor? Three conditions, all of
 * them: the room exists and its creator opened it to visitors (open_to_visitors at creation), the
 * operator allows visitor rooms (realtime.visitor_rooms, read now, so turning it off stops the next
 * join), and the node does not keep its content to its own signed-in accounts. A room that is
 * missing and a room that is closed to visitors answer the same, so the answer does not say whether
 * a room id exists.
 */
export function visitorMayJoin(
  room: Pick<RealtimeRoom, 'openToVisitors'> | null,
  config: Pick<AimeatConfig, 'realtimeVisitorRooms'>,
  signedInOnlyNode: boolean,
): boolean {
  return room !== null && room.openToVisitors === true && config.realtimeVisitorRooms === true && !signedInOnlyNode;
}

/**
 * May this caller read who is in `room` and the state their apps sent there (GET
 * /v1/realtime/rooms/:roomId)? Whoever the socket would let in: a caller with a credential, a
 * connection of a node in anonymous mode, and a visitor of a room opened to visitors. The room's own
 * facts and its number of peers stay public (security review portion 32, F-a385eb190e).
 */
export function maySeePeers(
  room: Pick<RealtimeRoom, 'openToVisitors'>,
  config: Pick<AimeatConfig, 'realtimeVisitorRooms'>,
  caller: { signedIn: boolean; anonymousMode: boolean; signedInOnlyNode: boolean },
): boolean {
  if (caller.signedIn) return true;
  if (caller.anonymousMode && !caller.signedInOnlyNode) return true;
  return visitorMayJoin(room, config, caller.signedInOnlyNode);
}

/** The echat rooms one caller may always hold open, whatever the node's limit is. */
const ECHAT_ROOMS_PER_OPENER_MIN = 10;

/** The room an echat upgrade joins, signed in or anonymous, with the echat room limit and the unjoined-room cleanup. */
export class EchatDoor {
  /** Upgrades between the room lookup and the end of their handshake, per room id. */
  private pending = new Map<string, number>();
  /** Who opened each echat room that is open, per room name (an echat room is found by its name). */
  private openers = new Map<string, string>();

  constructor(
    private manager: RealtimeManager,
    private config: Pick<AimeatConfig, 'realtimeEchatMaxRooms'>,
  ) { }

  /**
   * The room named `name`, made when there is none. Throws ROOM_LIMIT_REACHED when there already are
   * realtime.echat_max_rooms echat rooms (and, from createRoom, when the node holds realtime.max_rooms),
   * and INVALID_ROOM_NAME as getOrCreateRoomByName does. `settle` is called once the handshake has
   * ended either way, and again harmlessly: a room nobody joined is then closed.
   *
   * `opener` is who the upgrade is counted as: the account, or the network address without one. One
   * opener makes at most half of the node's echat rooms, and never fewer than ten, so one caller
   * cannot take them all; joining a room that is open is not counted.
   */
  async open(name: string, opener?: string): Promise<{ room: RealtimeRoom; settle: () => void }> {
    const echatRooms = this.manager.listAllRooms().filter(r => r.createdBy === ECHAT_ANONYMOUS_CREATOR);
    const cap = this.config.realtimeEchatMaxRooms;
    if (cap > 0 && !echatRooms.some(r => r.name === name) && echatRooms.length >= cap) {
      throw new Error('ROOM_LIMIT_REACHED');
    }
    for (const open of [...this.openers.keys()]) if (!echatRooms.some(r => r.name === open)) this.openers.delete(open);
    if (cap > 0 && opener !== undefined && !echatRooms.some(r => r.name === name)) {
      const held = [...this.openers.values()].filter(o => o === opener).length;
      if (held >= Math.max(ECHAT_ROOMS_PER_OPENER_MIN, Math.floor(cap / 2))) throw new Error('ROOM_LIMIT_REACHED');
      this.openers.set(name, opener);   // the manager holds the room before its first await, so the next upgrade counts it
    }
    const room = await this.manager.getOrCreateRoomByName(name, ECHAT_ANONYMOUS_CREATOR);
    this.pending.set(room.id, (this.pending.get(room.id) ?? 0) + 1);
    let settled = false;
    const settle = (): void => {
      if (settled) return;
      settled = true;
      const left = (this.pending.get(room.id) ?? 1) - 1;
      if (left > 0) { this.pending.set(room.id, left); return; }
      this.pending.delete(room.id);
      const live = this.manager.getRoom(room.id);
      if (live && live.peers.size === 0) {
        void this.manager.closeRoom(room.id).catch(err => logger.warn('echat: an unjoined room was not closed', { roomId: room.id, error: String(err) }));
      }
    };
    return { room, settle };
  }
}
