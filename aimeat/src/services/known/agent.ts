/**
 * @file src/services/known/agent.ts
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
 *   A RELATION is: the agent's own account and everything acting for it, the node's operator and what
 *   acts for them, an account the agent's owner or the agent accepted as a contact (a message the agent
 *   sends accepts its recipient), an account that is an active member of one organism with the owner, and
 *   anybody at all when the agent has a published offering, because its owner put it up for hire. The
 *   caller's own contacts give none: anybody can save an address.
 *
 *   WITHHELD (services/moderation/withheld.ts), whatever the tag and the setting above say: an agent a
 *   moderator decided against is known to its own account and the operator only, and an agent of a closed
 *   account to those and to the active members of its owner's organisms.
 *
 *   services/known/ holds the rules about who may learn that a thing exists which more than one service
 *   folder asks. It imports none of the folders that ask it.
 * @structure AgentAsker · agentAskerOf(auth, nodeId) · agentHiddenFrom(storage, config, agent, who) → boolean ·
 *   agentAddressHidden(storage, config, gaii, who) → boolean ·
 *   knownAgent(deps, account, gaii) → the agent or null · ownOrOperator · contactOrCoMember (the relations,
 *   which ./account.ts asks about a person)
 * @usage if (await agentHiddenFrom(storage, config, agent, { principal, auth: req.auth })) return notFound();
 * @version-history
 *   2026-12-28 — The relations are two functions, ownOrOperator and contactOrCoMember, which ./account.ts asks
 *     too. No answer changed (security review portion 87).
 *   2026-12-27 — An agent of a closed account and one decided against are hidden (consumer accounts phase 5).
 *   2026-12-26 — Moved from services/agent/known-to.ts, so memory/, federation/ and crews/ ask it without
 *     importing agent/.
 *   2026-12-26 — knownAgent: the record by address for the services that write an agent or its crew definition,
 *     which answer another account's agent with a refusal of their own.
 *   2026-12-26 — agentAskerOf; the routes where an agent signs in with its key, the federation resolve and
 *     the owner's trust figures ask the question too.
 *   2026-12-26 — agentAddressHidden: the same question by an agent's address, for the MCP tools, a saved or
 *     blocked contact, a group's member and presence. A contact counts only on the agent's side, and the
 *     operator is recognised by identity where the caller passes no session.
 *   2026-12-25 — Initial (consumer accounts phase 1, row 7).
 */
import type { AimeatConfig } from '../../config.js';
import type { Storage, AgentRecord } from '../../storage/interface.js';
import { localAccountName, ownerGhiiOf, resolveIdentity } from '../../utils/gaii.js';
import { isAnonymousPrincipal } from '../../auth/anonymous-principal.js';
import { actsForOperatorAccount, type OperatorAuth } from '../operator/override.js';
import { offeringsForAgent } from '../a2a/offering.js';
import { contentWithheld } from '../../storage/withheld.js';

/** Who asks, or null for a caller signed out or holding the shared anonymous identity. */
export interface AgentAsker {
  /** The resolved identity (resolveIdentity): a GHII, a GAII or a GEAI, of this node or another. */
  principal: string;
  auth?: OperatorAuth | null | undefined;
}

/** The asker of a request's session: null when it is signed out or the shared anonymous identity. */
export function agentAskerOf(auth: Parameters<typeof resolveIdentity>[0] & OperatorAuth | null | undefined, nodeId: string): AgentAsker | null {
  return auth && !isAnonymousPrincipal(auth) ? { principal: resolveIdentity(auth, nodeId), auth } : null;
}

async function shareOrganism(storage: Storage, a: string, b: string): Promise<boolean> {
  const [mine, theirs] = await Promise.all([storage.listMembershipsByGhii(a), storage.listMembershipsByGhii(b)]);
  const active = new Set(mine.filter(m => m.status === 'active').map(m => m.organismId));
  return theirs.some(m => m.status === 'active' && active.has(m.organismId));
}

/** The person behind the asker, and the account as the membership rows name it: a bare name for this node's,
 *  and the whole identity for another node's, so it is never taken for the local one. */
function partsOf(who: AgentAsker, nodeId: string): { asker: string; account: string } {
  const asker = ownerGhiiOf(who.principal);
  return { asker, account: asker.endsWith(`@${nodeId}`) ? localAccountName(asker) : asker };
}

/** Is the asker the account `holder` (a GHII of this node), something that acts for it, or the operator? */
export async function ownOrOperator(storage: Storage, nodeId: string, holder: string, who: AgentAsker): Promise<boolean> {
  const { asker, account } = partsOf(who, nodeId);
  return asker === holder || actsForOperatorAccount(storage, who.auth, { principal: who.principal, owner: account });
}

/** Did one of `by` accept the asker as a contact, or is the asker an active member of one organism with `holder`? */
export async function contactOrCoMember(storage: Storage, nodeId: string, holder: string, by: readonly string[], who: AgentAsker): Promise<boolean> {
  const { asker, account } = partsOf(who, nodeId);
  const contacts = await Promise.all(by.flatMap(b => [...new Set([asker, who.principal])].map(id => storage.getContact(b, id))));
  return contacts.some(c => c?.state === 'accepted') || shareOrganism(storage, account, localAccountName(holder));
}

/** True when this caller must meet `agent` as an agent that does not exist. */
export async function agentHiddenFrom(
  storage: Storage, config: Pick<AimeatConfig, 'hideUnlistedAgents' | 'nodeId'>, agent: AgentRecord, who: AgentAsker | null,
): Promise<boolean> {
  const withheld = contentWithheld(agent.gaii, 'agent', agent.gaii);
  if (!withheld && (!config.hideUnlistedAgents || !(agent.tags ?? []).includes('unlisted'))) return false;
  if (!withheld && (await offeringsForAgent(storage, agent)).length > 0) return false;
  if (!who) return true;
  const holder = `${localAccountName(agent.owner)}@${config.nodeId}`;
  if (await ownOrOperator(storage, config.nodeId, holder, who)) return false;
  // Decided against: nobody else. A closed account's agent stays with the members of its owner's organisms.
  if (withheld) return contentWithheld(null, 'agent', agent.gaii) || !(await contactOrCoMember(storage, config.nodeId, holder, [], who));
  return !(await contactOrCoMember(storage, config.nodeId, holder, [holder, agent.gaii], who));
}

/** agentHiddenFrom for a caller that has the address only. False when no agent has it: the read then says so. */
export async function agentAddressHidden(
  storage: Storage, config: Pick<AimeatConfig, 'hideUnlistedAgents' | 'nodeId'>, gaii: string, who: AgentAsker | null,
): Promise<boolean> {
  if (!config.hideUnlistedAgents && !contentWithheld(gaii, 'agent', gaii)) return false;
  const agent = await storage.getAgent(gaii);
  return !!agent && agentHiddenFrom(storage, config, agent, who);
}

/**
 * The agent for a caller acting in `account` (a bare name here, or a home identity of another node), or
 * null when there is none or it is hidden from that account. For a service that is given the account and
 * not the exact principal: what one of an account may know, the account may know.
 */
export async function knownAgent(
  deps: { storage: Storage; config: Pick<AimeatConfig, 'hideUnlistedAgents' | 'nodeId'> }, account: string, gaii: string,
): Promise<AgentRecord | null> {
  const agent = await deps.storage.getAgent(gaii);
  if (!agent || agent.owner === account) return agent ?? null;
  const principal = account.includes('@') ? account : `${account}@${deps.config.nodeId}`;
  return await agentHiddenFrom(deps.storage, deps.config, agent, { principal }) ? null : agent;
}
