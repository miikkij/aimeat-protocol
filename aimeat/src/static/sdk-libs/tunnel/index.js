/**
 * @file tunnel/index.js
 * @description The aimeat-tunnel library (SDK-libs migration Phase 2). Exposes AIMEAT.tunnel — an
 *   auto-reconnecting WebSocket tunnel between a personal node and the operator: heartbeat with
 *   dead-connection detection, request/response handling, mailbox sync + ack, exponential-backoff
 *   reconnect with jitter, and status callbacks. Over the AIMEAT.auth session: each connect POSTs
 *   /v1/ws/ticket with the session jwt and opens the socket with the single-use ?ticket=.
 *   Componentized ESM source esbuild bundles to the IIFE served, unchanged, at /v1/libs/aimeat-tunnel.js.
 *   Ported verbatim from lib-tunnel.ts; NODE_URL + the default heartbeat interval come from _core/config.
 * @structure imports NODE_URL/HEARTBEAT_MS (config) + getSession (session) + attach (namespace);
 *   uuid(); the TunnelClient prototype class; the `tunnel` public API; attach('tunnel', …).
 * @usage <script src="/v1/libs/aimeat-auth.js"></script><script src="/v1/libs/aimeat-tunnel.js"></script>
 *   const tunnel = AIMEAT.tunnel.connect({ onRequest, onMailbox });
 * @version-history
 *   v1.1.1 — 2026-12-14 — AIMEAT.tunnel.version says this version; it said 1.0.0 since 1.1.0.
 *   v1.1.0 — 2026-10-09 — The session jwt no longer goes in the socket URL (?token=), where reverse
 *     proxies logged it (secrets audit 2026-10-09, d3): each connect and reconnect mints a single-use
 *     ticket (POST /v1/ws/ticket) and opens with ?ticket=. A refused ticket goes offline and backs off.
 *   v1.0.0 — 2026-07-19 — Migrated from src/routes/lib-tunnel.ts (SDK-libs migration Phase 2).
 */
import { NODE_URL, HEARTBEAT_MS } from '../_core/config.js';
import { makeSession } from '../_core/session.js';
const { getSession } = makeSession('aimeat-tunnel.js');
import { attach } from '../_core/namespace.js';

function uuid() {
  return crypto.randomUUID ? crypto.randomUUID() :
    'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, function (c) {
      var r = Math.random() * 16 | 0;
      return (c === 'x' ? r : (r & 0x3 | 0x8)).toString(16);
    });
}

// ── TunnelClient class ──

function TunnelClient(opts) {
  this._opts = Object.assign({
    heartbeatIntervalMs: HEARTBEAT_MS,
    reconnect: true,
    reconnectBaseMs: 1000,
    reconnectMaxMs: 60000,
    reconnectJitter: true,
    maxReconnectAttempts: Infinity,
    requestTimeoutMs: 30000,
    onRequest: null,         // async (msg) => response_payload
    onMailbox: null,         // (items) => void
    onDeliveryReceipt: null, // (receipt) => void
    onStatusChange: null,    // (status: 'connecting'|'online'|'degraded'|'offline') => void
    onError: null,           // (error) => void
  }, opts || {});

  this._ws = null;
  this._status = 'offline';
  this._heartbeatTimer = null;
  this._reconnectTimer = null;
  this._reconnectAttempts = 0;
  this._pendingResponses = new Map();
  this._closed = false;
  this._lastHeartbeatAck = 0;
  this._serverConfig = null;  // Populated by welcome message
}

TunnelClient.prototype._setStatus = function (status) {
  if (this._status !== status) {
    this._status = status;
    if (this._opts.onStatusChange) {
      try { this._opts.onStatusChange(status); } catch (e) { console.error('[aimeat-tunnel] onStatusChange error:', e); }
    }
  }
};

/**
 * POST /v1/ws/ticket for a single-use personal-tunnel ticket, minted with the session token. The
 * token itself never goes in the socket URL, which reverse proxies write to their access logs.
 * @param {string} jwt
 * @returns {Promise<string>} the ticket
 */
function socketTicket(jwt) {
  return fetch(NODE_URL + '/v1/ws/ticket', {
    method: 'POST',
    headers: { 'Authorization': 'Bearer ' + jwt, 'Content-Type': 'application/json' },
    body: JSON.stringify({ socket: 'personal-tunnel' }),
  }).then(function (res) {
    return res.json().catch(function () { return null; }).then(function (json) {
      if (!res.ok || !json || !json.ok) {
        throw new Error((json && json.error && json.error.message) || ('Socket ticket refused (HTTP ' + res.status + ')'));
      }
      return json.data.ticket;
    });
  });
}

TunnelClient.prototype.connect = function () {
  if (this._closed) return;

  this._setStatus('connecting');

  var session = getSession();
  var self = this;
  socketTicket(session.jwt).then(function (ticket) {
    if (self._closed) return;
    self._open(NODE_URL.replace(/^http/, 'ws') + '/v1/personal/tunnel?ticket=' + encodeURIComponent(ticket));
  }, function (e) {
    if (self._closed) return;
    self._setStatus('offline');
    if (self._opts.onError) self._opts.onError(e);
    self._scheduleReconnect();
  });
};

