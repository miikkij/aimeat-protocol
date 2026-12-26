/**
 * @file src/services/agent/known-to.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Who may learn that an unlisted agent exists, on a node that asks for it.
 *
 *   An agent's address (`<name>#<owner>@<node>`) is public by design: the A2A card, the OASF record and
 *   GET /v1/agents/:gaii answer anybody who has it, and the tag `unlisted` takes the agent off the
 *   public directory only. People, apps and other nodes read such an agent by its address, so that stays
 *   the behaviour of a node that says nothing. With visibility.hide_unlisted_agents on, an agent tagged
 *   `unlisted` answers a caller who has no relation to it exactly as an agent that does not exist
 *   (Jouni, 2026-12-25).
 *
 *   A RELATION is: the agent's own account and everything acting for it, the node's operator, an account
 *   that has the agent's owner or the agent in its contacts (or is in theirs), an account that is an
 *   active member of one organism with the owner, and anybody at all when the agent has a published
 *   offering, because its owner put it up for hire.
 * @structure AgentAsker · agentHiddenFrom(storage, config, agent, who) → boolean ·
 *   agentAddressHidden(storage, config, gaii, who) → boolean
 * @usage if (await agentHiddenFrom(storage, config, agent, { principal, auth: req.auth })) return notFound();
 * @version-history
 *   2026-12-26 — agentAddressHidden: the same question by an agent's address, for the MCP tools.
 *   2026-12-25 — Initial (consumer accounts phase 1, row 7).
 */
import type { AimeatConfig } from '../../config.js';
import type { Storage, AgentRecord } from '../../storage/interface.js';
import { localAccountName, ownerGhiiOf } from '../../utils/gaii.js';
import { isOperatorCaller, type OperatorAuth } from '../operator/override.js';
import { offeringsForAgent } from '../a2a/offering.js';

/** Who asks, or null for a caller signed out or holding the shared anonymous identity. */
export interface AgentAsker {
  /** The resolved identity (resolveIdentity): a GHII, a GAII or a GEAI, of this node or another. */
  principal: string;
  auth?: OperatorAuth | null | undefined;
}

async function shareOrganism(storage: Storage, a: string, b: string): Promise<boolean> {
  const [mine, theirs] = await Promise.all([storage.listMembershipsByGhii(a), storage.listMembershipsByGhii(b)]);
  const active = new Set(mine.filter(m => m.status === 'active').map(m => m.organismId));
  return theirs.some(m => m.status === 'active' && active.has(m.organismId));
}

/** True when this caller must meet `agent` as an agent that does not exist. */
export async function agentHiddenFrom(
  storage: Storage, config: Pick<AimeatConfig, 'hideUnlistedAgents' | 'nodeId'>, agent: AgentRecord, who: AgentAsker | null,
): Promise<boolean> {
  if (!config.hideUnlistedAgents || !(agent.tags ?? []).includes('unlisted')) return false;
  if ((await offeringsForAgent(storage, agent)).length > 0) return false;
  if (!who) return true;
  const holder = `${localAccountName(agent.owner)}@${config.nodeId}`;
  const asker = ownerGhiiOf(who.principal);
  if (asker === holder || await isOperatorCaller(storage, who.auth)) return false;
  const contacts = await Promise.all([
    storage.getContact(asker, holder), storage.getContact(asker, agent.gaii),
    storage.getContact(holder, asker), storage.getContact(holder, who.principal),
  ]);
  if (contacts.some(Boolean)) return false;
  // An account of another node keeps its node part, so it never names a local membership.
  return !(await shareOrganism(storage, localAccountName(asker), localAccountName(holder)));
}

/** agentHiddenFrom for a caller that has the address only. False when no agent has it: the read then says so. */
export async function agentAddressHidden(
  storage: Storage, config: Pick<AimeatConfig, 'hideUnlistedAgents' | 'nodeId'>, gaii: string, who: AgentAsker | null,
): Promise<boolean> {
  if (!config.hideUnlistedAgents) return false;
  const agent = await storage.getAgent(gaii);
  return !!agent && agentHiddenFrom(storage, config, agent, who);
}
