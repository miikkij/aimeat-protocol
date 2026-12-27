/**
 * @file src/services/home-link/internal/hub.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The connections of the home computers that joined this node: who may open one, the
 *   peer's status while it is open, and its end.
 *
 *   A computer proves itself with its node key only (checkNodeRequest: an Ed25519 signature that names
 *   this node, one use, and the ML-DSA-65 half once its key is pinned). standingOf() decides whether it
 *   may be connected, at the upgrade and again on every beat, so turning the setting off, deactivating
 *   the account or parking the peer ends an open connection within PING_MS, on every process. The acts
 *   that end one at once call close* themselves.
 *
 *   While the connection is open the peer is `active`; when it closes the peer is `offline`, and what
 *   was on its way waits as it does for every peer that is down.
 * @structure HomeHub: standingOf · admit · attach · closeForNode · closeForOwner · beat · start · stop
 * @usage const hub = new HomeHub({ config, storage, peers }); hub.start();
 * @version-history
 *   v1.1.0 — 2026-12-24 — A computer that connects is asked for its shared folders.
 *   v1.0.0 — 2026-12-24 — Initial (a home computer joins an AIMEAT on the internet).
 */
import type { WebSocket } from 'ws';
import type { AimeatConfig } from '../../../config.js';
import type { Storage } from '../../../storage/interface.js';
import { ownerRefuses, recordIssuedAt } from '../../../auth/credential-age.js';
import { localAccountName, runAsNode } from '../../../utils/gaii.js';
import { setHomeTransport } from '../../../utils/home-route.js';
import { logger } from '../../../utils/logger.js';
import { serialByKey } from '../../../utils/serial-by-key.js';
import { emitChange } from '../../event-bus.js';
import { syncFolders } from '../../folder-share/lists.js';
import { LIVENESS_RECOVERABLE, notePeerRecovered, type PeerInfo } from '../../federation.js';
import { isHomePeer } from '../../federation-record/tiers.js';
import { checkNodeRequest, type NodeRequestCheck } from '../../signed-node-request.js';
import { HomeConnection } from './connection.js';
import { CLOSE, HOME_SOCKET_PURPOSE, PING_MS, SOCKET_REFUSAL } from '../../home-link-record/contract.js';
import { encodeFrame } from './frames.js';
import { HOME_COMPUTERS_DOMAIN, homeComputerOfPeer, type HomeComputer } from '../../home-link-record/store.js';

export interface HubDeps { config: AimeatConfig; storage: Storage; peers: Map<string, PeerInfo> }
type Refusal = Extract<NodeRequestCheck, { ok: false }>;
export interface Standing { ok: true; peer: PeerInfo; computer: HomeComputer; ownerGhii: string }

const refuse = (status: number, code: string, message: string): Refusal => ({ ok: false, status, code, message });

interface Open { connection: HomeConnection; owner: string; replaced: boolean }

export class HomeHub {
  // process-local: the sockets this process holds. A home computer keeps one connection, to one process.
  private readonly open = new Map<string, Open>();
  private timer: NodeJS.Timeout | null = null;
  /** Ends the computer's membership; set by the ops, which own the removal. */
  onLeave: (nodeId: string) => Promise<void> = async () => undefined;

  constructor(private readonly deps: HubDeps) {}

  /** May the computer behind `nodeId` be connected now? */
  async standingOf(nodeId: string): Promise<Standing | Refusal> {
    const { config, storage, peers } = this.deps;
    if (!config.homeComputersEnabled) return refuse(403, SOCKET_REFUSAL.off, 'Home computers are turned off on this AIMEAT.');
    const peer = peers.get(nodeId);
    const at = peer && isHomePeer(peer) ? await homeComputerOfPeer(storage, peer) : null;
    if (!peer || !at?.record) {
      return refuse(403, SOCKET_REFUSAL.notApproved, 'This computer has not joined this AIMEAT, or it was removed. Join again.');
    }
    if (!LIVENESS_RECOVERABLE.has(peer.status)) return refuse(403, SOCKET_REFUSAL.paused, 'The operator of this AIMEAT stopped this computer\'s connection.');
    const owner = await storage.getOwner(localAccountName(at.ownerGhii));
    if (ownerRefuses(owner, recordIssuedAt(at.record.approved_at))) return refuse(403, SOCKET_REFUSAL.paused, 'The account this computer is joined to is not active.');
    return { ok: true, peer, computer: at.record, ownerGhii: at.ownerGhii };
  }

