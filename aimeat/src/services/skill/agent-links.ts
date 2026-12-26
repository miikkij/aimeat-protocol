/**
 * @file src/services/skill/agent-links.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Agent attachment for the skills registry: linking a skill ref to an agent (validated
 *   through resolveSkillRef), unlinking it, and resolving every link an agent holds, which is the read
 *   crewaimeat's run_crew consumes. The link record itself is skill-agent-link-records.ts. Moved out of
 *   services/skills.ts (max-file-lines).
 * @structure AgentSkillLink · getAgentSkillLinks (re-exported) · linkSkillToAgent ·
 *   unlinkSkillFromAgent · resolveAgentSkills
 * @usage import { getAgentSkillLinks, linkSkillToAgent } from './agent-links.js';
 * @version-history
 *   2026-12-26 — resolveAgentSkills takes the caller's accessor always, and linkSkillToAgent without one
 *     decides as `linkedBy`: both fell back to the owner's name alone, so an agent the organism does not
 *     admit got a workspace skill's files (security review portion 62, CA1).
 *   2026-12-26 — A link to another account's skill whose account name a later account holds now is
 *     reported unresolved (OWNER_CHANGED) and its text is not read; linking it again accepts the new
 *     holder (security review portion 70, F-2cf1c28a29).
 *   2026-12-16 — A link and an unlink change the links record on the version they read
 *     (updateAgentSkillLinks), so two at the same moment keep both changes (security review portion 16).
 *   v1.0.0 — 2026-10-26 — Extracted from skills.ts (pure extraction; no behaviour change).
 */
import type { AimeatConfig } from '../../config.js';
import type { Storage } from '../../storage/interface.js';
import { recordAccountEvent } from '../account/events.js';
import { resolveSkillRef } from '../skills.js';
import type { ResolvedSkill, SkillAccessor } from './types.js';
import {
  getAgentSkillLinks, updateAgentSkillLinks, linkHolderChanged, linkOwnerChangedMessage, type AgentSkillLink,
} from './agent-link-records.js';
import { UNCHANGED } from '../record-cas.js';

export { getAgentSkillLinks, type AgentSkillLink } from './agent-link-records.js';

// ── Agent attachment (links are refs, never copies) ──

/**
 * Link a skill to an agent: validates the ref resolves for this owner, then appends to the
 * owner-GHII-owned `agents.{name}.skills` record (idempotent per ref). `accessor` is the caller's own,
 * the one the registry reads take; without it the ref is resolved for `linkedBy`.
 */
export async function linkSkillToAgent(
  storage: Storage, config: AimeatConfig,
  ownerName: string, agentName: string, refStr: string, linkedBy: string,
  accessor?: SkillAccessor,
): Promise<AgentSkillLink[]> {
  const resolved = await resolveSkillRef(storage, config, refStr, accessor ?? { ownerName, sub: linkedBy, gaii: linkedBy }, { manifestOnly: true });
  // A link held from before the account its ref names was replaced is made again, on the account
  // that holds the name now: linking it is the owner accepting the new holder (linkHolderChanged).
  const held = (await getAgentSkillLinks(storage, config, ownerName, agentName)).find(l => l.ref === resolved.ref);
  const relink = held !== undefined && await linkHolderChanged(storage, ownerName, held);
  // Written on the version that was read, so a concurrent link or unlink is kept (record-cas.ts).
  let added = false;
  const links = await updateAgentSkillLinks(storage, config, ownerName, agentName, cur => {
    added = false;
    const fresh: AgentSkillLink = {
      ref: resolved.ref,
      name: resolved.name,
      description: resolved.description,
      linkedAt: new Date().toISOString(),
      linkedBy,
    };
    const at = cur.findIndex(l => l.ref === resolved.ref);
    if (at >= 0 && !(relink && cur[at].linkedAt === held?.linkedAt)) return UNCHANGED;
    added = true;
    return at >= 0 ? cur.map((l, i) => (i === at ? fresh : l)) : [...cur, fresh];
  });
  if (added) {
    // Inside the `if`, so re-linking a skill an agent already has says nothing. The event is the
    // agent gaining a capability it did not have, not the request having been made.
    void recordAccountEvent(storage, {
      ownerGhii: `${ownerName}@${config.nodeId}`,
      kind: 'skill_installed',
      actorGaii: linkedBy,
      subject: resolved.ref,
      link: '/v1/profile?tab=skills',
      data: { name: resolved.name || resolved.ref, agent: agentName },
    }, config);
  }
  return links;
}

export async function unlinkSkillFromAgent(
  storage: Storage, config: AimeatConfig, ownerName: string, agentName: string, refStr: string,
): Promise<AgentSkillLink[]> {
  return updateAgentSkillLinks(storage, config, ownerName, agentName, cur => {
    const next = cur.filter(l => l.ref !== refStr);
    return next.length === cur.length ? UNCHANGED : next;
  });
}

/**
 * Resolve everything linked to an agent — the read crewaimeat's run_crew consumes. Unresolvable
 * links (deleted skill, revoked visibility, a skill this caller may not read) are reported, never
 * silently dropped. `accessor` is the caller's own: an agent's rights can be narrower than its owner's.
 */
export async function resolveAgentSkills(
  storage: Storage, config: AimeatConfig, ownerName: string, agentName: string,
  opts: { manifestOnly?: boolean; accessor: SkillAccessor },
): Promise<{ skills: ResolvedSkill[]; unresolved: Array<{ ref: string; error: string }> }> {
  const links = await getAgentSkillLinks(storage, config, ownerName, agentName);
  const skills: ResolvedSkill[] = [];
  const unresolved: Array<{ ref: string; error: string }> = [];
  for (const link of links) {
    if (await linkHolderChanged(storage, ownerName, link)) {
      unresolved.push({ ref: link.ref, error: linkOwnerChangedMessage(link.ref) });
      continue;
    }
    try {
      skills.push(await resolveSkillRef(storage, config, link.ref, opts.accessor, opts));
    } catch (err) {
      unresolved.push({ ref: link.ref, error: (err as Error).message });
    }
  }
  return { skills, unresolved };
}
