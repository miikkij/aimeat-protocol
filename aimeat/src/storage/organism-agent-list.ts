/**
 * @file src/storage/organism-agent-list.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description One change of an organism's agent list (`agentGaiis`), for both storage providers. Each
 *   provider reads the stored list and writes the answer in one step, so two changes at the same moment
 *   are both kept.
 * @structure OrganismAgentChange · OrganismAgentList · changedAgentList(list, change)
 * @usage const next = changedAgentList(row.agentGaiis, { removeOfOwner: 'bob' });
 * @version-history
 *   v1.0.0 — 2026-12-25 — Initial (security review portion 58, coherence C3).
 */
import { localAccountName } from '../utils/gaii.js';

export interface OrganismAgentChange {
  /** This agent goes on the list; one that is there keeps its place. */
  add?: string;
  /** This agent goes off the list. */
  remove?: string;
  /** Every agent of this account goes off the list as it is at the write, one attached a moment ago included. */
  removeOfOwner?: string;
}

/** The list after a change, and the agents the change took off it. */
export interface OrganismAgentList { agentGaiis: string[]; removed: string[] }

/** The removals come first, so an agent that is added stays. */
export function changedAgentList(list: readonly string[], change: OrganismAgentChange): OrganismAgentList {
  const goes = (gaii: string): boolean => gaii === change.remove
    || (change.removeOfOwner !== undefined && localAccountName(gaii) === change.removeOfOwner);
  const agentGaiis = list.filter(g => !goes(g));
  const removed = list.filter(goes);
  if (change.add !== undefined && !agentGaiis.includes(change.add)) agentGaiis.push(change.add);
  return { agentGaiis, removed };
}
