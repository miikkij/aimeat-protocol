/**
 * @file src/services/message-record/mailbox-change.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The live `messages` event of a change in one or more mailboxes: each mailbox named once.
 *   An event that names nobody goes to every stream on the node, so every open Messages page read its
 *   list again for a change in somebody else's mailbox, and could see when it happened.
 * @structure emitMailboxChange(identities)
 * @usage emitMailboxChange([senderGhii, recipientGhii]);   // an agent's mailbox is its owner's
 * @version-history
 *   v1.0.0 — 2026-12-22 — Moved out of message-group/group.ts emitGroupChange, for every message path
 *     (security review portion 32, F-38226a335a).
 */
import { emitChange } from '../event-bus.js';
import { deliveryTargetFor } from '../../utils/messaging.js';

/** Tell the open Messages pages of the mailboxes behind `identities`, each mailbox once. */
export function emitMailboxChange(identities: Iterable<string>): void {
  for (const mailbox of new Set([...identities].map(deliveryTargetFor))) emitChange('messages', mailbox);
}
