/**
 * @file src/services/agent/directive-rules.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The rules one agent is told, in their layers: the node's principles and the AI
 *   transparency directive, the written rules of the agent's workplace (its organism's, then its
 *   workspace's), the owner's defaults and the learned rules the owner approved, and the agent's own.
 *   GET /v1/agents/:name/directives (routes/agent-directives.ts), the skill bundle's Directives
 *   (services/skill-bundle/current.ts) and the agent handbook (routes/prompts-agent-handbook.ts) all
 *   read them here, so an agent is told the same rules on every path. Before this file the bundle and
 *   the handbook put the layers together on their own and left out the workplace rules and the
 *   transparency directive (security review portion 69, coherence C4).
 * @structure AI_TRANSPARENCY_DIRECTIVE · DirectiveRule · AgentRuleLayers · agentRuleLayers(deps, agentGaii, readerIdentity)
 * @usage const { merged, directives } = await agentRuleLayers({ storage, config }, agentGaii, callerIdentity);
 * @version-history
 *   v1.1.0 — 2026-12-26 — The workplace's rules are told only while the agent's owner is an active member of
 *     the organism, and the workspace's only while they may read it; an app gets no learned rules, and
 *     `ownerDefaults: false` leaves out the owner's own (security review portion 62, F-014e33a57b,
 *     F-62af2023d7).
 *   v1.0.0 — 2026-12-26 — Moved out of routes/agent-directives.ts, where GET /directives merged the layers
 *     itself; the answer of that route is unchanged (coherence C4).
 */
import type { AimeatConfig } from '../../config.js';
import type { Storage, AgentDirectivesRecord } from '../../storage/interface.js';
import { localAccountName, ownerGhiiOf, parseGAII } from '../../utils/gaii.js';
import { decideWorkspaceRead } from '../access-guard.js';
import { learnedRuleDirectives } from '../learned-rules/index-line.js';
import { readActiveWorkplace } from './ties.js';
import { readAgentPolicy } from '../place/agent-policy.js';

/**
 * TARGET-058: the node's AI-transparency convention, as a SYSTEM-layer directive.
 *
 * It is here rather than in `AIMEAT_AGENT_SYSTEM_PRINCIPLES` for one reason: that variable is an
 * operator's list, and an operator who sets their own would silently drop this rule. A transparency
 * convention that an agent stops being told about the moment somebody customises their principles is
 * not a convention. So it is appended after the configurable rules, always, on every node.
 *
 * It says what an agent must DO and what silence costs — the second half is the part that changes
 * behaviour, because an agent that does not know silence is recorded as model-written has no reason
 * to speak up when it is relaying a person's words.
 */
export const AI_TRANSPARENCY_DIRECTIVE = {
  id: 'system-ai-transparency',
  description:
    'Say how content was made. When you write content through this node — memory, a workspace '
    + 'record, an app, knowledge, a message, a board post, a completed task — declare `ai_provenance` '
    + 'if a model generated or substantially rewrote it, and declare level:"original" when you are '
    + 'relaying text a person wrote. Silence from a non-human principal is recorded as model-written '
    + 'with no human review, so relaying somebody\'s words is something you have to state. Only a '
    + 'step where a person read the SUBSTANCE and could reject it counts as human involvement; '
    + 'clicking publish does not. When you read content back, an absent record means the origin is '
    + 'UNSTATED, never that a person wrote it. The node fills in who you are, which node, when, and '
    + 'a hash of the exact bytes; you are never asked to assert those.',
  source: 'system' as const,
};

/** One rule as an agent is told it: its id, its words and the layer it comes from. */
export type DirectiveRule = { id: string; description: string; source: string } & Record<string, unknown>;

export interface AgentRuleLayers {
  /** The operator's principles, then the transparency directive. */
  system: DirectiveRule[];
  /** The written rules of the agent's workplace: its organism's, then its workspace's. */
  place: DirectiveRule[];
  /** The owner's defaults, then the learned rules the owner approved. */
  owner: DirectiveRule[];
  /** The agent's own rules. */
  agent: DirectiveRule[];
  /** system + place + owner + agent, the order GET /directives answers. */
  merged: DirectiveRule[];
  /** The agent's own directives record, which the callers read the other fields from. */
  directives: AgentDirectivesRecord | null;
}

/**
 * The rules `agentGaii` is told. `readerIdentity` is who asks for the learned rules: the caller of
 * GET /directives, or the agent itself for the bundle; both pass the same-account test of
 * learnedRuleDirectives for every caller these paths admit. A request passes its caller's `roles` too,
 * because a hosted app carries its owner's identity and gets no learned rules, and `ownerDefaults: false`
 * for a caller who may not read the rules the owner wrote.
 */
export async function agentRuleLayers(
  deps: { storage: Storage; config: AimeatConfig }, agentGaii: string, readerIdentity: string,
  reader: { roles?: readonly string[]; ownerDefaults?: boolean } = {},
): Promise<AgentRuleLayers> {
  const { storage, config } = deps;
  const ownerGhii = ownerGhiiOf(agentGaii);
  const system: DirectiveRule[] = [
    ...(config.agentSystemPrinciples ?? []).map((text, idx) => ({ id: `system-${idx + 1}`, description: text, source: 'system' })),
    // Appended after the operator's own principles, never merged into them — see the constant.
    AI_TRANSPARENCY_DIRECTIVE,
  ];
  const ownerDefaults = reader.ownerDefaults === false ? null : await storage.getOwnerAgentDefaults(ownerGhii);
  // The rules the owner wrote for agents, then the ones they approved for every AI they use (never to
  // an app: services/learned-rules/index-line.ts, WHO READS THEM).
  const learned = await learnedRuleDirectives(storage, ownerGhii, readerIdentity, reader.roles);
  const owner = [...(ownerDefaults?.rules ?? []), ...learned].map(r => ({ ...r, source: 'owner' }));
  const directives = await storage.getAgentDirectives(agentGaii);
  const agent = (directives?.rules ?? []).map(r => ({ ...r, source: 'agent' }));
  // The written rules of the agent's workplace (services/place/agent-policy.ts). They come after the
  // node's and before the person's own, as the place's rules bind whoever works there. Only while the
  // agent's owner is an active member, and the workspace's rules only while that person may read it.
  const shortName = parseGAII(agentGaii)?.agent;
  const workplace = shortName ? await readActiveWorkplace(storage, ownerGhii, shortName) : null;
  const organism = workplace ? await storage.getOrganism(workplace.organismId) : null;
  const ownerName = localAccountName(ownerGhii);
  const readableWorkspace = workplace?.workspaceId && organism
    && (await decideWorkspaceRead(storage, config, organism, ownerName, ownerName, ownerGhii, workplace.workspaceId)).canRead
    ? workplace.workspaceId : null;
  const place: DirectiveRule[] = workplace && organism
    ? (await readAgentPolicy(deps, workplace.organismId, readableWorkspace)).rules
      .filter(r => r.source !== 'node')
      .map((r, idx) => ({ id: `${r.source}-${idx + 1}`, description: r.text, source: r.source }))
    : [];
  return { system, place, owner, agent, merged: [...system, ...place, ...owner, ...agent], directives };
}
