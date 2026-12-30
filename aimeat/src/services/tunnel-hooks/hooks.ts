/**
 * @file src/services/tunnel-hooks/hooks.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Listeners for "an identity opened a socket on the connect tunnel".
 *
 *   WHY A SEPARATE MODULE. The tunnel manager is imported by the services that would listen (the
 *   enrolment offer reaches the daemon through it), so a listener the manager imported would be an
 *   import cycle. This module imports nothing from either side: the manager emits here, a service
 *   registers here, and the dependency points one way.
 *
 *   ONE EVENT PER SOCKET, NOT PER IDENTITY. It fires when an upgrade opens a socket, which is a
 *   connector connecting or reconnecting. An identity attached to a socket that is already open is
 *   the connector taking on one more agent, not the connector arriving: that is the event of its own
 *   (onTunnelIdentityAttached), so a listener that acts on an arriving connector does not act again.
 *
 *   A LISTENER NEVER BREAKS THE CONNECT. Each one is called in its own try/catch, and anything
 *   asynchronous is the listener's own to schedule and to catch.
 *
 *   THE CLOSE IS PER SOCKET TOO. It fires once when a socket closes, after every identity on it has
 *   been dropped, so a listener that reads the live roster sees the connector as gone.
 * @structure TunnelSocketOpened · onTunnelSocketOpened(fn) · emitTunnelSocketOpened(info) ·
 *   onTunnelIdentityAttached(fn) · emitTunnelIdentityAttached(info) · onTunnelSocketClosed(fn) · emitTunnelSocketClosed(info)
 * @usage
 *   onTunnelSocketOpened(info => schedulePendingEnrolment(deps, info));
 * @version-history
 *   2026-12-30 — An identity attached to an open socket is an event too (the connector registry writes it down).
 *   2026-12-29 — A closing socket names the identities it held (TunnelSocketClosed).
 *   v1.1.0 — 2026-10-10 — A socket closing is an event too (the connector registry records when a
 *     connector was last seen).
 *   v1.0.0 — 2026-10-08 — Initial: the pending-enrolment offer listens for a connector connecting.
 */
import { logger } from '../../utils/logger.js';

/** What the tunnel knows about the socket that just opened, from the verified upgrade token. */
export interface TunnelSocketOpened {
  /** The node whose tunnel took the socket. A test process can serve several; a listener keeps to its own. */
  nodeId: string;
  /** The upgrade token's `sub`: a GAII, or a GEAI for an ecosystem app. */
  principal: string;
  /** The bare owner name from the verified token. */
  owner: string;
  /** The install id the connector presented, or null from one older than 2026-09-01. */
  installId: string | null;
}

export interface TunnelSocketClosed extends TunnelSocketOpened {
  /** Every identity the socket held as it closed, the ones attached after it opened among them. */
  principals: readonly string[];
}

type Listener = (info: TunnelSocketOpened) => void;
type CloseListener = (info: TunnelSocketClosed) => void;
const listeners = new Set<Listener>();

/** Register a listener. Returns the function that removes it. */
export function onTunnelSocketOpened(fn: Listener): () => void {
  listeners.add(fn);
  return () => { listeners.delete(fn); };
}

/** Called by the tunnel manager once per socket an upgrade opens. */
export function emitTunnelSocketOpened(info: TunnelSocketOpened): void {
  for (const fn of listeners) {
    try { fn(info); } catch (err) {
      logger.warn('A tunnel connect listener threw', { event: 'connect_tunnel.listener_failed', principal: info.principal, error: String(err) });
    }
  }
}

// process-local: functions registered at start; the process that holds the socket calls its own, and they write to storage.
const attachListeners = new Set<Listener>();

/** Register a listener for an identity attached to a socket that was already open. Returns the function that removes it. */
export function onTunnelIdentityAttached(fn: Listener): () => void {
  attachListeners.add(fn);
  return () => { attachListeners.delete(fn); };
}

/** Called by the tunnel manager once per identity a socket takes on, not when one renews its credential. */
export function emitTunnelIdentityAttached(info: TunnelSocketOpened): void {
  for (const fn of attachListeners) {
    try { fn(info); } catch (err) {
      logger.warn('A tunnel attach listener threw', { event: 'connect_tunnel.listener_failed', principal: info.principal, error: String(err) });
    }
  }
}

const closeListeners = new Set<CloseListener>();

/** Register a listener for a socket closing. Returns the function that removes it. */
export function onTunnelSocketClosed(fn: CloseListener): () => void {
  closeListeners.add(fn);
  return () => { closeListeners.delete(fn); };
}

/** Called by the tunnel manager once per socket that closes, after its identities are dropped. */
export function emitTunnelSocketClosed(info: TunnelSocketClosed): void {
  for (const fn of closeListeners) {
    try { fn(info); } catch (err) {
      logger.warn('A tunnel close listener threw', { event: 'connect_tunnel.listener_failed', principal: info.principal, error: String(err) });
    }
  }
}
