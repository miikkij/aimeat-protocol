/**
 * @file src/auth/socket-credential-watch.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description An open WebSocket asks again, on a timer, whether the node still honours the credential
 *   it was opened with, and is closed when it does not. The upgrade checks the credential once
 *   (./ws-upgrade.ts). The event stream asked again while open (routes/sse.ts); the connect tunnel
 *   asks again only on a node with several processes (services/connect-tunnel/recheck.ts), and on one
 *   process it closes on the revocations that tell it (a token revoked, an agent deleted, rekeyed or
 *   moved, an account deactivated or erased). The personal tunnel and the realtime socket asked
 *   nothing, so after "sign out everywhere", a password change, a revoked token or a deactivated
 *   account, a personal tunnel opened with the old session went on receiving the owner's mailbox
 *   sync, and a realtime socket its room's messages, until it disconnected (coherence review C-4).
 *   The MCP notification streams of both eras use this timer through mcp/listen-credential-watch.ts.
 *
 *   EXPIRY. A socket is not closed when its token passes its own `exp`: a connector holds a long-lived
 *   agent token (services/connect-tunnel/manager.ts), and the question asked here is whether the node still
 *   honours the credential. The event stream and the MCP notification streams do end at expiry
 *   (./stream-credential.ts streamCredentialEnd), because their client reopens with a current token.
 *
 *   WHAT IS ASKED. credentialRevoked() (./credential-revoked.ts), the question every request asks: the
 *   token, its session, its app grant, its ecosystem app, its agent, its account, a visitor's home
 *   peer. A credential that still holds is left alone, so a socket in good standing sees no difference.
 *   A check that throws is logged and asked again at the next round. The socket is closed with code
 *   4401 and the reason `credential_revoked`; the client opens a new one with a credential that holds.
 * @structure SOCKET_RECHECK_MS · watchSocketCredential(opts) → stop()
 * @usage
 *   const stop = watchSocketCredential({ token, verified: payload, nodeId: config.nodeId, onEnded: () => ws.close(4401, 'credential_revoked') });
 *   ws.once('close', stop);
 * @version-history
 *   2026-12-16 — The header says what the connect tunnel asks on one process and on several, and that a
 *     socket does not end at its token's expiry while the streams do (security review portion 21, remark 1).
 *   v1.0.0 — 2026-12-14 — Initial (C-4).
 */
import type { VerifiedToken } from './jwt.js';
import { credentialRevoked } from './credential-revoked.js';
import { runAsNode } from '../utils/gaii.js';
import { logger } from '../utils/logger.js';

/** How often an open socket's credential is asked again: the connect tunnel's bound on a node with several processes. */
export const SOCKET_RECHECK_MS = 30_000;

/** The close code and reason a socket gets when its credential no longer holds. */
export const SOCKET_REVOKED_CLOSE = { code: 4401, reason: 'credential_revoked' } as const;

export interface SocketCredentialWatch {
  token: string;
  verified: VerifiedToken;
  /** The node the socket belongs to: the check runs as that node (an event on a socket arrives as none). */
  nodeId: string;
  /** Called once, when the credential no longer holds. */
  onEnded: () => void;
  intervalMs?: number;
  /** The question, for a test; credentialRevoked otherwise. */
  revoked?: (token: string, verified: VerifiedToken) => Promise<boolean>;
}

/** Ask every `intervalMs` until the credential no longer holds or stop() is called. Answers stop(). */
export function watchSocketCredential(opts: SocketCredentialWatch): () => void {
  const ask = opts.revoked ?? credentialRevoked;
  let stopped = false;
  let busy = false;
  // process-local: nothing breaks; a socket lives in one process, and that process rechecks its credential.
  const timer = setInterval(() => {
    if (stopped || busy) return;
    busy = true;
    void runAsNode(opts.nodeId, () => ask(opts.token, opts.verified))
      .then((gone) => {
        if (!gone || stopped) return;
        stop();
        opts.onEnded();
      })
      .catch((err: unknown) => {
        logger.warn('socket: the credential check failed; it is asked again at the next round', { sub: opts.verified.sub, error: String(err) });
      })
      .finally(() => { busy = false; });
  }, opts.intervalMs ?? SOCKET_RECHECK_MS);
  timer.unref?.();
  const stop = (): void => {
    stopped = true;
    clearInterval(timer);
  };
  return stop;
}
