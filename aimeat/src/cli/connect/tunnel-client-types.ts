/**
 * @file tunnel-client-types.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The shapes and constants the Connector Forward Tunnel client is built from.
 *
 *   PURE EXTRACTION FROM `tunnel-client.ts`, which reached the 800-line limit. Nothing here changed
 *   in the move except visibility: `PendingForward` and `TunnelFrame` are exported now because they
 *   have to cross a file boundary, and `tunnel-client.ts` re-exports every type that was public
 *   before, so no importer anywhere had to be touched.
 *
 *   What belongs here: the frame vocabulary, the option and identity shapes, the code sets that
 *   decide whether a failure is a verdict or a hiccup, and the one pure function. What does not:
 *   anything that reads `this`. That line is what keeps the split a move rather than a rewrite.
 * @version-history
 *   2026-12-29 -- The comments on `timeoutMs` name every route the node grants it on (security review portion 92, I-1).
 *   v1.7.1 -- 2026-12-24 -- ForwardOptions.enrolment: the enrolment's own call does not wait for the enrolment.
 *   v1.7.0 -- 2026-12-24 -- PendingForward.credential: the credential a call was sent on.
 *   v1.6.0 -- 2026-12-01 -- ForwardOptions.timeoutMs and the request frame's `timeout_ms`: a model call may wait for the LLM route's turn limit.
 *   v1.5.0 -- 2026-10-31 -- upgradeVerdict: an upgrade answered 429 or 5xx is 'unreachable', a wait.
 *   v1.4.0 -- 2026-10-14 -- TUNNEL_OFF_GUIDANCE: tunnel-client.ts prints it after a refused upgrade, so the
 *     person reads what the operator must set and that the computer is not listed until then.
 *   v1.3.0 -- 2026-10-11 -- `reason` on the frame and on onAuthFailure: the node says when an identity was
 *     detached because the agent moved to another connector, and the serve daemon acts on it.
 *   v1.2.0 -- 2026-10-07 -- `forgetToken` on an identity: one that can mint is re-attached with a new
 *     credential before a refusal gives it up. `handlersFor` moved here from tunnel-client.ts (that
 *     file passed 800 lines); its client state became parameters.
 *   v1.1.0 — 2026-09-05 — `gaii` on the options: the socket's own identity, so a frame for a name
 *     the client does not hold can be told apart from a frame for itself and dropped rather than
 *     handed to the opener's handlers.
 *   v1.0.0 — 2026-09-04 — Extracted from tunnel-client.ts, verbatim.
 */

/** Result of a forwarded API call — HTTP status + parsed (envelope) body. */
export interface ForwardResult {
  status: number;
  body: unknown;
}

export interface ForwardOptions {
  body?: unknown;
  query?: Record<string, string>;
  headers?: Record<string, string>;
  /**
   * Wait this long for this one call instead of the node's request_timeout_ms, and ask the node for
   * the same. The node grants it on a model route only (services/ai/turn-timeout.ts routeWaitMs), up
   * to that route's own limit; on any other path it keeps its setting and answers 504 at that time, which ends the wait here too.
   */
  timeoutMs?: number;
  /** This call belongs to an enrolment: refused, it is answered at once (./tunnel-enrolment-hold.ts). Not sent. */
  enrolment?: boolean;
}

export type TunnelStatus = 'idle' | 'connecting' | 'online' | 'offline' | 'stopped';

/**
 * Outcome of the FIRST connection attempt (`start()`):
 * - 'online'      — tunnel established; the client now auto-reconnects on drops.
 * - 'unsupported' — node has the tunnel disabled or is too old (upgrade 404 /
 *                   no handler). Caller should degrade to direct fetch + poll.
 * - 'auth_failed' — upgrade rejected 401/403. Caller should surface re-auth
 *                   guidance; the client is stopped (no retry loop).
 * - 'unreachable' — network-level failure. Caller should degrade; the client
 *                   is stopped.
 */
export type TunnelStartOutcome = 'online' | 'unsupported' | 'auth_failed' | 'unreachable';

/**
 * What an upgrade refused with an HTTP status means. 401/403: the credential is dead. 429 and 5xx: a
 * busy or restarting node, a wait; read as 'unsupported' they left an agent off the tunnel for the
 * daemon's whole life (2026-10-31). Anything else (404): a node too old for the tunnel, or with it off.
 */
export function upgradeVerdict(code: number): Exclude<TunnelStartOutcome, 'online'> {
  if (code === 401 || code === 403) return 'auth_failed';
  if (code === 429 || code >= 500) return 'unreachable';
  return 'unsupported';
}

