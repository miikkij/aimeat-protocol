/**
 * @file src/services/sso/ema/scopes.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The most an agent connected by an organisation's identity provider may do: the
 *   ready-made permission sets its groups select on the SSO connection, read when it is asked.
 *
 *   THE RULE. A group of the identity provider selects one token preset
 *   (services/scope/token-presets.ts) on the connection; a person in several listed groups gets the
 *   sets of all of them together; a person in none gets nothing. A preset that holds a permission
 *   above this node's ceiling for agents (config.maxAgentScopes) gives nothing, as it is not offered
 *   on the Access page either.
 *
 *   WHERE IT HOLDS. services/sso/ema/grant.ts mints a token with at most this list, and
 *   auth/effective-scopes.ts intersects EVERY credential of a managed agent with it on every request
 *   (managedScopeCeiling). So the owner narrows the agent's own list as for any agent, and no path
 *   that writes that list, the owner's included, gives the agent more than the groups' sets.
 *
 *   IT IS READ LIVE. The list is built from the connection's group map and the node's settings at
 *   the moment of the request, not stored on the agent. A group the operator narrowed or removed, a
 *   connection whose MCP half was removed, and mcp.enterprise_managed_auth or sso.enabled switched
 *   off all take effect on the next request of every managed agent, including tokens already issued.
 * @structure groupCeiling(config, access, groups) · managedScopeCeiling(storage, config, agent) ·
 *   wordsOrganisationWithholds(storage, config, agentGaii, words) ·
 *   organisationManagedRefusal(storage, config, agent, wanted)
 * @usage
 *   const { groups, scopes } = groupCeiling(config, access, assertedGroups);
 *   const ceiling = await managedScopeCeiling(storage, config, agent);   // [] when nothing is given
 * @version-history
 *   2026-12-16 — organisationManagedRefusal's comment names every writer that asks it: the configure
 *     surfaces, POST /read-through and a device re-approval joined PATCH scopes and POST /allow
 *     (security review portion 18, remark 6). The rule is unchanged.
 *   v1.0.0 — 2026-12-05 — Initial (wish-yrityksen-tunnistuspalvelu-p-tt-mcp-p-syst).
 */
import type { AimeatConfig } from '../../../config.js';
import type { Storage, SsoConnectionMcpAccess } from '../../../storage/interface.js';
import type { AgentRecord } from '../../../storage/types/identity.js';
import { presetById } from '../../scope/token-presets.js';
import { exceedsCeiling, scopeIsCovered } from '../../../utils/scope-coverage.js';
import { mcpAccessLive } from './trust.js';

/**
 * The listed groups among `groups` and the permissions they give together. A listed group whose
 * preset is unknown or above the node's ceiling stays in `groups` and adds no permission.
 */
export function groupCeiling(
  config: Pick<AimeatConfig, 'maxAgentScopes'>, access: Pick<SsoConnectionMcpAccess, 'groups'>, groups: readonly string[],
): { groups: string[]; scopes: string[] } {
  const held: string[] = [];
  const scopes: string[] = [];
  for (const entry of access.groups) {
    if (!groups.includes(entry.group)) continue;
    held.push(entry.group);
    const preset = presetById(entry.preset);
    if (!preset || exceedsCeiling(config.maxAgentScopes, preset.scopes).length > 0) continue;
    for (const word of preset.scopes) if (!scopes.includes(word)) scopes.push(word);
  }
  return { groups: held, scopes };
}

/**
 * What a managed agent may hold right now. Empty when the grant is switched off, the connection or
 * its MCP half is gone, or none of the agent's groups is listed any more.
 */
export async function managedScopeCeiling(
  storage: Pick<Storage, 'getSsoConnection'>,
  config: Pick<AimeatConfig, 'ssoEnabled' | 'mcpEnterpriseManagedAuth' | 'maxAgentScopes'>,
  agent: Pick<AgentRecord, 'managedBy' | 'managedGroups'>,
): Promise<string[]> {
  if (!agent.managedBy || !mcpAccessLive(config)) return [];
  const connection = await storage.getSsoConnection(agent.managedBy);
  if (!connection?.mcpAccess) return [];
  return groupCeiling(config, connection.mcpAccess, agent.managedGroups ?? []).scopes;
}

/**
 * Of `words`, the ones the organisation's groups do not give agent `agentGaii` now; null when no
 * organisation's identity provider connected the agent. A refusal of such a word is the
 * organisation's to change, never the person's (mcp/scope-denied-answer.ts).
 */
export async function wordsOrganisationWithholds(
  storage: Pick<Storage, 'getAgent' | 'getSsoConnection'>,
  config: Pick<AimeatConfig, 'ssoEnabled' | 'mcpEnterpriseManagedAuth' | 'maxAgentScopes'>,
  agentGaii: string,
  words: readonly string[],
): Promise<string[] | null> {
  const agent = await storage.getAgent(agentGaii);
  if (!agent?.managedBy) return null;
  const ceiling = await managedScopeCeiling(storage, config, agent);
  return words.filter((word) => !scopeIsCovered(ceiling, word));
}

/** The refusal a route answers when somebody adds a permission the organisation's groups do not give. */
export interface OrganisationManagedRefusal { status: 403; code: 'ORGANISATION_MANAGED'; message: string; withheld: string[] }

/**
 * Why `wanted` cannot become the permission list of agent `agent`, or null when it can: the agent
 * is one an organisation's identity provider connected, and the list holds a permission its groups
 * do not give now. The owner takes permissions away from such an agent and adds none past the
 * groups' sets. Every writer of an agent's list asks it: PATCH /v1/agents/:name/scopes and the
 * configure surfaces through services/agent/profile-write.ts agentScopeListRefusal, POST
 * /v1/agents/:name/allow and /read-through on the words they add; a device re-approval leaves such a
 * word out of its grant by managedScopeCeiling (routes/agents/device-auth-approve.ts).
 */
export async function organisationManagedRefusal(
  storage: Pick<Storage, 'getSsoConnection'>,
  config: Pick<AimeatConfig, 'ssoEnabled' | 'mcpEnterpriseManagedAuth' | 'maxAgentScopes'>,
  agent: Pick<AgentRecord, 'managedBy' | 'managedGroups'>,
  wanted: readonly string[],
): Promise<OrganisationManagedRefusal | null> {
  if (!agent.managedBy) return null;
  const ceiling = await managedScopeCeiling(storage, config, agent);
  const withheld = wanted.filter((word) => !scopeIsCovered(ceiling, word));
  if (withheld.length === 0) return null;
  const organisation = (await storage.getSsoConnection(agent.managedBy))?.name ?? 'Your organisation';
  return {
    status: 403, code: 'ORGANISATION_MANAGED', withheld,
    message: `${organisation} manages this agent, and it has not given it this. You can take permissions away from the agent. `
      + 'To give it more, the organisation changes what your group gets at its identity provider.',
  };
}
