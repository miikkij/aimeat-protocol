/**
 * @file message-attachments/duplication.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Duplicates a direct message's media attachments into the recipient's own storage so
 *   the recipient co-owns their copy (DECISION #3: always duplicate). Same-node attachments are
 *   copied directly; cross-node attachments are pulled from the origin via the signed federation
 *   storage grant (DECISION #5). Respects the recipient's storage quota (DECISION #10): if a
 *   duplication would exceed quota the attachment stays a `reference` and the recipient is notified.
 * @structure
 *   - duplicateMessageAttachments(ctx, recipientGhii, message) → { attachments, changed }
 *   - requestStorageGrant(ctx, message, attachment) — recipient→origin signed grant + download
 * @usage import { duplicateMessageAttachments } from './duplication.js';
 * @version-history
 *   2026-12-26 — A copy is kept only while the message is still the recipient's (keepCopy): the file
 *     can take long to arrive, and the account can be erased meanwhile (security review portion 65).
 *   2026-12-25 — storeAttachmentOutcome: a copy attempt writes its own fields on the message as it is stored
 *     then, so a transcript written meanwhile stays (security review portion 59, coherence C5). Only
 *     `expired: true` ends a file (F-a0c4099268).
 *   2026-12-24 — The grant and the download reach a home computer (safeFetch `toPeer`).
 *   2026-12-22 — A received file takes its room as it is stored (services/quota/room.ts).
 *   v1.9.0 -- 2026-12-15 -- An attachment of a message that came through a network's hub is granted by the sender's node to a member of that network (federation/network/relay-attachments.ts; phase 5.1, V6); the download is one function for both ways.
 *   v1.8.0 -- 2026-12-03 -- The grant request carries the ML-DSA-65 request signature (auth/pq-request.ts).
 *   v1.7.0 -- 2026-11-15 -- The storage-full notice opens the conversation the file came in (wish-ilmoitus-vie-jonnekin-ja-sen-tekstin-voi-kopioida).
 *   v1.6.1 -- 2026-11-14 -- notify() passes i18n so the notification is written in its recipient's
 *     language (notiftext.direct_message_attachment_quota, _changed, _expired).
 *   v1.6.0 -- 2026-10-22 -- A copy is made only of the file version the message sent (isSentVersion:
 *     the stamped version, or for an older attachment a file not written after the send), on the
 *     same-node read, the own-agents fallback and the cross-node pull; a changed or removed file ends
 *     the attachment as expired and the recipient is told to ask for it again (origin answers 409
 *     FILE_CHANGED). sameAccount is exported for the storage grant route (secaudit 2026-10 wave 3, v81, v82).
 *   v1.5.1 -- 2026-10-10 -- A file found under the sender's agent passes leave() with that file's
 *     workspace binding; it was checked with none, so an organism's label never applied (secaudit 2026-10-10 I9).
 *   v1.5.0 -- 2026-10-06 -- The storage grant request names the peer it is for (audienceProof; secaudit 2026-10 follow-up, A7).
 *   v1.4.1 -- 2026-10-05 -- The file's workspace binding goes to fileTarget (secaudit 2026-10, DATA-4).
 *   v1.4.0 -- 2026-10-01 -- No storage-grant request to a peer whose messaging is off, or that is not
 *     active or degraded (peerTakesMessages in message-delivery.ts; the peer-registration incident,
 *     finding F).
 *   v1.3.0 -- 2026-09-29 -- A same-node copy passes the classification leave() (external, to the
 *     recipient) before the bytes are copied; a classified attachment is not copied, is marked
 *     expired so the sweep stops retrying it, and is logged with the reason (TARGET-082 V4).
 *   v1.2.3 -- 2026-09-26 -- readFromOwnAgents takes the account name from localAccountName
 *     (utils/gaii.ts), which keeps an identity of another node whole, so it never names the local
 *     namesake (secaudit 2026-09, F-1).
 *   v1.2.2 -- 2026-09-26 -- A cross-node copy reads the peer's download up to the size the
 *     attachment declares, and its grant answer up to 64 KB, with the ceiling holding while the bytes
 *     arrive (utils/read-capped.ts) (secaudit 2026-09, N3).
 *   v1.2.1 -- 2026-09-08 -- A same-node file the named principal does not have is looked for under
 *     that account's own agents, so messages written before the send-side fix heal on the next sweep
 *     rather than expiring unread.
 *   v1.2.0 -- 2026-09-08 -- The sender's ACCOUNT, not the sender's exact principal. A file an agent
 *     uploaded and then sent as its owner was refused here, silently, and the attachment sat as
 *     `reference` reading "attachment pending" until it expired. Owner and node are both compared,
 *     because a bare owner name is not unique across nodes.
 *   v1.1.0 -- 2026-08-15 -- The bytes are read from the SENDER's storage or from nobody's. A
 *     descriptor naming a third party is refused before the same-node read, which is what an
 *     inbound federated message could use to have this node open a local owner's private file.
 *     E2E test-quality audit finding A27.
 *   v1.0.0 -- 2026-06-16 -- Initial creation for user-to-user messaging (layer 4: attachments).
 */

