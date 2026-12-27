/**
 * @file src/server-bootstrap/tunnel-switch.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The operator's switch of a feature that holds sockets open (the connector tunnel, the
 *   personal node tunnel, the realtime rooms). A route asks the switch on every request; an open socket
 *   makes no request, so the sockets of a feature that was turned off are closed here, whoever wrote the
 *   setting: the Config page, an AI's tool, Consul or another process of the node.
 *   A new socket of such a feature is refused here as well, before its credential is read.
 *
 *   It answers for a feature turned off WHILE THE NODE RUNS. index-start.ts makes no socket server for a
 *   feature that is off at the start, so there is none to watch.
 * @structure SWITCH_CHECK_MS · SWITCHED_OFF_CLOSE · watchSocketSwitch(wss, config, feature) → refused(socket)
 * @usage
 *   const connectOff = watchSocketSwitch(connectWss, config, 'connectTunnel');
 *   if (connectOff(socket)) return;
 * @version-history
 *   2026-12-27 — The interval says why it is per process (check:process-local). No code change.
 *   v1.0.0 — 2026-12-26 — Initial (security review portion U8, F-1effbe60ec).
 */
import type { Duplex } from 'node:stream';
import type { WebSocketServer } from 'ws';
import type { AimeatConfig } from '../config.js';
import { refuseUpgrade } from '../auth/ws-upgrade.js';
import { featureOff, type SwitchedFeature } from '../services/feature-switch/switch.js';
import { logger } from '../utils/logger.js';

/** How often the switch is read for the sockets that are open. */
export const SWITCH_CHECK_MS = 1000;

/** The close a client reads: the server goes away, and why. The client's next connection is refused 503. */
export const SWITCHED_OFF_CLOSE = { code: 1001, reason: 'FEATURE_DISABLED' } as const;

/**
 * Watch the switch for one socket server, null when the node started without the feature. Once the feature
 * is off its open sockets are closed, and the returned function refuses a new one: true when the upgrade got
 * the 503 a route gives and its connection is closed. The check stops with the socket server, and it holds
 * no process open.
 */
export function watchSocketSwitch(
  wss: Pick<WebSocketServer, 'clients' | 'once'> | null, config: Partial<AimeatConfig>, feature: SwitchedFeature,
): (socket: Duplex) => boolean {
  if (!wss || featureOff(config, feature)) return () => false;
  // process-local: nothing breaks; each process reads the switch and closes the sockets it holds itself.
  const timer = setInterval(() => {
    if (wss.clients.size === 0) return;
    const off = featureOff(config, feature);
    if (!off) return;
    logger.info(`Feature turned off: ${off.details.feature} (${off.details.setting}); its ${wss.clients.size} open connections are closed`);
    for (const ws of wss.clients) ws.close(SWITCHED_OFF_CLOSE.code, SWITCHED_OFF_CLOSE.reason);
  }, SWITCH_CHECK_MS);
  timer.unref();
  wss.once('close', () => clearInterval(timer));
  return (socket) => {
    const off = featureOff(config, feature);
    if (off) refuseUpgrade(socket, off.status, off.code, off.message);
    return off !== null;
  };
}
