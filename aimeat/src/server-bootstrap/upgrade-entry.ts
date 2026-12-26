/**
 * @file src/server-bootstrap/upgrade-entry.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Where a WebSocket upgrade enters the node (index-start.ts), before any path is matched
 *   or any credential read. Node hands over the raw socket and removes its own listeners from it, so
 *   until the WebSocket library takes the socket this file is all that stands behind it:
 *   - it listens for the socket's 'error'. A client that leaves while its credential is read raises
 *     one, and an 'error' event nobody listens for ends the process;
 *   - it reads the address against a fixed base. The Host header and the path come from the request,
 *     and one that is no address is answered 400;
 *   - an upgrade that fails in a way its handler does not answer closes its socket, so no socket stays
 *     open without anybody to read it.
 *   (Security review portion 32, the leads on index-start.ts.)
 * @structure upgradeUrl(request) · onServerUpgrade(server, handler)
 * @usage onServerUpgrade(server, (request, url, socket, head) => runAsNode(config.nodeId, () => onUpgrade(request, url, socket, head)));
 * @version-history
 *   2026-12-26 — The connection of an address answered 400 is closed after the answer (portion 77, F-7f8b338d9e).
 *   2026-12-22 — Initial (security review portion 32).
 */
import type { IncomingMessage, Server } from 'node:http';
import type { Duplex } from 'node:stream';
import { logger } from '../utils/logger.js';

/** The path and query of an upgrade, or null when the request line is not an address. */
export function upgradeUrl(request: Pick<IncomingMessage, 'url'>): URL | null {
  // The host is not read by any upgrade, so the base is fixed and the Host header cannot fail it.
  const base = 'http://localhost';
  return URL.canParse(request.url ?? '', base) ? new URL(request.url ?? '', base) : null;
}

export type UpgradeHandler = (request: IncomingMessage, url: URL, socket: Duplex, head: Buffer) => Promise<void>;

/** Register the node's upgrade handler on its server. */
export function onServerUpgrade(server: Server, handler: UpgradeHandler): void {
  server.on('upgrade', (request: IncomingMessage, socket: Duplex, head: Buffer) => {
    socket.on('error', (err) => { logger.debug('WebSocket upgrade: the connection ended', { error: String(err) }); });
    const url = upgradeUrl(request);
    if (!url) {
      // The server's sockets stay open for reading after their own side ended, so a client that sends
      // nothing more would hold this one until it leaves.
      socket.once('finish', () => { socket.destroy(); });
      socket.end('HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n');
      return;
    }
    handler(request, url, socket, head).catch((err: unknown) => {
      logger.warn('WebSocket upgrade failed, its connection is closed', { path: url.pathname, error: String(err) });
      socket.destroy();
    });
  });
}
