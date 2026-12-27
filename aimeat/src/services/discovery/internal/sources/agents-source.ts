/**
 * @file agents-source.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The `agent` discovery source: who here can do the job, beside the apps, skills and
 *   tools that can.
 *
 *   WHO SEES WHAT. The person themselves sees every agent of their account. Every other caller, an
 *   agent or app of the same person included, sees what the public directory already lists to anyone
 *   (services/catalogue/catalogue-read.ts listedAgents), so this source opens nothing. An entry
 *   carries the name, the description and what the agent says it can do, never its permissions.
 *   A connector's anchor does no work and is never listed (services/agent-record/anchor.ts).
 * @structure createAgentsSource(storage, config) → DiscoverySource · AGENTS_SOURCE_ID
 * @usage registry.register(createAgentsSource(storage, config));
 * @version-history
 *   v1.0.1 — 2026-12-25 — An agent whose owner hides their presence from the caller is dated by its
 *     creation, not by its last activity (services/contact/presence.ts hiddenAgents).
 *   v1.0.0 — 2026-12-23 — Initial.
 */
import type { AimeatConfig } from '../../../../config.js';
import type { AgentRecord, Storage } from '../../../../storage/interface.js';
import type { DiscoveryContext, DiscoveryEntry, DiscoverySource, RawHit } from '../../types.js';
import { normalizeTags } from '../../normalize.js';
import { listedAgents, listListedAgents } from '../../../catalogue/catalogue-read.js';
import { loadOwnerAgents } from '../../../owner-scope/owner-identity.js';
import { isAnchor } from '../../../agent-record/anchor.js';
import { presence } from '../../../contact/presence.js';
import { pickByPurpose, type PurposeText } from '../../../text-match/purpose-match.js';

export const AGENTS_SOURCE_ID = 'agents';
const MAX_LIMIT = 100;

const textOf = (a: AgentRecord): PurposeText => ({
  name: `${a.displayName ?? ''} ${a.name}`,
  tags: [...a.capabilities, ...(a.domainCapabilities ?? [])],
  lead: a.description ?? '',
});

export function createAgentsSource(storage: Storage, config: AimeatConfig): DiscoverySource {
  return {
    id: AGENTS_SOURCE_ID,
    gating: 'visibility',

    async enumerate(ctx: DiscoveryContext): Promise<RawHit[]> {
      if (ctx.scope === 'shared') return []; // an agent belongs to a person, not to a workspace
      let agents: AgentRecord[];
      if (ctx.scope === 'public') {
        agents = await listListedAgents(storage);
      } else {
        if (!ctx.caller.ownerName) return [];
        const mine = await loadOwnerAgents(storage, ctx.caller.ownerName);
        agents = ctx.caller.isOwnerSession ? mine : listedAgents(mine);
      }
      const picked = pickByPurpose(agents.filter(a => !isAnchor(a)), ctx.filters.q, textOf, Math.min(ctx.filters.limit ?? 50, MAX_LIMIT));
      // An entry's updatedAt is the agent's last activity, told as its owner shows their presence.
      const hidden = await presence.hiddenAgents(ctx.caller.gaii || null, picked.map(p => p.item.gaii));
      return picked.map(({ item, score }) => ({
        sourceId: AGENTS_SOURCE_ID, score,
        record: hidden.has(item.gaii) ? { ...item, lastSeen: null } : item,
      }));
    },

    textOf: (raw: RawHit) => textOf(raw.record as AgentRecord),

    toEntry(raw: RawHit): DiscoveryEntry {
      const a = raw.record as AgentRecord;
      const listed = listedAgents([a]).length > 0;
      return {
        type: 'agent',
        segment: null,
        id: a.gaii,
        title: a.displayName || a.name,
        description: a.description ?? '',
        tags: normalizeTags({ tags: [...a.capabilities, ...(a.domainCapabilities ?? [])] }),
        visibility: listed ? 'public' : 'owner',
        owner: `${a.owner}@${config.nodeId}`,
        node: config.nodeId,
        score: raw.score ?? 0,
        updatedAt: a.lastSeen || a.createdAt,
        href: `/v1/agents/${encodeURIComponent(a.gaii)}`,
      };
    },
  };
}
