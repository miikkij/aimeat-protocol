/**
 * @file src/storage/withheld.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Whether a piece of content is kept from the public now: its owner's account is closed, or a
 *   moderator decided against it. Asked by every public read. The answer comes from the copy in
 *   ./withheld-state.ts, which services/moderation/withheld.ts fills and says what is in it. With
 *   moderation.hide_closed_content off the copy is empty and nothing is withheld.
 * @structure ownerWithheld · contentWithheld · withoutWithheld · standingAgents · standingActions
 * @usage
 *   if (contentWithheld(record.ownerGaii, 'memory', targetId)) return notFound();
 *   const shown = withoutWithheld(rows, r => r.ownerGaii);
 * @version-history
 *   2026-12-29 — standingAgents() leaves out the holder of a computer's connection, which is nobody's agent.
 *   v1.0.0 — 2026-12-27 — Moved from services/moderation/withheld.ts unchanged, below the services, so that
 *     every service folder can ask it (consumer accounts phase 5).
 */
import { localAccountOf } from '../utils/gaii.js';
import { ANCHOR_TAG } from '../utils/anchor-tag.js';
import type { ActionRecord, AgentRecord } from './interface.js';
import { extensionMemoryWithheld, ownerNameClosed, targetWithheld } from './withheld-state.js';

/**
 * Is the account behind this identity (a person, their agent or their app) closed? False for another node's.
 * For the memory owner of an extension (`ext:<name>`): is the extension itself kept from the public, by the
 * account that installed it or by a decision?
 */
export function ownerWithheld(identity: string | null | undefined): boolean {
  if (identity?.startsWith('ext:')) return extensionMemoryWithheld(identity);
  const name = identity ? localAccountOf(identity) : null;
  return !!name && ownerNameClosed(name);
}

/**
 * Is this content kept from the public: by its owner's closed account, or by a decision against it? The id of
 * an action may be given alone: two providers may use one id, so it is asked with its owner, the provider.
 */
export function contentWithheld(owner: string | null | undefined, targetType?: string, targetId?: string): boolean {
  if (ownerWithheld(owner)) return true;
  if (!targetType || !targetId) return false;
  if (targetType === 'action' && owner && !targetId.includes('::')) return targetWithheld(targetType, `${owner}::${targetId}`);
  // An app names its account in its id, so it is withheld with that account too.
  return targetWithheld(targetType, targetId) || (targetType === 'app' && ownerNameClosed(targetId.slice(0, Math.max(0, targetId.indexOf('/')))));
}

/** The items without those kept from the public. `target` names the flag target when the kind has one. */
export function withoutWithheld<T>(items: T[], ownerOf: (item: T) => string | null | undefined, target?: (item: T) => { type: string; id: string }): T[] {
  return items.filter(item => {
    const t = target?.(item);
    return !contentWithheld(ownerOf(item), t?.type, t?.id);
  });
}

/** The agents the node counts and names in public: without a closed account's, those decided against and the connectors' anchors. */
export const standingAgents = (agents: AgentRecord[]): AgentRecord[] =>
    withoutWithheld(agents.filter(a => !(a.tags ?? []).includes(ANCHOR_TAG)), a => a.gaii, a => ({ type: 'agent', id: a.gaii }));

/** The actions the node counts, lists and federates: without a closed account's and those decided against. */
export const standingActions = (actions: ActionRecord[]): ActionRecord[] =>
    withoutWithheld(actions, a => a.providerGaii, a => ({ type: 'action', id: a.id }));
