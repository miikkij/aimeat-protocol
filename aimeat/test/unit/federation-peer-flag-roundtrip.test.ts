/**
 * @file federation-peer-flag-roundtrip.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A peer's permission flags survive being written and read back, on BOTH providers.
 *
 *   The `contact` tier promises a customer that messages are the only thing crossing the link. That
 *   promise is enforced by reading flags off a stored row, so a flag written as false and read back
 *   as true breaks it silently, in the one direction nobody notices: the door opens.
 *
 *   The failure is easy to write. sqlite stores booleans as 0/1 and the mapper compares `=== 1`, so a
 *   column that was added without a backfill reads NULL and every peer loses the capability; a column
 *   missing from the INSERT list is written as its default and every contact peer gains one. Neither
 *   shows up in a type check, and neither shows up in a test that only ever stores a member peer,
 *   which is what the federation E2E suites do.
 *
 *   So this stores a peer at every tier, reads it back through the real provider, and compares the
 *   whole flag set. Postgres runs when DATABASE_URL is set, sqlite always.
 * @structure One round-trip per tier, plus the legacy-row defaults.
 * @usage pnpm exec vitest run test/unit/federation-peer-flag-roundtrip.test.ts
 * @version-history
 *   2026-12-23 — saveFederationPeer's patch, and depeerGraceEnd and reachedPublicAt, on both providers
 *     (security review portion 46).
 *   2026-11-28 — getFederationPeer(nodeId) returns the same row as the list, and null for an unknown
 *     or removed id, on both providers (secaudit2026nov26).
 *   2026-10-16 — A run that asks for PostgreSQL and has no DATABASE_URL fails here instead of passing on SQLite alone (QA audit P4-02).
 *   v1.2.0 — 2026-10-10 — The delivery-proof pin (deliveryProofAt) on federation and genesis peers
 *     round-trips, and a save without it keeps it (secaudit 2026-10-10 I21).
 *   v1.1.0 — 2026-09-25 — A peer's own relay-claim setting and its last claimed and unclaimed relay
 *     times round-trip on both providers.
 *   v1.0.0 — 2026-08-23 — Initial, with the contact tier.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { requirePostgresWhenAsked } from './postgres-arm.js';
import { rmSync, existsSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { createStorage } from '../../src/storage/storage-factory.js';
import type { Storage, FederationPeerRecord } from '../../src/storage/interface.js';
import { deriveTierFlags, type PeerTier } from '../../src/services/federation-record/tiers.js';

requirePostgresWhenAsked('federation-peer-flag-roundtrip');

const SQLITE_PATH = `./test/.peerflags-${process.pid}.db`;
const PG_URL = process.env.DATABASE_URL ?? '';

interface Provider { name: string; storage: Storage }
const provs: Provider[] = [];

beforeAll(async () => {
    provs.push({ name: 'sqlite', storage: await createStorage({ provider: 'sqlite', sqlitePath: SQLITE_PATH }) });
    if (PG_URL) {
        try {
            provs.push({ name: 'postgres-kysely', storage: await createStorage({ provider: 'postgres-kysely', dbUrl: PG_URL }) });
        } catch (err) {
            console.warn(`[peer-flags] postgres unavailable, sqlite only: ${String(err)}`);
        }
    } else {
        console.warn('[peer-flags] DATABASE_URL not set — sqlite only');
    }
}, 60_000);

afterAll(async () => {
    for (const { storage } of provs) {
        await (storage as unknown as { close?: () => void | Promise<void> }).close?.();
    }
    for (const suffix of ['', '-wal', '-shm']) {
        const p = SQLITE_PATH + suffix;
        if (existsSync(p)) { try { rmSync(p); } catch { /* the test's own scratch */ } }
    }
});

