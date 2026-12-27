/**
 * @file src/services/home-link/start.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Starts and stops both ends of the home computers' connections with the node: the hub that
 *   takes the computers of this node's people, and this node's own link when it is a home computer.
 * @structure startHomeLinks(deps) · stopHomeLinks(nodeId) · homeHubOf(nodeId)
 * @usage await startHomeLinks({ config, storage, peers });
 * @version-history
 *   2026-12-24 — forgetAccount passes the erasure's line on (security review, item 51.4b).
 *   v1.1.0 — 2026-12-24 — The watch over the folders shared from this computer.
 *   v1.0.0 — 2026-12-24 — Initial (a home computer joins an AIMEAT on the internet).
 */
import { runAsNode } from '../../utils/gaii.js';
import { logger } from '../../utils/logger.js';
import { startFolderWatch, stopFolderWatch } from '../folder-share/home.js';
import { forgetLinkedAccount } from './home-account.js';
import { HomeHub, type HubDeps } from './internal/hub.js';
import { leaveIfJoined, resumeHomeLink, stopHomeLink } from './join.js';
import { endHomeComputer, forgetHomeComputersOf, settleHomePeers } from './ops.js';
import { registerHomeLinks } from '../home-link-record/registry.js';

/** The link waits this long after start, so the first request through it finds the node listening. */
const RESUME_AFTER_MS = 1_500;

// process-local: the hub of this process, keyed by node id so a process with several nodes keeps them apart.
const hubs = new Map<string, HomeHub>();

/** The hub of node `nodeId` in this process, or undefined before it started. */
export function homeHubOf(nodeId: string): HomeHub | undefined {
  return hubs.get(nodeId);
}

export async function startHomeLinks(deps: HubDeps): Promise<void> {
  const { nodeId } = deps.config;
  const hub = new HomeHub(deps);
  hub.onLeave = (peerId) => endHomeComputer(deps, peerId, 'home_computer_left', true);
  hubs.set(nodeId, hub);
  registerHomeLinks(nodeId, {
    closeForNode: (peerId, why) => hub.closeForNode(peerId, why),
    closeForOwner: owner => hub.closeForOwner(owner),
    forgetAccount: async (ownerGhii, upTo) => {
      await forgetHomeComputersOf(deps, ownerGhii, upTo);
      await forgetLinkedAccount(deps, ownerGhii);
    },
    leaveJoined: peerId => leaveIfJoined(deps, peerId),
  });
  await settleHomePeers(deps).catch(err => logger.error('home-link: the home computers were not looked through at start; the next start tries again', { error: String(err) }));
  hub.start();
  startFolderWatch(deps).catch(err => logger.error('home-link: the shared folders of this computer are not watched', { error: String(err) }));
  setTimeout(() => {
    runAsNode(nodeId, () => { resumeHomeLink(deps).catch(err => logger.error('home-link: the link to the joined AIMEAT was not opened at start', { error: String(err) })); });
  }, RESUME_AFTER_MS).unref();
}

export function stopHomeLinks(nodeId: string): void {
  hubs.get(nodeId)?.stop();
  hubs.delete(nodeId);
  stopHomeLink(nodeId);
  stopFolderWatch(nodeId);
}