import type { AimeatConfig } from '../../config.js';
import type { Storage, DirectMessageRecord, DirectMessageAttachment, StorageFileRecord } from '../../storage/interface.js';
import type { PeerInfo } from '../federation.js';
import { sign } from '../../auth/keypair.js';
import { audienceProof } from '../signed-node-request.js';
import { checkStorageQuota } from '../quota/quota.js';
import { fileRoom, reserveRoom } from '../quota/room.js';
import { notify } from '../notify.js';
import { logger } from '../../utils/logger.js';
import { parseGaiiLoose, localAccountName, localAccountOf } from '../../utils/gaii.js';
import { safeFetch } from '../../utils/url-validator.js';
import { pqRequestHeaders } from '../../auth/pq-request.js';
import { peerTakesMessages } from '../federation-record/peer-gate.js';
import { memberGrantUrl } from '../federation/network/relay-attachments.js';
import { readBodyCapped } from '../../utils/read-capped.js';
import { systemReader } from '../classification/reader.js';
import { fileTarget } from '../classification/labels.js';

/** The most a peer's grant answer may be: a few hundred bytes of JSON that name one download URL. */
const MAX_GRANT_ANSWER_BYTES = 64 * 1024;

export interface AttachmentCtx {
  config: AimeatConfig;
  storage: Storage;
  peers: Map<string, PeerInfo>;
}

function peerForNode(peers: Map<string, PeerInfo>, nodeId: string): PeerInfo | undefined {
  return [...peers.values()].find(p => p.nodeId === nodeId);
}

/**
 * Do these two identities belong to the same person on the same node? `alice@n`, `bot#alice@n` and
 * `eco:app#alice@n` do; `alice@n` and `alice@other-node` do not, which is why the node is compared
 * as well as the owner (isSameOwner alone reads only the name, and a name is not unique across
 * nodes).
 */
export function sameAccount(a: string, b: string): boolean {
  const x = parseGaiiLoose(a), y = parseGaiiLoose(b);
  return x.owner === y.owner && x.node === y.node;
}

/** What the recipient is told when the file under the key is no longer the one that was sent. */
export const FILE_CHANGED_REASON = 'The sender changed or removed this file after sending it. Ask them to send it again.';

/**
 * Is this stored file the version the message sent? An attachment stamped at the send names that
 * version exactly (its createdAt then). One stored before the stamp existed is bound to the message's
 * own time instead: every write under a key gives the file a new createdAt, so a file not written
 * after the send is the file that was sent, and an unchanged older attachment keeps working.
 * `messageCreatedAt` is always this node's own copy of the message, never a peer's word.
 */
