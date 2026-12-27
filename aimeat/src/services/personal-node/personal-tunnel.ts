/**
 * @file src/services/personal-node/personal-tunnel.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description WebSocket tunnel manager linking a genesis node to owners' personal (home) nodes:
 *   maintains per-node connections, correlates request/response messages, runs heartbeats, and syncs
 *   queued mailbox items to a node when it reconnects.
 *
 * @structure
 *   - TunnelMessage / PersonalNodeConnection: the wire protocol + per-connection state types
 *   - TunnelManager: connection registry, pending-response map, and heartbeat loop
 *   - handleConnection(): registers a node's socket, replacing any stale existing connection
 *   - setNotificationService(): wires optional mailbox-notification delivery
 *
 * @version-history
 *   v1.5.0 — 2026-12-26 — A received message counts in the metrics under its type only when the type is one
 *     of the protocol's; any other is `unknown`. Each new text had made a series of its own, kept until the
 *     process ended (security review portion 62, F-0592daada7).
 *   v1.4.0 — 2026-11-14 — The heartbeat monitor checks at least as often as the degraded window is
 *     wide, so a late node is marked degraded before it is closed. A 10 s floor on the check
 *     interval let a node pass from online to offline unseen when the threshold was short, and the
 *     guard tier's degraded case failed whenever its heartbeat fell between two checks.
 *   2026-10-16 — Caught errors are logged with errorFields(err), so the line carries the message and the stack instead of {} (QA audit E1-04).
 *   v1.3.0 — 2026-10-12 — mailbox_ack deletes only the items of the node that sends it
 *     (ackMailboxItems); an id of another node's item is left in place and logged
 *     (wish-henkil-kohtaisen-noden-mailbox-ack-poistaa-vain-oman-nodensa).
 *   v1.2.0 — 2026-09-26 — The frame and close handlers of a socket run as this node (runAsNode,
 *     utils/gaii.ts), also in a process that serves more than one node. One node per process in
 *     production, so nothing there changes.
 *   v1.1.0 — 2026-09-08 — A replaced socket's close handler no longer unregisters the socket that
 *     replaced it. The registry entry is deleted, and the node marked offline, only by the socket
 *     the registry still points at. Found by e2e-personal-tunnel the day it first opened the tunnel.
 *   v1.0.0 — 2026-07-13 — Header added; file pre-dates header standard
 */
import { WebSocket } from 'ws';
import { v4 as uuidv4 } from 'uuid';
import type { AimeatConfig } from '../../config.js';
import type { Storage } from '../../storage/interface.js';
import type { MailboxNotificationService } from './mailbox-notification.js';
import { logger } from '../../utils/logger.js';
import { errorFields } from '../../utils/error-fields.js';
import { runAsNode } from '../../utils/gaii.js';
import { getStats } from '../stats.js';
import { getPromMetrics } from '../telemetry/prometheus.js';

export interface TunnelMessage {
  type: 'request' | 'response' | 'mailbox_sync' | 'mailbox_ack' | 'heartbeat' | 'heartbeat_ack' | 'disconnect' | 'welcome' | 'delivery_receipt';
  id: string;
  from?: string;
  to?: string;
  payload?: string;
  timestamp: string;
}

/** The types a personal node sends or receives: the only values the message metrics take as a label. */
const MESSAGE_TYPES: ReadonlySet<unknown> = new Set<TunnelMessage['type']>([
  'request', 'response', 'mailbox_sync', 'mailbox_ack', 'heartbeat', 'heartbeat_ack', 'disconnect', 'welcome', 'delivery_receipt',
]);

export interface PersonalNodeConnection {
  nodeId: string;
  ws: WebSocket;
  ownerName: string;
  lastHeartbeat: number;
  agentGaiis: string[];
}

export class TunnelManager {
  private connections = new Map<string, PersonalNodeConnection>();
  private pendingResponses = new Map<string, { resolve: (msg: TunnelMessage | null) => void; timer: ReturnType<typeof setTimeout> }>();
  private heartbeatInterval: ReturnType<typeof setInterval> | null = null;
  private notificationService: MailboxNotificationService | null = null;

  constructor(
    private config: AimeatConfig,
    private storage: Storage,
  ) { }

  setNotificationService(service: MailboxNotificationService | null): void {
    this.notificationService = service;
  }

