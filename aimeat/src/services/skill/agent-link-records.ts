/**
 * @file src/services/skill/agent-link-records.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The record behind an agent's skill links: `agents.{agentName}.skills`, an
 *   owner-GHII-owned array of link entries (refs, never copies). Read and written here only, so
 *   services/skills.ts (the library's `linkedBy`) and skill-agent-links.ts (link, unlink, resolve)
 *   share it without importing each other. Moved out of services/skills.ts (max-file-lines).
 * @structure AgentSkillLink · getAgentSkillLinks · updateAgentSkillLinks
 * @usage import { getAgentSkillLinks } from './agent-link-records.js';
 * @version-history
 *   2026-12-22 — agentSkillsKey is exported: the record goes with the agent (agent/forget-owner-records.ts).
 *   2026-12-16 — updateAgentSkillLinks in place of writeAgentSkillLinks: the record is written on the
 *     version that was read, so two links at the same moment keep both (security review portion 16).
 *   v1.0.0 — 2026-10-26 — Extracted from skills.ts (pure extraction; no behaviour change).
 */
import type { AimeatConfig } from '../../config.js';
import type { Storage } from '../../storage/interface.js';
import { updateRecord, UNCHANGED } from '../record-cas.js';

export interface AgentSkillLink {
  ref: string;
  name: string;
  description: string;
  linkedAt: string;
  linkedBy: string;
}

export const agentSkillsKey = (agentName: string): string => `agents.${agentName}.skills`;

export async function getAgentSkillLinks(
  storage: Storage, config: AimeatConfig, ownerName: string, agentName: string,
): Promise<AgentSkillLink[]> {
  const ownerGhii = `${ownerName}@${config.nodeId}`;
  const record = await storage.getMemory(ownerGhii, agentSkillsKey(agentName));
  return Array.isArray(record?.value) ? record.value as AgentSkillLink[] : [];
}

/**
 * Change an agent's links on the version that was read (services/record-cas.ts updateRecord): a
 * concurrent link or unlink is read again and `mutate` re-applied, so neither change is lost.
 * `mutate` may run more than once and answers UNCHANGED to write nothing. Answers the links as stored.
 */
export async function updateAgentSkillLinks(
  storage: Storage, config: AimeatConfig, ownerName: string, agentName: string,
  mutate: (links: AgentSkillLink[]) => AgentSkillLink[] | typeof UNCHANGED,
): Promise<AgentSkillLink[]> {
  return updateRecord<AgentSkillLink[]>(
    storage, `${ownerName}@${config.nodeId}`, agentSkillsKey(agentName),
    v => (Array.isArray(v) ? [...v as AgentSkillLink[]] : []),
    mutate,
    {
      tag: 'skill-links',
      visibility: stored => stored?.visibility ?? 'owner',
      tags: stored => stored?.tags ?? ['skill-links'],
    },
  );
}