export function isSentVersion(file: { createdAt: string }, att: Pick<DirectMessageAttachment, 'version'>, messageCreatedAt: string): boolean {
  if (att.version) return file.createdAt === att.version;
  const fileAt = new Date(file.createdAt).getTime();
  const sentAt = new Date(messageCreatedAt).getTime();
  return Number.isFinite(fileAt) && Number.isFinite(sentAt) && fileAt <= sentAt;
}

/** Bytes of a file that is not the one that was sent: ended, not retried, with the reason. */
type Changed = { changed: string };

/** Recipient-side storage key for a duplicated attachment. */
function localKeyFor(message: DirectMessageRecord, att: DirectMessageAttachment): string {
  return `dm/${message.conversationId}/${message.id}/${att.id}`;
}

/**
 * Pull the raw bytes for an attachment. Same-node: read the origin owner's storage directly.
 * Cross-node: request a signed download grant from the origin node, then fetch the bytes.
 */
async function fetchAttachmentBytes(
  ctx: AttachmentCtx, message: DirectMessageRecord, att: DirectMessageAttachment,
): Promise<Buffer | { classified: string } | Changed | null> {
  // The only storage an attachment may be read from is the SENDER's ACCOUNT. The descriptor names an
  // owner and a key, and on an inbound federated message that name came off the wire, so reading it
  // unchecked turns "here is my photo" into "open this local owner's private file for me". The
  // intake normalizes both fields (routes/federation-sync/messaging.ts); this is the same rule at
  // the door that does the reading, so a second intake path cannot reopen it.
  //
  // The account, not the exact principal: `aimeat_dm_send_as_owner` sends AS the human while the
  // AGENT holds the file, and the two are one account by construction (the tool derives the owner
  // from the agent's own session, so an agent can only ever speak for its own owner). Requiring an
  // exact match refused those reads, and refusing was invisible: the attachment simply stayed
  // `reference` and read "attachment pending" until it expired a week later.
  if (!sameAccount(att.ownerGhii, message.senderGhii)) {
    logger.warn('attachment duplication: descriptor names a third party, refused', {
      messageId: message.id, attachmentId: att.id, claimedOwner: att.ownerGhii, sender: message.senderGhii,
    });
    return null;
  }
  if (att.originNodeId === ctx.config.nodeId) {
    const file = await ctx.storage.getStorageFile(att.ownerGhii, att.storageKey);
    // The descriptor named the right account and the wrong principal within it. Sends have pointed
    // at the holder since 2026-09-08, but every message written before that is still sitting in a
    // mailbox with the owner's name on a file its agent uploaded, and the sweep would retry it every
    // minute until it expired. The same account's own agents are searched once, so those messages
    // heal on the next sweep instead of needing the sender to send them again.
    //
    // Whichever principal holds it, the file must be the version the message sent (secaudit 2026-10
    // wave 3, v82): a file written under the key after the send is not copied, so bytes the sender
    // never attached never reach the recipient.
    if (file && !isSentVersion(file, att, message.createdAt)) {
      logger.warn('attachment duplication: the file changed after the send, not copied', { messageId: message.id, attachmentId: att.id, key: att.storageKey });
      return { changed: FILE_CHANGED_REASON };
    }
    const held = file ? { holder: att.ownerGhii, data: file.data, workspaceRef: file.workspaceRef } : await readFromOwnAgents(ctx, att, message.createdAt);
    if (!held) {
      // A stamped version that is gone can never come back: any later write is a new version.
      return att.version ? { changed: FILE_CHANGED_REASON } : null;
    }
    // The copy goes to another account, so the sender's file passes leave() first (TARGET-082). A
    // cross-node copy is checked by the origin node when it mints the grant (federation-sync/messaging.ts).
    // The workspace binding is the HOLDER's file's, whichever principal held it: a file found under an
    // agent and checked without its binding was classified under the agent's own scope, so an
    // organism's "may not leave" label never applied to it (secaudit 2026-10-10 I9).
    const { left } = await systemReader(ctx, held.holder)
      .leave([held], h => fileTarget(h.holder, att.storageKey, h.workspaceRef), { kind: 'external', to: message.recipientGhii });
    if (left.length) {
      logger.warn('attachment duplication: classified, not copied', {
        messageId: message.id, attachmentId: att.id, key: att.storageKey, label: left[0]!.label, reason: left[0]!.reason,
      });
      return { classified: left[0]!.reason };
    }
    return held.data;
  }
  return pullFromOrigin(ctx, message, att);
}

