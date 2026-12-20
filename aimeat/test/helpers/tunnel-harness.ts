/**
 * @file tunnel-harness.ts
 * @description Reusable WebSocket test client for the Connector Forward Tunnel
 *   (`/v1/connect/tunnel`). The first live-WS-driving harness in the suite —
 *   reused by every tunnel E2E. Opens the tunnel with an agent JWT, sends
 *   id-correlated `request` frames and awaits the matching `response`, buffers
 *   inbound `deliver`/`backlog`/`error` frames for inspection, sends `ack`,
 *   and can force-drop + reconnect.
 * @usage
 *   const t = await TunnelClient.connect(BASE, agentToken);
 *   const r = await t.request('GET', '/v1/memory');
 *   const d = await t.waitForDeliver(1000);
 *   await t.close();
 * @version-history
 *   v1.2.0 — 2026-12-20 — connect() takes the connector's headers (installId, installName, features):
 *     a suite standing in for crewaimeat says `crew_def`, or the node reads no crew runtime behind the
 *     agent and refuses the crew calls CREW_RUNTIME_ABSENT (services/crews/runtime-presence.ts).
 *   v1.1.0 — 2026-10-09 — The upgrade carries the agent's bearer in the Authorization header, as the
 *     connector does, instead of ?token= (deprecated; secrets audit 2026-10-09, d3); connect() takes
 *     an optional single-use `ticket`; a refused upgrade rejects with its status and refusal code.
 *   v1.0.0 — 2026-06-10 — Phase 1 harness (forward request/response, welcome,
 *     heartbeat, buffered inbound frames, reconnect).
 */
import { WebSocket } from 'ws';
import { randomUUID } from 'node:crypto';

export interface TunnelFrame {
  type: string;
  id?: string;
  /** Which identity this frame belongs to on a socket carrying several. */
  agent?: string;
  /** attach only: that identity's own credential. */
  token?: string;
  method?: string;
  path?: string;
  query?: Record<string, string>;
  headers?: Record<string, string>;
  body?: unknown;
  status?: number;
  kind?: string;
  payload?: unknown;
  capability?: string;
  input?: unknown;
  caller?: string;
  ok?: boolean;
  result?: unknown;
  code?: string;
  message?: string;
  timestamp?: string;
}

export interface ForwardResponse {
  status: number;
  body: any;
}

function wsBase(httpBase: string): string {
  return httpBase.replace(/^http/, 'ws').replace(/\/+$/, '');
}

export class TunnelClient {
  private ws!: WebSocket;
  private pending = new Map<string, (f: TunnelFrame) => void>();
  /** All inbound deliver frames, in arrival order. */
  readonly delivers: TunnelFrame[] = [];
  /** All inbound server-initiated invoke frames, in arrival order. */
  readonly invokes: TunnelFrame[] = [];
  /** All inbound backlog frames, in arrival order. */
  readonly backlogs: TunnelFrame[] = [];
  /** All inbound `subscribed` (record-subscribe ack) frames, in arrival order. */
  readonly subscribeds: TunnelFrame[] = [];
  /** All inbound `auth_revoked` frames, in arrival order. */
  readonly authRevokeds: TunnelFrame[] = [];
  /** All inbound `scopes_changed` frames, in arrival order. A permission change, NOT a revocation:
   *  the identity keeps running and only its cached token is stale. */
  readonly scopesChangeds: TunnelFrame[] = [];
  /** All inbound error frames, in arrival order. */
  readonly errors: TunnelFrame[] = [];
  /** All inbound `attached` acks, in arrival order — one per identity put on this socket. */
  readonly attacheds: TunnelFrame[] = [];
  welcome: TunnelFrame | null = null;
  /** When set, every inbound `invoke` is auto-answered with this function's `{ok, result}`. */
  private autoInvokeReply?: (f: TunnelFrame) => { ok: boolean; result: unknown };

  private ticket: string | null = null;
  /** The connector headers the upgrade carries (X-AIMEAT-Install, -Install-Name, -Features), when given. */
  private connectorHeaders: Record<string, string> = {};

  private constructor(
    private readonly httpBase: string,
    private readonly token: string,
  ) {}

  /**
   * Open the tunnel with the agent's bearer in the Authorization header, as the connector does
   * (src/cli/connect/tunnel-client.ts). With `opts.ticket`, the upgrade carries `?ticket=` from
   * POST /v1/ws/ticket and no header. A refused upgrade rejects with "HTTP <status> <X-AIMEAT-Error>".
   */
  static async connect(
    httpBase: string, token: string,
    opts: { ticket?: string; installId?: string; installName?: string; features?: string } = {},
  ): Promise<TunnelClient> {
    const c = new TunnelClient(httpBase, token);
    c.ticket = opts.ticket ?? null;
    // A connector names its computer and what its program does, as the real one does
    // (cli/connect/install-id.ts, runtime-features.ts). A suite standing in for crewaimeat passes
    // `features: 'crew_def'`, so the node reads a crew runtime behind the agent.
    if (opts.installId) c.connectorHeaders['X-AIMEAT-Install'] = opts.installId;
    if (opts.installName) c.connectorHeaders['X-AIMEAT-Install-Name'] = encodeURIComponent(opts.installName);
    if (opts.features) c.connectorHeaders['X-AIMEAT-Features'] = opts.features;
    await c.open();
    return c;
  }

