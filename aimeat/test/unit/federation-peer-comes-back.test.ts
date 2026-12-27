/**
 * @file test/unit/federation-peer-comes-back.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A peer that was only down comes back by itself, and its signed messages are taken while
 *   this node still has it marked as down.
 *
 *   The heartbeat asked only active and degraded peers. After ten failed pings both servers held each
 *   other as offline and neither asked again, so a link that was cut for an hour stayed cut after the
 *   network was repaired, also over a restart. And the gate refused a message from a peer marked down
 *   with the answer a stranger gets, which the sending server reads as final.
 * @usage cd aimeat && pnpm exec vitest run test/unit/federation-peer-comes-back.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-23 — Initial (security review portion 47, coherence candidates C1 and C2).
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

let up = true;
const asked: string[] = [];
vi.mock('../../src/utils/peer-fetch.js', () => ({
    peerFetch: vi.fn(async (url: string) => {
        asked.push(new URL(url).hostname.replace('.example', ''));
        return up
            ? { ok: true, status: 200, headers: new Headers(), text: '', json: { ok: true, data: { pong: true } } }
            : { ok: false, message: 'unreachable' };
    }),
}));

import { runHeartbeatCycle, setOnPeerRecovery, type PeerInfo } from '../../src/services/federation.js';
import { gatePeer } from '../../src/services/federation-record/peer-gate.js';
import { deriveTierFlags } from '../../src/services/federation-record/tiers.js';
import type { AimeatConfig } from '../../src/config.js';
import type { Storage } from '../../src/storage/interface.js';

const config = {
    nodeId: 'aimeat-unit-home', federationTimeoutMs: 1000, federationAvailabilityWindowDays: 30,
    federationAvailabilityPermanentThreshold: 95, federationAvailabilityMinSamples: 10,
} as unknown as AimeatConfig;
const storage = {
    getNodeKey: async () => null, listAgents: async () => [], listActions: async () => [], listCsms: async () => [],
    saveFederationPeer: async () => undefined, deleteFederationPeer: async () => undefined,
} as unknown as Storage;

const peer = (nodeId: string, status: string): PeerInfo => ({
    nodeId, url: `https://${nodeId}.example`, status, publicKey: 'k', ...deriveTierFlags('member'), tier: 'member',
    lastSeen: '2026-01-01T00:00:00.000Z', addedAt: '2026-01-01T00:00:00.000Z',
} as unknown as PeerInfo);
const mapOf = (...p: PeerInfo[]): Map<string, PeerInfo> => new Map(p.map(x => [x.nodeId, x]));
const MINUTE = 60_000;

describe('the heartbeat asks a peer that is down', () => {
    const recovered: string[] = [];
    beforeEach(() => {
        up = true; asked.length = 0; recovered.length = 0;
        setOnPeerRecovery(id => { recovered.push(id); });
        vi.useFakeTimers({ toFake: ['Date'] });
        vi.setSystemTime(new Date('2026-12-23T10:00:00.000Z'));
    });
    afterEach(() => { vi.useRealTimers(); setOnPeerRecovery(() => undefined); });

    for (const status of ['offline', 'unreachable']) {
        it(`an ${status} peer that answers is active again, and the recovery runs once`, async () => {
            const p = peer(`back-${status}`, status);
            await runHeartbeatCycle(config, storage, mapOf(p));
            expect(p.status).toBe('active');
            expect(recovered).toEqual([p.nodeId]);
            await runHeartbeatCycle(config, storage, mapOf(p), undefined, { everyPeer: true });
            expect(recovered).toEqual([p.nodeId]);
        });
    }

    it('a peer that stays down is asked every fifteen minutes, not at every cycle, and stays offline', async () => {
        up = false;
        const p = peer('still-down', 'offline');
        const start = Date.now();
        const at: number[] = [];
        for (let m = 0; m <= 45; m += 5) {
            vi.setSystemTime(start + m * MINUTE);
            const before = asked.length;
            await runHeartbeatCycle(config, storage, mapOf(p));
            if (asked.length > before) at.push(m);
        }
        expect(at).toEqual([0, 15, 30, 45]);
        // The failures counted from zero, as after a restart: the third must not read as an improvement.
        expect(p.status).toBe('offline');
    });

    it('many peers that are gone take a bounded share of one cycle, and each gets its turn', async () => {
        up = false;
        const gone = Array.from({ length: 14 }, (_, i) => peer(`gone-${i}`, 'offline'));
        await runHeartbeatCycle(config, storage, mapOf(...gone));
        expect(asked).toHaveLength(10);
        vi.setSystemTime(Date.now() + 5 * MINUTE);
        await runHeartbeatCycle(config, storage, mapOf(...gone));
        expect(new Set(asked).size).toBe(14);
    });

    it('a peer the operator parked, and one still in admission, is never asked', async () => {
        const parked = ['suspended', 'depeering', 'pending', 'approved'].map(s => peer(`parked-${s}`, s));
        await runHeartbeatCycle(config, storage, mapOf(...parked), undefined, { everyPeer: true });
        expect(asked).toEqual([]);
        expect(parked.map(p => p.status)).toEqual(['suspended', 'depeering', 'pending', 'approved']);
    });
});

describe('the gate and a peer that is marked down', () => {
    it('passes a peer that is only down, so its signature is what decides', () => {
        for (const status of ['degraded', 'offline', 'unreachable']) {
            const p = peer('down', status);
            const peers = mapOf(p);
            expect(gatePeer(peers, 'down', 'allowMessaging')).toMatchObject({ ok: true });
            expect(gatePeer(peers, 'down', 'allowSettlement', { acceptStatuses: ['active', 'depeering'] })).toMatchObject({ ok: true });
            expect(p.status).toBe(status);
        }
    });

    it('still asks the capability of a peer that is down', () => {
        const p = { ...peer('down', 'offline'), allowMessaging: false } as PeerInfo;
        expect(gatePeer(mapOf(p), 'down', 'allowMessaging')).toMatchObject({ ok: false, status: 403, code: 'POLICY_DENIED' });
    });

    it('refuses a parked peer and one in admission as before', () => {
        for (const status of ['suspended', 'depeering', 'pending', 'approved']) {
            expect(gatePeer(mapOf(peer('parked', status)), 'parked', 'allowMessaging')).toMatchObject({ ok: false, status: 403, code: 'FORBIDDEN' });
        }
        expect(gatePeer(mapOf(peer('parked', 'suspended')), 'parked', 'allowSettlement', { acceptStatuses: ['active', 'depeering'] }).ok).toBe(false);
        expect(gatePeer(mapOf(peer('leaving', 'depeering')), 'leaving', 'allowSettlement', { acceptStatuses: ['active', 'depeering'] }).ok).toBe(true);
    });
});
