/**
 * @file test/unit/federation-phase5-fixes.test.ts
 * @description Findings M1 and M4 of federation phase 5. M1: a message from another node meets the
 *   local send limits and a count per sending node. M4: a sender that passes no peers (the welcome
 *   message, a help question) reaches the peer through the node's live peer map instead of waiting
 *   for the retry job. Both were red on the code before the fix: inbound-limits.ts did not exist, and
 *   deliverDirectMessage with an empty map answered 'queued' without a request.
 * @version-history
 *   v1.0.0 — 2026-12-14 — Initial (federation phase 5.0).
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

const fetched: string[] = [];
vi.mock('../../src/utils/peer-fetch.js', () => ({
    peerFetch: vi.fn(async (url: string) => {
        fetched.push(url);
        return { ok: true, status: 200, json: { ok: true } };
    }),
}));

import { inboundMessageTooLarge, takeInboundMessage, INBOUND_MESSAGE_LIMITS } from '../../src/services/message-record/inbound-limits.js';
import { peerRegistry, livePeersOf } from '../../src/services/peer/registry.js';
import { deliverDirectMessage } from '../../src/services/message-delivery/delivery.js';
import { generateKeyPair } from '../../src/auth/keypair.js';

describe('M1: the limits a message from another node meets', () => {
    it('refuses a body, a subject or an attachment list over the local send limits, and passes one at the limit', () => {
        const L = INBOUND_MESSAGE_LIMITS;
        expect(inboundMessageTooLarge({ body: 'x'.repeat(L.bodyChars) })).toBeNull();
        expect(inboundMessageTooLarge({ body: 'x'.repeat(L.bodyChars + 1) })).toMatch(/body/);
        expect(inboundMessageTooLarge({ subject: 's'.repeat(L.subjectChars + 1) })).toMatch(/subject/);
        expect(inboundMessageTooLarge({ attachments: new Array(L.attachments + 1).fill({}) })).toMatch(/attachments/);
        expect(inboundMessageTooLarge({ body: 'hello', subject: null, attachments: null })).toBeNull();
    });

    it('counts per sending node: one node past its count leaves another node untouched', () => {
        const node = `aimeat-busy-${Date.now()}`;
        for (let i = 0; i < INBOUND_MESSAGE_LIMITS.perNodePerMinute; i++) expect(takeInboundMessage(node).ok).toBe(true);
        const over = takeInboundMessage(node);
        expect(over.ok).toBe(false);
        expect(over.retryAfterSec).toBeGreaterThan(0);
        expect(takeInboundMessage(`aimeat-quiet-${Date.now()}`).ok).toBe(true);
    });
});

describe('M4: a sender with no peers in hand delivers through the live peer map', () => {
    beforeEach(() => { fetched.length = 0; });

    it('files each node\'s live map by its id when the map is made', () => {
        const a = peerRegistry<unknown>('aimeat-unit-a');
        const b = peerRegistry<unknown>('aimeat-unit-b');
        expect(livePeersOf('aimeat-unit-a')).toBe(a);
        expect(livePeersOf('aimeat-unit-b')).toBe(b);
        expect(livePeersOf('aimeat-unit-none')).toBeUndefined();
    });

    it('sends at once when the caller passed an empty map and the node knows the peer', async () => {
        const thisNode = 'aimeat-unit-sender';
        const live = peerRegistry<Record<string, unknown>>(thisNode);
        live.set('p1', { nodeId: 'aimeat-unit-far', url: 'https://far.example', status: 'active', allowMessaging: true, publicKey: 'k' });
        const keys = await generateKeyPair();
        const statuses: string[] = [];
        const storage = {
            getNodeKey: async () => ({ privateKey: keys.privateKey, publicKey: keys.publicKey }),
            updateMessageDeliveryStatus: async (_id: string, status: string) => { statuses.push(status); },
            appendMessageDeliveryLog: async () => undefined,
        };
        const record = {
            id: '00000000-0000-4000-8000-000000000001', conversationId: 'c1', subject: null,
            senderGhii: `alice@${thisNode}`, recipientGhii: 'bob@aimeat-unit-far', body: 'hi', createdAt: new Date().toISOString(),
        };
        const outcome = await deliverDirectMessage(
            { config: { nodeId: thisNode, federationTimeoutMs: 1000 } as never, storage: storage as never, peers: new Map() },
            record as never,
        );
        expect(outcome).toBe('delivered');
        expect(fetched).toEqual(['https://far.example/v1/federation/message']);
        expect(statuses).toEqual(['delivered']);
    });
});
