/**
 * @file src/services/agent/internal/forget-agent-grants.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A removed agent goes out of every record that lists agents and gives the listed ones
 *   something: a permission, a role, the owner's AI allowance or a rule (services/agents/remove-agent.ts).
 *
 *   A record names an agent by its name or by its GAII, which is rebuilt from the name, so an entry left
 *   behind belonged to the next agent of the same name. The records whose KEY names the agent are
 *   forget-ai-settings.ts and forget-owner-records.ts; the tables that name it (consents, organism agent
 *   lists, boards, sharing groups, who registered an agent) are cleared by storage.deleteAgent. Here is
 *   what names it INSIDE a record, each through the module that owns the record:
 *     - the facts and the kept text the node read from its files and records, which its own identity reads
 *     - who may change a company's page, and whose living document may use the owner's AI
 *     - the owner's "Allow always" setting: which words it gave the agent
 *     - goals: coordinator, substitute, who takes the works, who may spend the AI allowance
 *     - a workspace workflow's step the member let the agent do
 *     - an app's roles in the services it calls, and an AI function's grants, of any owner
 *     - grants on an attached MCP server
 *     - the store place's default, which an agent gets once
 *     - the computer it was ordered to, and the agents left running by a stop of all
 *     - a workspace it was put to work in or taken off
 *     - group conversations, and an outside app's recipe that starts it
 *     - a proposal it made that still waits, and a waiting question about its own crew model
 *     - a post it made that waits on a connected account
 *
 *   A new record that lists agents and gives them something gets its step here, and its name and what it
 *   gives in clearing.ts REMOVAL_STEPS.
 *
 *   WHEN. After the agent's record is gone (remove-agent.ts), so nothing here can take a right from an
 *   agent that lives: without its grant on an MCP server, which only narrows, it would call every tool.
 *   The name stays taken until nothing is left that gives a new agent something (free-name.ts).
 *
 *   HOW EACH STEP WRITES. On the version it read, or in one statement of the store: somebody else changes
 *   the same goal, group or recipe at the same moment, and that change stays.
 *
 *   A STEP THAT FAILS does not keep the others and does not stop the removal. The answer names it, and it
 *   runs again alone (removal-entries.ts). By then the owner may be giving things to the agent still to
 *   connect, so an MCP grant, a version of an AI function, an engagement and a record of the agent's own
 *   that were written after the removal stay. The other records do not say when the agent was put in them.
 * @structure forgetAgentGrants(deps, agent, scope) · forgetRemovedAgent(deps, agent, scope)
 * @usage const left = await forgetRemovedAgent({ storage, config }, agent);   // [] when all of it went
 * @version-history
 *   2026-12-25 — Its posts that wait on a connected account are closed (security review portion 55,
 *     change-prover).
 *   2026-12-23 — The content facts of its files and records go too (security review portion 41, F-f7fd1ba68d).
 *   v1.3.0 — 2026-12-22 — Runs when the agent's record is gone, and forgetRemovedAgent starts with what it
 *     left running (stop-removed-agent.ts; security review portion 31, round 11).
 *   v1.2.0 — 2026-12-22 — Takes how far the clearing reaches (clearing.ts): a retry runs the failed steps
 *     alone, and a removal stops when another one has finished (security review portion 31, round 10).
 *   v1.1.0 — 2026-12-22 — Answers the steps that failed. The recipes go in one statement, so a recipe the
 *     owner turned off meanwhile stays off. The MCP grants go last. forgetRemovedAgent: these and the
 *     records whose key names the agent, in one call (security review portion 31, round 9).
 *   v1.0.0 — 2026-12-22 — Initial: a new agent of a removed one's name wrote the company page the owner had
 *     allowed the removed one to change (security review portion 31).
 */
import type { AimeatConfig } from '../../../config.js';
import type { AgentRecord, Storage } from '../../../storage/interface.js';
import { isValidAgentName, localAccountName, ownerGhiiOf } from '../../../utils/gaii.js';
import { takeAgentOffFunctions } from '../../ai-functions/erasure.js';
import { forgetStandingAgent } from '../../ai-standing/settings.js';
import { forgetAgentMscRoles } from '../../app-record/msc-roles-records.js';
import { forgetCompanyPageWriter } from '../../company/company-page-key.js';
import { endWaitsOfMaker } from '../../connections/waiting-send.js';
import { forgetPlacement } from '../../connector/registry.js';
import { removeFactsWhere } from '../../content-record/facts-store.js';
import { takeRemovedAgentOutOfGroups } from '../../conversation/group-manage.js';
import { forgetAgentInGoals } from '../../goals/goals-agent-removed.js';
import { forgetLivingSpender } from '../../living/pulse-spend.js';
import { removeMcpGrantsOfGrantee } from '../../mcp-client/grants.js';
import { forgetPlaceDefault } from '../place-agent-scopes.js';
import { settleRequestsForRemovedAgent } from '../../publish-requests/store.js';
import { forgetAgentStepConsents } from '../../workflow/team-consent.js';
import { forgetAgentEngagements } from '../../workspace/engagements.js';
import { clearStep, type ClearingScope, type RemovalStep } from '../../agent-record/clearing.js';
import { forgetAgentAiSettings } from './forget-ai-settings.js';
import { forgetAgentOwnerRecords } from './forget-owner-records.js';
import { forgetProposer } from '../proposals.js';
import { forgetAgentAccess } from '../../agent-record/refusals.js';
import { stopRemovedAgent } from '../stop-removed-agent.js';
import { changeStopState, loadStopState } from '../stop-state.js';