  handleConnection(ws: WebSocket, nodeId: string, ownerName: string, agentGaiis: string[]): void {
    // Close existing connection for this nodeId if any
    const existing = this.connections.get(nodeId);
    if (existing) {
      try { existing.ws.close(1000, 'replaced'); } catch (err) { logger.warn('handleConnection: ignore', { error: String(err) }); }
    }

    const conn: PersonalNodeConnection = {
      nodeId,
      ws,
      ownerName,
      lastHeartbeat: Date.now(),
      agentGaiis,
    };
    this.connections.set(nodeId, conn);

    const stats = getStats();
    const prom = getPromMetrics();
    if (stats) {
      if (existing) stats.incrementTunnel('reconnects_total');
      stats.incrementTunnel('connections_total');
      stats.setTunnelGauge('connections_active', this.connections.size);
    }
    if (prom) {
      if (existing) prom.tunnelReconnectsTotal.inc();
      prom.tunnelConnectionsTotal.inc();
      prom.tunnelConnectionsActive.set(this.connections.size);
    }

    // Update storage status to online
    this.storage.updatePersonalNode(nodeId, {
      status: 'online',
      lastSeen: new Date().toISOString(),
    }).catch(err => logger.error('Failed to update personal node status', { nodeId, ...errorFields(err) }));

    // Clear notification cooldown — node is back online (REQ-007)
    this.notificationService?.clearCooldown(nodeId);

    logger.info('Personal node connected', {
      event: 'tunnel.connect',
      personal_node_id: nodeId,
      ownerName,
      agents: agentGaiis.length,
    });

    // Send welcome message with protocol hints
    const welcome: TunnelMessage = {
      type: 'welcome',
      id: uuidv4(),
      payload: JSON.stringify({
        protocol_version: '1.0',
        heartbeat_interval_ms: this.config.personalNodeHeartbeatIntervalMs,
        offline_threshold_ms: this.config.personalNodeOfflineThresholdMs,
        request_timeout_ms: this.config.personalNodeRequestTimeoutMs,
        reconnect_hint: {
          strategy: 'exponential_backoff',
          base_ms: 1000,
          max_ms: 60000,
          jitter: true,
        },
      }),
      timestamp: new Date().toISOString(),
    };
    ws.send(JSON.stringify(welcome));

    // Send initial message with mailbox summary
    this.sendMailboxSummary(nodeId, ws);

    // A frame arrives as no node, so it runs as THIS node (runAsNode). One node per process in production.
    ws.on('message', (data) => runAsNode(this.config.nodeId, () => {
      try {
        const msg: TunnelMessage = JSON.parse(data.toString());
        this.handleMessage(nodeId, msg);
      } catch (err) {
        logger.error('Invalid tunnel message', {
          event: 'tunnel.error',
          personal_node_id: nodeId,
          ...errorFields(err),
        });
      }
    }));

    // A close arrives as no node, so it runs as THIS node (runAsNode). One node per process in production.
    ws.on('close', () => runAsNode(this.config.nodeId, () => {
      // A socket that was replaced (handleConnection closed it because the same node reconnected)
      // is no longer the registry's entry for this node id: the new socket is. Deleting by id here
      // dropped that live socket from the registry, so connections_active read 0 and the status
      // route said offline while a healthy tunnel was open. Measured 2026-09-08 by
      // e2e-personal-tunnel. Only the socket the registry still points at gets to close the book.
      if (this.connections.get(nodeId)?.ws !== ws) return;
      this.connections.delete(nodeId);
      const stats = getStats();
      if (stats) {
        stats.incrementTunnel('disconnections_total');
        stats.setTunnelGauge('connections_active', this.connections.size);
      }
      const prom2 = getPromMetrics();
      if (prom2) {
        prom2.tunnelDisconnectionsTotal.inc({ reason: 'clean' });
        prom2.tunnelConnectionsActive.set(this.connections.size);
      }
      this.storage.updatePersonalNode(nodeId, {
        status: 'offline',
        lastSeen: new Date().toISOString(),
      }).catch(err => logger.error('Failed to update personal node status on disconnect', { nodeId, ...errorFields(err) }));
      logger.info('Personal node disconnected', {
        event: 'tunnel.disconnect',
        personal_node_id: nodeId,
        reason: 'clean',
      });
    }));

    ws.on('error', (err) => {
      logger.error('Personal node WebSocket error', {
        event: 'tunnel.error',
        personal_node_id: nodeId,
        error: err.message,
      });
    });
  }

