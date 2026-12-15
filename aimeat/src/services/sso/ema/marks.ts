/**
 * @file src/services/sso/ema/marks.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The mark an owner reads on an agent their organisation's identity provider
 *   connected (MCP Enterprise-Managed Authorization): which organisation manages it, through which
 *   groups, and the most it may do right now. The agent list (GET /v1/agents, aimeat_agents_list)
 *   carries it as `managed_by`, so a page and an AI can say "your organisation manages this".
 * @structure ManagedMark · managedMarks(storage, config, agents) · effectiveScopesOf(agent, marks) ·
 *   ownerAnswerable(fields, mark)
 * @usage const marks = await managedMarks(storage, config, agents);
 *        managed_by: marks.get(agent.gaii) ?? null
 * @version-history
 *   v1.2.0 — 2026-12-15 — effectiveScopesOf: what an agent may do now, written once for GET /v1/agents and
 *     aimeat_agents_list, which each wrote it three times (portion 15 coherence remark 11).
 *   v1.1.0 — 2026-12-05 — ownerAnswerable: the agent list leaves out a managed agent's refusal the
 *     organisation's groups withhold, so the owner is not told to look at what the owner cannot allow.
 *   v1.0.0 — 2026-12-05 — Initial (wish-yrityksen-tunnistuspalvelu-p-tt-mcp-p-syst).
 */
import type { AimeatConfig } from '../../../config.js';
import type { Storage } from '../../../storage/interface.js';
import type { AgentRecord } from '../../../storage/types/identity.js';
import { intersectScopes } from '../../../auth/effective-scopes.js';
import { scopeIsCovered } from '../../../utils/scope-coverage.js';
import { groupCeiling } from './scopes.js';
import { mcpAccessLive } from './trust.js';

export interface ManagedMark {
  /** The SSO connection's id and the organisation's name. */
  connection: string;
  name: string;
  /** The identity provider groups that give the agent its permissions. */
  groups: string[];
  /** The most the agent may hold right now, whatever its own list says; empty when the organisation gives nothing now. */
  scopes_at_most: string[];
  /** What the agent can do right now: its own list within `scopes_at_most`. The agent list answers this as `default_scopes`. */
  scopes_now: string[];
  /** False when the grant is switched off on this server or the connection no longer names the identity provider: the agent then holds nothing. */
  active: boolean;
}

/** The mark of each agent among `agents` that an organisation's identity provider connected. */
export async function managedMarks(
  storage: Pick<Storage, 'getSsoConnection'>,
  config: Pick<AimeatConfig, 'ssoEnabled' | 'mcpEnterpriseManagedAuth' | 'maxAgentScopes'>,
  agents: readonly AgentRecord[],
): Promise<Map<string, ManagedMark>> {
  const out = new Map<string, ManagedMark>();
  const connections = new Map<string, Awaited<ReturnType<Storage['getSsoConnection']>>>();
  for (const agent of agents) {
    if (!agent.managedBy) continue;
    if (!connections.has(agent.managedBy)) connections.set(agent.managedBy, await storage.getSsoConnection(agent.managedBy));
    const connection = connections.get(agent.managedBy) ?? null;
    const live = mcpAccessLive(config) && !!connection?.mcpAccess;
    const ceiling = live ? groupCeiling(config, connection!.mcpAccess!, agent.managedGroups ?? []) : { groups: agent.managedGroups ?? [], scopes: [] };
    out.set(agent.gaii, {
      connection: agent.managedBy,
      name: connection?.name ?? agent.managedBy,
      groups: ceiling.groups,
      scopes_at_most: ceiling.scopes,
      scopes_now: intersectScopes(agent.defaultScopes ?? [], ceiling.scopes),
      active: live && ceiling.scopes.length > 0,
    });
  }
  return out;
}

/**
 * What an agent may do now, as the agent list (GET /v1/agents, aimeat_agents_list) answers it: for an
 * agent its organisation manages, its own list within what the groups give now; else its own list,
 * and `*` when it has none.
 */
export function effectiveScopesOf(agent: Pick<AgentRecord, 'gaii' | 'defaultScopes'>, marks: ReadonlyMap<string, ManagedMark>): string[] {
  return marks.get(agent.gaii)?.scopes_now ?? agent.defaultScopes ?? ['*'];
}

/**
 * An agent row's access fields with only the refusals its owner can answer. For an agent an
 * organisation manages, a refusal that needs a permission the organisation's groups do not give is
 * the organisation's to answer: the owner cannot allow it, so the owner's list leaves it out and the
 * agent does not count as needing the owner's attention. A refusal is the owner's when the groups
 * give every word it needs (any one of them for an any-of refusal). Other agents: unchanged.
 */
export function ownerAnswerable<F extends { refusals?: Array<{ needed: string[]; any_of: boolean }> | null }>(
  fields: F, mark: ManagedMark | undefined,
): F {
  if (!mark || !fields.refusals) return fields;
  const given = (word: string) => scopeIsCovered(mark.scopes_at_most, word);
  return { ...fields, refusals: fields.refusals.filter((r) => (r.any_of ? r.needed.some(given) : r.needed.every(given))) };
}
