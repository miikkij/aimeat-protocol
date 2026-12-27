/**
 * @file src/services/known/agent-records.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The public memory records the node itself keeps about an agent, on a node that hides an
 *   unlisted agent from strangers (visibility.hide_unlisted_agents): the agent's picture under its own
 *   address, and its statistics under its owner's. A caller who may not know of the agent
 *   (services/known/agent.ts agentHiddenFrom) is answered as if they were not there.
 *
 *   A record the agent or its owner published themselves stays: publishing it was their own act.
 * @structure AVATAR_KEY · withoutHiddenAgents(storage, config, records, who)
 * @usage if ((await withoutHiddenAgents(storage, config, [stored], who)).length === 0) return miss();
 * @version-history
 *   2026-12-27 — An agent decided against is asked about too, so the setting alone ends nothing early here.
 *   2026-12-26 — Moved from services/agent/hidden-records.ts.
 *   2026-12-26 — Initial (consumer accounts phase 3).
 */
import type { AimeatConfig } from '../../config.js';
import type { Storage } from '../../storage/interface.js';
import { agentAddressHidden, type AgentAsker } from './agent.js';

/** The reserved key of an agent's picture, in the agent's own namespace (services/agent/avatar.ts). */
export const AVATAR_KEY = 'agent.avatar';

/** The agent a record of the node's own making is about, or null for any other record. */
function agentOfNodeRecord(record: { ownerGaii: string; key: string }): string | null {
  if (record.ownerGaii.includes('#')) return record.key === AVATAR_KEY ? record.ownerGaii : null;
  const name = /^agents\.(.+)\.statistics\.(performance|reviews)$/.exec(record.key)?.[1];
  return name ? `${name}#${record.ownerGaii}` : null;
}

/** The records without those the node keeps about an agent this caller may not know of. `who` is null for a caller signed out. */
export async function withoutHiddenAgents<T extends { ownerGaii: string; key: string }>(
  storage: Storage, config: Pick<AimeatConfig, 'hideUnlistedAgents' | 'nodeId'>, records: T[], who: AgentAsker | null,
): Promise<T[]> {
  const shown: T[] = [];
  for (const record of records) {
    const agent = agentOfNodeRecord(record);
    if (!agent || !(await agentAddressHidden(storage, config, agent, who))) shown.push(record);
  }
  return shown;
}
