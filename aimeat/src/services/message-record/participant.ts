/**
 * @file participant.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Whether a person takes part in a conversation.
 * @structure isParticipant
 * @usage import { isParticipant } from '../message-record/participant.js';
 * @version-history
 *   v1.0.0 — 2026-12-27 — Moved from message-group/group.ts unchanged (folder boundaries, phase 4).
 */
import type { ConversationRecord } from '../../storage/interface.js';
import { isSameOwner } from '../../utils/gaii.js';

/**
 * May `identity` read and write in this thread?
 *
 * An owner's agent counts as the owner: a participant listed as `alice@node` is joined by
 * `bot#alice@node`, because an agent acts for the person who owns it and the two share a mailbox
 * anyway (delivery resolves an agent to its owner). The reverse holds too — a thread that named an
 * agent admits the human behind it, who can already read the mailbox the copy landed in.
 */
export function isParticipant(convo: ConversationRecord, identity: string): boolean {
  return convo.participants.some(p => p === identity || isSameOwner(p, identity));
}
