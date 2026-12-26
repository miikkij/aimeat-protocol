/**
 * @file src/services/conversation/known-to.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Who may learn that a group chat exists. To everybody else its id answers exactly as an id
 *   that names no group: a change of its members and leaving it say "No such group.", and a message that
 *   names it is an ordinary message between two people (Jouni, 2026-12-25).
 *
 *   KNOWN means any relation, never a right: the caller's account is in the group, manages it, is invited
 *   to it, holds a message of it from the time it was in it, or is the node operator's. A known caller
 *   meets the group's own refusals as before.
 * @structure knowsGroup(storage, convo, identity) → boolean
 * @usage
 *   const convo = await storage.getConversation(id);
 *   if (!convo || !(await knowsGroup(storage, convo, actor))) return noSuchGroup();
 * @version-history
 *   2026-12-26 — Initial (consumer accounts phase 3).
 */
import type { Storage, ConversationRecord } from '../../storage/interface.js';
import { isSameOwner, localAccountName } from '../../utils/gaii.js';
import { deliveryTargetFor } from '../../utils/messaging.js';
import { actsForOperatorAccount } from '../operator/override.js';
import { isParticipant, threadAddressFor } from './group.js';

/** May `identity` (a GHII, a GAII or a GEAI) know that the group exists? */
export async function knowsGroup(storage: Storage, convo: ConversationRecord, identity: string): Promise<boolean> {
  if (isParticipant(convo, identity) || isSameOwner(convo.createdBy, identity)) return true;
  if ((convo.invited ?? []).some(p => isSameOwner(p, identity))) return true;
  // A former member keeps the copies written while they were in it. A copy of the group is addressed to the
  // group; a message between two people under the same id is not, and says nothing about the group.
  const { messages } = await storage.listConversation(deliveryTargetFor(identity), convo.id, { page: 1, perPage: 200 });
  if (messages.some(m => m.recipientGhii === threadAddressFor(convo))) return true;
  return actsForOperatorAccount(storage, undefined, { principal: identity, owner: localAccountName(identity) });
}
