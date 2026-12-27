/**
 * @file src/services/connect-tunnel/connection.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description One identity's entry in the connect tunnel manager's connection map.
 *
 *   PURE EXTRACTION from connect-tunnel/manager.ts, which passed the 800-line cap when the connection
 *   gained the run modes its connector presents. The type is the same type; the manager imports it
 *   and nothing else changed.
 *
 *   WHO MAY HOLD AN ENTRY. tunnelHolderRefusal is the one rule both admission points ask: the WebSocket
 *   upgrade (index-start.ts) and the `attach` frame (connect-tunnel/manager.ts handleAttach).
 * @structure ConnectConnection · tunnelHolderRefusal(payload)
 * @usage import type { ConnectConnection } from './connection.js';
 * @version-history
 *   v1.2.0 — 2026-12-16 — tunnelHolderRefusal: the role test both admission points made, and the refusal
 *     of the node's shared anonymous agent. Its token was taken for an ordinary agent, so the last visitor
 *     to connect held the shared agent's backlog and every delivery addressed to it, and closed the
 *     previous visitor's socket (security review portion 21, F-be0c725465).
 *   v1.1.0 — 2026-10-11 — `stopped`, for an agent that is stopped.
 *   v1.0.0 — 2026-10-02 — Extracted from connect-tunnel/manager.ts, with the `runModes` field added there.
 */
import type { WebSocket } from 'ws';
import type { VerifiedToken } from '../../auth/jwt.js';
import { isAnonymousPrincipal } from '../../auth/anonymous-principal.js';

/**
 * Why this verified token may not hold a tunnel entry, or null when it may. Only a scoped external
 * principal (an agent or an ecosystem app) holds one: owner and operator sessions bypass scopes and are
 * not a connector's transport. The node's shared anonymous agent is refused too, whichever credential
 * carries it: every visitor holds that one identity, so a tunnel for it would give one visitor the
 * deliveries and the backlog addressed to all of them. The shared webhook was closed for the same reason
 * (services/incident/anonymous-principal-records.ts).
 */
export function tunnelHolderRefusal(payload: VerifiedToken): string | null {
  if (!payload.roles?.includes('agent') && !payload.roles?.includes('ecosystem')) {
    return 'Only an agent or an ecosystem app may use this connection.';
  }
  if (isAnonymousPrincipal(payload)) {
    return 'The shared anonymous access of this server does not hold a connector connection. '
      + 'Sign in with your own account and connect your own agent.';
  }
  return null;
}

export interface ConnectConnection {
  principal: string;
  ws: WebSocket;
  /**
   * Which physical socket this identity rides.
   *
   * `connections` is still keyed by principal, so every lookup in the manager is unchanged — what
   * is new is that several entries may now share one `ws`. This id is how the close path finds the
   * others, and how a frame is checked against the identities its socket actually proved.
   */
  socketId: string;
  identity: VerifiedToken;
  /**
   * Which INSTALLATION this socket belongs to, or null from a connector that does not say.
   *
   * One `connect serve` holds one socket per agent, so an owner's sockets used to be one
   * undifferentiated set and two machines were indistinguishable from one. The daemon presents a
   * stable id it minted once, and that is what turns "this owner's principals" into "this owner's
   * daemons". Null is a connector older than 2026-09-01, and every one of those is grouped as a
   * single legacy daemon — exactly the behaviour they had before, and no worse.
   */
  installId: string | null;
  /** The name the connector reported for its installation (X-AIMEAT-Install-Name), or null. Unsigned; shown to the owner only. */
  installName: string | null;
  /** The run modes the connector presented at upgrade (X-AIMEAT-Run-Modes), or null when it did not say. */
  runModes: string[] | null;
  /** What the connector said its crew runtime honours beyond its tools (X-AIMEAT-Features), or null when it did not say. */
  features?: string[] | null;
  /**
   * Whether the agent behind this identity is stopped (services/agent-record/stop-rules.ts). Read from its
   * record when the backlog is sent, at connect and at attach, and written by the stop and start
   * writes after that, so the synchronous delivery fan-out can hold a wake without a storage read.
   */
  stopped?: boolean;
  /** The raw agent JWT verified at upgrade, reused verbatim as the forward bearer. */
  rawToken: string;
  lastHeartbeat: number;
}
