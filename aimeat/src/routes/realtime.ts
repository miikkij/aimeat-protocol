/**
 * @file src/routes/realtime.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Realtime "rooms" API (gated by config.realtimeEnabled). Lets authenticated
 *   principals create and list rooms for realtime/multiplayer apps, returning a WebSocket URL;
 *   delegates room lifecycle to the RealtimeManager and honours room limits.
 *
 * @structure
 *   - realtimeRouter(config, storage, realtimeManager, peers?): builds the router
 *   - POST /v1/realtime/rooms: create a room (503 when disabled, 429 on ROOM_LIMIT_REACHED and on
 *     OWNER_ROOM_LIMIT)
 *   - additional room listing/lookup routes over realtimeManager
 *
 * @version-history
 *   2027-01-02 — POST /v1/realtime/relay refuses a field that is not text and an address that is not http, https,
 *     ws or wss, 400 INVALID_INPUT.
 *   2026-12-28 — A room whose maker's content is kept from the public (moderation.hide_closed_content) is in no
 *     open list, and its own answer leaves out the name, the tags and the maker (security review portion 85, B-6).
 *   2026-12-25 — DELETE /v1/realtime/rooms/:roomId is open to every agent and app of the account that made
 *     the room, with social:write, as removing a participant is (security review, item E4; Jouni, 2026-12-25).
 *   2026-12-24 — DELETE /v1/realtime/rooms/:roomId/peers/:peerId removes a participant: the account that made
 *     the room, its agents and its apps with social:write, or an operator. POST /v1/realtime/rooms takes
 *     show_accounts, and the answers about such a room carry it and each peer's account (security review,
 *     items 32.3 and 32.4; Jouni, 2026-12-24). GET /v1/realtime/rooms/:roomId gives no peers to an account
 *     the maker removed, and says removed_from_room.
 *   2026-12-22 — security review portion 32. POST /v1/realtime/rooms checks every field's type and length
 *     (services/realtime/room-input.ts; F-8d91edb635, F-b82fcabb52). DELETE /v1/realtime/rooms/:roomId
 *     asks social:write, as the create does (F-05b08e446a), and a person in person closes a room their
 *     own agent opened. GET /v1/realtime/rooms/:roomId gives the peers to those the socket would admit
 *     (F-a385eb190e). GET /v1/realtime/federated-rooms answers with this node's rooms alone when the
 *     peers were asked too often in the last minute (F-b03235cb49).
 *   2026-12-04 — POST /v1/realtime/rooms takes open_to_visitors: the creator opens that one room to
 *     connections without a credential. 403 VISITOR_ROOMS_DISABLED while realtime.visitor_rooms is
 *     off or the node is signed-in only. Every room answer carries open_to_visitors, and the admin
 *     list marks a peer that joined as a visitor. GET /v1/realtime/rooms says whether the node allows
 *     visitor rooms now (visitor_rooms), so a client asks only where the answer is yes.
 *   2026-10-31 — POST /v1/realtime/rooms answers 429 OWNER_ROOM_LIMIT past realtime.rooms_per_owner,
 *     naming the caller's rooms and how to close one (secaudit2026oct31w2 round 10, f-2026aug-dos-ratelimit-3).
 *   2026-10-21 — The TURN caller asks isAnonymousPrincipal, so the minted anonymous token gets no TURN
 *     credential (secaudit 2026-10, anonymous-claim-not-signed).
 *   v1.3.1 — 2026-10-20 — A room's creator is the resolved caller, on create and on the close check,
 *     so its Yjs snapshots are filed under the GHII and never under the bare account name. Rooms live
 *     in memory only, so no stored room carries the old spelling.
 *   v1.3.0 — 2026-10-09 — GET /v1/realtime/ice-servers hands an expiring TURN credential derived per
 *     caller from AIMEAT_TURN_SECRET (services/realtime/turn-credentials.ts) instead of the static pair, gives
 *     a visitor from another node no TURN entry, and answers Cache-Control: no-store.
 *   v1.2.0 — 2026-10-05 — Operator checks ask isOperatorCaller/operatorOverride: the operator's agent holding operator:admin passes as on MCP, and a pass in another person's account writes the operator trail. The operator routes ask requireOperator (askOperator with operator:admin) (secaudit 2026-10, C2).
 *   v1.1.0 — 2026-09-12 — GET /v1/admin/realtime answers 200 with `enabled: false` when realtime is
 *     switched off, instead of refusing with 503 (the admin page could not tell "off" from "quiet"),
 *     and carries the three readings its numbers need: uptime_seconds (the window the in-memory
 *     counters cover), room_idle_timeout_ms and ws_url.
 *   v1.0.0 — 2026-07-13 — Header added; file pre-dates header standard
 */
