/**
 * @file src/services/agent/list-view.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description One row of the owner's agent list, as GET /v1/agents and the MCP tool aimeat_agents_list
 *   both answer it. Each mapped the roster (services/agent/owner-roster.ts) by hand, with the same
 *   reads (pictures, operator service marks, organisation marks, permission use) and the same fields,
 *   so a field or a rule added to one list was missing from the other until someone noticed (security
 *   review portion 18, remark 11). The fields here are the ones both answers carry; GET /v1/agents
 *   adds what only it gives (health, statistics, credentials, the connector that holds the agent).
 * @structure agentListRows(deps, owner, agents, opts) → (agent) → row
 * @usage
 *   const rowOf = await agentListRows({ storage, config }, owner, agents, { access, where: 'GET /v1/agents' });
 *   res.json(success(nodeId, { agents: agents.map(a => ({ ...rowOf(a), health: health[a.gaii] })) }));
 * @version-history
 *   v1.1.0 — 2026-12-20 — A row carries `crew_runtime`: whether a crew runtime (crewaimeat) runs the
 *     agent, why, and on which computer (services/crews/runtime-presence.ts), so the page offers the
 *     Crew tab and an AI offers a crew definition only where one can run
 *     (wish-crew-valikot-vain-koneelle-jolla-crewaimeat-ajaa-agenttia). Its computer goes only to a
 *     reader who manages the agents (`access`), as install_id does on GET /v1/agents.
 *   v1.0.0 — 2026-12-16 — Moved unchanged out of routes/agents/profile-metadata.ts and mcp/core.ts.
 */
import type { AimeatConfig } from '../../config.js';
import type { AgentRecord, Storage } from '../../storage/interface.js';
import { logger } from '../../utils/logger.js';
import { taskStartView, scopeUseLookup } from './task-start-write.js';
import { stoppedView } from '../agent-record/stop-rules.js';
import { invitesPeople } from './internal/invites.js';
import { readAvatarsOrEmpty } from './avatar.js';
import { agentAccessFields, type OwnerAgentAccess } from '../agent-record/refusals.js';
import { operatorServiceMarks } from '../operator-services-record/marks.js';
import { managedMarks, ownerAnswerable, effectiveScopesOf } from '../sso-record/marks.js';
import { crewRuntimesFor, viewForReader } from '../crews/runtime-presence.js';

/**
 * Read once what every row needs, and answer the function that maps one agent to its row. `owner` is
 * the account name; `access` is the owner's refusal notes, or null for a reader who does not manage
 * these agents' permissions (the row then carries no refusal fields); `where` names the caller in a log
 * line when a read fails and the list goes without it.
 */
export async function agentListRows(
  deps: { storage: Storage; config: AimeatConfig },
  owner: string,
  agents: AgentRecord[],
  opts: { access: OwnerAgentAccess | null; where: string },
): Promise<(a: AgentRecord) => Record<string, unknown>> {
  const { storage, config } = deps;
  const useOf = await scopeUseLookup(storage, agents);
  // Every agent's picture in one read; the list carries the emoji or the picture's address, never
  // the SVG itself (services/agent/avatar.ts).
  const avatars = await readAvatarsOrEmpty(storage, agents.map(a => a.gaii), logger.warn.bind(logger), opts.where);
  // The agents an operator service set up for this person (services/operator-services-record/marks.ts).
  const setByOperator = await operatorServiceMarks(storage, config, owner, agents);
  // The agents an organisation's identity provider connected for this person (services/sso-record/marks.ts).
  const managedBy = await managedMarks(storage, config, agents);
  // Whether a crew runtime runs each agent, from the owner's computers in one read.
  const crewRuntimeOf = await crewRuntimesFor({ config, storage }, owner);
  const { access } = opts;
  return (a) => ({
    gaii: a.gaii,
    name: a.name,
    owner: a.owner,
    display_name: a.displayName,
    avatar: avatars.get(a.gaii) ?? null,
    description: a.description,
    capabilities: a.capabilities,
    technical_capabilities: a.technicalCapabilities,
    domain_capabilities: a.domainCapabilities,
    languages: a.languages ?? [],
    trust_score: a.trustScore,
    created_at: a.createdAt,
    last_seen: a.lastSeen,
    federate: a.federate ?? false,
    tags: a.tags ?? [],
    mode: a.mode ?? 'interactive',
    // How the agent is meant to be RUN, for a runtime assembling its roster: 'spawn' (data here until
    // work arrives) or 'resident'. Null means nobody has said, which is NOT the same as 'spawn': a
    // runtime filtering for what it should serve has to be able to tell those apart. Recorded here and
    // honoured by the runtime; the node never enforces it.
    run_mode: a.runMode ?? null,
    // Whether a crew runtime (crewaimeat) runs the agent, so a JSON crew definition can be checked,
    // tried and run: { present, reason, computer }. Read from what the agent's computer declared;
    // an agent in a chat client has none (services/crews/runtime-presence.ts). The computer goes only to
    // a reader who manages these agents (`access`), the audience install_id has; others get null.
    crew_runtime: viewForReader(crewRuntimeOf(a), access !== null),
    // The operator service that set this agent up for the person, from the service's ledger; null for
    // every other agent. The person can turn it off on DELETE /v1/operator-services/{id}/me.
    set_by_operator: setByOperator.get(a.gaii) ?? null,
    // The organisation whose identity provider connected this agent, its groups and the most the agent
    // may hold now; null for every other agent. The person narrows or deletes it as any agent.
    managed_by: managedBy.get(a.gaii) ?? null,
    // Whether its tasks start on their own: the owner's setting, what applies, and the permissions that
    // make every task wait whatever the setting (services/agent/task-start-write.ts).
    ...taskStartView(a, useOf(a)),
    // Whether the owner stopped it, when and who did (services/agent-record/stop-rules.ts). A stopped agent
    // starts no new work until it is started again; a runtime reads its roster here.
    ...stoppedView(a),
    // What the agent may do. For an agent the person's organisation manages: its own list within what
    // the organisation's groups give now, which is what every request holds it to.
    default_scopes: effectiveScopesOf(a, managedBy),
    // May it invite people into organisms, where an invitation can create an account? Read from the
    // permissions above on every call, so it is always true (services/agent/internal/invites.ts).
    invites_people: invitesPeople(effectiveScopesOf(a, managedBy)),
    // A managed agent's refusal its organisation withholds is not the owner's to answer (ownerAnswerable).
    ...(access ? ownerAnswerable(agentAccessFields(effectiveScopesOf(a, managedBy), access, a.name), managedBy.get(a.gaii)) : {}),
  });
}