TunnelClient.prototype._open = function (wsUrl) {
  var self = this;

  try {
    this._ws = new WebSocket(wsUrl);
  } catch (e) {
    this._setStatus('offline');
    if (this._opts.onError) this._opts.onError(e);
    this._scheduleReconnect();
    return;
  }

  this._ws.onopen = function () {
    self._reconnectAttempts = 0;
    self._lastHeartbeatAck = Date.now();
    self._setStatus('online');
    self._startHeartbeat();
  };

  this._ws.onmessage = function (event) {
    try {
      var msg = JSON.parse(event.data);
      self._handleMessage(msg);
    } catch (e) {
      console.error('[aimeat-tunnel] Invalid message:', e);
    }
  };

  this._ws.onclose = function () {
    self._cleanup();
    self._setStatus('offline');
    if (!self._closed) {
      self._scheduleReconnect();
    }
  };

  this._ws.onerror = function (err) {
    if (self._opts.onError) self._opts.onError(err);
  };
};

TunnelClient.prototype._handleMessage = function (msg) {
  switch (msg.type) {
    case 'welcome':
      this._handleWelcome(msg);
      break;

    case 'request':
      this._handleRequest(msg);
      break;

    case 'heartbeat_ack':
      this._lastHeartbeatAck = Date.now();
      break;

    case 'mailbox_sync':
      this._handleMailboxSync(msg);
      break;

    case 'delivery_receipt':
      if (this._opts.onDeliveryReceipt && msg.payload) {
        try { this._opts.onDeliveryReceipt(JSON.parse(msg.payload)); } catch { /* ignore */ }
      }
      break;

    case 'response': {
      // Response to a request we sent (if acting as requester)
      var pending = this._pendingResponses.get(msg.id);
      if (pending) {
        clearTimeout(pending.timer);
        this._pendingResponses.delete(msg.id);
        pending.resolve(msg);
      }
      break;
    }

    default:
      console.warn('[aimeat-tunnel] Unknown message type:', msg.type);
  }
};

TunnelClient.prototype._handleWelcome = function (msg) {
  if (!msg.payload) return;
  try {
    this._serverConfig = JSON.parse(msg.payload);

    // Auto-tune heartbeat interval from server hint
    if (this._serverConfig.heartbeat_interval_ms) {
      this._opts.heartbeatIntervalMs = this._serverConfig.heartbeat_interval_ms;
      // Restart heartbeat with server-recommended interval
      if (this._heartbeatTimer) this._startHeartbeat();
    }

    // Apply reconnect hints from server
    if (this._serverConfig.reconnect_hint) {
      var hint = this._serverConfig.reconnect_hint;
      if (hint.base_ms) this._opts.reconnectBaseMs = hint.base_ms;
      if (hint.max_ms) this._opts.reconnectMaxMs = hint.max_ms;
      if (hint.jitter !== undefined) this._opts.reconnectJitter = hint.jitter;
    }
  } catch (e) {
    console.error('[aimeat-tunnel] Welcome parse error:', e);
  }
};

TunnelClient.prototype._handleRequest = async function (msg) {
  if (!this._opts.onRequest) {
    // No handler — send empty ack
    this._sendResponse(msg.id, null);
    return;
  }

  try {
    var result = await this._opts.onRequest({
      id: msg.id,
      from: msg.from,
      to: msg.to,
      payload: msg.payload ? JSON.parse(msg.payload) : null,
      timestamp: msg.timestamp,
    });

    this._sendResponse(msg.id, result);
  } catch (e) {
    console.error('[aimeat-tunnel] onRequest handler error:', e);
    this._sendResponse(msg.id, { error: e.message || 'Handler error' });
  }
};

TunnelClient.prototype._sendResponse = function (requestId, payload) {
  if (!this._ws || this._ws.readyState !== WebSocket.OPEN) return;

  this._ws.send(JSON.stringify({
    type: 'response',
    id: requestId,
    payload: payload != null ? JSON.stringify(payload) : null,
    timestamp: new Date().toISOString(),
  }));
};

TunnelClient.prototype._handleMailboxSync = function (msg) {
  if (!msg.payload) return;

  try {
    var data = JSON.parse(msg.payload);
    var items = data.mailbox_items || [];

    // Deliver to callback
    if (this._opts.onMailbox && items.length > 0) {
      this._opts.onMailbox(items.map(function (item) {
        return {
          id: item.id,
          type: item.type,
          from: item.from,
          to: item.to,
          payload: item.payload ? JSON.parse(item.payload) : null,
          created_at: item.created_at,
        };
      }));
    }

    // Acknowledge receipt so operator can delete from mailbox
    if (items.length > 0) {
      var itemIds = items.map(function (i) { return i.id; });
      this._send({
        type: 'mailbox_ack',
        id: uuid(),
        payload: JSON.stringify(itemIds),
        timestamp: new Date().toISOString(),
      });
    }
  } catch (e) {
    console.error('[aimeat-tunnel] Mailbox sync error:', e);
  }
};