import { Router, type Request } from 'express';
import type { AimeatConfig } from '../config.js';
import type { Storage } from '../storage/interface.js';
import { requireAuth, requireOperator, requireScope, isAnonymousMode } from '../auth/middleware.js';
import { denyScope403 } from '../auth/deny.js';
import { success, error } from '../middleware/envelope.js';
import { isAnonymousPrincipal } from '../auth/anonymous-principal.js';
import { emitChange } from '../services/event-bus.js';
import { OwnerRoomLimitError, type RealtimeManager } from '../services/realtime/manager.js';
import { readRoomInput } from '../services/realtime/room-input.js';
import { isKeptOut, isMakers, mayManageRoom, whoJoins } from '../services/realtime/removal.js';
import { PeerRoomsBusyError } from '../services/realtime/relay.js';
import { maySeePeers } from '../services/realtime/upgrade-guards.js';
import type { PeerInfo } from '../services/federation.js';
import { keptFromReader } from '../services/known/withheld.js';
import { operatorOverride } from '../services/operator/override.js';
import { turnEntryFor, type IceServer } from '../services/realtime/turn-credentials.js';
import { callerOf } from '../middleware/caller.js';
import { ipRateKey } from '../middleware/rate-limit.js';
import { resolveIdentity } from '../utils/gaii.js';
import { signedInOnly } from '../config/visibility.js';
import { notText } from '../utils/text-fields.js';

