/**
 * @file public/js/services/agents.js
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Frontend service layer for agent management — lists/deletes agents, edits scopes,
 *   CORS, and concurrency; agent groups; chat sessions/instances; and workspace-contract tagging +
 *   one-click contract adoption tasks.
 *
 * @structure
 *   - agentLabel / byAgentLabel / sortAgents: the name a person sees, and the alphabetical order by it
 *   - agentNeedsAttention / SIGN_IN_ATTENTION: whether an agent needs the person's look
 *   - listAgents / deleteAgent / updateAgentScopes / setMaxConcurrentTasks: agent CRUD + config
 *   - getAgentCors / setAgentCors: per-agent CORS origins
 *   - offersWorkspaceContract / contractNamesOf / adoptContractTask / getAgentEngagements: workspace-contract tags
 *   - getAgentGroups / getAgentGroupsStrict / saveAgentGroups: owner-scoped custom agent grouping
 *     (memory `agents.groups`). The forgiving read is for drawing; a save is built on the strict read
 *     (docs/pitfalls.md section 84).
 *   - isOwnerStartedAgent / listChatSessions / listChatInstances / deleteChatInstance: chat/MCP session management
 *
 * @version-history
 *   v1.4.0 — 2026-11-27 — agentNeedsAttention and SIGN_IN_ATTENTION: the one rule for an agent that needs
 *     a look, which the Agents page and the fleet page both count with.
 *   v1.3.0 — 2026-10-19 — listAgents returns the agents in alphabetical order of the name a person
 *     sees (sortAgents, byAgentLabel, agentLabel), so every agent list and picker that reads it is
 *     in that order (wish-agenttilistat-aakkosj-rjestykseen).
 *   v1.2.0 — 2026-10-16 — getAgentGroupsStrict beside the forgiving read, for the page that saves the
 *     whole group record (QA audit F6-04).
 *   v1.1.0 — 2026-08-31 — listChatSessions selects on `mode === 'workstation'` (the field the node
 *     already sets from the reported platform) instead of a `session-` name prefix that no MCP client
 *     has ever used. The prefix stays as the legacy half of the test, because the prompt this tab
 *     hands out still asks for that name. Selector exported as isOwnerStartedAgent so the tab and
 *     this service cannot disagree about who belongs in the list.
 *   v1.0.0 — 2026-07-13 — Header added; file pre-dates header standard
 */
import { apiGet, apiPost, apiDelete, api } from '/js/api.js';
import { swallowed } from '/js/swallowed.js';
import { compare } from '/js/format.js';

/**
 * List agents owned by the given owner. Returns array.
 * @param {string} [owner] filter to this owner
 * @param {{ include?: string }} [opts] `include:'stats'` attaches a per-agent `stats` projection
 *   (task/message counts + latest timestamps + active_tasks + onboarding) in ONE request,
 *   replacing the old N+1 per-agent fan-out.
 */
export async function listAgents(owner, opts = {}) {
  const qs = opts.include ? `?include=${encodeURIComponent(opts.include)}` : '';
  const data = await apiGet(`/v1/agents${qs}`);
  const list = data?.data?.agents || data?.data || [];
  return sortAgents(owner ? list.filter(a => a.owner === owner) : list);
}

/** The name a person sees for an agent: the display name it was given, else its name, else its GAII. */
export const agentLabel = (a) => a?.display_name || a?.name || a?.gaii || '';

/** Compares two agents by the name a person sees, in the reader's alphabet (format.js compare). */
export const byAgentLabel = (a, b) => compare(agentLabel(a), agentLabel(b));

/**
 * The agents in alphabetical order of the name a person sees. GET /v1/agents returns creation order;
 * the order is set here because the alphabet depends on the reader's chosen format. A copy, never
 * the caller's array. A view whose order means something else (newest first, last seen) sorts again.
 */
export const sortAgents = (list) => (Array.isArray(list) ? [...list].sort(byAgentLabel) : []);