// ── Heartbeat ──

TunnelClient.prototype._startHeartbeat = function () {
  this._stopHeartbeat();
  var self = this;
  var interval = this._opts.heartbeatIntervalMs;

  this._heartbeatTimer = setInterval(function () {
    if (!self._ws || self._ws.readyState !== WebSocket.OPEN) return;

    // Check if last ack was received (detect dead connection)
    var sinceLast = Date.now() - self._lastHeartbeatAck;
    if (sinceLast > interval * 3) {
      console.warn('[aimeat-tunnel] Heartbeat ack timeout (' + sinceLast + 'ms), reconnecting...');
      self._ws.close(4000, 'heartbeat_timeout');
      return;
    }

    self._send({
      type: 'heartbeat',
      id: uuid(),
      timestamp: new Date().toISOString(),
    });
  }, interval);
};

TunnelClient.prototype._stopHeartbeat = function () {
  if (this._heartbeatTimer) {
    clearInterval(this._heartbeatTimer);
    this._heartbeatTimer = null;
  }
};

// ── Reconnect with exponential backoff + jitter ──

TunnelClient.prototype._scheduleReconnect = function () {
  if (this._closed || !this._opts.reconnect) return;
  if (this._reconnectAttempts >= this._opts.maxReconnectAttempts) {
    console.error('[aimeat-tunnel] Max reconnect attempts reached (' + this._opts.maxReconnectAttempts + ')');
    if (this._opts.onError) this._opts.onError(new Error('Max reconnect attempts reached'));
    return;
  }

  var base = this._opts.reconnectBaseMs;
  var max = this._opts.reconnectMaxMs;
  var attempt = this._reconnectAttempts;

  // Exponential backoff: 1s, 2s, 4s, 8s, 16s, 32s, 60s cap
  var delay = Math.min(base * Math.pow(2, attempt), max);

  // Add random jitter (±25%) to prevent thundering herd
  if (this._opts.reconnectJitter) {
    var jitter = delay * 0.25 * (Math.random() * 2 - 1);
    delay = Math.max(base, delay + jitter);
  }

  var self = this;
  this._reconnectAttempts++;

  console.log('[aimeat-tunnel] Reconnecting in ' + Math.round(delay) + 'ms (attempt ' + this._reconnectAttempts + ')');

  this._reconnectTimer = setTimeout(function () {
    self._reconnectTimer = null;
    self.connect();
  }, delay);
};

// ── Send helper ──

TunnelClient.prototype._send = function (msg) {
  if (this._ws && this._ws.readyState === WebSocket.OPEN) {
    this._ws.send(JSON.stringify(msg));
  }
};

// ── Send a request to the operator and await response ──

TunnelClient.prototype.sendRequest = function (payload, timeoutMs) {
  var self = this;
  var timeout = timeoutMs || this._opts.requestTimeoutMs;
  var id = uuid();

  return new Promise(function (resolve, reject) {
    if (!self._ws || self._ws.readyState !== WebSocket.OPEN) {
      return reject(new Error('Tunnel not connected'));
    }

    var timer = setTimeout(function () {
      self._pendingResponses.delete(id);
      reject(new Error('Request timeout (' + timeout + 'ms)'));
    }, timeout);

    self._pendingResponses.set(id, { resolve: resolve, timer: timer });

    self._send({
      type: 'request',
      id: id,
      payload: JSON.stringify(payload),
      timestamp: new Date().toISOString(),
    });
  });
};

// ── Cleanup ──

TunnelClient.prototype._cleanup = function () {
  this._stopHeartbeat();

  // Reject all pending responses
  for (var entry of this._pendingResponses.values()) {
    clearTimeout(entry.timer);
    entry.resolve(null);
  }
  this._pendingResponses.clear();
};

// ── Close (permanent) ──

TunnelClient.prototype.close = function () {
  this._closed = true;
  this._cleanup();

  if (this._reconnectTimer) {
    clearTimeout(this._reconnectTimer);
    this._reconnectTimer = null;
  }

  if (this._ws) {
    // Send graceful disconnect before closing
    this._send({
      type: 'disconnect',
      id: uuid(),
      timestamp: new Date().toISOString(),
    });

    try { this._ws.close(1000, 'client_close'); } catch { /* ignore */ }
    this._ws = null;
  }

  this._setStatus('offline');
};

// ── Status getters ──

TunnelClient.prototype.isOnline = function () {
  return this._status === 'online';
};

TunnelClient.prototype.getStatus = function () {
  return this._status;
};

TunnelClient.prototype.getReconnectAttempts = function () {
  return this._reconnectAttempts;
};

TunnelClient.prototype.getServerConfig = function () {
  return this._serverConfig;
};

// ── Public API ──

var tunnel = {
  // Create and connect a tunnel client
  connect: function (opts) {
    var client = new TunnelClient(opts);
    client.connect();
    return client;
  },

  // Create without auto-connecting
  create: function (opts) {
    return new TunnelClient(opts);
  },

  // Version: the newest line of the file header's version history.
  version: '1.1.1',
};

// Mount on AIMEAT namespace
attach('tunnel', tunnel);