/** The sender account's own agents, searched for a file the named principal does not have. The
 *  found file's workspace binding comes back with it, for the classification check. */
async function readFromOwnAgents(ctx: AttachmentCtx, att: DirectMessageAttachment, messageCreatedAt: string): Promise<{ holder: string; data: Buffer; workspaceRef?: string } | null> {
  const owner = localAccountName(att.ownerGhii);
  const agents = await ctx.storage.getAgentsByOwner(owner).catch(err => {
    logger.warn('attachment duplication: agent lookup failed', { error: String(err), owner });
    return [];
  });
  for (const agent of agents) {
    if (!agent.gaii || agent.gaii === att.ownerGhii) continue;
    const file = await ctx.storage.getStorageFile(agent.gaii, att.storageKey);
    // Only the version the message sent: an agent's file written under the same key after the send
    // is another file, not this attachment.
    if (file && isSentVersion(file, att, messageCreatedAt)) {
      logger.info('attachment duplication: found under the account\'s own agent', { key: att.storageKey, holder: agent.gaii });
      return { holder: agent.gaii, data: file.data, workspaceRef: file.workspaceRef };
    }
  }
  return null;
}

/** Recipient→origin: signed storage grant, then download the bytes from the returned URL. */
export async function requestStorageGrant(ctx: AttachmentCtx, message: DirectMessageRecord, att: DirectMessageAttachment): Promise<Buffer | null> {
  const got = await pullFromOrigin(ctx, message, att);
  return Buffer.isBuffer(got) ? got : null;
}

/**
 * requestStorageGrant, plus the one answer that ends the attachment: the origin's 409 FILE_CHANGED,
 * which says the file under the key is no longer the version that was sent, so no retry can ever
 * succeed. Every other refusal stays retryable, as before.
 */