  private handleMessage(nodeId: string, msg: TunnelMessage): void {
    const conn = this.connections.get(nodeId);
    if (!conn) return;

    const stats = getStats();
    const prom = getPromMetrics();
    if (stats) stats.incrementTunnel('messages_received_total');
    if (prom) prom.tunnelMessagesReceivedTotal.inc({ type: MESSAGE_TYPES.has(msg.type) ? msg.type : 'unknown' });

    switch (msg.type) {
      case 'heartbeat': {
        conn.lastHeartbeat = Date.now();
        const ack: TunnelMessage = {
          type: 'heartbeat_ack',
          id: msg.id,
          timestamp: new Date().toISOString(),
        };
        conn.ws.send(JSON.stringify(ack));
        // Update lastSeen
        this.storage.updatePersonalNode(nodeId, { lastSeen: new Date().toISOString() })
          .catch(err => { logger.warn('handleConnection: ignore', { error: String(err) }); });
        break;
      }

      case 'response': {
        // Response to a forwarded request
        const pending = this.pendingResponses.get(msg.id);
        if (pending) {
          clearTimeout(pending.timer);
          this.pendingResponses.delete(msg.id);
          pending.resolve(msg);
        }
        break;
      }

      case 'mailbox_ack': {
        // Personal node acknowledges receipt of mailbox items
        // The payload contains an array of item IDs that were received
        if (msg.payload) {
          try {
            const parsed: unknown = JSON.parse(msg.payload);
            const itemIds = Array.isArray(parsed) ? parsed.filter((id): id is string => typeof id === 'string') : [];
            void this.ackMailboxItems(nodeId, itemIds);
          } catch (err) { logger.warn('handleConnection: ignore parse errors', { error: String(err) }); }
        }
        break;
      }

      case 'disconnect': {
        // Graceful disconnect from personal node
        conn.ws.close(1000, 'graceful');
        this.connections.delete(nodeId);
        const stats2 = getStats();
        if (stats2) {
          stats2.incrementTunnel('disconnections_total');
          stats2.setTunnelGauge('connections_active', this.connections.size);
        }
        const prom4 = getPromMetrics();
        if (prom4) {
          prom4.tunnelDisconnectionsTotal.inc({ reason: 'graceful' });
          prom4.tunnelConnectionsActive.set(this.connections.size);
        }
        this.storage.updatePersonalNode(nodeId, {
          status: 'offline',
          lastSeen: new Date().toISOString(),
        }).catch(err => { logger.warn('handleConnection: ignore', { error: String(err) }); });
        logger.info('Personal node gracefully disconnected', {
          event: 'tunnel.disconnect',
          personal_node_id: nodeId,
          reason: 'graceful',
        });
        break;
      }

      default:
        logger.warn('Unknown tunnel message type', {
          event: 'tunnel.error',
          personal_node_id: nodeId,
          type: typeof msg.type === 'string' ? String(msg.type).slice(0, 100) : typeof msg.type,
        });
    }
  }

  /**
   * Delete the acknowledged mailbox items that belong to the node sending the ack, and only those.
   * The ack used to delete every id it named, so a node that learned another node's item id could
   * take that node's work out of its mailbox. An id of another node's item is skipped and logged.
   */
  private async ackMailboxItems(nodeId: string, itemIds: string[]): Promise<void> {
    let deleted = 0;
    let foreign = 0;
    for (const id of itemIds) {
      try {
        const item = await this.storage.getMailboxItem(id);
        if (!item) continue;
        if (item.personalNodeId !== nodeId) { foreign++; continue; }
        if (await this.storage.deleteMailboxItem(id)) deleted++;
      } catch (err) { logger.warn('mailbox_ack: one item not deleted', { nodeId, error: String(err) }); }
    }
    const stats3 = getStats();
    if (stats3) {
      for (let i = 0; i < deleted; i++) stats3.incrementMailbox('delivered_total');
    }
    const prom3 = getPromMetrics();
    if (prom3 && deleted > 0) prom3.mailboxDeliveredTotal.inc(deleted);
    if (foreign > 0) logger.warn('mailbox_ack named items of another node; they were left in place', { nodeId, count: foreign });
    logger.info('Mailbox items acknowledged and deleted', { nodeId, count: deleted });
  }

  private async sendMailboxSummary(nodeId: string, ws: WebSocket): Promise<void> {
    try {
      const stats = await this.storage.getMailboxStats(nodeId);
      const items = await this.storage.listMailboxItems(nodeId);

      const summary: TunnelMessage = {
        type: 'mailbox_sync',
        id: uuidv4(),
        payload: JSON.stringify({
          items: stats.count,
          total_bytes: stats.totalBytes,
          oldest: items.length > 0 ? items[0].createdAt : null,
          newest: items.length > 0 ? items[items.length - 1].createdAt : null,
          by_type: items.reduce((acc, item) => {
            acc[item.type] = (acc[item.type] ?? 0) + 1;
            return acc;
          }, {} as Record<string, number>),
          // Include the actual items for immediate delivery
          mailbox_items: items.map(i => ({
            id: i.id,
            type: i.type,
            from: i.fromGaii,
            to: i.toGaii,
            payload: i.payload,
            created_at: i.createdAt,
          })),
        }),
        timestamp: new Date().toISOString(),
      };

      ws.send(JSON.stringify(summary));
      if (stats.count > 0) {
        logger.info('Mailbox summary sent to personal node', { nodeId, items: stats.count });
      }
    } catch (err) {
      logger.error('Failed to send mailbox summary', { nodeId, ...errorFields(err) });
    }
  }