  /** Verify the signed headers of an upgrade, and that the computer may connect. */
  async admit(headers: Record<string, string | string[] | undefined>): Promise<Standing | Refusal> {
    let standing: Standing | Refusal | null = null;
    const checked = await checkNodeRequest(headers, {
      thisNodeId: this.deps.config.nodeId, fields: { purpose: HOME_SOCKET_PURPOSE },
      keyOf: async (source) => {
        standing = await this.standingOf(source);
        return standing.ok ? standing.peer : standing;
      },
      missingMessage: 'A home computer connects with a request signed with its key.',
      badSignatureMessage: 'The signature is not this computer\'s.',
    });
    return checked.ok ? standing! : checked;
  }

  /** The socket of an admitted computer. A newer one replaces the one it had. */
  async attach(ws: WebSocket, s: Standing): Promise<void> {
    const nodeId = s.peer.nodeId;
    const old = this.open.get(nodeId);
    if (old) { old.replaced = true; old.connection.close(CLOSE.replaced, 'replaced'); }
    const run = (fn: () => Promise<void>): void => {
      runAsNode(this.deps.config.nodeId, () => { fn().catch(err => logger.warn('home-link: a connection event failed', { peer: nodeId, error: String(err) })); });
    };
    let release: () => void = () => undefined;
    const entry: Open = {
      owner: localAccountName(s.ownerGhii), replaced: false,
      connection: new HomeConnection(ws, {
        leave: () => run(() => this.onLeave(nodeId)),
        close: () => {
          release();
          if (this.open.get(nodeId) === entry) this.open.delete(nodeId);
          if (!entry.replaced) run(async () => { await this.syncStatus(nodeId); });
        },
      }),
    };
    this.open.set(nodeId, entry);
    release = setHomeTransport(s.computer.id, request => entry.connection.send(request));
    // Active before the computer hears it is connected: what it sends next is checked against it.
    const cameBack = await this.syncStatus(nodeId);
    if (ws.readyState !== 1) return;
    ws.send(encodeFrame({ t: 'hello', id: s.computer.id, account: s.ownerGhii, name: s.computer.name }));
    logger.info('A home computer connected', { peer: nodeId });
    // After the hello: what this starts (the key exchange, the catalogue) goes through the connection.
    if (cameBack) notePeerRecovered(nodeId);
    // The folders its person shares may have changed while it was away.
    const peer = this.deps.peers.get(nodeId);
    if (peer) run(() => syncFolders(this.deps, peer));
  }

  isConnected(nodeId: string): boolean {
    return this.open.has(nodeId);
  }

  /**
   * Write the peer's status as its connection is now, one write at a time, so an opening and a closing
   * a moment apart end in the order they happened. True when the peer was down and is up.
   */
  private syncStatus(nodeId: string): Promise<boolean> {
    return serialByKey(`home-peer-status ${nodeId}`, async () => {
      const peer = this.deps.peers.get(nodeId);
      // A peer the operator parked, or that was removed meanwhile, keeps what it was given.
      if (!peer || !LIVENESS_RECOVERABLE.has(peer.status)) return false;
      const was = peer.status;
      peer.status = this.open.has(nodeId) ? 'active' : 'offline';
      if (peer.status === 'active') peer.lastSeen = new Date().toISOString();
      await this.deps.storage.saveFederationPeer(peer, { fields: ['status', 'lastSeen'], whileStatus: [...LIVENESS_RECOVERABLE] });
      emitChange('federation');
      const at = await homeComputerOfPeer(this.deps.storage, peer);
      if (at) emitChange(HOME_COMPUTERS_DOMAIN, at.ownerGhii);
      return peer.status === 'active' && was !== 'active';
    });
  }

  closeForNode(nodeId: string, why: keyof typeof CLOSE): void {
    this.open.get(nodeId)?.connection.close(CLOSE[why], why);
  }

  /** The account was deactivated or erased: its computers are cut off now. */
  closeForOwner(owner: string, why: keyof typeof CLOSE = 'paused'): void {
    for (const [nodeId, o] of [...this.open]) if (o.owner === owner) this.closeForNode(nodeId, why);
  }

  /** One round over the open connections: a ping, and the check that each may still be open. */
  async beat(): Promise<void> {
    for (const [nodeId, o] of [...this.open]) {
      o.connection.beat();
      const standing = await this.standingOf(nodeId);
      if (!standing.ok) this.closeForNode(nodeId, standing.code === SOCKET_REFUSAL.notApproved ? 'removed' : 'paused');
      // Another process that held the computer's earlier connection may have written it offline.
      else if (standing.peer.status !== 'active') await this.syncStatus(nodeId);
    }
  }

  start(): void {
    // process-local: each process checks the connections it holds itself.
    this.timer ??= setInterval(() => {
      runAsNode(this.deps.config.nodeId, () => { this.beat().catch(err => logger.warn('home-link: a round over the connections failed', { error: String(err) })); });
    }, PING_MS);
    this.timer.unref();
  }

  /** The process stops: every computer is told to connect again. */
  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    for (const o of [...this.open.values()]) o.connection.close(1012, 'restart');
  }
}
