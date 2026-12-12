/**
 * @file test/unit/package-place-buy-erasure.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description An account erasure and this AIMEAT's purchases from Get apps (package-place-buys,
 *   services/packages/catalogue/place-buy.ts): the purchase is the node's and stays, and the erased
 *   person who opened or paid it takes the erasure's pseudonym; another person's purchase is not
 *   touched (services/packages/sale/package-erasure.ts).
 * @version-history
 *   v1.2.0 — 2026-12-12 — Whose card renews a purchase (`renews_by`) takes the pseudonym too.
 *   v1.1.0 — 2026-12-11 — An open purchase the erased person opened takes the pseudonym too; another person's stays.
 *   v1.0.0 — 2026-12-11 — Initial (wish-sovelluskatalogi-b5-maksullinen-paketti-ostetaan-get-apps-n-).
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { rmSync, existsSync } from 'node:fs';
import { createStorage } from '../../src/storage/storage-factory.js';
import type { Storage } from '../../src/storage/interface.js';
import { erasePackageRecordsOf } from '../../src/services/packages/sale/package-erasure.js';
import { NS_PLACE_BUYS, placeBuyOf, type PlaceBuy } from '../../src/services/packages/catalogue/place-buy.js';

const SQLITE_PATH = `./test/.place-buy-erasure-${process.pid}.db`;
let storage: Storage;

beforeAll(async () => {
    storage = await createStorage({ provider: 'sqlite', sqlitePath: SQLITE_PATH });
}, 60_000);

afterAll(async () => {
    await (storage as unknown as { close?: () => void | Promise<void> }).close?.();
    for (const suffix of ['', '-wal', '-shm']) {
        const p = SQLITE_PATH + suffix;
        if (existsSync(p)) { try { rmSync(p); } catch { /* the test's own scratch file */ } }
    }
});

async function put(groupId: string, buy: Omit<PlaceBuy, 'group_id'>): Promise<void> {
    const now = new Date().toISOString();
    await storage.setMemory({
        key: `buys.${groupId}`, ownerGaii: NS_PLACE_BUYS, value: { group_id: groupId, ...buy } as unknown as Record<string, unknown>,
        visibility: 'private', tags: ['package-place-buy'], ttlHours: null, version: 1, createdAt: now, updatedAt: now,
    });
}

describe('an erasure and this AIMEAT\'s purchases from Get apps', () => {
    it('gives the erased buyer the pseudonym and keeps the purchase; another person\'s stays as it was', async () => {
        const base = { seller: 'aimeat-test-001-shop', opened_at: '2026-12-11T10:00:00.000Z', purchase: 'pp_0123456789abcdef01234567', act: 'buy' as const, updates_until: '2027-01-10T10:00:00.000Z' };
        await put('kit::vendor', { ...base, opened_by: 'alice@aimeat-test-001-place', bought_by: 'alice@aimeat-test-001-place', bought_at: '2026-12-11T10:01:00.000Z',
            open: { pp_0123456789abcdef01234567: { by: 'alice@aimeat-test-001-place', at: base.opened_at, act: 'buy' }, pp_aaaaaaaaaaaaaaaaaaaaaaaa: { by: 'carol@aimeat-test-001-place', at: base.opened_at, act: 'buy' } } });
        await put('desk::vendor', { ...base, opened_by: 'carol@aimeat-test-001-place' });
        // Carol paid the desk; Alice turned its automatic renewal on with her card on a later renewal.
        await put('lamp::vendor', { ...base, opened_by: 'carol@aimeat-test-001-place', bought_by: 'carol@aimeat-test-001-place', bought_at: base.opened_at, renews_by: 'alice@aimeat-test-001-place' });
        const out = await erasePackageRecordsOf(storage, { name: 'alice', identities: ['alice@aimeat-test-001-place'] }, 'erased:abc123');
        expect(out.placeBuys).toBe(2);
        const lamp = await placeBuyOf(storage, 'lamp::vendor');
        expect(lamp?.renews_by).toBe('erased:abc123');
        expect(lamp?.bought_by).toBe('carol@aimeat-test-001-place');
        const kit = await placeBuyOf(storage, 'kit::vendor');
        expect(kit?.opened_by).toBe('erased:abc123');
        expect(kit?.bought_by).toBe('erased:abc123');
        expect(kit?.updates_until).toBe(base.updates_until);
        expect(kit?.open?.pp_0123456789abcdef01234567?.by).toBe('erased:abc123');
        expect(kit?.open?.pp_aaaaaaaaaaaaaaaaaaaaaaaa?.by).toBe('carol@aimeat-test-001-place');
        const desk = await placeBuyOf(storage, 'desk::vendor');
        expect(desk?.opened_by).toBe('carol@aimeat-test-001-place');
    });
});
