/**
 * @file test/unit/federation-heartbeat-identity.test.ts
 * @description The outbound heartbeat counts an answer as the peer alive only when the answer is from
 *   that peer. A peer's address can come to serve a different node (the node rebuilt under a new id
 *   and key), and the ping route answers 200 to any caller, so a 2xx alone kept the old peer `active`
 *   with a fresh last_seen while nothing could be delivered to it. Red on the code before the fix:
 *   the answer naming another node left the peer active, its failure count at zero.
 * @version-history
 *   v1.0.0 — 2026-12-16 — Initial.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

let answerNodeId: string | undefined;
vi.mock('../../src/utils/peer-fetch.js', () => ({
    peerFetch: vi.fn(async () => ({
        ok: true, status: 200, headers: new Headers(), text: '',
        json: { ok: true, data: answerNodeId === undefined ? { pong: true } : { pong: true, node_id: answerNodeId } },
    })),
}));

import { runHeartbeatCycle, type PeerInfo } from '../../src/services/federation.js';
import type { AimeatConfig } from '../../src/config.js';
import type { Storage } from '../../src/storage/interface.js';

const config = {
    nodeId: 'aimeat-unit-home',
    federationTimeoutMs: 1000,
    federationAvailabilityWindowDays: 30,
    federationAvailabilityPermanentThreshold: 0.5,
    federationAvailabilityMinSamples: 10,
} as unknown as AimeatConfig;

const saved: PeerInfo[] = [];
const storage = {
    getNodeKey: async () => null,
    listAgents: async () => [],
    listActions: async () => [],
    listCsms: async () => [],
    saveFederationPeer: async (p: PeerInfo) => { saved.push({ ...p }); },
    deleteFederationPeer: async () => undefined,
} as unknown as Storage;

function peer(nodeId: string): PeerInfo {
    return {
        nodeId, url: `https://${nodeId}.example`, status: 'active', publicKey: 'k',
        lastSeen: '2026-01-01T00:00:00.000Z', addedAt: '2026-01-01T00:00:00.000Z',
    } as unknown as PeerInfo;
}

async function beat(p: PeerInfo, times = 1): Promise<PeerInfo> {
    const peers = new Map([[p.nodeId, p]]);
    for (let i = 0; i < times; i++) await runHeartbeatCycle(config, storage, peers, undefined, { everyPeer: true });
    return p;
}

describe('the heartbeat counts an answer only from the peer it was sent to', () => {
    beforeEach(() => { saved.length = 0; });

    it('an answer naming the peer keeps it active and refreshes last_seen', async () => {
        answerNodeId = 'aimeat-unit-same';
        const p = await beat(peer('aimeat-unit-same'));
        expect(p.status).toBe('active');
        expect(p.lastSeen).not.toBe('2026-01-01T00:00:00.000Z');
    });

    it('an answer naming another node is a failed heartbeat: last_seen stays, three of them degrade the peer', async () => {
        answerNodeId = 'aimeat-unit-rebuilt';
        const p = await beat(peer('aimeat-unit-old'), 3);
        expect(p.lastSeen).toBe('2026-01-01T00:00:00.000Z');
        expect(p.status).toBe('degraded');
    });

    it('an answer that names no node (an older peer) is still taken as the peer alive', async () => {
        answerNodeId = undefined;
        const p = await beat(peer('aimeat-unit-older'));
        expect(p.status).toBe('active');
        expect(p.lastSeen).not.toBe('2026-01-01T00:00:00.000Z');
    });
});
