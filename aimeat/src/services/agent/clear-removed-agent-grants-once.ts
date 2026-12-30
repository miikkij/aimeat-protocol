/**
 * @file src/services/agent/clear-removed-agent-grants-once.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The boot step that clears what removed agents still have by name: the agents removed
 *   before 2026-12-22, and the ones whose clearing failed when they were removed.
 *
 *   Until 2026-12-22 the removal of an agent left its GAII in the records that give agents something: the
 *   company pages it may write, the living documents it may refresh with the owner's AI, a role in a
 *   connected service and the rest. A GAII is rebuilt from the name, so an agent created later under
 *   the same name had it all. The removal now clears them (forget-agent-grants.ts); this runs the same
 *   clearing for the agents that were removed before it did.
 *
 *   POSITIVE EVIDENCE ONLY. "No agent record has this GAII" is not evidence: a scoped access token acts
 *   under a GAII that never has one, and an MCP grant narrows, so clearing the grant of a live token let
 *   it call every tool. An identity is cleared only when a record that names an agent existing AT THAT
 *   TIME names it, and no agent has it now. Those records are the ones of WITNESS_PREFIXES and
 *   WITNESS_FIELDS, the service roles, the conversations and the recipes of outside apps: their writers take
 *   an acting agent, or read the agent first. An MCP grant, an AI function's grant and an engagement in a
 *   workspace are no evidence, because the agent in them is typed by a person and may be one that has not
 *   connected yet; they are cleared for an agent another record names.
 *
 *   WHAT STAYS, whichever record names it:
 *     - a scoped access token (`apptester-…`): the token is its credential, live or not. A dead one
 *       never acts again (its id is random and a revoke is final), so its entries give nothing
 *     - the owner, an app (`app:…`), an outside app (`eco:…`) and `*`: not an agent's GAII
 *     - an agent of another node, one whose node id continues this node's included
 *     - the shared anonymous agent, and every agent with a record: an operator service's, a required one, a
 *       relay agent, one created again under the old name (nothing says which of the two an entry is of)
 *     - a name with an open proposal or enrolment: no agent of it existed, so no such record names it
 *     - a GAII inside a longer text, and any shape this list does not know
 *
 *   A name alone that the owner may give before the agent is made (a goal's coordinator, the agents a
 *   connector waits for) does not start the clearing either. The agents a connector had on it, and the ones
 *   a recipe starts, are names too, but each was an existing agent's when it was written.
 *
 *   WHEN A WRITE FAILS. The other steps and the other agents are cleared, the agent is kept in the list of
 *   removals (removal-entries.ts) with the steps that failed and the time of its removal, and the run throws:
 *   the claim is released, the caller logs it and the node starts (server-bootstrap/once-only-keep-steps.ts).
 *   The next start tries again, once per start, and a new agent of the name does it before that
 *   (services/agent/free-name.ts). Every start runs what a removal left in that list, whether or not this
 *   step has run its one time. An entry whose agent has a record is dropped and nothing is cleared for it:
 *   the removal stopped before its delete, so the agent lives, or a new agent has the name.
 * @structure REMOVED_AGENT_GRANTS_KEY · clearRemovedAgentGrantsOnce(storage, config) ·
 *   clearLeftOfAccount(storage, config, ghii) · noteLeftBehind (removal-entries.ts)
 * @usage await clearRemovedAgentGrantsOnce(storage, config);   // server-bootstrap/once-only-keep-steps.ts
 * @version-history
 *   v1.3.2 — 2026-12-30 — Of a connector's agents only the names count; anything else in the list is passed
 *     over (security review portion 98).
 *   v1.3.1 — 2026-12-22 — An agent the owner makes again while the step runs keeps what it is given (security
 *     review portion 31, round 12).
 *   v1.3.0 — 2026-12-22 — The list of removals moved to removal-entries.ts. An entry whose agent has a record is
 *     dropped (security review portion 31, round 11).
 *   v1.2.0 — 2026-12-22 — A retry runs the failed steps alone and leaves what was written since. An agent only
 *     a conversation, a proposal, a request, a connector or a recipe names is found. clearLeftOfAccount for
 *     the account erasure (security review portion 31, round 10).
 *   v1.1.0 — 2026-12-22 — Clears on positive evidence: a live access token lost its MCP limit and its company
 *     page. A write that failed is tried again at the next start (security review portion 31, round 9).
 *   v1.0.0 — 2026-12-22 — Initial (security review portion 31).
 */