export function realtimeRouter(config: AimeatConfig, storage: Storage, realtimeManager: RealtimeManager, peers?: Map<string, PeerInfo>): Router {
  const router = Router();

  // What the maker of a room wrote on it is kept from the public while the maker's account is, as the rest of
  // what they made is (services/known/withheld.ts). The room itself goes on for the people who are in it.
  const makerKept = async (req: Request, room: { createdBy: string }): Promise<boolean> => keptFromReader(storage, room.createdBy, null,
    req.auth && !isAnonymousPrincipal(req.auth) ? { principal: resolveIdentity(req.auth, config.nodeId), auth: req.auth } : null,
    { operatorReadsClosed: true });
  const listedRooms = async (req: Request, filter: { appType?: string; tag?: string }) => {
    const rooms = realtimeManager.listRooms(filter);
    const kept = await Promise.all(rooms.map(r => makerKept(req, r)));
    return rooms.filter((_, i) => !kept[i]);
  };

  // POST /v1/realtime/rooms — create a new room
  router.post('/v1/realtime/rooms', requireAuth(), requireScope('social:write'), async (req, res) => {
    if (!config.realtimeEnabled) {
      res.status(503).json(error(config.nodeId, 'FEATURE_DISABLED', 'Realtime is disabled on this node'));
      return;
    }

    const asked = readRoomInput(req.body);
    if (!asked.ok) {
      res.status(400).json(error(config.nodeId, 'INVALID_INPUT', asked.message));
      return;
    }
    // open_to_visitors: the creator lets connections without a credential join this one room. Refused
    // before the room is made when the node admits no visitor, so no caller holds a room it believes
    // is open while every visitor gets 401.
    if (asked.input.openToVisitors && (!config.realtimeVisitorRooms || signedInOnly(config))) {
      res.status(403).json(error(config.nodeId, 'VISITOR_ROOMS_DISABLED',
        signedInOnly(config)
          ? 'This node shows its content to its own signed-in accounts only, so a room cannot be opened to visitors who are not signed in. Create the room without open_to_visitors.'
          : 'This node does not let a room be opened to visitors who are not signed in. Its operator turns that on with the setting realtime.visitor_rooms. Without open_to_visitors the room is made for signed-in people.',
        undefined, { setting: 'realtime.visitor_rooms' }));
      return;
    }

    try {
      const room = await realtimeManager.createRoom({
        ...asked.input,
        // The resolved caller: the room's Yjs snapshots are memory records filed under this identity
        // (realtime-manager saveAllYjsSnapshots), and an owner session's `sub` is the bare account name.
        createdBy: resolveIdentity(req.auth!, config.nodeId),
      });

      res.status(201).json(success(config.nodeId, {
        id: room.id,
        app_type: room.appType,
        name: room.name,
        created_by: room.createdBy,
        max_peers: room.maxPeers,
        is_public: room.isPublic,
        open_to_visitors: room.openToVisitors,
        ...(room.showAccounts ? { show_accounts: true } : {}),
        tags: room.tags,
        peer_count: room.peers.size,
        created_at: room.createdAt.toISOString(),
        ws_url: `/v1/realtime/ws?room=${room.id}`,
      }, [
        { description: 'Connect via WebSocket', method: 'GET', url: `/v1/realtime/ws?room=${room.id}` },
        { description: 'List rooms', method: 'GET', url: '/v1/realtime/rooms' },
      ]));
      emitChange('realtime');
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (err instanceof OwnerRoomLimitError) {
        res.status(429).json(error(config.nodeId, 'OWNER_ROOM_LIMIT',
          `You and your agents hold ${err.roomIds.length} rooms open on this node, and one owner may hold ${err.limit} at once. `
          + 'Close a room you no longer use (DELETE /v1/realtime/rooms/<id>, by the account or agent that opened it); '
          + 'a room nobody is in also closes by itself after it has been idle. The operator sets this limit (realtime.rooms_per_owner).',
          undefined, { limit: err.limit, your_rooms: err.roomIds.slice(0, 50), close_a_room: 'DELETE /v1/realtime/rooms/:roomId', setting: 'realtime.rooms_per_owner' }));
        return;
      }
      if (msg === 'ROOM_LIMIT_REACHED') {
        res.status(429).json(error(config.nodeId, 'QUOTA_EXCEEDED', 'Maximum number of rooms reached'));
        return;
      }
      res.status(500).json(error(config.nodeId, 'INTERNAL_ERROR', 'Failed to create room'));
    }
  });

  // GET /v1/realtime/rooms — list public rooms
  router.get('/v1/realtime/rooms', async (req, res) => {
    if (!config.realtimeEnabled) {
      res.status(503).json(error(config.nodeId, 'FEATURE_DISABLED', 'Realtime is disabled on this node'));
      return;
    }

    const appType = req.query.app_type as string | undefined;
    const tag = req.query.tag as string | undefined;

    const rooms = await listedRooms(req, { appType, tag });
    const data = rooms.map(r => ({
      id: r.id,
      app_type: r.appType,
      name: r.name,
      created_by: r.createdBy,
      max_peers: r.maxPeers,
      is_public: r.isPublic,
      open_to_visitors: r.openToVisitors,
      ...(r.showAccounts ? { show_accounts: true } : {}),
      tags: r.tags,
      peer_count: r.peers.size,
      created_at: r.createdAt.toISOString(),
      ws_url: `/v1/realtime/ws?room=${r.id}`,
    }));

    // visitor_rooms: may a room be opened to visitors here now? A client reads it before it asks for
    // open_to_visitors, so a node that does not allow it is never asked and refuses nothing.
    res.json(success(config.nodeId, { rooms: data, total: data.length, visitor_rooms: config.realtimeVisitorRooms && !signedInOnly(config) }, [
      { description: 'Create a room', method: 'POST', url: '/v1/realtime/rooms' },
    ]));
  });

  // GET /v1/realtime/rooms/:roomId — get room details
  router.get('/v1/realtime/rooms/:roomId', async (req, res) => {
    if (!config.realtimeEnabled) {
      res.status(503).json(error(config.nodeId, 'FEATURE_DISABLED', 'Realtime is disabled on this node'));
      return;
    }

    const roomId = req.params.roomId as string;
    const room = realtimeManager.getRoom(roomId);
    if (!room) {
      res.status(404).json(error(config.nodeId, 'NOT_FOUND', 'Room not found'));
      return;
    }

    // The peers and what their apps sent as presence go to those the room's socket would let in; the
    // room's own facts and the number of its peers are public, as in the list.
    // Somebody the maker removed is refused at the socket, so they are not given the peers here either.
    const removed = isKeptOut(room.removals, whoJoins(req.auth ?? null, config.nodeId, ipRateKey(req.ip), req.get('user-agent')));
    const showPeers = !removed && maySeePeers(room, config, {
      signedIn: !!req.auth && !isAnonymousPrincipal(req.auth), anonymousMode: isAnonymousMode(), signedInOnlyNode: signedInOnly(config),
    });
    const peers = (showPeers ? [...room.peers.values()] : []).map(p => ({
      peer_id: p.peerId,
      nick: p.nick,
      state: p.state,
      joined_at: p.joinedAt.toISOString(),
      ...(p.visitor ? { visitor: true } : {}),
      ...(room.showAccounts ? { account: p.who.account } : {}),
    }));

    const byMaker = await makerKept(req, room) ? {} : { name: room.name, created_by: room.createdBy, tags: room.tags };
    res.json(success(config.nodeId, {
      id: room.id,
      app_type: room.appType,
      ...byMaker,
      max_peers: room.maxPeers,
      is_public: room.isPublic,
      open_to_visitors: room.openToVisitors,
      ...(room.showAccounts ? { show_accounts: true } : {}),
      peer_count: room.peers.size,
      peers,
      ...(removed ? { removed_from_room: true } : showPeers ? {} : { peers_need_sign_in: true }),
      created_at: room.createdAt.toISOString(),
      ws_url: `/v1/realtime/ws?room=${room.id}`,
    }, [
      { description: 'Connect via WebSocket', method: 'GET', url: `/v1/realtime/ws?room=${room.id}` },
      { description: 'Close room', method: 'DELETE', url: `/v1/realtime/rooms/${room.id}` },
    ]));
  });

  // DELETE /v1/realtime/rooms/:roomId — close a room (the account that made it, its agents and its apps, or an operator)
  router.delete('/v1/realtime/rooms/:roomId', requireAuth(), async (req, res) => {
    if (!config.realtimeEnabled) {
      res.status(503).json(error(config.nodeId, 'FEATURE_DISABLED', 'Realtime is disabled on this node'));
      return;
    }

    const roomId = req.params.roomId as string;
    const room = realtimeManager.getRoom(roomId);
    if (!room) {
      res.status(404).json(error(config.nodeId, 'NOT_FOUND', 'Room not found'));
      return;
    }

    // The rule a participant's removal asks (services/realtime/removal.ts). The operator closing another
    // person's room writes the operator trail.
    const caller = callerOf(req, config.nodeId, storage);
    if (!mayManageRoom(room.createdBy, caller) && !(await operatorOverride(storage, config, req.auth, {
      ownerOf: room.createdBy, area: 'realtime-room', action: 'close', subject: roomId,
    }))) {
      if (isMakers(room.createdBy, caller.principal)) {
        denyScope403(req, res, ['social:write'], 'Closing a room needs the permission "social:write", as opening one does.');
        return;
      }
      res.status(403).json(error(config.nodeId, 'FORBIDDEN', 'Only the account that made this room, or an operator, can close it'));
      return;
    }

    await realtimeManager.closeRoom(roomId);
    res.json(success(config.nodeId, { deleted: true }, [
      { description: 'List rooms', method: 'GET', url: '/v1/realtime/rooms' },
    ]));
    emitChange('realtime');
  });

  // DELETE /v1/realtime/rooms/:roomId/peers/:peerId — remove a participant (services/realtime/removal.ts)
  router.delete('/v1/realtime/rooms/:roomId/peers/:peerId', requireAuth(), async (req, res) => {
    if (!config.realtimeEnabled) {
      res.status(503).json(error(config.nodeId, 'FEATURE_DISABLED', 'Realtime is disabled on this node'));
      return;
    }

    const roomId = req.params.roomId as string;
    const peerId = req.params.peerId as string;
    const room = realtimeManager.getRoom(roomId);
    if (!room) {
      res.status(404).json(error(config.nodeId, 'NOT_FOUND', 'Room not found'));
      return;
    }
    // Before the operator's pass is written to the trail: an act that removes nobody leaves no line.
    const nobody = () => { res.status(404).json(error(config.nodeId, 'NOT_FOUND', 'No such participant in this room now')); };
    if (!room.peers.has(peerId)) { nobody(); return; }

    const caller = callerOf(req, config.nodeId, storage);
    if (!mayManageRoom(room.createdBy, caller) && !(await operatorOverride(storage, config, req.auth, {
      ownerOf: room.createdBy, area: 'realtime-room', action: 'remove-participant', subject: roomId,
    }))) {
      if (isMakers(room.createdBy, caller.principal)) {
        denyScope403(req, res, ['social:write'], 'Removing a participant from a room needs the permission "social:write", as making the room does.');
        return;
      }
      res.status(403).json(error(config.nodeId, 'FORBIDDEN', 'Only the account that made this room, or an operator, can remove a participant from it'));
      return;
    }

    const removed = realtimeManager.removeParticipant(roomId, peerId);
    if (!removed) { nobody(); return; }   // it left while the operator's right was read
    res.json(success(config.nodeId, {
      removed: true,
      peer_id: peerId,
      connections: removed.connections,
      reentry: removed.reentry,
      ...(removed.until ? { reentry_until: removed.until.toISOString() } : {}),
    }, [
      { description: 'The room and who is in it', method: 'GET', url: `/v1/realtime/rooms/${roomId}` },
    ]));
    emitChange('realtime');
  });

  // GET /v1/realtime/ice-servers — return ICE server configuration for WebRTC
  router.get('/v1/realtime/ice-servers', requireAuth(), requireScope('social:read'), (req, res) => {
    if (!config.realtimeEnabled) {
      res.status(503).json(error(config.nodeId, 'FEATURE_DISABLED', 'Realtime is disabled on this node'));
      return;
    }

    const iceServers: IceServer[] = [];

    // STUN servers
    if (config.stunServers.length > 0) {
      iceServers.push({ urls: config.stunServers });
    }

    // TURN server: an expiring credential derived per caller from AIMEAT_TURN_SECRET, or the address
    // alone when no secret is set. requireAuth() already refuses the anonymous identity; the null caller
    // keeps the TURN entry out if this route is ever mounted without it. A visitor gets none either.
    const caller = req.auth && !isAnonymousPrincipal(req.auth) ? callerOf(req, config.nodeId, storage) : null;
    const turn = turnEntryFor(config, caller, Date.now());
    if (turn) iceServers.push(turn);

    // Fallback to Google public STUN if nothing configured
    if (iceServers.length === 0) {
      iceServers.push({ urls: 'stun:stun.l.google.com:19302' });
    }

    // The response can carry a credential: no shared cache may keep it.
    res.set('Cache-Control', 'no-store');

    res.json(success(config.nodeId, { ice_servers: iceServers }, [
      { description: 'List rooms', method: 'GET', url: '/v1/realtime/rooms' },
    ]));
  });

  // GET /v1/realtime/stats — realtime subsystem metrics (operator only)
  router.get('/v1/realtime/stats', requireAuth(), requireOperator(storage), (_req, res) => {
    if (!config.realtimeEnabled) {
      res.status(503).json(error(config.nodeId, 'FEATURE_DISABLED', 'Realtime is disabled on this node'));
      return;
    }

    res.json(success(config.nodeId, realtimeManager.getStats()));
  });

  // GET /v1/realtime/federated-rooms — discover rooms across federated peers
  router.get('/v1/realtime/federated-rooms', async (req, res) => {
    if (!config.realtimeEnabled) {
      res.status(503).json(error(config.nodeId, 'FEATURE_DISABLED', 'Realtime is disabled on this node'));
      return;
    }
    if (!peers || peers.size === 0) {
      res.json(success(config.nodeId, { rooms: [], total: 0, note: 'No federated peers configured' }));
      return;
    }

    const appType = req.query.app_type as string | undefined;

    // Fetch local rooms
    const localRooms = (await listedRooms(req, { appType })).map(r => ({
      id: r.id,
      app_type: r.appType,
      name: r.name,
      created_by: r.createdBy,
      peer_count: r.peers.size,
      max_peers: r.maxPeers,
      tags: r.tags,
      origin_node: config.baseUrl,
      ws_url: `/v1/realtime/ws?room=${r.id}`,
    }));

    // Fetch remote rooms from peers
    let peersAsked = true;
    const remoteRooms = await realtimeManager.discoverFederatedRooms(peers, { appType }).catch((err: unknown) => {
      if (!(err instanceof PeerRoomsBusyError)) throw err;
      peersAsked = false;
      return [];
    });

    const allRooms = [...localRooms, ...remoteRooms];
    res.json(success(config.nodeId, {
      rooms: allRooms,
      total: allRooms.length,
      local_count: localRooms.length,
      remote_count: remoteRooms.length,
      ...(peersAsked ? {} : { note: 'The other nodes were asked too often in the last minute, so this list has the rooms of this node only. Ask again in a minute.' }),
    }, [
      { description: 'List local rooms', method: 'GET', url: '/v1/realtime/rooms' },
      { description: 'Create a room', method: 'POST', url: '/v1/realtime/rooms' },
    ]));
  });

  // POST /v1/realtime/relay — connect a federation relay between local and remote rooms (operator only)
  router.post('/v1/realtime/relay', requireAuth(), requireOperator(storage), (req, res) => {
    if (!config.realtimeEnabled) {
      res.status(503).json(error(config.nodeId, 'FEATURE_DISABLED', 'Realtime is disabled on this node'));
      return;
    }

    const { local_room_id, remote_node_url, remote_room_id, token } = req.body ?? {};
    if (!local_room_id || !remote_node_url || !remote_room_id || !token) {
      res.status(400).json(error(config.nodeId, 'INVALID_INPUT', 'local_room_id, remote_node_url, remote_room_id, and token are required'));
      return;
    }
    const wrongField = notText(req.body, ['local_room_id', 'remote_node_url', 'remote_room_id', 'token']);
    if (wrongField) {
      res.status(400).json(error(config.nodeId, 'INVALID_INPUT', `${wrongField} must be text`));
      return;
    }
    if (!/^(?:https?|wss?):\/\//i.test(remote_node_url) || !URL.canParse(remote_node_url)) {
      res.status(400).json(error(config.nodeId, 'INVALID_INPUT', 'remote_node_url must be the address of the other node, starting with https:// or http://'));
      return;
    }

    const connected = realtimeManager.connectFederationRelay(
      local_room_id as string,
      remote_node_url as string,
      remote_room_id as string,
      token as string,
    );

    if (!connected) {
      res.status(404).json(error(config.nodeId, 'NOT_FOUND', 'Local room not found'));
      return;
    }

    res.json(success(config.nodeId, {
      status: 'connecting',
      local_room_id,
      remote_node_url,
      remote_room_id,
    }));
    emitChange('realtime');
  });

  // DELETE /v1/realtime/relay — disconnect a federation relay (operator only)
  router.delete('/v1/realtime/relay', requireAuth(), requireOperator(storage), (req, res) => {
    if (!config.realtimeEnabled) {
      res.status(503).json(error(config.nodeId, 'FEATURE_DISABLED', 'Realtime is disabled on this node'));
      return;
    }

    const { local_room_id, remote_room_id } = req.body ?? {};
    if (!local_room_id || !remote_room_id) {
      res.status(400).json(error(config.nodeId, 'INVALID_INPUT', 'local_room_id and remote_room_id are required'));
      return;
    }

    realtimeManager.disconnectFederationRelay(local_room_id as string, remote_room_id as string);

    res.json(success(config.nodeId, {
      status: 'disconnected',
      local_room_id,
      remote_room_id,
    }));
    emitChange('realtime');
  });

  // GET /v1/admin/realtime — full realtime overview for admin dashboard (operator only)
  //
  // SWITCHED OFF IS AN ANSWER, NOT A FAILURE. This one route used to refuse with 503 when realtime
  // was disabled; the dashboard stores a rejected read as null, and the page then drew exactly what
  // it draws when nobody happens to be connected. An operator could not tell a node with the
  // feature turned off from a quiet one, so the switch is reported as a fact instead. Every
  // WRITE route in this file keeps its 503: refusing to act is not the same as refusing to say.
  router.get('/v1/admin/realtime', requireAuth(), requireOperator(storage), (_req, res) => {
    if (!config.realtimeEnabled) {
      res.json(success(config.nodeId, {
        enabled: false,
        stats: null,
        rooms: [],
        total: 0,
      }));
      return;
    }

    const stats = realtimeManager.getStats();
    const allRooms = realtimeManager.listAllRooms();
    const rooms = allRooms.map(r => ({
      id: r.id,
      app_type: r.appType,
      name: r.name,
      created_by: r.createdBy,
      max_peers: r.maxPeers,
      is_public: r.isPublic,
      open_to_visitors: r.openToVisitors,
      tags: r.tags,
      peer_count: r.peers.size,
      peers: [...r.peers.values()].map(p => ({
        peer_id: p.peerId,
        nick: p.nick,
        joined_at: p.joinedAt.toISOString(),
        ...(p.visitor ? { visitor: true } : {}),
      })),
      yjs_docs: [...r.yjsSnapshots.keys()].map(docId => ({
        doc_id: docId,
        snapshot_size: r.yjsSnapshots.get(docId)?.length ?? 0,
      })),
      created_at: r.createdAt.toISOString(),
      last_activity_at: r.lastActivityAt.toISOString(),
    }));

    // The three that turn a number into a reading. Every counter above is held in memory and starts
    // at zero on a restart, so `uptime_seconds` is the window they cover and without it they are
    // read as all-time totals. `room_idle_timeout_ms` is the real setting rather than the number a
    // page would otherwise print from memory, and `ws_url` is the address a browser actually opens,
    // which is what makes "nothing has ever connected" something an operator can go and check.
    res.json(success(config.nodeId, {
      enabled: true,
      stats,
      rooms,
      total: rooms.length,
      uptime_seconds: Math.floor(process.uptime()),
      room_idle_timeout_ms: config.realtimeRoomIdleTimeoutMs,
      ws_url: `${config.baseUrl.replace(/^http/, 'ws')}/v1/realtime/ws`,
    }));
  });

  return router;
}