/** The sign-in states (GET /v1/agents?include=credentials, `credential.state`) that leave an agent unable to sign in, or soon. */
export const SIGN_IN_ATTENTION = new Set(['dead', 'expiring', 'never', 'unreadable']);

/**
 * Whether an agent needs the person's look: its sign-in cannot work (or runs out soon), the node's
 * verdict is a problem (`health.state`), or the node refused it a permission it still lacks
 * (`refusals`). One rule for the Agents page and the fleet page, which counted different halves of it
 * and gave two numbers for the same agents. The sign-in half needs `include=credentials`.
 */
export function agentNeedsAttention(a) {
  return SIGN_IN_ATTENTION.has(a?.credential?.state)
    || a?.health?.state === 'problem'
    || (Array.isArray(a?.refusals) && a.refusals.length > 0);
}

/** Workspace-contract advertising via agent tags (this convention is dot-based so 'contract.<name>'
 *  parses by prefix; the server tag pattern is [a-z0-9._:-], colons allowed, no '@'): the tag
 *  'workspace-contract' marks an agent as a contract provider, and 'contract.<name>' tags name the
 *  contract(s) it serves. Convention documented in
 *  docs/agent-workspace-contracts.md; agents set tags via aimeat_agent_tags_set / PATCH tags. */
export const offersWorkspaceContract = (a) => (a?.tags || []).includes('workspace-contract');

/** The contract names an agent advertises ('contract.<name>' tags, prefix stripped). */
export const contractNamesOf = (a) => (a?.tags || [])
  .filter(tg => String(tg).startsWith('contract.'))
  .map(tg => String(tg).slice('contract.'.length));

/** One-click contract adoption: queue the agreed adopt-contract TASK for one of the owner's
 *  agents. The agent recognises it from scope[kind]='adopt-contract' (NOT the title), joins the
 *  organism if needed, provisions its contract's spaces itself (workspace_update add_spaces from
 *  its OWN contract declaration — §2 of the guide), and completes the task with what was added.
 *  Convention: docs/agent-workspace-contracts.md §7c — agreed with the crewaimeat side 2026-06-10. */
export async function adoptContractTask(agentName, { organismId, ws, contract }) {
  const { createTask } = await import('/js/services/agent-tasks.js');
  return createTask(agentName, {
    title: `adopt-contract: ${contract || 'workspace-contract'} → ${ws}`,
    description: `Adopt your '${contract || ''}' contract into workspace ${ws} of organism ${organismId}: join the organism if needed, provision the contract's spaces (workspace_update add_spaces from your own contract declaration), then complete this task with what was added.`,
    // 'queued' is REQUIRED: without it the task is created as a draft and never auto-activates.
    // A task-runner-mode agent flips queued → active immediately (push over the tunnel); other
    // modes keep the standard queued → owner-start gate. (crewaimeat live-test finding 2026-06-10.)
    status: 'queued',
    scope: [
      { name: 'kind', value: 'adopt-contract', type: 'text' },
      { name: 'organism_id', value: organismId, type: 'text' },
      { name: 'ws', value: ws, type: 'text' },
      ...(contract ? [{ name: 'contract', value: contract, type: 'text' }] : []),
    ],
  });
}

/** The agent's contract engagements across every organism/workspace (active + retired), enriched
 *  with organism + workspace display names. Powers the agent-detail Contracts tab. Returns array. */
export async function getAgentEngagements(agentName) {
  try {
    const data = await apiGet(`/v1/agents/${encodeURIComponent(agentName)}/engagements`);
    return Array.isArray(data?.data?.engagements) ? data.data.engagements : [];
  } catch (err) { swallowed('agents: getAgentEngagements', err); return []; }
}