export interface ConnectTunnelClientOptions {
  /** Base HTTP(S) URL of the AIMEAT node (e.g. https://aimeat.io). */
  nodeUrl: string;
  /**
   * The identity that OPENS this socket, so a frame can be told apart three ways: for me, for an
   * identity riding my socket, or for an identity I no longer hold.
   *
   * Without it the third looked like the first. The node stamps every outbound frame with the
   * principal it is for; an identity evicted on a dead credential left the map; and a frame for it
   * then missed the map and fell back to the OPENER's handlers, which is how one owner's task landed
   * in another owner's queue and started its runner. Found by an adversarial review on 2026-09-05.
   * Optional only so a pre-existing caller keeps compiling; the hub and the private socket both
   * set it, and a client without it keeps the old fallback for a legacy node that never stamps.
   */
  gaii?: string;
  /**
   * Full WebSocket endpoint to dial (connector profile §6). When set, it is used verbatim instead of
   * deriving `{nodeUrl}/v1/connect/tunnel` — lets the same client target a non-AIMEAT, ecosystem-hosted
   * tunnel endpoint (the AIMEAT→ecosystem initiation direction). Default: derive from `nodeUrl`.
   */
  wsUrl?: string;
  /**
   * Returns the current agent JWT. Called on EVERY (re)connect so a token
   * refreshed via `aimeat connect` is picked up without restarting serve.
   *
   * Null means there is no credential and a person has to act. A THROW means one could not be
   * obtained right now and the caller should wait rather than stop — see `MintFailedError` in
   * agent-key.ts for what that distinction cost when it did not exist.
   */
  getToken: () => Promise<string | null>;
  /** Log label, e.g. "tunnel:claude". Defaults to "tunnel". */
  label?: string;
  /** Realtime reverse delivery (the client acks automatically). */
  onDeliver?: (kind: string, payload: unknown, id: string) => void;
  /**
   * A server-initiated `invoke` (the node asks THIS principal to run a capability and waits for
   * `invoke_result`). The handler answers through `replyInvoke(id, ok, result)`, now or later. With
   * no handler the frame is refused at once as `ok:false, result.code = UNSUPPORTED`, so the node
   * does not sit on its timeout for a client that cannot answer.
   */
  onInvoke?: (frame: { id: string; capability: string; input: unknown; caller?: string; timeout_ms?: number }) => void;
  /** On-connect snapshot of queued tasks + pending messages. */
  onBacklog?: (payload: { tasks: unknown[]; messages: unknown[] }) => void;
  /**
   * Fired after each (re)connect is welcomed — used to RE-SEND subscriptions (which die with the
   * old socket) and to drive a catch-up read on the consumer. `connectCount` is 1 on first connect,
   * incrementing per reconnect.
   */
  onConnect?: (connectCount: number) => void;
  /** Fired once when the client stops due to an auth failure. `reason` is the node's, when it gave one ('moved', 'deleted'). */
  onAuthFailure?: (message: string, reason?: string) => void;
  onStatusChange?: (status: TunnelStatus) => void;
  /** Defaults below are pre-welcome fallbacks; the server `welcome` overrides them. */
  heartbeatIntervalMs?: number;
  requestTimeoutMs?: number;
  reconnectBaseMs?: number;
  reconnectMaxMs?: number;
  reconnectJitter?: boolean;
  /** Reconnect this long before the advertised `token_expires_at`. Default 60s. */
  tokenRefreshLeadMs?: number;
}

export interface PendingForward {
  resolve: (r: ForwardResult) => void;
  timer: ReturnType<typeof setTimeout>;
  /** The credential the call was sent on: a refusal is about this one, not a later one. */
  credential: string | null;
}

/**
 * ONE MORE IDENTITY ON THIS SOCKET.
 *
 * The client used to be one-agent-one-socket, which is how 38 agents became 38 TCP connections to
 * one node from one machine. The socket is now the connector's connection to a NODE, and each
 * agent is an identity riding it with its own credential and its own handlers.
 *
 * The handlers are per identity because the work is: a deliver for `concierge#alice` must reach
 * alice's channel and not bob's, and a dead credential must stop that one agent and leave the
 * other eleven running.
 */
export interface TunnelIdentity {
  gaii: string;
  getToken: () => Promise<string | null>;
  onDeliver?: (kind: string, payload: unknown, id: string) => void;
  onInvoke?: (frame: { id: string; capability: string; input: unknown; caller?: string; timeout_ms?: number }) => void;
  onBacklog?: (payload: { tasks: unknown[]; messages: unknown[] }) => void;
  onConnect?: (connectCount: number) => void;
  onAuthFailure?: (message: string, reason?: string) => void;
  /**
   * Drop the cached credential, so the next getToken() produces a new one. Given by an identity that
   * mints its credential: when the node refuses the pinned one, the client mints and re-attaches once
   * before giving the identity up (./tunnel-credential-verdict.ts). Absent means the credential
   * cannot be renewed here, and a refusal gives the identity up at once.
   */
  forgetToken?: () => void;
}

export interface TunnelFrame {
  type: string;
  id?: string;
  /** Which identity this frame belongs to on a shared socket. Absent = the socket's own. */
  agent?: string;
  method?: string;
  path?: string;
  query?: Record<string, string>;
  headers?: Record<string, string>;
  body?: unknown;
  status?: number;
  kind?: string;
  payload?: unknown;
  code?: string;
  message?: string;
  /** auth_revoked: why the node detached the identity, when it says ('moved', 'deleted'). */
  reason?: string;
  timestamp?: string;
  // ── invoke (S→C) / invoke_result (C→S) ──
  capability?: string;
  input?: unknown;
  caller?: string;
  /** invoke: how long the node waits; request: how long this client waits, read by the node on a model route only (wire.ts). */
  timeout_ms?: number;
  ok?: boolean;
  result?: unknown;
}