type Deps = { storage: Storage; config: AimeatConfig };

/** Out of the lists of agents a stop of all left running or stopped. Written only when it is on one. */
async function leaveStopLists(deps: Deps, gaii: string): Promise<void> {
  const listed = (s: Awaited<ReturnType<typeof loadStopState>>) =>
    !!s.node?.except.includes(gaii) || Object.values(s.owners).some(o => o.agents.includes(gaii));
  if (!listed(await loadStopState(deps))) return;
  const without = (list: string[]) => list.filter(g => g !== gaii);
  await changeStopState(deps, cur => ({
    ...cur,
    node: cur.node ? { ...cur.node, except: without(cur.node.except) } : null,
    owners: Object.fromEntries(Object.entries(cur.owners).map(([name, stop]) => [name, { ...stop, agents: without(stop.agents) }])),
  }));
}

/** Out of the recipes that start the owner's agents when an outside app brings data. Written only when one names it. */
async function leaveAutomationRecipes(storage: Storage, owner: string, name: string): Promise<void> {
  if (!(await storage.listAutomationRecipesByOwner(owner)).some(r => r.agents.includes(name))) return;
  // In the store, not from the list read above: the owner may save the same recipe meanwhile.
  await storage.takeAgentOffAutomationRecipes(owner, name);
}

/** Remove them, as far as `scope` reaches. Each step is on its own: answers the names of the steps that failed. */
export async function forgetAgentGrants(deps: Deps, agent: Pick<AgentRecord, 'name' | 'gaii'>, scope: ClearingScope = {}): Promise<RemovalStep[]> {
  if (!isValidAgentName(agent.name)) return [];
  const { storage, config } = deps;
  const { name, gaii } = agent;
  const ownerGhii = ownerGhiiOf(gaii);
  const owner = localAccountName(ownerGhii);
  const steps: Partial<Record<RemovalStep, () => Promise<unknown>>> = {
    'content facts': () => removeFactsWhere(deps, ownerGhii, (f) => f.source?.owner === gaii && (scope.before === undefined || f.updatedAt <= scope.before)),
    'company pages': () => forgetCompanyPageWriter(deps, ownerGhii, gaii),
    'living documents': () => forgetLivingSpender(deps, ownerGhii, gaii),
    'allow always': () => forgetStandingAgent(storage, ownerGhii, gaii),
    goals: () => forgetAgentInGoals(deps, ownerGhii, { name, gaii }),
    'goal spending asks': () => settleRequestsForRemovedAgent(deps, ownerGhii, 'goal-model-spend', { agent: gaii }, name, gaii),
    'crew model asks': () => settleRequestsForRemovedAgent(deps, ownerGhii, 'crew-model', { agent: name }, name, gaii),
    'workflow steps': () => forgetAgentStepConsents(deps, ownerGhii, { name, gaii }),
    'service roles': () => forgetAgentMscRoles(storage, gaii),
    'ai functions': () => takeAgentOffFunctions(storage, gaii, scope.before),
    'place default': () => forgetPlaceDefault(storage, config, gaii),
    connectors: () => forgetPlacement(deps, owner, name),
    'stop lists': () => leaveStopLists(deps, gaii),
    engagements: () => forgetAgentEngagements(storage, ownerGhii, name, scope.before),
    'group conversations': () => takeRemovedAgentOutOfGroups(deps, gaii),
    'automation recipes': () => leaveAutomationRecipes(storage, owner, name),
    proposals: () => forgetProposer(deps, owner, gaii),
    'waiting posts': () => endWaitsOfMaker(deps, gaii, scope.before),
    'mcp grants': () => removeMcpGrantsOfGrantee(storage, gaii, scope.before),
  };
  const failed: RemovalStep[] = [];
  for (const [what, run] of Object.entries(steps)) await clearStep(scope, failed, what as RemovalStep, run, { agent: gaii });
  return failed;
}

/**
 * Everything the owner's and other records hold about a removed agent by its name: what it left running,
 * its refusals, its keys and AI settings, the owner's own records of it, and what was given to it above, as
 * far as `scope` reaches (clearing.ts). Answers the steps left open. Throws only what `scope.still` says of
 * the agent.
 */
export async function forgetRemovedAgent(deps: Deps, agent: Pick<AgentRecord, 'name' | 'gaii'>, scope: ClearingScope = {}): Promise<RemovalStep[]> {
  const ownerGhii = ownerGhiiOf(agent.gaii);
  return [
    ...await stopRemovedAgent(deps.storage, agent, scope),
    ...await forgetAgentAccess(deps.storage, ownerGhii, agent.name, scope),
    ...await forgetAgentAiSettings(deps.storage, ownerGhii, agent.name, scope),
    ...await forgetAgentOwnerRecords(deps.storage, ownerGhii, agent, scope),
    ...await forgetAgentGrants(deps, agent, scope),
  ];
}
