/**
 * @file test/unit/replication-queue-retry.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A replication row whose sending failed is offered again after REPLICATION_RETRY_AFTER_MS,
 *   behind the rows never tried, at most REPLICATION_MAX_ATTEMPTS times, and to its own peer only. Until
 *   2026-12-23 one failure was the end of a row: nothing read `failed`, and the prune deleted it.
 *   On both providers: PostgreSQL when DATABASE_URL is set (scripts/test-unit-postgres.ts), SQLite always.
 * @version-history
 *   v1.0.0 — 2026-12-23 — Initial (security review portion 48).
 */
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { randomUUID } from 'node:crypto';
import { requirePostgresWhenAsked } from './postgres-arm.js';
import { createStorage } from '../../src/storage/storage-factory.js';
import type { Storage } from '../../src/storage/interface.js';

requirePostgresWhenAsked('replication-queue-retry');

const MIN = 60_000;
type TestStorage = Storage & { close?(): void | Promise<void> };
const names = ['sqlite', ...(process.env.DATABASE_URL ? ['postgres-kysely'] : [])] as const;
const providers = new Map<string, TestStorage>();

beforeAll(async () => {
    for (const name of names) {
        providers.set(name, await createStorage({
            provider: name === 'sqlite' ? 'sqlite' : 'postgres-kysely', sqlitePath: ':memory:', dbUrl: process.env.DATABASE_URL,
        }) as TestStorage);
    }
}, 180_000);
afterEach(() => { vi.useRealTimers(); });
afterAll(async () => { for (const s of providers.values()) await s.close?.(); });

/** Move this process's clock; the providers write and compare their times with it. */
const at = (ms: number): void => { vi.useFakeTimers({ toFake: ['Date'], now: ms }); };

describe.each(names)('a failed replication row on %s', name => {
    const queue = async (s: Storage, peer: string, key: string): Promise<string> => await s.enqueueReplication({
        type: 'memory_replicate', payload: { gaii: 'a@n', key }, targetPeers: [peer], createdAt: new Date().toISOString(),
    } as never) as unknown as string;
    const offered = async (s: Storage, peer: string): Promise<string[]> => (await s.dequeueReplication(peer, 10)).map(e => e.id);

    it('waits, comes back behind the untried rows, and goes when it is sent', async () => {
        const s = providers.get(name)!;
        const peer = `peer-${randomUUID().slice(0, 8)}`;
        const t0 = Date.now();
        const failed = await queue(s, peer, 'k.failed');
        await s.markReplicationFailed([failed]);
        expect(await offered(s, peer)).toEqual([]);

        at(t0 + 11 * MIN);
        const fresh = await queue(s, peer, 'k.fresh');
        expect(await offered(s, peer)).toEqual([fresh, failed]);
        expect(await offered(s, `other-${peer}`)).toEqual([]);

        await s.markReplicationSent([failed, fresh]);
        expect(await offered(s, peer)).toEqual([]);
    }, 60_000);

    it('is offered five times and then left to the prune', async () => {
        const s = providers.get(name)!;
        const peer = `peer-${randomUUID().slice(0, 8)}`;
        const t0 = Date.now();
        const id = await queue(s, peer, 'k.never');
        let sends = 0;
        for (let round = 0; round < 8; round++) {
            at(t0 + round * 11 * MIN);
            const batch = await offered(s, peer);
            if (batch.length === 0) continue;
            expect(batch).toEqual([id]);
            sends++;
            await s.markReplicationFailed([id]);
        }
        expect(sends).toBe(5);
        at(t0 + 100 * 3_600_000);
        expect(await offered(s, peer)).toEqual([]);
        expect(await s.pruneReplicationQueue(new Date(t0 + 99 * 3_600_000))).toBeGreaterThanOrEqual(1);
    }, 60_000);
});
