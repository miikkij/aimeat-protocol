/**
 * @file src/services/agent-record/dm-since.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Which 1:1 direct messages belong to an agent that has the name of a removed one.
 *
 *   A removed agent's 1:1 messages stay in its owner's mailbox, stored under the agent's identity
 *   (`scout#alice@node`), and an agent created later under the same name has the same identity. Until
 *   2026-12-23 it read its predecessor's correspondence as its own. An agent's own reads now hold the
 *   messages that reached this node when the agent existed, and no older ones (Jouni, 2026-12-23).
 *
 *   THE BOUNDARY is when the agent came to be: `createdAt` of its record. A new sign-in, a new key and a
 *   new device approval of the same agent update that record and keep the time, and a node restored from
 *   a backup keeps it too, so the agent keeps its messages.
 *
 *   WHEN A MESSAGE REACHED THIS NODE is its `createdAt`; for one that another node delivered it is
 *   `deliveredAt`, because its `createdAt` is the other node's clock.
 *
 *   NOT ASKED HERE: the owner's reads of the mailbox, an agent's read of it with messages:read-as-owner
 *   (services/owner/mailbox-reads.ts), and group threads, the operator support thread among them, whose
 *   membership decides (services/message-group/group.ts).
 * @structure agentSince(storage, self) · reachedSince(message, since) · agentHolds(storage, self, message)
 * @usage const since = await agentSince(storage, agentGaii); const mine = messages.filter(m => reachedSince(m, since));
 * @version-history
 *   v1.0.0 — 2026-12-23 — Initial (security review portion 31, D6).
 */
import type { DirectMessageRecord, Storage } from '../../storage/interface.js';
import { isValidGAII } from '../../utils/gaii.js';

/** When the agent `self` came to be, or null when `self` is no agent of this node (a person, an ecosystem app). */
export async function agentSince(storage: Pick<Storage, 'getAgent'>, self: string): Promise<string | null> {
  if (!isValidGAII(self)) return null;
  return (await storage.getAgent(self))?.createdAt ?? null;
}

type Arrived = Pick<DirectMessageRecord, 'createdAt' | 'deliveredAt' | 'direction' | 'origin'>;

/** Whether the message reached this node at or after `since`. Every message did when `since` is null. */
export function reachedSince(m: Arrived, since: string | null): boolean {
  if (!since) return true;
  const at = m.origin === 'federation' && m.direction === 'inbound' ? m.deliveredAt ?? m.createdAt : m.createdAt;
  return Date.parse(at) >= Date.parse(since);
}

/** Whether this one 1:1 message is among the agent's own: always for a caller that is no agent. */
export const agentHolds = async (storage: Pick<Storage, 'getAgent'>, self: string, m: Arrived): Promise<boolean> =>
  reachedSince(m, await agentSince(storage, self));
