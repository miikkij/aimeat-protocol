/**
 * @file src/services/message/read-receipt-in.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A read receipt from another node, applied to the sender's copy of the message. Both ways
 *   it comes run this: straight from a peer (POST /v1/federation/message/receipt) and through a
 *   network's hub (services/federation-intake/relay-receive.ts).
 *
 *   ONLY THE NODE THE MESSAGE WENT TO MAY SAY IT WAS READ. `fromNode` is the node whose signature the
 *   caller verified. It counts when it is the recipient's node, or the node the delivery log says took
 *   the message: a recipient who moved their home and the node that answers support for this one are
 *   read somewhere else than their address says. Until 2026-12-23 the message id alone was enough, so
 *   any linked node could mark any message read, at any time it chose.
 *
 *   The first read stays. The time is the reader's word, so one that is no time or lies ahead of this
 *   node's clock becomes the time the receipt arrived, and none is before the message was written.
 * @structure applyRemoteReadReceipt
 * @version-history
 *   v1.0.0 — 2026-12-23 — Initial (security review portion 48).
 */
import type { Storage } from '../../storage/interface.js';
import { logger } from '../../utils/logger.js';
import { parseGaiiLoose } from '../../utils/gaii.js';
import { NONCE_WINDOW_MS } from '../request/nonce.js';
import { emitMailboxChange } from '../message-record/mailbox-change.js';

/** The delivery log keeps this many rows (delivery.ts, the hourly prune). */
const DELIVERY_LOG_ROWS = 10_000;

/** Apply the receipt. Answers whether it changed the sender's copy; the caller answers the peer the same either way. */
export async function applyRemoteReadReceipt(
  storage: Pick<Storage, 'listDirectMessageCopies' | 'listMessageDeliveryLogs' | 'setMessageReadReceipt'>,
  fromNode: string, messageId: unknown, readAt: unknown, now: Date = new Date(),
): Promise<boolean> {
  if (typeof messageId !== 'string' || !messageId) return false;
  const sent = (await storage.listDirectMessageCopies(messageId)).find(c => c.direction === 'outbound');
  // Never sent from here, read already, or refused by the node it was for.
  if (!sent || sent.readAt || sent.status === 'read' || sent.status === 'undeliverable') return false;

  const wentThere = parseGaiiLoose(sent.recipientGhii).node === fromNode
    || (await storage.listMessageDeliveryLogs(DELIVERY_LOG_ROWS))
      .some(l => l.messageId === messageId && l.targetNodeId === fromNode && l.status === 'delivered');
  if (!wentThere) {
    logger.warn('A read receipt came from a node the message did not go to; it is not counted', { from: fromNode, message: messageId });
    return false;
  }

  const said = typeof readAt === 'string' ? Date.parse(readAt) : NaN;
  const at = Number.isNaN(said) || said > now.getTime() + NONCE_WINDOW_MS ? now.getTime() : said;
  await storage.setMessageReadReceipt(messageId, new Date(Math.max(at, Date.parse(sent.createdAt))).toISOString());
  emitMailboxChange([sent.ownerGhii]);
  return true;
}
