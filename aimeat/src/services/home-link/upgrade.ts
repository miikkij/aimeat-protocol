/**
 * @file src/services/home-link/upgrade.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The WebSocket upgrade of a home computer (GET /v1/home-computers/socket), at the node it
 *   joined. index-start.ts calls it for its server, and a test for a server of its own. The computer
 *   signs the upgrade as it signs every request to a node, so there is no token here: HomeHub.admit()
 *   checks the signature and that the computer may be connected.
 * @structure homeSocketUpgrade(hub, clientKey)
 * @usage const onHome = homeSocketUpgrade(hub, r => upgradeClientKey(r, trust)); await onHome(request, socket, head);
 * @version-history
 *   v1.0.0 — 2026-12-24 — Initial (a home computer joins an AIMEAT on the internet).
 */
import type { IncomingMessage } from 'node:http';
import type { Duplex } from 'node:stream';
import { WebSocketServer } from 'ws';
import { refuseUpgrade } from '../../auth/ws-upgrade.js';
import { logger } from '../../utils/logger.js';
import { requestContext } from '../../utils/request-context.js';
import { rateBuckets } from '../rate-buckets.js';
import { CHUNK_BYTES } from '../home-link-record/contract.js';
import type { HomeHub } from './internal/hub.js';

/** Upgrades one address may ask for in a minute: a computer that waits for its approval asks every three seconds. */
const UPGRADES_PER_MINUTE = 120;
/** One piece of a body and its header. */
const MAX_FRAME_BYTES = CHUNK_BYTES + 128 * 1024;

export function homeSocketUpgrade(
  hub: HomeHub, clientKey: (request: IncomingMessage) => string,
): (request: IncomingMessage, socket: Duplex, head: Buffer) => Promise<void> {
  const wss = new WebSocketServer({ noServer: true, maxPayload: MAX_FRAME_BYTES, perMessageDeflate: false });
  const take = rateBuckets(60_000);
  return async (request, socket, head) => {
    if (!take(clientKey(request), UPGRADES_PER_MINUTE).ok) {
      refuseUpgrade(socket, 429, 'RATE_LIMITED', 'Too many connections from this address. Try again in a minute.');
      return;
    }
    const signed = { method: request.method ?? 'GET', originalUrl: request.url ?? '', headers: request.headers, rawBody: Buffer.alloc(0) };
    // The post-quantum half of the check reads the request from the context (services/signed-node-request.ts).
    const admitted = await requestContext.run({ signedRequest: () => signed }, () => hub.admit(request.headers));
    if (!admitted.ok) {
      refuseUpgrade(socket, admitted.status, admitted.code, admitted.message);
      return;
    }
    wss.handleUpgrade(request, socket, head, (ws) => {
      hub.attach(ws, admitted).catch((err: unknown) => {
        logger.warn('home-link: a connection could not be opened', { peer: admitted.peer.nodeId, error: String(err) });
        ws.close(1011, 'error');
      });
    });
  };
}