  private open(): Promise<void> {
    const root = `${wsBase(this.httpBase)}/v1/connect/tunnel`;
    const ticket = this.ticket;
    this.ticket = null;
    this.ws = ticket
      ? new WebSocket(`${root}?ticket=${encodeURIComponent(ticket)}`)
      : new WebSocket(root, { headers: { Authorization: `Bearer ${this.token}`, ...this.connectorHeaders } });
    return new Promise((resolve, reject) => {
      const onWelcome = (f: TunnelFrame) => { this.welcome = f; resolve(); };
      let welcomed = false;
      this.ws.on('message', (data) => {
        let frame: TunnelFrame;
        try { frame = JSON.parse(data.toString()); } catch { return; }
        switch (frame.type) {
          case 'welcome': if (!welcomed) { welcomed = true; onWelcome(frame); } break;
          case 'response':
          case 'heartbeat_ack': {
            if (frame.id && this.pending.has(frame.id)) {
              this.pending.get(frame.id)!(frame);
              this.pending.delete(frame.id);
            }
            break;
          }
          case 'deliver': this.delivers.push(frame); break;
          case 'invoke':
            this.invokes.push(frame);
            if (this.autoInvokeReply) {
              const r = this.autoInvokeReply(frame);
              this.ws.send(JSON.stringify({ type: 'invoke_result', id: frame.id, ok: r.ok, result: r.result }));
            }
            break;
          case 'backlog': this.backlogs.push(frame); break;
          case 'subscribed': this.subscribeds.push(frame); break;
          case 'attached': {
            this.attacheds.push(frame);
            if (frame.id && this.pending.has(frame.id)) { this.pending.get(frame.id)!(frame); this.pending.delete(frame.id); }
            break;
          }
          case 'auth_revoked': this.authRevokeds.push(frame); break;
          case 'scopes_changed': this.scopesChangeds.push(frame); break;
          case 'error':
            this.errors.push(frame);
            // A refused attach is an `error` carrying its correlation id. Resolving it here is what
            // lets a test assert the refusal instead of waiting out a timeout.
            if (frame.id && this.pending.has(frame.id)) { this.pending.get(frame.id)!(frame); this.pending.delete(frame.id); }
            break;
          default: break;
        }
      });
      this.ws.on('unexpected-response', (req, res) => {
        const code = String(res.headers['x-aimeat-error'] ?? '');
        if (!welcomed) reject(new Error(`HTTP ${res.statusCode}${code ? ` ${code}` : ''}`));
        req.destroy();
      });
      this.ws.on('error', (err) => { if (!welcomed) reject(err); });
      this.ws.on('close', () => { if (!welcomed) reject(new Error('closed before welcome')); });
    });
  }