function peerAt(tier: PeerTier, nodeId: string, extra: Partial<FederationPeerRecord> = {}): FederationPeerRecord {
    const now = new Date().toISOString();
    return {
        nodeId, url: `https://${nodeId}.example`, publicKey: 'k', status: 'active',
        addedAt: now, lastSeen: now,
        ...deriveTierFlags(tier),
        tier,
        ...extra,
    };
}

async function readBack(storage: Storage, nodeId: string): Promise<FederationPeerRecord> {
    const rows = await storage.listFederationPeers();
    const row = rows.find(r => r.nodeId === nodeId);
    expect(row, `peer ${nodeId} was stored`).toBeDefined();
    return row!;
}

describe('the harness itself', () => {
    // vitest swallows console.warn, so a postgres arm that failed to connect would skip in silence
    // and this file would pass having tested one provider. That is the documented history of
    // storage-conformance.test.ts, whose postgres arm never ran once. Make the skip loud.
    it('runs postgres whenever DATABASE_URL is set', () => {
        expect(provs.map(p => p.name)).toContain('sqlite');
        if (PG_URL) expect(provs.map(p => p.name)).toContain('postgres-kysely');
    });
});

describe('a peer\'s flags survive the round trip', () => {
    for (const tier of ['contact', 'visiting', 'member', 'genesis'] as PeerTier[]) {
        it(`${tier}: every flag reads back as it was written`, async () => {
            for (const { name, storage } of provs) {
                const nodeId = `aimeat-test-${tier}-${name}`;
                await storage.saveFederationPeer(peerAt(tier, nodeId));
                const row = await readBack(storage, nodeId);
                const want = deriveTierFlags(tier);

                expect(row.shareCatalogue, `${name}/${tier}.shareCatalogue`).toBe(want.shareCatalogue);
                expect(row.replicateMemory, `${name}/${tier}.replicateMemory`).toBe(want.replicateMemory);
                expect(row.allowRouting, `${name}/${tier}.allowRouting`).toBe(want.allowRouting);
                expect(row.allowMessaging, `${name}/${tier}.allowMessaging`).toBe(want.allowMessaging);
                expect(row.allowBroadcast, `${name}/${tier}.allowBroadcast`).toBe(want.allowBroadcast);
                expect(row.allowSettlement, `${name}/${tier}.allowSettlement`).toBe(want.allowSettlement);
                expect(row.peerMode, `${name}/${tier}.peerMode`).toBe(want.peerMode);
                expect(row.allowFederatedAuth, `${name}/${tier}.allowFederatedAuth`).toBe(want.allowFederatedAuth);
                expect(row.tier, `${name}/${tier}.tier`).toBe(tier);
            }
        }, 30_000);
    }

    it('a contact peer stays private and unable to broadcast or settle, on every provider', async () => {
        for (const { name, storage } of provs) {
            const nodeId = `aimeat-test-contact-promise-${name}`;
            await storage.saveFederationPeer(peerAt('contact', nodeId));
            const row = await readBack(storage, nodeId);
            // The customer-facing promise, asserted as one statement rather than inferred.
            expect(row.allowMessaging, name).toBe(true);
            for (const [k, v] of Object.entries(row)) {
                if (typeof v !== 'boolean') continue;
                if (k === 'allowMessaging') continue;
                expect(v, `${name}: contact peer must not carry ${k}`).toBe(false);
            }
            expect(row.peerMode, name).toBe('private');
        }
    }, 30_000);

    it('relayClaimAt persists when set and reads back null when never written', async () => {
        // The one piece of state the receiving relay gate keeps. It decides whether an UNCLAIMED
        // relay from that peer is refused, so a column that reads back null when it was written
        // reopens the downgrade this whole mechanism closes — and it would do it silently, in the
        // direction nobody notices: the door opens.
        for (const { name, storage } of provs) {
            const never = `aimeat-test-relayclaim-never-${name}`;
            const seen = `aimeat-test-relayclaim-seen-${name}`;
            const when = '2026-09-03T10:11:12.000Z';
            await storage.saveFederationPeer(peerAt('member', never));
            await storage.saveFederationPeer(peerAt('member', seen, { relayClaimAt: when }));

            expect((await readBack(storage, never)).relayClaimAt ?? null, `${name}: never signed`).toBe(null);
            const back = (await readBack(storage, seen)).relayClaimAt;
            expect(back, `${name}: has signed`).toBeTruthy();
            expect(new Date(back!).toISOString(), `${name}: the same instant came back`).toBe(when);
        }
    }, 30_000);

    it('a peer\'s own relay-claim setting and its two relay times persist, and read back null when never written', async () => {
        // The setting decides whether an UNCLAIMED relay naming this peer is let through once the
        // node's default turns `required` (3.20.0). A setting that reads back null when it was
        // written quietly moves the peer onto the node's answer, in whichever direction that is.
        for (const { name, storage } of provs) {
            const plain = `aimeat-test-relaypolicy-plain-${name}`;
            const kept = `aimeat-test-relaypolicy-kept-${name}`;
            const claimedAt = '2026-09-25T10:00:00.000Z';
            const unclaimedAt = '2026-09-25T11:30:00.000Z';
            await storage.saveFederationPeer(peerAt('member', plain));
            await storage.saveFederationPeer(peerAt('member', kept, {
                relayClaim: 'optional', lastClaimedRelayAt: claimedAt, lastUnclaimedRelayAt: unclaimedAt,
            }));

            const p = await readBack(storage, plain);
            expect(p.relayClaim ?? null, `${name}: no setting of its own`).toBe(null);
            expect(p.lastClaimedRelayAt ?? null, `${name}: never relayed with a claim`).toBe(null);
            expect(p.lastUnclaimedRelayAt ?? null, `${name}: never relayed without one`).toBe(null);

            const k = await readBack(storage, kept);
            expect(k.relayClaim, `${name}: kept on optional`).toBe('optional');
            expect(new Date(k.lastClaimedRelayAt!).toISOString(), `${name}: the claimed time came back`).toBe(claimedAt);
            expect(new Date(k.lastUnclaimedRelayAt!).toISOString(), `${name}: the unclaimed time came back`).toBe(unclaimedAt);

            await storage.saveFederationPeer({ ...k, relayClaim: 'required' });
            expect((await readBack(storage, kept)).relayClaim, `${name}: required reads back`).toBe('required');
            await storage.saveFederationPeer({ ...k, relayClaim: null });
            expect((await readBack(storage, kept)).relayClaim ?? null, `${name}: cleared back to the node's`).toBe(null);
        }
    }, 30_000);

    it('the delivery-proof pin persists, reads back null when never written, and a save without it keeps it', async () => {
        // secaudit 2026-10-10 I21. The pin decides whether a delivery WITHOUT the proof is refused
        // from that peer. A peer record built in memory without the field (a tier change, a re-add, an
        // approval) is saved over the row, and that save must not undo the pin: that would reopen
        // the downgrade the pin closes, in the direction nobody notices.
        for (const { name, storage } of provs) {
            const never = `aimeat-test-deliverypin-never-${name}`;
            const seen = `aimeat-test-deliverypin-seen-${name}`;
            const when = '2026-10-10T08:09:10.000Z';
            await storage.deleteFederationPeer(never);
            await storage.deleteFederationPeer(seen);
            await storage.saveFederationPeer(peerAt('member', never));
            await storage.saveFederationPeer(peerAt('member', seen, { deliveryProofAt: when }));

            expect((await readBack(storage, never)).deliveryProofAt ?? null, `${name}: never proved`).toBe(null);
            const back = (await readBack(storage, seen)).deliveryProofAt;
            expect(back ? new Date(back).toISOString() : null, `${name}: the same instant came back`).toBe(when);

            await storage.saveFederationPeer(peerAt('contact', seen));
            const kept = (await readBack(storage, seen)).deliveryProofAt;
            expect(kept ? new Date(kept).toISOString() : null, `${name}: a save without the field keeps the pin`).toBe(when);

            // Deleting the peer is the one thing that clears it.
            await storage.deleteFederationPeer(seen);
            await storage.saveFederationPeer(peerAt('member', seen));
            expect((await readBack(storage, seen)).deliveryProofAt ?? null, `${name}: a re-added peer starts unpinned`).toBe(null);
        }
    }, 30_000);

    it('a genesis peer\'s delivery-proof pin persists through create and update', async () => {
        for (const { name, storage } of provs) {
            const now = new Date().toISOString();
            const id = randomUUID();
            await storage.createGenesisPeer({
                id, genesisNodeId: `aimeat-test-genesispin-${name}-${id.slice(0, 8)}`, genesisUrl: 'https://genesis.example',
                publicKey: 'k', status: 'active', lastSyncAt: now, catalogueHash: '', createdAt: now, updatedAt: now,
            });
            try {
                expect((await storage.getGenesisPeer(id))?.deliveryProofAt ?? null, `${name}: never proved`).toBe(null);
                const when = '2026-10-10T09:10:11.000Z';
                await storage.updateGenesisPeer(id, { deliveryProofAt: when });
                const back = (await storage.getGenesisPeer(id))?.deliveryProofAt;
                expect(back ? new Date(back).toISOString() : null, `${name}: the pin came back`).toBe(when);
                await storage.updateGenesisPeer(id, { catalogueHash: 'h2' });
                const kept = (await storage.getGenesisPeer(id))?.deliveryProofAt;
                expect(kept ? new Date(kept).toISOString() : null, `${name}: another update keeps it`).toBe(when);
            } finally {
                await storage.deleteGenesisPeer(id);
            }
        }
    }, 30_000);

    it('supportUpstream persists when set and defaults to off when not', async () => {
        for (const { name, storage } of provs) {
            const off = `aimeat-test-upstream-off-${name}`;
            const on = `aimeat-test-upstream-on-${name}`;
            await storage.saveFederationPeer(peerAt('contact', off));
            await storage.saveFederationPeer(peerAt('contact', on, { supportUpstream: true }));

            expect((await readBack(storage, off)).supportUpstream ?? false, `${name}: not set`).toBe(false);
            expect((await readBack(storage, on)).supportUpstream, `${name}: set`).toBe(true);
        }
    }, 30_000);

    it('an UPDATE cannot silently drop a flag: saving twice keeps what the second save said', async () => {
        for (const { name, storage } of provs) {
            const nodeId = `aimeat-test-update-${name}`;
            await storage.saveFederationPeer(peerAt('member', nodeId));
            expect((await readBack(storage, nodeId)).allowBroadcast, `${name}: member`).toBe(true);

            // The same node id demoted to the floor. An upsert that omits a column would leave the
            // member value standing, which is how a "revoked" capability keeps working.
            await storage.saveFederationPeer(peerAt('contact', nodeId));
            const row = await readBack(storage, nodeId);
            expect(row.tier, `${name}: demoted tier`).toBe('contact');
            expect(row.allowBroadcast, `${name}: demoted broadcast`).toBe(false);
            expect(row.allowSettlement, `${name}: demoted settlement`).toBe(false);
            expect(row.shareCatalogue, `${name}: demoted catalogue`).toBe(false);
            expect(row.peerMode, `${name}: demoted peerMode`).toBe('private');
        }
    }, 30_000);
});