import type { AimeatConfig } from '../../config.js';
import { RESERVED_AGENT_PREFIXES } from '../../config/operator-services.js';
import type { MemoryRecord, Storage } from '../../storage/interface.js';
import { ANONYMOUS_ACCOUNT } from '../../auth/anonymous-principal.js';
import { buildGAII, isValidAgentName, parseGaiiLoose } from '../../utils/gaii.js';
import { logger } from '../../utils/logger.js';
import { STANDING_KEY } from '../ai-standing/settings.js';
import { MSC_ROLES_NS } from '../app-record/msc-roles-records.js';
import { COMPANY_PAGE_WRITERS_PREFIX } from '../company/company-page-key.js';
import { CONNECTORS_KEY } from '../connector/registry.js';
import { GOAL_PREFIX } from '../goals/goals-types.js';
import { LIVING_SPEND_HOLD_PREFIX } from '../living/pulse-spend.js';
import { claimOnceOnlyStep } from '../once-only-step.js';
import { PLACE_DEFAULT_KEY } from './place-agent-scopes.js';
import { PUBLISH_REQUEST_PREFIX } from '../publish-requests/records.js';
import { WORKFLOW_CONSENT_PREFIX } from '../workflow/team-consent.js';
import { RemovalOvertaken, type RemovalStep } from '../agent-record/clearing.js';
import { forgetAgentGrants } from './internal/forget-agent-grants.js';
import { PROPOSAL_KEY_PREFIX } from './proposals.js';
import { agentNamed, dropRemovals, noteLeftBehind, readRemovalEntries, runRemoval, type RemovalEntry } from './removal-entries.js';
import { STOP_STATE_KEY } from './stop-state.js';

export { noteLeftBehind };

export const REMOVED_AGENT_GRANTS_KEY = 'migrations.2026-12-22.grants-of-removed-agents';

/** The records whose GAIIs were each an existing agent's when they were written (or one its owner was just approving). */
const WITNESS_PREFIXES = [
  COMPANY_PAGE_WRITERS_PREFIX, LIVING_SPEND_HOLD_PREFIX, STANDING_KEY, GOAL_PREFIX, WORKFLOW_CONSENT_PREFIX,
  PLACE_DEFAULT_KEY, STOP_STATE_KEY,
];

/** Every string value and map key in `value`; `gaii|day`, as the "Allow always" record writes it, gives the GAII. */
function wordsOf(value: unknown): string[] {
  if (typeof value === 'string') return [value.split('|')[0]];
  if (Array.isArray(value)) return value.flatMap(wordsOf);
  if (value && typeof value === 'object') return Object.entries(value).flatMap(([k, v]) => [k.split('|')[0], ...wordsOf(v)]);
  return [];
}

/** Is `gaii` a GAII an agent made on this node can have, and no identity that acts without an agent record? */
function mayBeAnAgents(gaii: string, nodeId: string): boolean {
  // Not parseGAII: a node id with a dot in it, which an older node may have, is none to it.
  const who = parseGaiiLoose(gaii);
  if (buildGAII(who.agent, who.owner, who.node) !== gaii || who.owner.includes('#')) return false;
  if (who.node !== nodeId || !isValidAgentName(who.agent) || who.owner === ANONYMOUS_ACCOUNT) return false;
  return !Object.keys(RESERVED_AGENT_PREFIXES).some(p => who.agent.startsWith(p));
}

/** The records in which only some fields name an agent that existed, each with what those fields name. */
const WITNESS_FIELDS: ReadonlyArray<readonly [prefix: string, named: (value: Record<string, unknown>, ownerGhii: string) => unknown[]]> = [
  [PROPOSAL_KEY_PREFIX, v => [v.proposed_by]],
  [PUBLISH_REQUEST_PREFIX, v => [(v.requested_by as { principal?: unknown } | undefined)?.principal]],
  // The agents a connector had on it. `wanted` is not read: an agent still to connect waits in it.
  [CONNECTORS_KEY, (v, ownerGhii) => (Array.isArray(v.connectors) ? v.connectors as { agents?: unknown }[] : [])
    .flatMap(c => (Array.isArray(c?.agents) ? c.agents as unknown[] : [])).filter(name => typeof name === 'string').map(name => `${name}#${ownerGhii}`)],
];