async function pullFromOrigin(ctx: AttachmentCtx, message: DirectMessageRecord, att: DirectMessageAttachment): Promise<Buffer | Changed | null> {
  const peer = peerForNode(ctx.peers, att.originNodeId);
  if (!peer) {
    // No direct link: the message came through a network's hub, and the sender's node grants the
    // download to a member of that network (services/federation/network/relay-attachments.ts; phase 5.1, V6).
    const granted = await memberGrantUrl(ctx, message, att);
    if (!granted) return null;
    if ('changed' in granted) return { changed: FILE_CHANGED_REASON };
    return downloadGranted(ctx, att, granted.url);
  }
  if (!peer.url || !peerTakesMessages(peer)) return null;
  const nodeKey = await ctx.storage.getNodeKey();
  if (!nodeKey) return null;

  // Key order MUST match the grant endpoint's verification payload.
  const payload = {
    source_node: ctx.config.nodeId,
    message_id: message.id,
    conversation_id: message.conversationId,
    storage_key: att.storageKey,
    owner_ghii: att.ownerGhii,
    recipient_ghii: message.recipientGhii,
    timestamp: new Date().toISOString(),
  };
  try {
    const signed = JSON.stringify(payload);
    const signature = await sign(nodeKey.privateKey, signed);
    // The node it is for, with a second signature a peer on an older version ignores (A7).
    const audience = await audienceProof(nodeKey.privateKey, signed, peer.nodeId);
    // safeFetch validates + re-validates every redirect hop. The grant POST targets the peer-registry
    // URL; the download targets a URL the PEER returns in its JSON response (fully peer-controlled) —
    // safeFetch stops a malicious/compromised peer from pointing it at an internal/metadata address.
    const grantUrl = `${peer.url}/v1/federation/storage/grant`;
    const grantBody = JSON.stringify({ ...payload, signature, ...audience });
    const resp = await safeFetch(grantUrl, {
      method: 'POST',
      // The ML-DSA-65 half over the whole request, as peerFetch adds it (auth/pq-request.ts).
      headers: { 'Content-Type': 'application/json', 'x-source-node': ctx.config.nodeId, ...pqRequestHeaders(grantUrl, { method: 'POST', body: grantBody }) },
      body: grantBody,
      signal: AbortSignal.timeout(ctx.config.federationTimeoutMs),
      toPeer: true,
    });
    if (resp.status === 409) {
      const refusal = await readBodyCapped(resp, MAX_GRANT_ANSWER_BYTES);
      let code: unknown;
      try {
        code = (JSON.parse(refusal?.toString('utf8') ?? '{}') as { error?: { code?: unknown } })?.error?.code;
      } catch (err) {
        logger.warn('attachment duplication: the origin\'s 409 answer is not JSON, kept for a retry', { node: att.originNodeId, error: String(err) });
      }
      if (code === 'FILE_CHANGED') {
        logger.info('attachment duplication: the origin says the file changed after the send', { node: att.originNodeId, attachmentId: att.id });
        return { changed: FILE_CHANGED_REASON };
      }
      return null;
    }
    if (!resp.ok) return null;
    // Both answers are the PEER's, so both are read with a ceiling that holds while they arrive
    // (utils/read-capped.ts): a peer's Content-Length is its own word, and may be missing or false.
    const grant = await readBodyCapped(resp, MAX_GRANT_ANSWER_BYTES);
    if (!grant) return null;
    const data = JSON.parse(grant.toString('utf8')) as { data?: { download_url?: string } };
    const url = data?.data?.download_url;
    if (!url) return null;
    return await downloadGranted(ctx, att, url);
  } catch (err) {
    logger.warn('storage grant/download failed', { error: err instanceof Error ? err.message : String(err), node: att.originNodeId });
    return null;
  }
}

/** The bytes at a download address the origin granted, read up to the attachment's declared size. */
async function downloadGranted(ctx: AttachmentCtx, att: DirectMessageAttachment, url: string): Promise<Buffer | null> {
  try {
    // safeFetch: the address is the origin's word, so every hop is checked against private addresses.
    const dl = await safeFetch(url, { signal: AbortSignal.timeout(ctx.config.federationTimeoutMs), toPeer: true });
    if (!dl.ok) return null;
    // The bytes are read up to the size the attachment declares, which is the size the recipient's
    // quota was checked against, and not one chunk further. A size the descriptor does not state as
    // a number reads nothing.
    const declared = typeof att.size === 'number' && Number.isFinite(att.size) && att.size >= 0 ? att.size : 0;
    const bytes = await readBodyCapped(dl, declared);
    if (!bytes) {
      logger.warn('attachment duplication: the peer sent more than the attachment declares, nothing copied', {
        node: att.originNodeId, attachmentId: att.id, declared,
      });
      return null;
    }
    return bytes;
  } catch (err) {
    logger.warn('attachment duplication: the download failed', { error: err instanceof Error ? err.message : String(err), node: att.originNodeId });
    return null;
  }
}

/**
 * Store one fetched file, and remove it again when the message it came with is no longer in the
 * recipient's mailbox: the erasure of the account removed the message, or the recipient deleted it. An
 * erased name is released for reuse, so a file left there would belong to the next holder of the name.
 * The question waits for an erasure in progress (storage/account-hold.ts), and an erasure that starts
 * after it finds the file. The bytes are stored before it, outside the hold: they can go to an object
 * store, and on SQLite a write inside the hold stops every other write of the node.
 */
