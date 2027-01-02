/**
 * @file src/services/node/standing-counts.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description How many agents and actions the node shows in public, as the prompts name them. Anybody may
 *   ask for these prompts, and the two numbers were counted from both whole tables on every request. The
 *   numbers are kept as long as the public catalogue keeps its lists, and a change to an agent or an
 *   action drops them at once.
 * @structure standingCounts(storage, config)
 * @usage const { agents, actions } = await standingCounts(storage, config);
 * @version-history
 *   v1.0.0 — 2027-01-02 — Moved from routes/prompts.ts, for the portal's prompt as well (routes/portal.ts).
 */
import type { AimeatConfig } from '../../config.js';
import type { Storage } from '../../storage/interface.js';
import { standingActions, standingAgents } from '../../storage/withheld.js';
import { cached, TTL } from '../cache.js';

export async function standingCounts(storage: Storage, config: Pick<AimeatConfig, 'nodeId'>): Promise<{ agents: number; actions: number }> {
  const [agents, actions] = await Promise.all([
    cached(`prompts:agents:${config.nodeId}`, TTL.catalogue, async () => standingAgents(await storage.listAgents()).length, ['domain:agents']),
    cached(`prompts:actions:${config.nodeId}`, TTL.catalogue, async () => standingActions(await storage.listActions()).length, ['domain:actions', 'domain:catalogue']),
  ]);
  return { agents, actions };
}
