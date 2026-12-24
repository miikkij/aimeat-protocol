/**
 * @file test/unit/federation-inbound-shapes.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What this node reads out of a peer's words, in the situations two nodes in an E2E run do
 *   not reach: the hop count an older version sends, a receipt from the node a recipient moved to, and a
 *   message's optional fields one by one. The refusals over HTTP are in e2e-federation-peer-intake.
 * @version-history
 *   v1.0.0 — 2026-12-23 — Initial (security review portion 48).
 */
import { describe, expect, it, vi } from 'vitest';
import { relayHopsLeft, readRouteManifest } from '../../src/services/federation/relay-route.js';
import { applyRemoteReadReceipt } from '../../src/services/message/read-receipt-in.js';
import { readInboundFields } from '../../src/services/message/inbound-fields.js';

const NOW = new Date('2026-12-23T12:00:00.000Z');

describe('the hops a relayed request has left', () => {
    it.each([
        ['nothing said', undefined, undefined, 5],
        ['the header shortens it', '2', undefined, 2],
        ['the body shortens it', undefined, 3, 3],
        ['the header wins over the body', '1', 4, 1],
        ['neither goes past this node\'s maximum', '99', 1000, 5],
        ['a header that is no number is no word', 'NaN', undefined, 5],
        ['an empty header is no word', '', 2, 2],
        ['the end of the walk stays the end', '0', 5, 0],
    ])('%s', (_name, header, asked, left) => {
        expect(relayHopsLeft(header, asked, 5)).toBe(left);
    });

    it('a manifest is read whole or refused', () => {
        const hop = { node_id: 'a', received_at: 't', forwarded_to: null, signature: 's' };
        expect(readRouteManifest(undefined, 'me')).toEqual({ origin: 'me', hops: [] });
        expect(readRouteManifest({ origin: 'x', hops: [hop], tracking_code: 'c' }, 'me')).toEqual({ origin: 'x', hops: [hop], tracking_code: 'c' });
        for (const bad of ['x', 7, {}, { hops: 'x' }, { hops: [null] }, { hops: [{ node_id: 1 }] }, { hops: Array(33).fill(hop) }]) expect(readRouteManifest(bad, 'me')).toBeNull();
    });
});

describe('a read receipt from another node', () => {
    const sent = { direction: 'outbound', status: 'delivered', readAt: null, ownerGhii: 'alice@here', recipientGhii: 'bob@old-home', createdAt: '2026-12-23T10:00:00.000Z' };
    const store = (copy: object, logs: object[] = []) => ({
        listDirectMessageCopies: vi.fn(async () => [copy]), listMessageDeliveryLogs: vi.fn(async () => logs), setMessageReadReceipt: vi.fn(async () => undefined),
    });
    const apply = async (s: ReturnType<typeof store>, from: string, readAt: unknown = '2026-12-23T11:00:00.000Z') => applyRemoteReadReceipt(s as never, from, 'm1', readAt, NOW);

    it('counts from the recipient\'s node, and from the node that took a moved recipient\'s message', async () => {
        const direct = store(sent);
        expect(await apply(direct, 'old-home')).toBe(true);
        expect(direct.setMessageReadReceipt).toHaveBeenCalledWith('m1', '2026-12-23T11:00:00.000Z');
        const moved = store(sent, [{ messageId: 'm1', targetNodeId: 'new-home', status: 'delivered' }]);
        expect(await apply(moved, 'new-home')).toBe(true);
    });

    it('does not count from another node, a node the message was only tried at, or after a read or a refusal', async () => {
        for (const [copy, logs] of [
            [sent, []],
            [sent, [{ messageId: 'm1', targetNodeId: 'other', status: 'failed' }]],
            [sent, [{ messageId: 'm2', targetNodeId: 'other', status: 'delivered' }]],
        ] as Array<[object, object[]]>) {
            const s = store(copy, logs);
            expect(await apply(s, 'other')).toBe(false);
            expect(s.setMessageReadReceipt).not.toHaveBeenCalled();
        }
        for (const copy of [{ ...sent, readAt: '2026-12-23T10:30:00.000Z' }, { ...sent, status: 'undeliverable' }]) {
            const s = store(copy);
            expect(await apply(s, 'old-home')).toBe(false);
            expect(s.setMessageReadReceipt).not.toHaveBeenCalled();
        }
    });

    it.each([
        ['a time ahead of the clock', '2030-01-01T00:00:00.000Z', NOW.toISOString()],
        ['no time', { a: 1 }, NOW.toISOString()],
        ['a time before the message', '2020-01-01T00:00:00.000Z', sent.createdAt],
    ])('%s is brought into range', async (_name, said, stored) => {
        const s = store(sent);
        expect(await apply(s, 'old-home', said)).toBe(true);
        expect(s.setMessageReadReceipt).toHaveBeenCalledWith('m1', stored);
    });
});

describe('the optional fields of a message from another node', () => {
    const from = { sourceNode: 'peer-a', id: 'm1' };
    it('keeps what has its shape', () => {
        const wire = { broadcastId: 'b1', replyToId: 'r1', respondable: false, createdAt: '2026-12-23T11:59:00.000Z' };
        expect(readInboundFields(wire, from, NOW)).toEqual({ ...wire, interactive: undefined });
    });
    it('leaves out what does not, and gives the message its arrival time', () => {
        const wire = { interactive: 'x', broadcastId: { $ne: 1 }, replyToId: 'r'.repeat(129), respondable: 'yes', createdAt: 'tomorrow' };
        expect(readInboundFields(wire, from, NOW)).toEqual({ interactive: undefined, broadcastId: undefined, replyToId: undefined, respondable: undefined, createdAt: NOW.toISOString() });
        expect(readInboundFields({ createdAt: '2099-01-01T00:00:00.000Z' }, from, NOW).createdAt).toBe(NOW.toISOString());
    });
});
