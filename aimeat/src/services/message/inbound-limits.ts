/**
 * @file src/services/message/inbound-limits.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The limits a message from another node meets before it is stored: the same size a
 *   message written on this node may have, and a count per sending node per minute. Until 2026-12-14
 *   only the 5 MB request body limit held a message from a peer, and a peer could send any number
 *   (federation phase 5, finding M1). The hub relay of phase 5 reads the same limits.
 * @structure inboundMessageTooLarge() · takeInboundMessage() · INBOUND_MESSAGE_LIMITS
 * @version-history
 *   v1.0.0 — 2026-12-14 — Initial (federation phase 5.0, M1).
 */
import { rateBuckets, type RateTake } from '../rate-buckets.js';

/** The numbers: the size limits are the local send schema's (models/message-schemas.ts). */
export const INBOUND_MESSAGE_LIMITS = {
    bodyChars: 200_000,
    subjectChars: 200,
    attachments: 20,
    /** Messages one sending node may deliver in a minute. */
    perNodePerMinute: 600,
} as const;

/** What a size check refuses with, or null when the message fits. */
export function inboundMessageTooLarge(message: { body?: unknown; subject?: unknown; attachments?: unknown }): string | null {
    const L = INBOUND_MESSAGE_LIMITS;
    if (typeof message.body === 'string' && message.body.length > L.bodyChars) return `The message body is over ${L.bodyChars} characters.`;
    if (typeof message.subject === 'string' && message.subject.length > L.subjectChars) return `The subject is over ${L.subjectChars} characters.`;
    if (Array.isArray(message.attachments) && message.attachments.length > L.attachments) return `A message carries at most ${L.attachments} attachments.`;
    return null;
}

const perNode = rateBuckets(60_000);

/** Counts one message from `sourceNode` and answers whether it fits in this minute. */
export function takeInboundMessage(sourceNode: string): RateTake {
    return perNode(`inbound-message:${sourceNode}`, INBOUND_MESSAGE_LIMITS.perNodePerMinute);
}
