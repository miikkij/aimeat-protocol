/**
 * @file connected-daemons.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The connector programs an owner has connected now, one entry per machine, and whether
 *     one of them can keep an agent resident.
 * @structure basicAgentsApprovalUrl · ConnectedDaemon · residentRunnable · connectedDaemons
 * @usage import { basicAgentsApprovalUrl } from './connected-daemons.js';
 * @version-history
 *   v1.0.0 — 2026-12-27 — Moved from agent/basic-agents.ts unchanged (folder boundaries, phase 4).
 */
import { nodeContext } from './context.js';

/** Where the owner presses. A deep link into their own profile, not an API address. */
export function basicAgentsApprovalUrl(baseUrl: string): string {
  return `${baseUrl.replace(/\/+$/, '')}/v1/profile?tab=agents`;
}

/** One connected machine, and what it is holding. */
export interface ConnectedDaemon {
  /** Null from a connector older than 2026-09-01. */
  installId: string | null;
  principals: string[];
  /** The principal an offer is handed to. First by sorted name, so a retry picks the same one. */
  target: string;
  /** The run modes the connector presented at connect; null from one older than 2026-10-02. */
  runModes: string[] | null;
  /** The name the connector reported for its installation; null when it reported none. */
  name: string | null;
  /** What the connector said its crew runtime honours beyond its tools; null when it did not say. */
  features: string[] | null;
}

/**
 * Whether one of the owner's connected daemons can keep an agent resident: true when one says so
 * or does not say (an older connector, given the benefit of the doubt), false when every one of
 * them runs by spawning, null when none is connected, so nothing can be said. With `installId` the
 * answer is for that connector alone: an agent ordered to one machine runs the way that machine
 * runs agents, whatever the owner's other machines can do.
 */
export function residentRunnable(owner: string, installId?: string | null): boolean | null {
  const all = connectedDaemons(owner);
  const daemons = installId ? all.filter(d => d.installId === installId) : all;
  if (daemons.length === 0) return null;
  return daemons.some(d => d.runModes === null || d.runModes.includes('resident'));
}

/**
 * An owner's connected DAEMONS, one entry per machine.
 *
 * The V1 report carried this as a stated limitation: one `connect serve` holds one socket per
 * agent, so two laptops looked like one set of principals and the offer went to whichever sorted
 * first — possibly the machine the person was not sitting at. The daemon now presents an install
 * id and this groups on it.
 *
 * Ecosystem apps hold tunnels too, and one of those answering "create this person's agents" would
 * be an app populating an account, so they are filtered out here as they always were — before the
 * grouping, so a machine holding only apps is not reported as a daemon at all.
 */
export function connectedDaemons(owner: string): ConnectedDaemon[] {
  const tunnels = nodeContext().tunnel;
  if (!tunnels) return [];
  return tunnels.daemonsForOwner(owner)
    .map(d => ({ ...d, principals: d.principals.filter(p => !p.startsWith('eco:')) }))
    .filter(d => d.principals.length > 0)
    .map(d => ({ installId: d.installId, principals: d.principals, target: d.principals[0], runModes: d.runModes, name: d.name, features: d.features }));
}
