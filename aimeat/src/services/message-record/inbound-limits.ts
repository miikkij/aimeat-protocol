/**
 * @file src/services/message-record/inbound-limits.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The limits a message from another node meets before it is stored: the same size a
 *   message written on this node may have, and a count per sending node per minute. Until 2026-12-14
 *   only the 5 MB request body limit held a message from a peer, and a peer could send any number
 *   (federation phase 5, finding M1). The hub relay of phase 5 reads the same limits.
 * @structure inboundMessageTooLarge() · takeInboundMessage() · INBOUND_MESSAGE_LIMITS
 * @version-history
 *   2026-12-30 — The id, the conversation id and the subject must be text, and the two ids have a length (security review portion 98).
 *   v1.1.0 — 2026-12-22 — A broadcast from a peer reads the same limits; the body must be text, and an
 *     interactive payload has a ceiling. Either could carry the size the body limit refuses.
 *   2026-12-23 — perPartnerNetworkPerMinute, and a count takes its own limit (security review portion 47).
 *   v1.0.0 — 2026-12-14 — Initial (federation phase 5.0, M1).
 */
import { INPUT_LIMITS } from '../../models/input-limits.js';
import { rateBuckets, type RateTake } from '../rate-buckets.js';

/** The numbers: the size limits are the local send schema's (models/message-schemas.ts). */
export const INBOUND_MESSAGE_LIMITS = {
    bodyChars: 200_000,
    subjectChars: 200,
    attachments: 20,
    /** The interactive payload as JSON: the largest one the local schema accepts, and some for its keys. */
    interactiveChars: 1_100_000,
    /** Messages one sending node may deliver in a minute. */
    perNodePerMinute: 600,
    /** Envelopes one partner network may pass through this hub in a minute, all its members together. */
    perPartnerNetworkPerMinute: 3000,
} as const;

/** What a size check refuses with, or null when the message fits. */
export function inboundMessageTooLarge(message: { id?: unknown; conversationId?: unknown; body?: unknown; subject?: unknown; attachments?: unknown; interactive?: unknown }): string | null {
    const L = INBOUND_MESSAGE_LIMITS;
    // Absent and null are what a node that has no value sends; the intake then makes its own.
    for (const field of ['id', 'conversationId', 'subject'] as const) {
        const value = message[field];
        if (value !== undefined && value !== null && typeof value !== 'string') return `The message ${field} is text.`;
        if (field !== 'subject' && typeof value === 'string' && value.length > INPUT_LIMITS.id) return `The message ${field} is over ${INPUT_LIMITS.id} characters.`;
    }
    if (message.body !== undefined && message.body !== null && typeof message.body !== 'string') return 'The message body is text.';
    if (typeof message.body === 'string' && message.body.length > L.bodyChars) return `The message body is over ${L.bodyChars} characters.`;
    if (typeof message.subject === 'string' && message.subject.length > L.subjectChars) return `The subject is over ${L.subjectChars} characters.`;
    if (Array.isArray(message.attachments) && message.attachments.length > L.attachments) return `A message carries at most ${L.attachments} attachments.`;
    if (message.interactive && JSON.stringify(message.interactive).length > L.interactiveChars) return `The interactive payload is over ${L.interactiveChars} characters.`;
    return null;
}

const perNode = rateBuckets(60_000);

/** Counts one message from `sourceNode` and answers whether it fits in this minute. */
export function takeInboundMessage(sourceNode: string, perMinute: number = INBOUND_MESSAGE_LIMITS.perNodePerMinute): RateTake {
    return perNode(`inbound-message:${sourceNode}`, perMinute);
}
