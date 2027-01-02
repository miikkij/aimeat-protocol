/**
 * @file src/auth/ws-upgrade.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Who is opening this WebSocket: the one credential check the three upgrade code paths in
 *   index-start.ts share (`/v1/realtime/ws`, `/v1/personal/tunnel`, `/v1/connect/tunnel`). Express
 *   middleware does not run on a raw upgrade, so the token is read and verified here by hand, with the
 *   same revocation questions requireAuth asks (credentialRevoked).
 *
 *   A credential arrives one of two ways, tried in this order:
 *   - `Authorization: Bearer <jwt>`: the connector and any server-side client. Never logged.
 *   - `?ticket=<single-use ticket>` from POST /v1/ws/ticket: the browser path, because a browser
 *     WebSocket cannot set a header. The ticket names one socket kind and is spent on first use.
 *   A session token in the URL (`?token=<jwt>`) was removed in 4.0.0, because every reverse proxy
 *   writes URLs to its access log (secrets audit 2026-10-09, d3): it is refused with
 *   WS_QUERY_TOKEN_DISABLED, and the message names the ticket.
 *
 *   A refusal is written as a plain HTTP answer on the socket with the code in an `X-AIMEAT-Error`
 *   header and the AIMEAT error envelope as the body (refuseUpgrade). A browser does not expose either,
 *   but a server-side client and a test can read why.
 * @structure SOCKET_KINDS · isSocketKind · SOCKET_TICKET_TTL_SECONDS · mintSocketTicket ·
 *   issueSocketTicket · authenticateUpgrade · refuseUpgrade
 * @usage
 *   const auth = await authenticateUpgrade(request, url, 'personal-tunnel');
 *   if (auth.outcome === 'refused') { refuseUpgrade(socket, auth.status, auth.code, auth.message); return; }
 *   if (auth.outcome === 'none') { refuseUpgrade(socket, 401, 'AUTH_REQUIRED'); return; }
 *   const { payload, token } = auth;
 * @version-history
 *   2027-01-02 — refuseUpgrade sends `Retry-After` with a 429 (Core 2027-01 HTTP-06).
 *   v1.4.0 — 2026-12-25 — `?token=` is refused without asking the version or the setting: the code that
 *     accepted, counted and announced it (upgradeDeprecationHeaderLines) is gone.
 *   v1.3.0 — 2026-12-14 — authenticateUpgrade refuses a token issued for the MCP endpoint (INVALID_TOKEN),
 *     as REST does from 4.0.0: it opened the realtime socket and the tunnels (C-6).
 *   v1.2.0 — 2026-11-04 — issueSocketTicket: the ticket is kept in the node's storage, so a ticket
 *     issued on one process opens the socket on another (codebase analysis 2026-11-03, HA stage 2).
 *   v1.1.0 — 2026-10-12 — `?token=` is a version gate: refused from WS_QUERY_TOKEN_REMOVED_IN whatever
 *     the setting says, and the 101 answer of an upgrade let in on it carries the Deprecation headers
 *     (Core 2026-11 AUTH-24, HTTP-07, HTTP-08).
 *   v1.0.0 — 2026-10-09 — Initial: the single-use socket ticket and the deprecated query token
 *     (secrets audit 2026-10-09, d3).
 */
import { STATUS_CODES, type IncomingMessage } from 'node:http';
import type { Duplex } from 'node:stream';
import { verifyJWT, type VerifiedToken } from './jwt.js';
import { credentialRevoked } from './middleware.js';
import { createSingleUseTicketStore } from '../services/sign-in/single-use-tickets.js';
import { WS_QUERY_TOKEN_REMOVED_IN } from '../config/security.js';
import { sessionConfig } from './node-auth.js';
import { isMcpBoundToken, MCP_TOKEN_ON_REST_MESSAGE } from './mcp-token-on-rest.js';

/** The WebSocket endpoints a ticket can be minted for. One ticket opens one kind and no other. */
export const SOCKET_KINDS = ['realtime', 'personal-tunnel', 'connect-tunnel'] as const;
export type SocketKind = (typeof SOCKET_KINDS)[number];

export function isSocketKind(v: unknown): v is SocketKind {
  return typeof v === 'string' && (SOCKET_KINDS as readonly string[]).includes(v);
}

/** Long enough for a client on a slow link to POST and then open, short enough to be dead in any log. */
export const SOCKET_TICKET_TTL_SECONDS = 60;

interface SocketTicket {
  socket: SocketKind;
  /**
   * The bearer the ticket was minted with, kept for the life of the ticket, because the upgrade
   * re-verifies it (an expired or revoked token opens nothing) and the connect tunnel reuses it as the
   * bearer of every forwarded call. In the node's storage it is sealed under a key only the ticket
   * opens (services/ephemeral-claims.ts).
   */
  token: string;
  /** The principal that minted the ticket; the re-verified token must name the same one. */
  sub: string;
}