/**
 * The agents the OWNER starts: tools that run in their own environment (Claude Code, Claude Desktop,
 * VS Code, Cursor) and visit this node over MCP. The node already has a word for them and a field
 * that carries it — `mode: 'workstation'`, inferred from the platform the agent reports
 * (services/agent/platform-detector.ts) — so this reads the field.
 *
 * It used to select on `name.startsWith('session-')`, and that is why the tab was empty: Claude Code
 * registers as `claude-code`, Claude Desktop as `claude-desktop-home-mcp`, VS Code as
 * `vscode-claude`, and not one of them begins with `session-`. They sat in the general agent list
 * instead, which is exactly the complaint.
 *
 * The prefix survives as the second half of the test because it is the legacy marker: the
 * connectivity-key prompt this tab still hands out asks the agent to name itself
 * `session-<platform>-<timestamp>`, and an agent that followed those instructions must not vanish
 * from the tab that gave them.
 */
export const isOwnerStartedAgent = (a) => a?.mode === 'workstation' || Boolean(a?.name?.startsWith('session-'));

export async function listChatSessions(owner) {
  const agents = await listAgents(owner);
  return agents.filter(isOwnerStartedAgent);
}

/** Delete an agent by name. */
export async function deleteAgent(name) {
  return apiDelete(`/v1/agents/${encodeURIComponent(name)}`);
}

/** Update agent scopes. */
export async function updateAgentScopes(name, scopes) {
  return api(`/v1/agents/${encodeURIComponent(name)}/scopes`, {
    method: 'PATCH',
    body: JSON.stringify({ scopes }),
  });
}

/** Set how many tasks the agent's runner may process concurrently (1–20). */
export async function setMaxConcurrentTasks(name, max) {
  return api(`/v1/agents/${encodeURIComponent(name)}/max-concurrent-tasks`, {
    method: 'PATCH',
    body: JSON.stringify({ max_concurrent_tasks: max }),
  });
}

/** Get agent CORS origins. */
export async function getAgentCors(name) {
  const data = await apiGet(`/v1/agents/${encodeURIComponent(name)}/cors`);
  return data?.data || {};
}

/** Set agent CORS origins. */
export async function setAgentCors(name, origins) {
  return api(`/v1/agents/${encodeURIComponent(name)}/cors`, {
    method: 'PUT',
    body: JSON.stringify({ allowed_origins: origins }),
  });
}

/** Custom agent groups (sections) for the Agents tab. Stored server-side in the
 *  owner's memory at `agents.groups` so the grouping follows the owner across
 *  devices/browsers. A group is { id, name, agents: [agentName] }; an agent
 *  belongs to at most one group, and any agent not listed in a group renders
 *  under "Ungrouped". The per-browser collapsed/expanded state is NOT stored
 *  here — it lives in localStorage (see agents-tab.js). Throws when the read fails: the page saves
 *  the whole record, so it reads with this one and refuses to save what it did not load. */
export async function getAgentGroupsStrict() {
  const resp = await apiGet('/v1/memory?prefix=agents.groups');
  const item = (resp?.data?.items || []).find(i => i.key === 'agents.groups');
  return Array.isArray(item?.value?.groups) ? item.value.groups : [];
}
/** The groups, [] when the read fails. For drawing only: saving it erases every group. */
export async function getAgentGroups() {
  try { return await getAgentGroupsStrict(); } catch (err) { swallowed('agents: getAgentGroups', err); return []; }
}

/** Persist the owner's custom agent groups. */
export async function saveAgentGroups(groups) {
  return apiPost('/v1/memory', { key: 'agents.groups', value: { groups }, visibility: 'private' });
}

/** List chat instances (includes MCP sessions). Returns array. */
export async function listChatInstances() {
  const data = await apiGet('/v1/chat-instances');
  const list = data?.data?.chat_instances || [];
  return Array.isArray(list) ? list : [];
}

/** Delete a chat instance. */
export async function deleteChatInstance(id) {
  return apiDelete(`/v1/chat-instances/${encodeURIComponent(id)}`);
}
