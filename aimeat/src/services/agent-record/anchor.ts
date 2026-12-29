/**
 * @file src/services/agent-record/anchor.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A connector's anchor: the holder of a computer's connection that is not a working
 *   agent.
 *
 *   WHY IT EXISTS. A connector (`aimeat connect serve`) needs at least one principal to hold its
 *   socket, and the node offers newly approved agents only to a principal that may enrol them
 *   (services/agent/enrolment-offer.ts enrolTarget). On a hosted place that principal was the
 *   customer's concierge, which therefore held `agent:write` (approving and changing agents) for a
 *   reason unrelated to its work, on a 90-day device bearer nothing renewed: about 90 days after a
 *   sale the computer dropped off and took no new agent (crewfive recommendation 09, measured on a
 *   local node 2026-12-21).
 *
 *   WHAT IT IS. An agent record marked with ANCHOR_TAG that holds exactly ANCHOR_SCOPES: `agent:enrol`
 *   (forward an enrolment the owner approved, POST /v1/agents/v2/enrol, and nothing else) and
 *   `agent:read` (read the owner's agent list, which a crew runtime's spawner reads to know what to
 *   start). Its key is pinned when it is made, so it mints one-hour tokens from its own key
 *   (routes/agents-v2/token.ts) and has no bearer to expire. It takes no tasks and no messages, and
 *   the owner's agent list leaves it out; the computer's row shows it, and the owner deletes it like
 *   any agent. Made by the owner in person (routes/agents-v2/anchor.ts).
 * @structure ANCHOR_SCOPES · isAnchor() · withoutAnchors() · anchorRefusal() · the refusals for its tags and scopes
 * @usage if (isAnchor(agent)) refuse(anchorRefusal(agent));
 * @version-history
 *   2026-12-29 — ANCHOR_TAG moved to utils/anchor-tag.ts, which the storage layer reads too.
 *   2026-12-29 — withoutAnchors(): what a person has as agents, for a count, a list or a first agent.
 *   2026-12-22 — createAnchor() moved to anchor-create.ts (security review portion 31, round 11).
 *   2026-12-21 — Initial (crewfive recommendation 09).
 */
import type { AgentRecord } from '../../storage/types/identity.js';
import { ANCHOR_TAG } from '../../utils/anchor-tag.js';

/** Everything an anchor may do: forward an approved enrolment, and read the owner's agent list. */
export const ANCHOR_SCOPES: readonly string[] = ['agent:enrol', 'agent:read'];

/** The default name of an anchor; an owner with more than one computer names each. */
export const DEFAULT_ANCHOR_NAME = 'connector-anchor';

/** Whether this agent record is a connector's anchor. */
export function isAnchor(agent: Pick<AgentRecord, 'tags'> | null | undefined): boolean {
  return !!agent && Array.isArray(agent.tags) && agent.tags.includes(ANCHOR_TAG);
}

/**
 * These agents without the anchors: what the person has as agents. A reader that counts a person's agents,
 * lists them for the person, or takes the first one as the person's own asks this; one that ends, stops,
 * exports or measures an account reads them all.
 */
export function withoutAnchors<T extends Pick<AgentRecord, 'tags'>>(agents: readonly T[]): T[] {
  return agents.filter(a => !isAnchor(a));
}

/** The refusal for work sent to an anchor, which does none. */
export function anchorRefusal(agent: Pick<AgentRecord, 'name'>): { status: number; code: string; message: string } {
  return {
    status: 409, code: 'AGENT_IS_ANCHOR',
    message: `${agent.name} holds a computer's connection and does no work, so it takes no tasks or messages. Give the work to one of your agents.`,
  };
}

/**
 * The refusal for a tag list that would add or remove ANCHOR_TAG. Only createAnchor (anchor-create.ts) sets it: an agent
 * that tagged itself an anchor left its owner's agent list and could not be narrowed any more (change
 * prover, 2026-12-21). Null when the tag stays as it is.
 */
export function anchorTagRefusal(currentTags: readonly string[] | undefined, nextTags: readonly string[]): { code: 'ANCHOR_TAG_RESERVED'; message: string } | null {
  const was = (currentTags ?? []).includes(ANCHOR_TAG);
  const will = nextTags.includes(ANCHOR_TAG);
  if (was === will) return null;
  return {
    code: 'ANCHOR_TAG_RESERVED',
    message: was
      ? `The tag ${ANCHOR_TAG} marks a computer's anchor and stays on it. Delete the anchor instead.`
      : `The tag ${ANCHOR_TAG} is given only when the owner makes an anchor (POST /v1/agents/v2/anchor), never to an existing agent.`,
  };
}

/** The refusal for a new permission list on an anchor, which keeps exactly ANCHOR_SCOPES. Null otherwise. */
export function anchorScopeListRefusal(agent: Pick<AgentRecord, 'tags' | 'name'>, wanted: readonly string[]): { code: 'AGENT_IS_ANCHOR'; message: string } | null {
  if (!isAnchor(agent)) return null;
  const same = wanted.length === ANCHOR_SCOPES.length && ANCHOR_SCOPES.every(s => wanted.includes(s));
  if (same) return null;
  return { code: 'AGENT_IS_ANCHOR', message: anchorPermissionsMessage(agent.name) };
}

/** What a person reads when they try to change an anchor's permissions. */
export function anchorPermissionsMessage(name: string): string {
  return `${name} only keeps a computer connected, so its permissions do not change. To give work to an agent, make a new agent.`;
}
