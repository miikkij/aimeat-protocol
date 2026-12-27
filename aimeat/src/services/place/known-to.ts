/**
 * @file src/services/place/known-to.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Who may learn that a private organism exists. To everybody else an id that names one
 *   answers exactly as an id that names nothing: the same status, code and message, after the same
 *   lookups (Jouni, 2026-12-25).
 *
 *   KNOWN means any relation, never a right. The organism is public or listed, or the caller's account
 *   stands on its rolls in any status (active, invited, suspended, left, banned), asked to join it, or
 *   is the node's operator (an agent of theirs too, whatever it may do: an operator tool with a word of
 *   its own asks for it itself), or the caller is an agent the organism lists. Such a caller meets the
 *   organism's own refusals as before: an owner's agent without the permission still reads which one it
 *   needs, and an agent the organism does not admit still reads who can list it. What a known caller may
 *   DO is decided by the gates behind this one.
 *
 *   One function for the three places that meet an id before anything else: the REST middleware
 *   (middleware/organism-known.ts), the MCP tool gate (mcp/organism-agent-gate.ts, with the resource
 *   gate) and the organism memory keys (services/place/namespace-access.ts).
 *   Services that take an organism id outside those three (a request body, an extension's call) ask it
 *   where they would say NOT_A_MEMBER.
 * @structure OrganismAsker · ORGANISM_NOT_FOUND · hasRelation(storage, organism, id, who) ·
 *   knownOrganism(storage, id, who) → the organism or null ·
 *   barredKnownAgent(storage, id, who)
 * @usage const organism = await knownOrganism(storage, id, { principal, owner, auth: req.auth });
 *   if (!organism) return notFound();   // hidden and missing are one answer
 * @version-history
 *   2026-12-27 — An organism of a closed account, or one decided against, is private to everybody outside it
 *     (place/withheld.ts, consumer accounts phase 5).
 *   2026-12-26 — hasRelation is a function of its own: a workspace in a public organism asks it too (workspace-known.ts).
 *   2026-12-26 — A caller given without its session is asked for the operator by its identity: the
 *     operator who reads another account's workspace meets the organism's own refusal again.
 *   2026-12-25 — Initial (consumer accounts phase 1, row 7).
 */
import type { Storage, OrganismRecord } from '../../storage/interface.js';
import { actsForOperatorAccount, type OperatorAuth } from '../operator/override.js';
import { isOrganismOwner } from './owners.js';
import { barredAgentFor } from './agent-access.js';
import { organismWithheld } from './withheld.js';

/** The sentence a hidden and a missing organism share. */
export const ORGANISM_NOT_FOUND = 'Organism not found';

/** Who asks. `owner` is the bare account name memberships are keyed by; `auth` is asked for the operator only. */
export interface OrganismAsker {
  principal: string | null | undefined;
  owner: string | null | undefined;
  /** The session. Left out, the operator is recognised by `principal` and `owner`; null says there is none. */
  auth?: OperatorAuth | null | undefined;
}

/**
 * Whether the caller has any relation to the organism (the header says which), public or private. The
 * membership, the join requests and the operator question are read for a missing organism as well, so
 * the two refusals cost the same reads.
 */
export async function hasRelation(storage: Storage, organism: OrganismRecord | null, organismId: string, who: OrganismAsker): Promise<boolean> {
  const owner = who.owner || '';
  if (organism && owner && (isOrganismOwner(organism, owner) || organism.admins.includes(owner) || organism.members.includes(owner))) return true;
  if (organism && who.principal && organism.agentGaiis.includes(who.principal)) return true;
  const [membership, requests] = await Promise.all([
    owner ? storage.getMembership(organismId, owner) : null,
    owner ? storage.listJoinRequests(organismId) : [],
  ]);
  return !!membership || requests.some(r => r.ghii === owner) || await actsForOperatorAccount(storage, who.auth, who);
}

/** The organism when the caller may know of it, else null, whether it exists or not. */
export async function knownOrganism(storage: Storage, organismId: string, who: OrganismAsker): Promise<OrganismRecord | null> {
  const organism = await storage.getOrganism(organismId);
  if (organism && organism.visibility !== 'private' && !organismWithheld(organism)) return organism;
  return await hasRelation(storage, organism, organismId, who) ? organism : null;
}

/**
 * The organism that does not admit this agent, for a refusal that names it (agentBarredMessage), and
 * null when the caller may not know of the organism: the membership check behind it then answers as
 * for an id that names nothing.
 */
export async function barredKnownAgent(storage: Storage, organismId: string, who: OrganismAsker): Promise<OrganismRecord | null> {
  const barred = await barredAgentFor(storage, organismId, who.principal);
  return barred && await knownOrganism(storage, organismId, who) ? barred : null;
}