const socketTickets = createSingleUseTicketStore<SocketTicket>('ws-ticket');

/**
 * Mint a ticket for one socket kind in this process only. `token` is the caller's verified JWT, `sub`
 * its principal. The route issues with issueSocketTicket, which every process of the node accepts.
 */
export function mintSocketTicket(socket: SocketKind, token: string, sub: string): string {
  return socketTickets.mint({ socket, token, sub }, SOCKET_TICKET_TTL_SECONDS * 1000);
}

/** Issue a ticket for one socket kind that every process of the node accepts (POST /v1/ws/ticket). */
export function issueSocketTicket(socket: SocketKind, token: string, sub: string): Promise<string> {
  return socketTickets.issue({ socket, token, sub }, SOCKET_TICKET_TTL_SECONDS * 1000);
}

export type UpgradeAuth =
  | { outcome: 'none' }
  | { outcome: 'refused'; status: 401; code: string; message: string }
  | { outcome: 'verified'; token: string; payload: VerifiedToken; via: 'header' | 'ticket' };

function refused(code: string, message: string): UpgradeAuth {
  return { outcome: 'refused', status: 401, code, message };
}

/**
 * Read and verify the credential of one WebSocket upgrade. Returns `none` when the request carries no
 * credential at all (the realtime endpoint lets that in under anonymous mode), `refused` when it carries
 * one that does not hold, and `verified` with the token and its payload otherwise.
 */
export async function authenticateUpgrade(
  request: IncomingMessage,
  url: URL,
  socket: SocketKind,
): Promise<UpgradeAuth> {
  const header = request.headers.authorization;
  const ticketParam = url.searchParams.get('ticket');

  let token: string;
  let via: 'header' | 'ticket';
  let ticketSub: string | null = null;
  if (typeof header === 'string' && header.startsWith('Bearer ')) {
    token = header.slice(7);
    via = 'header';
  } else if (ticketParam !== null) {
    const t = await socketTickets.take(ticketParam);
    if (!t) return refused('INVALID_TICKET', 'The ticket is unknown, expired or already used. POST /v1/ws/ticket for a new one.');
    if (t.socket !== socket) return refused('TICKET_WRONG_SOCKET', `This ticket was minted for the ${t.socket} socket, not ${socket}.`);
    token = t.token;
    ticketSub = t.sub;
    via = 'ticket';
  } else if (url.searchParams.has('token')) {
    // A session token in the URL is not a credential here (Core 2026-11 AUTH-24, HTTP-08).
    return refused('WS_QUERY_TOKEN_DISABLED',
      `A session token in the URL was removed in ${WS_QUERY_TOKEN_REMOVED_IN}. POST /v1/ws/ticket and connect with ?ticket=, or send an Authorization header.`);
  } else {
    return { outcome: 'none' };
  }

  const payload = await verifyJWT(token);
  if (!payload || !payload.sub) return refused('INVALID_TOKEN', 'The token is invalid or expired.');
  if (await credentialRevoked(token, payload)) return refused('CREDENTIAL_REVOKED', 'The credential is no longer valid.');
  // A token issued for the MCP endpoint is refused on REST, and the sockets are not the MCP endpoint
  // either: the same answer here (./mcp-token-on-rest.ts). A process that serves no registered node
  // has no MCP endpoint to compare with.
  const config = sessionConfig();
  if (config && isMcpBoundToken(payload, config)) return refused('INVALID_TOKEN', MCP_TOKEN_ON_REST_MESSAGE);
  if (ticketSub !== null && payload.sub !== ticketSub) return refused('INVALID_TICKET', 'The ticket does not match its credential.');
  return { outcome: 'verified', token, payload, via };
}

/**
 * Refuse an upgrade with a plain HTTP answer and close the socket. `code` goes in an X-AIMEAT-Error
 * header and in the AIMEAT error envelope of the body; without a code the answer is the bare status
 * line the upgrade code paths have always written.
 */
export function refuseUpgrade(socket: Duplex, status: number, code?: string, message?: string, retryAfterSec = 60): void {
  const reason = STATUS_CODES[status] ?? 'Error';
  if (!code) {
    socket.write(`HTTP/1.1 ${status} ${reason}\r\n\r\n`);
  } else {
    const body = JSON.stringify({ ok: false, error: { code, message: message ?? reason } });
    socket.write(
      `HTTP/1.1 ${status} ${reason}\r\n`
      + `X-AIMEAT-Error: ${code}\r\n`
      // Every limit on an upgrade is counted by the minute.
      + (status === 429 ? `Retry-After: ${Math.max(1, Math.ceil(retryAfterSec))}\r\n` : '')
      + 'Content-Type: application/json\r\n'
      + `Content-Length: ${Buffer.byteLength(body)}\r\n`
      + 'Connection: close\r\n\r\n'
      + body,
    );
  }
  socket.destroy();
}