async function keepCopy(storage: Storage, recipientGhii: string, messageId: string, file: StorageFileRecord): Promise<boolean> {
  await storage.createStorageFile(file);
  const account = localAccountOf(recipientGhii);
  const kept = await storage.withAccounts(account ? [account] : [], async () => !!await storage.getDirectMessage(messageId, recipientGhii));
  if (!kept) await storage.deleteStorageFile(recipientGhii, file.key);
  return kept;
}

/**
 * Duplicate every not-yet-duplicated attachment of `message` into `recipientGhii`'s storage. Returns
 * the (possibly) updated attachment descriptors and whether anything changed. Attachments that can't
 * be duplicated yet (over quota, or bytes unavailable) stay `reference` and are retried later.
 */
export async function duplicateMessageAttachments(
  ctx: AttachmentCtx,
  recipientGhii: string,
  message: DirectMessageRecord,
): Promise<{ attachments: DirectMessageAttachment[]; changed: boolean }> {
  const atts = message.attachments;
  if (!atts || atts.length === 0) return { attachments: atts ?? [], changed: false };

  let changed = false;
  let quotaNotified = false;
  let changedNotified = false;
  const result: DirectMessageAttachment[] = [];

  for (const att of atts) {
    if (att.mode === 'duplicate' && att.localKey) { result.push(att); continue; }
    if (att.expired === true) { result.push(att); continue; }   // terminal — never retried

    const quota = await checkStorageQuota(ctx.config, ctx.storage, recipientGhii, att.size);
    if (!quota.allowed) {
      // Over quota — keep as reference; the message text is already delivered. Notify once.
      result.push({ ...att, mode: 'reference' });
      if (!quotaNotified) {
        quotaNotified = true;
        await notify(ctx.storage, recipientGhii, {
          type: 'direct_message_attachment_quota',
          title: 'Attachment held — storage full',
          body: `Free up space to receive: ${att.name ?? att.storageKey}`,
          // The conversation the held file came in, as the other attachment notices below.
          link: message.conversationId ? `/v1/profile#inbox/${message.conversationId}` : '/v1/profile#inbox',
          i18n: { key: 'direct_message_attachment_quota', vars: { file: att.name ?? att.storageKey } },
        });
      }
      continue;
    }

    const bytes = await fetchAttachmentBytes(ctx, message, att);
    if (!bytes) { result.push({ ...att, mode: 'reference' }); continue; }
    // Changed after the send: ended now, and the recipient is told what to do, once per message.
    if (!Buffer.isBuffer(bytes) && 'changed' in bytes) {
      result.push({ ...att, mode: 'reference', expired: true });
      changed = true;
      if (!changedNotified) {
        changedNotified = true;
        await notify(ctx.storage, recipientGhii, {
          type: 'direct_message_attachment_expired',
          title: 'An attachment was not received',
          body: `${att.name ?? att.storageKey}: ${bytes.changed}`,
          link: `/v1/profile#inbox/${message.conversationId}`,
          i18n: { key: 'direct_message_attachment_changed', vars: { file: att.name ?? att.storageKey } },
        });
      }
      continue;
    }
    // Classified: never copied, so it is ended now rather than retried until it expires. The
    // recipient sees the attachment as expired, and the log above names the key and the reason.
    if (!Buffer.isBuffer(bytes)) { result.push({ ...att, mode: 'reference', expired: true }); changed = true; continue; }

    const localKey = localKeyFor(message, att);
    // The room is taken for the bytes as they came, which other files may have filled meanwhile. With
    // none left the file stays a reference, and the sweep tries it again.
    const room = await reserveRoom(ctx, fileRoom(ctx, recipientGhii, quota.addedBytes === 0 ? 0 : bytes.length,
      others => checkStorageQuota(ctx.config, ctx.storage, recipientGhii, bytes.length, undefined, undefined, others)));
    if (!room.ok) { result.push({ ...att, mode: 'reference' }); continue; }
    const kept = await keepCopy(ctx.storage, recipientGhii, message.id, {
      key: localKey,
      ownerGaii: recipientGhii,
      visibility: 'private',
      mimeType: att.mime,
      size: bytes.length,
      data: bytes,
      tags: ['dm-attachment'],
      createdAt: new Date().toISOString(),
    }).finally(room.release);
    // The message went while its files were fetched: there is nothing left to copy them for.
    if (!kept) return { attachments: atts, changed: false };
    result.push({ ...att, mode: 'duplicate', localKey });
    changed = true;
  }

  return { attachments: result, changed };
}

