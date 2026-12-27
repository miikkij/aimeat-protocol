/**
 * @file src/services/message/attachment-grant.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The origin node's authority over its own storage when another node asks for the bytes
 *   of a file attached to a direct message: the sender's own outbound copy of that message, addressed
 *   to a recipient on the asking node, attaches this file, the file is the version that was sent, and
 *   its classification lets it leave; then a download link for five minutes.
 *
 *   Moved here unchanged from routes/federation-sync/messaging.ts (2026-12-15), so a direct peer's
 *   grant (POST /v1/federation/storage/grant) and a network member's (POST
 *   /v1/federation/network-storage/grant, federation phase 5.1, V6) run one check. The caller has
 *   verified which node asks (`sourceNode`); nothing here reads a request.
 * @structure grantAttachment()
 * @version-history
 *   2026-12-24 — A home computer's download address is the one the AIMEAT it joined reaches it at.
 *   v1.0.0 — 2026-12-15 — Moved from routes/federation-sync/messaging.ts unchanged (federation phase 5.1).
 */
import type { AimeatConfig } from '../../config.js';
import type { Storage } from '../../storage/interface.js';
import { success, error } from '../../middleware/envelope.js';
import { logger } from '../../utils/logger.js';
import { parseGaiiLoose } from '../../utils/gaii.js';
import { deliveryTargetFor } from '../../utils/messaging.js';
import { federationBaseUrl } from '../../utils/home-route.js';
import { generateDownloadToken } from '../stored-files/download-token.js';
import { sameAccount, isSentVersion, FILE_CHANGED_REASON } from '../message-attachments/duplication.js';
import { systemReader } from '../classification/reader.js';
import { fileTarget } from '../classification/labels.js';

/** Grant node `sourceNode` a download of one attached file, or answer why not. */
export async function grantAttachment(
    deps: { config: AimeatConfig; storage: Storage },
    input: { sourceNode: string; messageId: string; storageKey: string; ownerGhii: string; recipientGhii: string },
): Promise<{ status: number; body: unknown }> {
    const { config, storage } = deps;
    const { sourceNode, messageId, storageKey, ownerGhii, recipientGhii } = input;
    // Authority check: this node must hold the SENDER's own outbound copy of that message,
    // addressed to a recipient on the requesting node, and that copy must attach this storage key
    // as a file of this node held by the sender's account. Any copy found under owner_ghii was
    // taken as proof until 2026-10-22, so a peer that had delivered an inbound message naming a
    // local person's own key was granted that person's private file (secaudit 2026-10 wave 3,
    // v81). The inbound copy is the recipient's mailbox row and proves nothing about what was sent.
    const sender = String(ownerGhii);
    let msg: Awaited<ReturnType<typeof storage.getDirectMessage>> = null;
    // A 1:1 send keeps the sender's copy under the sender itself (an agent's under the agent); a
    // group thread keeps it in the sender's mailbox (deliveryTargetFor).
    for (const mailbox of new Set([sender, deliveryTargetFor(sender)])) {
        const copy = await storage.getDirectMessage(String(messageId), mailbox);
        if (copy && copy.direction === 'outbound' && copy.origin === 'local'
            && copy.originNodeId === config.nodeId && sameAccount(copy.senderGhii, sender)) { msg = copy; break; }
    }
    if (!msg || msg.recipientGhii !== recipientGhii || sourceNode === config.nodeId || parseGaiiLoose(String(recipientGhii)).node !== sourceNode) {
        return { status: 403, body: error(config.nodeId, 'FORBIDDEN', 'No matching message for this grant') };
    }
    const sentBy = msg.senderGhii;
    const att = msg.attachments?.find(a => a.storageKey === storageKey
        && a.originNodeId === config.nodeId && sameAccount(a.ownerGhii, sentBy));
    if (!att) {
        return { status: 403, body: error(config.nodeId, 'FORBIDDEN', 'Attachment not part of this message') };
    }
    // The file is read from the identity that HOLDS it, as the send recorded it: the sending agent
    // for aimeat_dm_send_as_owner, which answered 404 here while the owner's name was read.
    const holder = att.ownerGhii;
    const file = await storage.getStorageFile(holder, storageKey);
    // Only the version that was sent (secaudit 2026-10 wave 3, v82): a file written under the key
    // after the send, or a stamped version that is gone, is refused for good, so a repeated grant
    // can only return the bytes the recipient was sent.
    if (file ? !isSentVersion(file, att, msg.createdAt) : !!att.version) {
        return { status: 409, body: error(config.nodeId, 'FILE_CHANGED', FILE_CHANGED_REASON) };
    }
    if (!file) {
        return { status: 404, body: error(config.nodeId, 'NOT_FOUND', 'Attachment file not found') };
    }
    // The download token lets the peer pull the bytes, so the file passes leave() before one is
    // minted. Federation has no caller of this node behind it: the node's own reader (TARGET-082).
    const { left } = await systemReader({ storage, config }, holder)
        .leave([storageKey], k => fileTarget(holder, k, file.workspaceRef), { kind: 'federation', peer: sourceNode });
    if (left.length) {
        logger.info('storage grant refused: the attachment is classified', { peer: sourceNode, key: storageKey, label: left[0]!.label });
        return { status: 403, body: error(config.nodeId, 'CLASSIFIED', `The attachment is ${left[0]!.reason}, so no download is granted.`) };
    }

    const token = await generateDownloadToken(
        { sub: holder, key: storageKey, mimeType: file.mimeType, size: file.size, version: file.createdAt },
        300,
    );
    return { status: 200, body: success(config.nodeId, {
        // A home computer names the address the AIMEAT it joined reaches it at (utils/home-route.ts).
        download_url: `${federationBaseUrl(config, sourceNode)}/v1/download/${token}`,
        expires_in_seconds: 300,
    }) };
}
