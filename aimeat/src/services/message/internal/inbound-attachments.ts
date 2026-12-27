/**
 * @file src/services/message/internal/inbound-attachments.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The re-stamping of an inbound federated message's attachment descriptors, so the bytes
 *   can only be the sender's on the node that sent them. Extracted from messaging.ts (max-file-lines).
 * @structure normalizeInboundAttachments
 * @usage const attachments = normalizeInboundAttachments(body.attachments, senderGhii, sourceNode);
 * @version-history
 *   v1.0.3 — 2026-12-25 — `expired` is not taken from the sending node either (security review portion 59,
 *     F-a0c4099268).
 *   v1.0.2 — 2026-12-22 — An inbound attachment is always a reference: `mode` and `localKey` are set by the
 *     copy made here (security review portion 32, F-8ba736d6ee).
 *   v1.0.1 — 2026-12-15 — Moved from routes/federation-sync/ unchanged, beside the intake that uses it (services/message/federated-intake.ts).
 *   v1.0.0 — 2026-10-27 — Extracted from routes/federation-sync/messaging.ts (max-file-lines), unchanged.
 */
import type { DirectMessageAttachment } from '../../../storage/interface.js';

/**
 * An inbound attachment descriptor says which storage the bytes come from, so those two fields are
 * the peer's claim about somebody else's disk and are re-stamped rather than believed: the bytes
 * can only be the SENDER's, on the node that sent them. mapMessageAttachments() does the identical
 * thing to a client's claim on the way out, for the same reason.
 *
 * Believing them let a peer set originNodeId to THIS node and ownerGhii to a local owner, which
 * sends the duplicator down its same-node branch (services/message-attachments/duplication.ts:45) to read
 * that owner's private file and write the bytes into the recipient's own storage.
 */
export function normalizeInboundAttachments(
    attachments: DirectMessageAttachment[] | undefined | null,
    senderGhii: string,
    sourceNode: string,
): DirectMessageAttachment[] | undefined {
    if (!attachments?.length) return undefined;
    // `mode` and `localKey` say that THIS node copied the bytes, and under which key in the recipient's
    // own storage. Only the copy made here may say so (message-attachments/duplication.ts), never the peer.
    // `expired` says that this node stopped trying to copy it, so it is this node's to say as well.
    return attachments.map(({ localKey: _claimed, expired: _ended, ...a }) => ({ ...a, mode: 'reference', ownerGhii: senderGhii, originNodeId: sourceNode }));
}