/**
 * Forwarded-response auth codes that mean the pinned bearer itself is dead
 * (stop the client, surface re-auth guidance). Deliberately NARROWER than the
 * poller's AUTH_ERROR_CODES: FORBIDDEN/SCOPE_DENIED on a forwarded call is a
 * per-route scope denial, not token death — killing the whole tunnel for one
 * scope-denied tool call would be wrong.
 */
export const TOKEN_DEAD_CODES = new Set(['UNAUTHORIZED', 'INVALID_TOKEN', 'TOKEN_EXPIRED']);

/**
 * The node's answers to `attach` that are a VERDICT ON THE CREDENTIAL rather than a hiccup: it did
 * not verify, it was revoked, it is not an agent, it names someone else. Each one means retrying
 * with the same credential will be refused again for the same reason, so the identity comes off
 * this socket and its owner is told.
 *
 * ATTACH_FAILED is deliberately NOT here. It is what the node sends when the socket went away
 * underneath the frame or the attach threw — a transient, and evicting on it would take an agent
 * off a working fleet for a blip.
 */
export const ATTACH_REFUSAL_CODES = new Set(['ATTACH_UNAUTHORIZED', 'ATTACH_FORBIDDEN']);

export const RE_AUTH_GUIDANCE = 'Run: aimeat connect';
/** What a refused upgrade means for the person: the operator's switch, and what works meanwhile. */
export const TUNNEL_OFF_GUIDANCE = 'The node takes no computers until its operator sets AIMEAT_CONNECT_TUNNEL_ENABLED=true '
  + '(connect_tunnel.enabled) and restarts it. Until then this computer is not listed on the node, and the '
  + 'agent fetches its tasks over plain HTTP.';
/** Cap a single token-refresh timer chunk; the chain re-evaluates each firing. */
export const MAX_TIMER_CHUNK_MS = 24 * 60 * 60 * 1000;

export function wsUrl(nodeUrl: string): string {
  return nodeUrl.replace(/\/+$/, '').replace(/^http/, 'ws') + '/v1/connect/tunnel';
}

/**
 * Whose handlers a frame belongs to.
 *
 * `agent` names the identity on a shared socket; absent — or naming the socket's own identity —
 * means this client's own `opts`. A node older than 2026-09-03 stamps nothing, so every frame
 * lands on `opts` and the multiplex path is simply never taken.
 */
/**
 * Whose handlers a frame goes to, or NULL when it names an identity this socket no longer holds.
 *
 * IT USED TO FALL BACK TO THE OPENER. `(identities.get(gaii)) || this.opts` cannot tell "this
 * frame names the socket's own identity" from "this frame names one I evicted": both miss the map
 * and both landed on `this.opts`, the handlers of whoever opened the socket. The node stamps
 * every outbound frame with the principal it is for and keeps pushing until told to detach, so
 * after an attached agent's credential died, its next task arrived here stamped with its name,
 * missed the map, and was filed on the OPENER's channel — queued for `/local/tasks/next` under
 * the wrong agent, its runner launched, and the auto-ack telling the node the right agent had it.
 * With two owners on one daemon that is a task crossing an ownership boundary. Found by an
 * adversarial review on 2026-09-05, verified link by link.
 *
 * THE THREE CASES, in order. A frame with no `agent` is a legacy node's and is the socket's own.
 * A frame naming my own gaii is mine. A frame naming an attached identity is that identity's.
 * Anything else names an identity this socket does not hold, and the only correct thing to do
 * with it is nothing: dropped, logged, never handed to somebody else's handlers.
 *
 * Moved here from tunnel-client.ts on 2026-10-07 (800-line limit); `this.opts`, `this.identities`
 * and `this.label` became the three parameters, and nothing else changed.
 */
export function handlersFor(
  frame: TunnelFrame, opts: ConnectTunnelClientOptions, identities: Map<string, TunnelIdentity>, label: string,
): Pick<ConnectTunnelClientOptions, 'onDeliver' | 'onInvoke' | 'onBacklog' | 'onAuthFailure'> | null {
  const gaii = typeof frame.agent === 'string' ? frame.agent : '';
  if (!gaii) return opts;
  if (opts.gaii && gaii === opts.gaii) return opts;
  const attached = identities.get(gaii);
  if (attached) return attached;
  // A client built without its own gaii cannot distinguish the second case from the fourth, so it
  // keeps the old behaviour for the socket's own frames — which is every frame from a node that
  // never learnt to stamp. The hub and the private socket both set it, so this is the legacy path.
  if (!opts.gaii) return opts;
  console.error(`[${label}] frame for ${gaii}, which this socket does not hold — dropped, not delivered to somebody else`);
  return null;
}