/** Every agent of this node that a witness names. */
async function agentsWitnessed(storage: Storage, nodeId: string): Promise<string[]> {
  const list = (prefix: string): Promise<MemoryRecord[]> => storage.listAllMemory({ prefix, archived: 'include' }).then(l => l.items);
  const words: unknown[] = (await Promise.all([...WITNESS_PREFIXES.map(list), storage.listMemory(MSC_ROLES_NS)])).flat().flatMap(r => wordsOf(r.value));
  for (const [prefix, named] of WITNESS_FIELDS) {
    for (const r of await list(prefix)) if (r.value && typeof r.value === 'object') words.push(...named(r.value as Record<string, unknown>, r.ownerGaii));
  }
  words.push(...(await storage.listIdentitiesNamedInConversations(nodeId)).map(n => n.identity));
  for (const { name } of await storage.listOwners()) {
    for (const recipe of await storage.listAutomationRecipesByOwner(name)) words.push(...recipe.agents.map(agent => buildGAII(agent, name, nodeId)));
  }
  return words.filter((w): w is string => typeof w === 'string' && mayBeAnAgents(w, nodeId));
}

/**
 * The account `ghii` is being erased (services/owner/internal/erasure-agent-records.ts): run what its agents'
 * removals left, and take them off the list. Answers how many entries there were. Throws when a step fails
 * again: the entries stay then, and the erasure keeps the name reserved until its own retry.
 */
export async function clearLeftOfAccount(storage: Storage, config: AimeatConfig, ghii: string): Promise<number> {
  const left = (await readRemovalEntries(storage, config.nodeId)).filter(e => e.gaii.endsWith(`#${ghii}`));
  for (const entry of left) {
    const missed = await runRemoval({ storage, config }, entry, { inErasure: true });
    if (missed.length) throw new Error(`what a removed agent of the account had by name was not all cleared (${missed.join(', ')})`);
  }
  return left.length;
}

/**
 * Clear what every agent of this node that no longer exists was given, and what earlier removals left.
 * Null when there is nothing to do: the step already ran or another process holds it, and no removal
 * left anything. Throws, naming the steps, when some of it could not be cleared.
 */
export async function clearRemovedAgentGrantsOnce(storage: Storage, config: AimeatConfig): Promise<{ cleared: string[] } | null> {
  const left = await readRemovalEntries(storage, config.nodeId);
  const claim = await claimOnceOnlyStep(storage, `system@${config.nodeId}`, REMOVED_AGENT_GRANTS_KEY);
  if (!claim && !left.length) return null;
  try {
    const witnessed = claim ? await agentsWitnessed(storage, config.nodeId) : [];
    const cleared = new Set<string>();
    const failed = new Map<string, RemovalStep[]>();
    const settled = (gaii: string, missed: RemovalStep[]): void => {
      if (missed.length) { failed.set(gaii, missed); return; }
      cleared.add(gaii);
      logger.info('Cleared what an agent that no longer exists had been given by name', { agent: gaii });
    };
    const ofLiving: RemovalEntry[] = [];
    for (const entry of left) {
      if (await storage.getAgent(entry.gaii)) ofLiving.push(entry);
      else settled(entry.gaii, await runRemoval({ storage, config }, entry));
    }
    await dropRemovals(storage, config.nodeId, ofLiving);
    for (const gaii of new Set(witnessed.filter(w => !left.some(e => e.gaii === w)))) {
      // One removed before 2026-12-22 is known to have left the grants, all of them and at no known time. What
      // is written from now on is a new agent's of the name, which the owner may approve in another process.
      const before = new Date().toISOString();
      const still = async (): Promise<void> => { if (await storage.getAgent(gaii)) throw new RemovalOvertaken(gaii); };
      try {
        await still();
        const missed = await forgetAgentGrants({ storage, config }, agentNamed(gaii), { still, before });
        if (missed.length) await noteLeftBehind(storage, config.nodeId, gaii, before, missed);
        settled(gaii, missed);
      } catch (err) {
        if (!(err instanceof RemovalOvertaken)) throw err;
      }
    }
    const steps = [...new Set([...failed.values()].flat())];
    if (steps.length) throw new Error(`what ${failed.size} removed agent(s) had by name was not all cleared (${steps.join(', ')}); the next start tries again`);
    await claim?.finish({ state: 'done', at: new Date().toISOString(), cleared: cleared.size });
    return { cleared: [...cleared] };
  } catch (err) {
    await claim?.release();
    throw err;
  }
}
