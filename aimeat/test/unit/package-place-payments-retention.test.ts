/**
 * @file test/unit/package-place-payments-retention.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description change-prover: a month of noted place payments is kept 13 months and removed when a later
 *   month is written (docs/it-adoption/05-data-protection.md, the package-place-payments row).
 * @version-history
 *   v1.0.0 — 2026-12-13 — Initial (change-prover run on the place refund change).
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { rmSync, existsSync } from 'node:fs';

const { createStorage } = await import('../../src/storage/storage-factory.js');
const { notePlacePayment, NS_PLACE_PAYMENTS } = await import('../../src/services/packages/sale/package-place-refund.js');
type Storage = Awaited<ReturnType<typeof createStorage>>;

const SQLITE_PATH = `./test/.place-payments-retention-${process.pid}.db`;
let storage: Storage;

beforeAll(async () => { storage = await createStorage({ provider: 'sqlite', sqlitePath: SQLITE_PATH }); }, 60_000);
afterAll(async () => {
    await (storage as unknown as { close?: () => void | Promise<void> }).close?.();
    for (const suffix of ['', '-wal', '-shm']) {
        const p = SQLITE_PATH + suffix;
        if (existsSync(p)) { try { rmSync(p); } catch { /* the test's own scratch file */ } }
    }
});

describe('the noted place payments', () => {
    it('removes a month older than 13 months when a later month is written', async () => {
        const paid = { repository: 'r', group_id: 'g', node_id: 'n' };
        await notePlacePayment(storage, 'pi_old', paid, Date.UTC(2027, 0, 15));
        // The next place payment on this node comes 27 months later.
        await notePlacePayment(storage, 'pi_new', paid, Date.UTC(2029, 3, 15));
        expect(await storage.getMemory(NS_PLACE_PAYMENTS, 'paid.2029-04')).not.toBeNull();
        expect(await storage.getMemory(NS_PLACE_PAYMENTS, 'paid.2027-01')).toBeNull();
    });
});
