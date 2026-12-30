/**
 * @file src/services/skill/agent-link-records.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The record behind an agent's skill links: `agents.{agentName}.skills`, an
 *   owner-GHII-owned array of link entries (refs, never copies). Read and written here only, so
 *   services/skills.ts (the library's `linkedBy`) and skill-agent-links.ts (link, unlink, resolve)
 *   share it without importing each other. Moved out of services/skills.ts (max-file-lines).
 * @structure AgentSkillLink · getAgentSkillLinks · updateAgentSkillLinks · linkHolderChanged ·
 *   linkOwnerChangedMessage
 * @usage import { getAgentSkillLinks } from './agent-link-records.js';
 * @version-history
 *   2026-12-30 — An entry that names no skill is left out of a read and kept by a write (security review
 *     portion 98).
 *   2026-12-26 — linkHolderChanged: a link to another account's skill no longer follows the name to the
 *     next account that registers it after an erasure (security review portion 70, F-2cf1c28a29).
 *   2026-12-22 — agentSkillsKey is exported: the record goes with the agent (agent/internal/forget-owner-records.ts).
 *   2026-12-16 — updateAgentSkillLinks in place of writeAgentSkillLinks: the record is written on the
 *     version that was read, so two links at the same moment keep both (security review portion 16).
 *   v1.0.0 — 2026-10-26 — Extracted from skills.ts (pure extraction; no behaviour change).
 */
import type { AimeatConfig } from '../../config.js';
import type { Storage } from '../../storage/interface.js';
import { objectValue } from '../../utils/stored-value.js';
import { updateRecord, UNCHANGED } from '../record-cas.js';
import { nameHeldSince } from '../account/instance.js';
import { parseSkillRef } from './refs.js';

export interface AgentSkillLink {
  ref: string;
  name: string;
  description: string;
  linkedAt: string;
  linkedBy: string;
}

export const agentSkillsKey = (agentName: string): string => `agents.${agentName}.skills`;

/** The refusal a link answers when the account its ref names was replaced (linkHolderChanged). */
export const LINK_OWNER_CHANGED = 'OWNER_CHANGED';

/**
 * True when a link names another account's skill (`user:<name>/…`) and the account that holds that
 * name now was registered after the link was made: the account the owner linked was erased and a
 * new person took the name, so the skill under it is that person's text, not the one linked
 * (F-2cf1c28a29). The link's `linkedAt` and the account's creation time decide it, the check the
 * node makes for every record that names an account by its bare name (services/account/instance.ts),
 * so a link made while the same account held the name keeps working. A name no account holds is
 * left to the skill read, which answers that the skill is not found.
 */
export async function linkHolderChanged(storage: Storage, ownerName: string, link: Pick<AgentSkillLink, 'ref' | 'linkedAt'>): Promise<boolean> {
  const ref = parseSkillRef(link.ref);
  if (!ref || ref.scope !== 'user' || !ref.owner || ref.owner === ownerName) return false;
  if (await nameHeldSince(storage, ref.owner, link.linkedAt)) return false;
  return (await storage.getOwner(ref.owner)) !== null;
}

/** The sentence an unresolved link with a replaced holder answers with. */
export function linkOwnerChangedMessage(ref: string): string {
  return `${LINK_OWNER_CHANGED}: the account that published ${ref} when it was linked is gone, and another account `
    + 'holds its name now. Its skill is not given to this agent. Link the skill again to accept the new holder, or unlink it.';
}

export async function getAgentSkillLinks(
  storage: Storage, config: AimeatConfig, ownerName: string, agentName: string,
): Promise<AgentSkillLink[]> {
  const ownerGhii = `${ownerName}@${config.nodeId}`;
  const record = await storage.getMemory(ownerGhii, agentSkillsKey(agentName));
  return linksIn(storedList(record?.value));
}

const storedList = (value: unknown): unknown[] => (Array.isArray(value) ? value : []);

/** The entries that name a skill, their other texts '' when they are of another type. The rest are no links. */
function linksIn(entries: readonly unknown[]): AgentSkillLink[] {
  const text = (v: unknown): string => (typeof v === 'string' ? v : '');
  return entries.flatMap(raw => {
    const e = objectValue(raw);
    if (!e || typeof e.ref !== 'string') return [];
    return [{ ...e, ref: e.ref, name: text(e.name), description: text(e.description), linkedAt: text(e.linkedAt), linkedBy: text(e.linkedBy) }];
  });
}

/**
 * Change an agent's links on the version that was read (services/record-cas.ts updateRecord): a
 * concurrent link or unlink is read again and `mutate` re-applied, so neither change is lost.
 * `mutate` may run more than once and answers UNCHANGED to write nothing. Answers the links as stored.
 * An entry that is no link is not given to `mutate` and stays in the record.
 */
export async function updateAgentSkillLinks(
  storage: Storage, config: AimeatConfig, ownerName: string, agentName: string,
  mutate: (links: AgentSkillLink[]) => AgentSkillLink[] | typeof UNCHANGED,
): Promise<AgentSkillLink[]> {
  return linksIn(await updateRecord<unknown[]>(
    storage, `${ownerName}@${config.nodeId}`, agentSkillsKey(agentName),
    storedList,
    stored => {
      const next = mutate(linksIn(stored));
      return next === UNCHANGED ? UNCHANGED : [...stored.filter(e => !linksIn([e]).length), ...next];
    },
    {
      tag: 'skill-links',
      visibility: stored => stored?.visibility ?? 'owner',
      tags: stored => stored?.tags ?? ['skill-links'],
    },
  ));
}
