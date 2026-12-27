/**
 * @file src/services/node/resident-agent.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Which agents the node runs itself, and the connect-your-AI proof that leaves them out.
 *   The place's own chat and the basic agents every account starts with call MCP from the start, so
 *   their calls and their writes are the node talking to itself, never the person connecting an AI of
 *   their own. The first-MCP-call marker (mcp-agent-admission.ts) and the hello_mcp proof (home-state,
 *   open-items) both ask here. A leaf module, so those services can share it without an import cycle.
 * @structure isNodeResidentAgent(agent) · isNodeMadeAgentName(name) · hasHelloMcpProof(storage, nodeId, owner) ·
 *   isOutsideMcpAgent(agent) · firstMcpCallBeforeAgentMarks(markerValue)
 * @usage import { isNodeResidentAgent, hasHelloMcpProof } from './resident-agent.js';
 * @version-history
 *   2026-12-26 — isNodeMadeAgentName: the name half alone, for a decision an agent must not steer with
 *     its own tags (security review, F-3ccecda0ab).
 *   2026-12-25 — The chat agent's name comes from agent-record/chat-agent-name.ts, which ends an import cycle.
 *   v1.2.0 — 2026-11-30 — isOutsideMcpAgent and the first-MCP-call date rule move here from
 *     journey-state.ts, so home/state.ts derives the person's own connection once for the finished
 *     home and the "connect" step both.
 *   v1.1.0 — 2026-11-02 — A basic agent is known by its name too (basicAgentByName), since the runtime
 *     rewrites the tags (aimeat-protocol-bb, crew71's concierge).
 *   v1.0.0 — 2026-11-01 — Initial: either signal had ticked "connect your AI" on a place where no
 *     outside AI was connected (aimeat-commercial-1c, test lane).
 */
import type { Storage } from '../../storage/interface.js';
import { CHAT_AGENT_NAME } from '../agent-record/chat-agent-name.js';
import { basicAgentByName } from '../../data/basic-agents.js';
import { getOwnerScopeMemory } from '../owner-scope/memory.js';
import { HELLO_MCP_KEY } from '../node-docs/hello-mcp.js';

/** The tag of the basic agents created with the account (data/basic-agents.ts). */
const BASIC_AGENT_TAG = 'crew.basic';

/** The place's own chat or a basic agent, by its name alone: an agent can write its tags and not its name. */
export function isNodeMadeAgentName(name: string): boolean {
    return name === CHAT_AGENT_NAME || !!basicAgentByName(name);
}

/**
 * The place's own chat (services/chat/agent.ts) or a basic agent, by its name in data/basic-agents.ts
 * or by its tag. By name as well, because the agents' runtime rewrites the tags: on crew71 the concierge
 * of guestkoey3wfwk carried ["concierge","chat","vision","web-search",…] and no crew.basic (aimeat-protocol-bb).
 */
export function isNodeResidentAgent(agent: { name: string; tags?: readonly string[] | null }): boolean {
    return isNodeMadeAgentName(agent.name)
        || (Array.isArray(agent.tags) && agent.tags.includes(BASIC_AGENT_TAG));
}

/**
 * Whether the person proved a connection of their own: the proof key `onboarding.hello_mcp`, written
 * by the person or by an AI they connected. A copy a node-resident agent wrote does not count.
 */
export async function hasHelloMcpProof(storage: Storage, nodeId: string, owner: string): Promise<boolean> {
    return !!(await getOwnerScopeMemory(storage, nodeId, owner, HELLO_MCP_KEY, { skipAgent: isNodeResidentAgent }));
}

/**
 * An AI of the person's own that has called this node over MCP. The place's own chat agent
 * (`chat#<owner>@<node>`) calls over MCP too, on every chat turn, and so do the basic agents made
 * with the account, so those are left out by isNodeResidentAgent, and the chat also by its GAII for
 * a row read without its name.
 */
export function isOutsideMcpAgent(a: { gaii?: string; name?: string; mcpLastSeen?: string | null; tags?: readonly string[] | null }): boolean {
    if (!a.mcpLastSeen) return false;
    if (String(a.gaii ?? '').startsWith(`${CHAT_AGENT_NAME}#`)) return false;
    return !isNodeResidentAgent({ name: a.name ?? '', tags: a.tags });
}

/** The day agent-mcp-touch.ts began writing mcpLastSeen; before it the marker was the only record. */
const AGENT_MCP_MARK_SINCE = '2026-09-02';

/**
 * The value of the first-MCP-call marker (`onboarding.first_mcp_call`), counted only when it was
 * written before agents carried their own MCP mark: such a marker cannot come from the place's chat,
 * and its agent may have no mark of its own.
 */
export function firstMcpCallBeforeAgentMarks(markerValue: unknown): boolean {
    const at = (markerValue as { at?: unknown } | null | undefined)?.at;
    return typeof at === 'string' && at < AGENT_MCP_MARK_SINCE;
}
