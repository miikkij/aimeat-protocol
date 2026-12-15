/**
 * @file test/unit/relay-name-not-verified.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A relay record written without proof stays, and the Federation answer says its name is
 *   not verified (finding F-29cf179106; the developer's decision of 2026-12-15).
 *
 *   A request with X-Forwarded-From and no claim writes `lastUnclaimedRelayAt` onto the peer it names
 *   (middleware/relay-gate.ts noteRelay). The record is kept, because the operator's question "has
 *   this peer updated?" needs it, but the name on it is the sender's own word. With the real SQLite
 *   store: noteRelay writes the two records, they are read back from storage as the overview reads
 *   them (services/federation/overview.ts, GET /v1/admin/federation/overview and the MCP tool
 *   aimeat_admin_federation), and the view marks them.
 *
 *   Seen red on the source before the change: the view showed the unproven record with no mark.
 *   Kept: a record of a relay with a verified claim shows as verified; the fields the existing
 *   suite reads (state, first_signed_at, last_claimed_at, last_unclaimed_at, not_ready, ready) are
 *   unchanged.
 * @usage cd aimeat && pnpm exec vitest run test/unit/relay-name-not-verified.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-15 — Initial (F-29cf179106).
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import { rmSync, existsSync } from 'node:fs';

vi.mock('../../src/utils/logger.js', async (importOriginal) => {
    const real = await importOriginal<Record<string, unknown>>();
    const quiet: unknown = new Proxy({}, { get: () => () => quiet });
    return { ...real, logger: quiet };
});

import { createStorage } from '../../src/storage/storage-factory.js';
import { noteRelay, peerRelayClaimView, relayClaimSummary } from '../../src/services/relay-claim-policy.js';
import type { Storage } from '../../src/storage/interface.js';
import type { PeerInfo } from '../../src/services/federation.js';

const SQLITE_PATH = `./test/.relay-name-${process.pid}.db`;
const config = { federationRelayClaim: 'optional' as const };
let storage: Storage;

const peer = (nodeId: string): PeerInfo => ({
    nodeId, url: `https://${nodeId}.example`, publicKey: 'pk', status: 'active',
    addedAt: new Date().toISOString(), lastSeen: new Date().toISOString(),
    shareCatalogue: false, replicateMemory: false, allowRouting: false,
} as unknown as PeerInfo);

/** noteRelay saves without waiting; read the peer back once the write landed. */
async function readBack(nodeId: string, field: 'lastUnclaimedRelayAt' | 'lastClaimedRelayAt'): Promise<PeerInfo> {
    for (let i = 0; i < 50; i++) {
        const p = await storage.getFederationPeer(nodeId);
        if (p?.[field]) return p as unknown as PeerInfo;
        await new Promise(r => setTimeout(r, 20));
    }
    throw new Error(`${field} was not written for ${nodeId}`);
}

beforeAll(async () => {
    storage = await createStorage({ provider: 'sqlite', sqlitePath: SQLITE_PATH });
    for (const id of ['named-peer', 'signing-peer', 'quiet-peer']) await storage.saveFederationPeer(peer(id) as never);
}, 60_000);

afterAll(async () => {
    await (storage as unknown as { close?: () => void | Promise<void> }).close?.();
    for (const suffix of ['', '-wal', '-shm']) {
        const p = SQLITE_PATH + suffix;
        if (existsSync(p)) { try { rmSync(p); } catch { /* the test's own scratch */ } }
    }
});

describe('the relay picture marks a record written without proof', () => {
    it('an unclaimed relay naming a peer is recorded, and the answer says the name is not verified', async () => {
        noteRelay(storage, peer('named-peer'), false);
        const stored = await readBack('named-peer', 'lastUnclaimedRelayAt');
        const view = peerRelayClaimView(config, stored);
        expect(view.last_unclaimed_at).toBe(stored.lastUnclaimedRelayAt);
        expect(view.state).toBe('sends_none');
        expect(view.last_unclaimed_name_verified).toBe(false);
        expect(view.last_unclaimed_note).toMatch(/^name not verified: /);
        const summary = relayClaimSummary(config, [stored]);
        expect(summary.not_ready).toEqual(['named-peer']);
        expect(summary.not_ready_note).toMatch(/^name not verified: /);
    });

    it('kept: a relay with a verified claim shows as verified, with no note', async () => {
        noteRelay(storage, peer('signing-peer'), true);
        const stored = await readBack('signing-peer', 'lastClaimedRelayAt');
        const view = peerRelayClaimView(config, stored);
        expect(view.state).toBe('signs');
        expect(typeof view.first_signed_at).toBe('string');
        expect(view.last_claimed_name_verified).toBe(true);
        expect(view.last_unclaimed_name_verified).toBeNull();
        expect(view.last_unclaimed_note).toBeNull();
        const summary = relayClaimSummary(config, [stored]);
        expect(summary.ready).toEqual(['signing-peer']);
        expect(summary.not_ready_note).toBeNull();
    });

    it('kept: a peer with no relay has neither mark', async () => {
        const stored = (await storage.getFederationPeer('quiet-peer')) as unknown as PeerInfo;
        const view = peerRelayClaimView(config, stored);
        expect(view.state).toBe('unseen');
        expect([view.last_claimed_name_verified, view.last_unclaimed_name_verified, view.last_unclaimed_note]).toEqual([null, null, null]);
    });
});