describe('a patch writes some fields of a row that is still there (security review portion 46, F-e5a98c4c2a, F-14f2e8edd6)', () => {
    const late = '2026-12-23T10:11:12.000Z';

    it('writes the named fields, and keeps what another writer stored in the others', async () => {
        for (const { name, storage } of provs) {
            const nodeId = `aimeat-test-patch-${name}`;
            await storage.saveFederationPeer(peerAt('member', nodeId));
            const read = await readBack(storage, nodeId);
            // The operator changes the tier while the other caller waits with the row it read.
            await storage.saveFederationPeer(peerAt('contact', nodeId, { depeerGraceEnd: late }));
            expect(await storage.saveFederationPeer({ ...read, lastSeen: late, softwareVersion: '9.9.9' }, { fields: ['lastSeen', 'softwareVersion'] }), name).toBe(true);
            const row = await readBack(storage, nodeId);
            expect({ tier: row.tier, broadcast: row.allowBroadcast, version: row.softwareVersion, seen: new Date(row.lastSeen).toISOString(), end: new Date(row.depeerGraceEnd!).toISOString() }, name)
                .toEqual({ tier: 'contact', broadcast: false, version: '9.9.9', seen: late, end: late });
            await storage.deleteFederationPeer(nodeId);
        }
    }, 30_000);

    it('writes nothing to a row that is gone, holds another key or has another status, and says so', async () => {
        for (const { name, storage } of provs) {
            const nodeId = `aimeat-test-patch-gone-${name}`;
            const mine = peerAt('member', nodeId, { publicKey: 'key-1' });
            expect(await storage.saveFederationPeer(mine, { fields: ['lastSeen'] }), `${name}: no row`).toBe(false);
            expect(await storage.getFederationPeer(nodeId), `${name}: none was made`).toBeNull();

            await storage.saveFederationPeer({ ...mine, publicKey: 'key-2' });
            expect(await storage.saveFederationPeer({ ...mine, softwareVersion: 'x' }, { fields: ['softwareVersion'] }), `${name}: another key`).toBe(false);
            expect(await storage.saveFederationPeer({ ...mine, softwareVersion: 'y' }, { fields: ['softwareVersion'], heldKey: 'key-2' }), `${name}: the key named`).toBe(true);

            await storage.saveFederationPeer({ ...mine, status: 'depeering' });
            expect(await storage.saveFederationPeer({ ...mine, status: 'active' }, { fields: ['status'], whileStatus: ['active', 'offline'] }), `${name}: parked`).toBe(false);
            expect((await readBack(storage, nodeId)).status, name).toBe('depeering');
            await storage.deleteFederationPeer(nodeId);
        }
    }, 30_000);

    it('the two times of the row (the end of a grace, a public address reached) persist and clear', async () => {
        for (const { name, storage } of provs) {
            const nodeId = `aimeat-test-times-${name}`;
            await storage.saveFederationPeer(peerAt('member', nodeId, { depeerGraceEnd: late, reachedPublicAt: late }));
            const row = await readBack(storage, nodeId);
            expect([new Date(row.depeerGraceEnd!).toISOString(), new Date(row.reachedPublicAt!).toISOString()], name).toEqual([late, late]);
            await storage.saveFederationPeer({ ...row, depeerGraceEnd: undefined, reachedPublicAt: null });
            const cleared = await readBack(storage, nodeId);
            expect([cleared.depeerGraceEnd ?? null, cleared.reachedPublicAt ?? null], name).toEqual([null, null]);
            await storage.deleteFederationPeer(nodeId);
        }
    }, 30_000);
});

describe('getFederationPeer reads one peer by its node id', () => {
    it('returns the row listFederationPeers returns for that id, and null for an unknown id', async () => {
        for (const { name, storage } of provs) {
            const nodeId = `aimeat-test-byid-${name}`;
            await storage.saveFederationPeer(peerAt('contact', nodeId, { publicKey: 'key-byid', relayClaim: 'optional' }));
            const one = await storage.getFederationPeer(nodeId);
            expect(one, `${name}: the peer was found by its id`).toEqual(await readBack(storage, nodeId));
            expect(one?.publicKey, `${name}: its key`).toBe('key-byid');
            expect(await storage.getFederationPeer(`${nodeId}-unknown`), `${name}: an unknown id`).toBeNull();
            await storage.deleteFederationPeer(nodeId);
            expect(await storage.getFederationPeer(nodeId), `${name}: a removed peer`).toBeNull();
        }
    }, 30_000);
});