/**
 * Store what a copy attempt came to on the message as it is stored NOW. Fetching the files takes time,
 * and the message can change meanwhile: a transcript is written on it, or another attempt copies the
 * same file. So only this attempt's own fields are written, and a copy that exists is never turned
 * back into a reference.
 */
export async function storeAttachmentOutcome(storage: Storage, messageId: string, ownerGhii: string, outcome: DirectMessageAttachment[]): Promise<void> {
  await storage.changeMessageAttachments(messageId, ownerGhii, current => {
    let changed = false;
    const next = current.map((att, i): DirectMessageAttachment => {
      const o = outcome[i]?.id === att.id ? outcome[i] : undefined;
      if (!o || (att.mode === 'duplicate' && att.localKey)) return att;
      if (o.mode === 'duplicate' && o.localKey) {
        changed = true;
        const copied: DirectMessageAttachment = { ...att, mode: 'duplicate', localKey: o.localKey };
        delete copied.expired;
        return copied;
      }
      if (o.expired !== true || att.expired === true) return att;
      changed = true;
      return { ...att, mode: 'reference', expired: true };
    });
    return changed ? next : null;
  });
}

/**
 * Periodic sweep (DECISION #10): re-attempt attachments that are still `reference` (held because the
 * recipient was over quota or the bytes were briefly unavailable), and — once a held attachment is
 * older than the retry TTL — mark it `expired` so it stops retrying. The message text is unaffected;
 * the recipient just sees an "attachment expired" marker. Runs alongside the message retry job.
 * Returns counts for logging. Never throws. `round` is the retry job's round number: every account's
 * messages take turns by it (storage/retry-turns.ts).
 */
export async function sweepReferenceAttachments(ctx: AttachmentCtx, round = 0): Promise<{ retried: number; expired: number }> {
  const ttlMs = ctx.config.messageRetryTtlHours * 3600_000;
  const now = Date.now();
  let retried = 0, expired = 0;

  const msgs = await ctx.storage.listInboundWithAttachments(200, round).catch(err => { logger.warn('sweepReferenceAttachments: continuing after a suppressed failure', { error: String(err) }); return []; });
  for (const m of msgs) {
    const atts = m.attachments || [];
    const held = atts.some(a => a.mode === 'reference' && a.expired !== true);
    if (!held) continue;

    if (now - new Date(m.createdAt).getTime() > ttlMs) {
      const updated = atts.map(a => (a.mode === 'reference' && a.expired !== true) ? { ...a, expired: true } : a);
      await storeAttachmentOutcome(ctx.storage, m.id, m.ownerGhii, updated).catch(err => { logger.warn('sweepReferenceAttachments: continuing after a suppressed failure', { error: String(err) }); });
      expired++;
      await notify(ctx.storage, m.ownerGhii, {
        type: 'direct_message_attachment_expired',
        title: 'An attachment expired',
        body: `An attachment from ${m.senderGhii} could not be received in time and was dropped.`,
        link: `/v1/profile#inbox/${m.conversationId}`,
        i18n: { key: 'direct_message_attachment_expired', vars: { from: m.senderGhii } },
      });
      continue;
    }

    const dup = await duplicateMessageAttachments(ctx, m.ownerGhii, m);
    if (dup.changed) { await storeAttachmentOutcome(ctx.storage, m.id, m.ownerGhii, dup.attachments).catch(err => { logger.warn('sweepReferenceAttachments: continuing after a suppressed failure', { error: String(err) }); }); retried++; }
  }
  return { retried, expired };
}
