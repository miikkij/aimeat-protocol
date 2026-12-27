/**
 * @file direct-message-delete.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Removing one message from an owner's mailbox — the one implementation, for the
 *   REST door and the MCP tools alike.
 *
 *   Two lines of work and a third thing that must not be got wrong twice: WHOSE mailbox. The
 *   answer is always the acting principal's own owner, derived from the session and never from
 *   anything the caller sent. An agent's resolved identity is its GAII, and the owner's messages
 *   are not in that mailbox, so a surface that reached for the agent identity here would answer
 *   NOT_FOUND for a message sitting in plain sight on the owner's page — the shape of defect that
 *   has already been fixed three separate times inside one MCP tool, each time on one surface
 *   while the other kept the old behaviour.
 * @structure ownerMailbox(auth, nodeId) · deleteOwnerMessage(deps, auth, id)
 * @usage
 *   const gone = await deleteOwnerMessage({ storage, config }, req.auth!, id);
 *   if (!gone) return res.status(404)…
 * @version-history
 *   v1.1.0 — 2026-12-22 — What the arrival of the message wrote goes with it: its notice in the bell,
 *     the copies of its files in the owner's storage, and its reactions when no copy of the message is
 *     left on this node (F-22213d976a). The live event names the owner (F-7d1c367048). Security review
 *     portion 32.
 *   v1.0.0 — 2026-09-07 — Initial, with the delete-as-owner door.
 */
import type { AimeatConfig } from '../../config.js';
import type { DirectMessageRecord, Storage } from '../../storage/interface.js';
import { emitChange } from '../event-bus.js';
import { dropPersonRiskEntry } from '../content-risk/risk-keys.js';
import { NOTIF_PREFIX } from '../notify.js';
import { removeStorageFile } from '../stored-files/write.js';
import { messagePreviewWithAttachments } from '../../utils/messaging.js';

/** What the principal's session says about identity. The two fields this needs, and nothing else. */
export interface ActingPrincipal {
  /** The account this principal acts for. Present on every principal type: owner, agent, app, GEAI. */
  owner: string;
}

/**
 * The mailbox a principal acts on: its OWN owner's, always.
 *
 * `req.auth!.owner` carries the human's name on an owner session, an agent JWT, an app grant and an
 * ecosystem token alike, so this is the same GHII in every case — which is the point. It is NOT a
 * permission test: `owner` names the account, never the principal, and comparing it decides nothing
 * about who is allowed to act (security-development-dna invariant 11). The gate is the scope on the
 * door; this only says where the door leads.
 */
export function ownerMailbox(auth: ActingPrincipal, nodeId: string): string {
  return `${auth.owner}@${nodeId}`;
}

/** A notice is stored within this time of its message. */
const SAME_ARRIVAL_MS = 5_000;

/**
 * Remove the notices that quote this message: the ones that name it (`messageId`). A notice stored
 * before 2026-12-22 has no such field. It names the message in its reply button, or, for a contact
 * request, is found by its thread, its preview and the moment the message arrived: two messages may
 * open with the same words.
 */
async function removeNoticesOf(storage: Storage, owner: string, message: DirectMessageRecord): Promise<number> {
  const threads = [`/v1/profile#inbox/req:${message.conversationId}`, `/v1/profile#inbox/${message.conversationId}`];
  const arrived = Date.parse(message.deliveredAt ?? message.createdAt);
  const preview = messagePreviewWithAttachments(message.body, message.attachments);
  const refs = (await storage.listMemory(owner, { prefix: NOTIF_PREFIX }))
    .filter(r => {
      const v = r.value as { messageId?: string; link?: string; actions?: Array<{ replyTo?: string }>; i18n?: { vars?: { preview?: unknown } } } | null;
      const named = v?.messageId ?? v?.actions?.find(a => a.replyTo)?.replyTo;
      if (named) return named === message.id;
      return threads.includes(v?.link ?? '') && v?.i18n?.vars?.preview === preview && Math.abs(Date.parse(r.createdAt) - arrived) < SAME_ARRIVAL_MS;
    })
    .map(r => ({ ownerGaii: owner, key: r.key }));
  return refs.length ? storage.bulkDeleteMemory(refs) : 0;
}

/**
 * Remove the owner's copy of one message. True when a message was there and is now gone.
 *
 * The files go only when this message's arrival copied them here (`mode: 'duplicate'`, under the
 * message's own key prefix): a file the owner sent is their own file and stays.
 *
 * The `messages` change is emitted here rather than by each caller, so a surface cannot delete a
 * message and leave every open page still showing it.
 */
export async function deleteOwnerMessage(
  deps: { storage: Storage; config: AimeatConfig },
  auth: ActingPrincipal,
  id: string,
): Promise<boolean> {
  const { storage, config } = deps;
  const owner = ownerMailbox(auth, config.nodeId);
  const message = await storage.getDirectMessage(id, owner);
  const gone = await storage.deleteDirectMessage(id, owner);
  if (!gone) return false;
  emitChange('messages', owner);
  // The message's content risk marks go with it (content-risk/risk-keys.ts).
  await dropPersonRiskEntry(storage, owner, `dm:${id}`);
  if (message) {
    if (await removeNoticesOf(storage, owner, message)) emitChange('notifications', owner);
    const prefix = `dm/${message.conversationId}/${message.id}/`;
    for (const att of message.attachments ?? []) {
      if (att.mode === 'duplicate' && att.localKey?.startsWith(prefix)) await removeStorageFile({ storage, config }, owner, att.localKey);
    }
  }
  // Reactions belong to the message, not to a mailbox: they stay while somebody here still has a copy.
  if (!(await storage.listDirectMessageCopies(id)).length) await storage.deleteReactionsOfMessage(id);
  return true;
}
