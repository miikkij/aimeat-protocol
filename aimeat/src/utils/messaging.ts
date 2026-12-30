/**
 * @file messaging.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Helpers for human↔human direct messaging: deterministic conversation-id derivation
 *   (both nodes derive the same id from the participant pair, with no coordination) and message
 *   preview generation for notifications.
 * @structure conversationIdFor(a, b), throughServer(message), messagePreview(body)
 * @usage import { conversationIdFor, messagePreview } from '../utils/messaging.js';
 * @version-history
 *   2026-12-30 -- messagePreview cuts between characters, never inside an emoji (cutText).
 *   2026-12-23 -- throughServer(): the server that brought a message in another server's person's name (security review portion 46).
 *   2026-12-22 -- LOCAL_TICKET_PREFIX (security review portion 32, F-d621a6466d).
 *   v1.0.0 -- 2026-06-16 -- Initial creation for user-to-user messaging (layer 2: local messaging).
 */

import { createHash } from 'node:crypto';
import { parseGaiiLoose } from './gaii.js';
import { cutText } from './stored-value.js';

/** The human GHII a DM to `recipientGhii` is actually delivered to. An agent (`agent#owner@node`) or
 *  ecosystem app (`eco:app#owner@node`) has no inbox of its own — a reply addressed to one lands in the
 *  OWNER's human inbox (`owner@node`), which any node accepts. Humans deliver to themselves. The stored
 *  recipientGhii + the conversationId keep the agent/eco identity, so the thread stays intact. */
export function deliveryTargetFor(recipientGhii: string): string {
  const p = parseGaiiLoose(recipientGhii);
  if ((p.agent || recipientGhii.startsWith('eco:')) && p.owner && p.node) return `${p.owner}@${p.node}`;
  return recipientGhii;
}

/**
 * Can a message be addressed to this at all?
 *
 * Shape only, and deliberately lenient: it must resolve to an owner and a node, which a human GHII,
 * an agent GAII and an ecosystem app all do. Whether the identity EXISTS is a separate question, and
 * one that can only be asked of a local id (services/account-name/local-identity.ts) — a federated recipient lives
 * on a node we cannot interrogate, and refusing it here would make everyone off this node
 * unaddressable.
 */
export function isAddressableRecipient(id: string): boolean {
  const p = parseGaiiLoose(id);
  return !!p.owner && !!p.node;
}

/**
 * Deterministic conversation id for a participant pair. Sorting the two identities means the
 * sender's node and the recipient's node derive the SAME id independently — the shared key that
 * groups both mailbox copies into one thread. Accepts any identities (GHII/GAII/GEAI).
 */
export function conversationIdFor(a: string, b: string): string {
  const [lo, hi] = a <= b ? [a, b] : [b, a];
  return createHash('sha256').update(`${lo}\0${hi}`).digest('hex').slice(0, 32);
}

/**
 * How the thread id of another node's support ticket starts when this node gave it an id of its own
 * (services/message/alias.ts). Such a thread is known by another id on that node, and only such a
 * thread, so a delivery asks for the far id of these alone (services/message-delivery/delivery.ts).
 */
export const LOCAL_TICKET_PREFIX = 'ticket-';

/**
 * The server a message came through when that server is not the sender's own: a copy of a message to a
 * person's member account, brought home by the server that holds the account (federation phase 5.3). The
 * reader is told, because the sender's name is then that server's word. Null for every other message.
 */
export function throughServer(m: { origin?: string; originNodeId?: string; senderGhii: string; direction?: string }): string | null {
  if (m.origin !== 'federation' || m.direction !== 'inbound' || !m.originNodeId) return null;
  const from = parseGaiiLoose(m.senderGhii).node;
  return from && from !== m.originNodeId ? m.originNodeId : null;
}

/** Short single-line preview of a (markdown) message body for notifications + thread lists. */
export function messagePreview(body: string, max = 140): string {
  const flat = body.replace(/\s+/g, ' ').trim();
  return flat.length > max ? `${cutText(flat, max - 1)}…` : flat;
}

/**
 * Preview for a message that may have nothing to preview.
 *
 * A voice message is attachments and no body, so the plain body preview is an empty string — which
 * reads on a notification as a message that arrived with nothing in it. Falls back to describing what
 * was actually sent: a sender-supplied transcript first (it IS what they said), then the attachment.
 */
export function messagePreviewWithAttachments(
  body: string,
  attachments?: Array<{ kind?: string; name?: string; transcript?: { text?: string } }>,
  max = 140,
): string {
  const text = messagePreview(body, max);
  if (text) return text;
  const first = attachments?.[0];
  if (!first) return '';
  if (first.transcript?.text) return messagePreview(first.transcript.text, max);
  if (first.kind === 'audio') return '🎤 Voice message';
  if (first.kind === 'image') return '🖼 Image';
  if (first.kind === 'video') return '🎬 Video';
  return `📎 ${first.name || 'Attachment'}`;
}