  /** Send a forward request and resolve with the correlated response. */
  request(method: string, path: string, opts: { body?: unknown; query?: Record<string, string>; headers?: Record<string, string>; timeoutMs?: number; agent?: string } = {}): Promise<ForwardResponse> {
    const id = randomUUID();
    const frame: TunnelFrame = { type: 'request', id, agent: opts.agent, method, path, query: opts.query, headers: opts.headers, body: opts.body };
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => { this.pending.delete(id); reject(new Error(`request ${method} ${path} timed out`)); }, opts.timeoutMs ?? 5000);
      this.pending.set(id, (f) => { clearTimeout(timer); resolve({ status: f.status ?? 0, body: f.body }); });
      this.ws.send(JSON.stringify(frame));
    });
  }

  /** Send a heartbeat and await the heartbeat_ack. */
  heartbeat(timeoutMs = 3000): Promise<TunnelFrame> {
    const id = randomUUID();
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => { this.pending.delete(id); reject(new Error('heartbeat ack timed out')); }, timeoutMs);
      this.pending.set(id, (f) => { clearTimeout(timer); resolve(f); });
      this.ws.send(JSON.stringify({ type: 'heartbeat', id, timestamp: new Date().toISOString() }));
    });
  }

  /** Send a raw frame (for malformed-frame tests). */
  sendRaw(text: string): void { this.ws.send(text); }

  /** Send an ack for a delivered item. */
  ack(id: string, agent?: string): void { this.ws.send(JSON.stringify({ type: 'ack', id, agent })); }

  /** Subscribe to workspace record push for the given (organism_id, ws, space) tuples. */
  subscribe(spaces: Array<{ organism_id: string; ws: string; space: string }>, agent?: string): void {
    this.ws.send(JSON.stringify({ type: 'subscribe', id: randomUUID(), agent, spaces }));
  }

  /**
   * Put one more identity on THIS socket, with its own credential.
   *
   * The whole point of the change under test: six agents across two owners ride one connection.
   * Resolves the node's reply frame, `attached` on success and `error` on refusal, so a test can
   * assert either without waiting out a timeout.
   */
  attach(agent: string, token: string, timeoutMs = 5000): Promise<TunnelFrame> {
    const id = randomUUID();
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => { this.pending.delete(id); reject(new Error(`attach ${agent} timed out`)); }, timeoutMs);
      this.pending.set(id, (f) => { clearTimeout(timer); resolve(f); });
      this.ws.send(JSON.stringify({ type: 'attach', id, agent, token }));
    });
  }

  /** Take one identity off this socket, leaving the others on it. */
  detach(agent: string): void { this.ws.send(JSON.stringify({ type: 'detach', agent })); }

  /** Is the socket itself still open? The fence's assertion: one identity's revocation must not
   *  answer this false for the other eleven. */
  get isOpen(): boolean { return this.ws.readyState === WebSocket.OPEN; }

  /** Auto-answer every server-initiated `invoke` frame with the given handler's result. */
  onInvoke(fn: (f: TunnelFrame) => { ok: boolean; result: unknown }): void { this.autoInvokeReply = fn; }

  /** Manually reply to a server-initiated `invoke` frame. */
  replyInvoke(id: string, ok: boolean, result: unknown): void {
    this.ws.send(JSON.stringify({ type: 'invoke_result', id, ok, result }));
  }

  private invokeCursor = 0;
  /** Return the next unconsumed server-initiated invoke frame, waiting up to timeoutMs for one. */
  async waitForInvoke(timeoutMs = 1000): Promise<TunnelFrame | null> {
    return this.nextFrame(this.invokes, () => this.invokeCursor, (n) => { this.invokeCursor = n; }, timeoutMs);
  }

  // Per-buffer read cursors so each frame is consumed exactly once — independent
  // of whether it arrived before or after the corresponding wait call (the frame
  // can land during an awaited request/connect).
  private deliverCursor = 0;
  private backlogCursor = 0;
  private errorCursor = 0;
  private subscribedCursor = 0;
  private authRevokedCursor = 0;
  private scopesChangedCursor = 0;

  /** Return the next unconsumed deliver frame, waiting up to timeoutMs for one. */
  async waitForDeliver(timeoutMs = 1000): Promise<TunnelFrame | null> {
    return this.nextFrame(this.delivers, () => this.deliverCursor, (n) => { this.deliverCursor = n; }, timeoutMs);
  }
  async waitForSubscribed(timeoutMs = 1000): Promise<TunnelFrame | null> {
    return this.nextFrame(this.subscribeds, () => this.subscribedCursor, (n) => { this.subscribedCursor = n; }, timeoutMs);
  }
  async waitForAuthRevoked(timeoutMs = 1000): Promise<TunnelFrame | null> {
    return this.nextFrame(this.authRevokeds, () => this.authRevokedCursor, (n) => { this.authRevokedCursor = n; }, timeoutMs);
  }
  async waitForScopesChanged(timeoutMs = 1000): Promise<TunnelFrame | null> {
    return this.nextFrame(this.scopesChangeds, () => this.scopesChangedCursor, (n) => { this.scopesChangedCursor = n; }, timeoutMs);
  }
  async waitForError(timeoutMs = 1000): Promise<TunnelFrame | null> {
    return this.nextFrame(this.errors, () => this.errorCursor, (n) => { this.errorCursor = n; }, timeoutMs);
  }
  async waitForBacklog(timeoutMs = 1500): Promise<TunnelFrame | null> {
    return this.nextFrame(this.backlogs, () => this.backlogCursor, (n) => { this.backlogCursor = n; }, timeoutMs);
  }

  private async nextFrame(buf: TunnelFrame[], getCursor: () => number, setCursor: (n: number) => void, timeoutMs: number): Promise<TunnelFrame | null> {
    const start = Date.now();
    for (;;) {
      const cursor = getCursor();
      if (cursor < buf.length) { setCursor(cursor + 1); return buf[cursor]; }
      if (Date.now() - start >= timeoutMs) return null;
      await new Promise(r => setTimeout(r, 10));
    }
  }

  /** Abruptly terminate the socket (simulate a network drop, no close frame). */
  drop(): void { this.ws.terminate(); }

  /** Gracefully close. */
  close(): Promise<void> {
    return new Promise((resolve) => {
      if (this.ws.readyState === WebSocket.CLOSED) { resolve(); return; }
      this.ws.once('close', () => resolve());
      try { this.ws.close(); } catch { resolve(); }
    });
  }
}