  async sendRequest(nodeId: string, message: TunnelMessage, timeoutMs?: number): Promise<TunnelMessage | null> {
    const conn = this.connections.get(nodeId);
    if (!conn || conn.ws.readyState !== WebSocket.OPEN) {
      return null;
    }

    const stats = getStats();
    const prom = getPromMetrics();
    if (stats) stats.incrementTunnel('messages_sent_total');
    if (prom) prom.tunnelMessagesSentTotal.inc({ type: message.type });

    const effectiveTimeout = timeoutMs ?? this.config.personalNodeRequestTimeoutMs;
    const startTime = Date.now();

    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        this.pendingResponses.delete(message.id);
        if (stats) stats.incrementTunnel('delivery_failures_total');
        if (prom) prom.tunnelDeliveryFailuresTotal.inc();
        resolve(null);
      }, effectiveTimeout);

      this.pendingResponses.set(message.id, {
        resolve: (msg) => {
          const latency = Date.now() - startTime;
          if (msg && stats) {
            stats.recordDeliveryLatency(latency);
          }
          if (msg && prom) {
            prom.tunnelDeliveryLatencyMs.observe(latency);
          }
          resolve(msg);
        },
        timer,
      });
      conn.ws.send(JSON.stringify(message));
    });
  }

  isOnline(nodeId: string): boolean {
    const conn = this.connections.get(nodeId);
    return !!conn && conn.ws.readyState === WebSocket.OPEN;
  }

  getConnection(nodeId: string): PersonalNodeConnection | undefined {
    return this.connections.get(nodeId);
  }

  getOnlineCount(): number {
    return this.connections.size;
  }

  startHeartbeatMonitor(): void {
    const offlineThreshold = this.config.personalNodeOfflineThresholdMs;
    // A node is degraded between 60 % and 100 % of the threshold. A check spaced wider than half that
    // window can step over it, from online straight to offline, so the interval is capped at a fifth of
    // the threshold (half the 40 % window). The default (30 s beat, 300 s threshold) keeps its 30 s.
    const checkInterval = Math.max(1000, Math.min(Math.max(this.config.personalNodeHeartbeatIntervalMs, 10000), Math.floor(offlineThreshold * 0.2)));

    this.heartbeatInterval = setInterval(() => {
      const now = Date.now();
      for (const [nodeId, conn] of this.connections) {
        const elapsed = now - conn.lastHeartbeat;

        if (elapsed > offlineThreshold) {
          // Node hasn't sent heartbeat — mark offline and close
          logger.warn('Personal node heartbeat timeout', {
            event: 'tunnel.timeout',
            personal_node_id: nodeId,
            elapsed_ms: elapsed,
          });
          conn.ws.close(1000, 'heartbeat_timeout');
          this.connections.delete(nodeId);
          const stats = getStats();
          if (stats) {
            stats.incrementTunnel('heartbeat_misses_total');
            stats.incrementTunnel('disconnections_total');
            stats.setTunnelGauge('connections_active', this.connections.size);
          }
          const promHb = getPromMetrics();
          if (promHb) {
            promHb.tunnelHeartbeatMissesTotal.inc();
            promHb.tunnelDisconnectionsTotal.inc({ reason: 'heartbeat_timeout' });
            promHb.tunnelConnectionsActive.set(this.connections.size);
          }
          this.storage.updatePersonalNode(nodeId, {
            status: 'offline',
            lastSeen: new Date(conn.lastHeartbeat).toISOString(),
          }).catch(err => { logger.warn('startHeartbeatMonitor: ignore', { error: String(err) }); });
        } else if (elapsed > offlineThreshold * 0.6) {
          // Degraded — heartbeat is late but not dead
          logger.warn('Personal node heartbeat late', {
            event: 'tunnel.heartbeat_miss',
            personal_node_id: nodeId,
            elapsed_ms: elapsed,
          });
          this.storage.updatePersonalNode(nodeId, { status: 'degraded' }).catch(err => { logger.warn('startHeartbeatMonitor: ignore', { error: String(err) }); });
        }
      }
    }, checkInterval);

    logger.info('Personal node heartbeat monitor started', { checkInterval, offlineThreshold });
  }

  async shutdown(): Promise<void> {
    if (this.heartbeatInterval) {
      clearInterval(this.heartbeatInterval);
      this.heartbeatInterval = null;
    }

    // Close all pending responses
    for (const [id, pending] of this.pendingResponses) {
      clearTimeout(pending.timer);
      pending.resolve(null);
      this.pendingResponses.delete(id);
    }

    // Close all connections
    for (const [nodeId, conn] of this.connections) {
      try {
        conn.ws.close(1000, 'shutdown');
      } catch (err) { logger.warn('shutdown: ignore', { error: String(err) }); }
      this.connections.delete(nodeId);
    }

    logger.info('TunnelManager shut down');
  }
}
