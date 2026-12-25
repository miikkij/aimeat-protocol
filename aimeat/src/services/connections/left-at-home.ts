/**
 * @file src/services/connections/left-at-home.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description How many connected accounts and scheduled posts a home move leaves at the old home. A
 *   connected account holds a sealed credential of this node's own app registration, so it cannot move,
 *   and a scheduled post names its connected account. The person's own go on working after the move;
 *   those of an agent of theirs end with the agent's row, so the two are counted apart.
 *
 *   A read only. Nothing here opens a credential, and no name of an account is answered.
 * @structure LeftServices · countLeftServices(storage, ownerGhii, agentsStay)
 * @usage const n = await countLeftServices(storage, 'alice@node', false);
 * @version-history
 *   v1.0.0 — 2026-12-25 — Initial (security review, decisions of portions 53 and 54).
 */
import type { Storage } from '../../storage/interface.js';
import { isGEAI, localAccountName } from '../../utils/gaii.js';
import { makerOf } from '../schedule/actor.js';
import { listAgentsConnections, listOwnConnections } from './access.js';

export interface LeftServices {
  /** The person's own, and those of an app of theirs: they go on working at the old home. */
  connected_accounts: number;
  scheduled_posts: number;
  /** Those an agent connected or scheduled: they end when the old home removes its copy of the agent. */
  agent_connected_accounts: number;
  agent_scheduled_posts: number;
}

/**
 * Count them for one account. `agentsStay`: the old home keeps its copy of the agents (a move with the
 * move key takes nothing from it), so everything is counted as the person's own.
 */
export async function countLeftServices(storage: Storage, ownerGhii: string, agentsStay: boolean): Promise<LeftServices> {
  const [own, others, posts] = await Promise.all([
    listOwnConnections(storage, ownerGhii),
    listAgentsConnections(storage, localAccountName(ownerGhii)),
    storage.listScheduledJobs({ type: 'connections-publish', ownerScope: ownerGhii, enabled: true }),
  ]);
  const works = (c: { status: string }): boolean => c.status !== 'revoked';
  const ofAgents = agentsStay ? [] : others.filter(c => works(c) && !isGEAI(c.principal));
  const agentPosts = agentsStay ? 0 : posts.filter(j => {
    const maker = makerOf(j);
    return maker !== 'unknown-app' && maker.kind === 'agent';
  }).length;
  return {
    connected_accounts: own.filter(works).length + others.filter(works).length - ofAgents.length,
    scheduled_posts: posts.length - agentPosts,
    agent_connected_accounts: ofAgents.length,
    agent_scheduled_posts: agentPosts,
  };
}
