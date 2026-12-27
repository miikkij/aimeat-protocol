/**
 * @file test/unit/datapackage-withdraw-race.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description change-prover (secaudit m11): an owner's withdrawal that lands while an unattended
 *   publish (a scheduled data product run) is writing its files. publishPackage asked the withdrawal once,
 *   at its start (store.ts restoresWithdrawn), and the record the publish wrote at its end
 *   (audience-record.ts recordPackageAudience) carried no withdrawnAt, so the run undid the withdrawal.
 *   Now the record's compare-and-swap asks it again: the run is refused with PACKAGE_WITHDRAWN, the
 *   withdrawal holds, the new version's files are deleted, and a re-publish of stored bytes puts their
 *   tier back. Kept: the owner's own publish during a withdrawal restores the package, and a scheduled run
 *   of a package that is not withdrawn publishes. Both backends when DATABASE_URL is set, as
 *   publish-history-retention.test.ts does.
 * @usage cd aimeat && pnpm exec vitest run test/unit/datapackage-withdraw-race.test.ts
 * @version-history
 *   v1.2.0 — 2026-12-22 — A withdrawal by an owner whose storage is full (security review portion 34).
 *   v1.1.0 — 2026-12-14 — The run is refused rather than published, the files it wrote are gone, the
 *     re-publish of stored bytes and the two kept uses are covered (the fix of the change-prover's finding).
 *   v1.0.0 — 2026-12-14 — Initial (change-prover run).
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { rmSync, existsSync } from 'node:fs';
import { requirePostgresWhenAsked } from './postgres-arm.js';
import { createStorage } from '../../src/storage/storage-factory.js';
import type { Storage } from '../../src/storage/interface.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import { setThisNodeId } from '../../src/utils/gaii.js';
import { publishPackage, type ProducedBy } from '../../src/services/datapackage/store.js';
import { withdrawPackage } from '../../src/services/datapackage/withdraw.js';
import { recordDatapackageAudiencesOnce, trustedPackageOf } from '../../src/services/datapackage-record/audience-record.js';
import { descriptorKey } from '../../src/services/datapackage-record/contract.js';

requirePostgresWhenAsked('datapackage-withdraw-race');

const N = 'dp-race-node';
const ALICE = `alice@${N}`;
const SQLITE_PATH = `./test/.dp-withdraw-race-${process.pid}.db`;
const PG_URL = process.env.DATABASE_URL ?? '';
const provs: Array<{ name: string; storage: Storage }> = [];
const caller = { owner: 'alice', visitor: false, kind: 'owner', anonymous: false, has: () => true };
const scheduled: ProducedBy = { gaii: ALICE, kind: 'dataproduct', ref: 'dataproducts.p', schedule: '0 * * * *', unattended: true };
const byOwner: ProducedBy = { gaii: ALICE, kind: 'manual' };
const config = () => ({ ...loadConfig().config, nodeId: N, baseUrl: 'http://localhost', classificationMode: 'off', aiProvenance: false } as AimeatConfig);
const rows = (a: number) => [{ name: 'rows', rows: [{ a }], schema: 'infer' as const }];

beforeAll(async () => {
    setThisNodeId(N);
    provs.push({ name: 'sqlite', storage: await createStorage({ provider: 'sqlite', sqlitePath: SQLITE_PATH }) });
    if (PG_URL) provs.push({ name: 'postgres-kysely', storage: await createStorage({ provider: 'postgres-kysely', dbUrl: PG_URL }) });
    for (const { storage } of provs) {
        try { await storage.createOwner({ name: 'alice', displayName: 'alice', publicKey: 'pk', roles: ['owner'], createdAt: new Date().toISOString() } as never); } catch { /* exists */ }
        await recordDatapackageAudiencesOnce(storage, { nodeId: N });
    }
}, 60_000);

afterAll(async () => {
    setThisNodeId(null);
    for (const { storage } of provs) await (storage as unknown as { close?: () => void | Promise<void> }).close?.();
    for (const s of ['', '-wal', '-shm']) if (existsSync(SQLITE_PATH + s)) { try { rmSync(SQLITE_PATH + s); } catch { /* scratch */ } }
});

/** The storage, with the owner's withdrawal of `name` made right after the publish writes its first file of the package. */
function withdrawingDuringWrite(storage: Storage, name: string): { storage: Storage; withdrew: () => boolean } {
    let withdrew: { ok: boolean } | null = null;
    const racing = new Proxy(storage, {
        get(target, prop, recv) {
            const v = Reflect.get(target, prop, recv);
            if (prop !== 'createStorageFile' || typeof v !== 'function') return typeof v === 'function' ? v.bind(target) : v;
            return async (rec: { key: string }) => {
                const out = await v.call(target, rec);
                if (!withdrew && rec.key.startsWith(`datapkg/${name}/`) && !rec.key.endsWith('/latest.json')) {
                    withdrew = await withdrawPackage({ storage, config: config() }, caller as never, 'alice', name, { purge: false });
                }
                return out;
            };
        },
    }) as Storage;
    return { storage: racing, withdrew: () => !!withdrew?.ok };
}

describe.each(PG_URL ? ['sqlite', 'postgres-kysely'] : ['sqlite'])('a withdrawal while a publish writes its files (%s)', (backend) => {
    const storage = () => provs.find(p => p.name === backend)!.storage;
    const unique = (tag: string) => `${tag}-${backend.slice(0, 2)}-${Date.now().toString(36)}`;

    it('a scheduled run of new rows is refused, the withdrawal holds and the new version\'s files are gone', async () => {
        const name = unique('race');
        const first = await publishPackage({ storage: storage(), config: config() }, ALICE, { name, changes: 'v1', visibility: 'public', resources: rows(1) }, byOwner);
        expect(first.ok).toBe(true);
        const race = withdrawingDuringWrite(storage(), name);
        const run = await publishPackage({ storage: race.storage, config: config() }, ALICE, { name, changes: 'v2', visibility: 'public', resources: rows(2) }, scheduled);
        expect(race.withdrew()).toBe(true);
        expect(!run.ok && run.code).toBe('PACKAGE_WITHDRAWN');
        const after = await trustedPackageOf(storage(), N, ALICE, name);
        expect(after?.trusted.withdrawnAt).toBeTruthy();
        expect(after?.trusted.current).toBe(first.ok ? first.contentHash : '');
        const v2 = (await storage().listStorageFiles(ALICE)).filter(f => f.key.startsWith(`datapkg/${name}/`) && !f.key.includes(first.ok ? first.contentHash.replace('sha256:', '') : '-') && !f.key.endsWith('/latest.json'));
        expect(v2.map(f => f.key)).toEqual([]);
    });

    it('a scheduled re-publish of stored bytes is refused and the files keep their tier', async () => {
        const name = unique('again');
        const first = await publishPackage({ storage: storage(), config: config() }, ALICE, { name, changes: 'v1', visibility: 'members', resources: rows(1) }, byOwner);
        if (!first.ok) throw new Error(first.message);
        const race = withdrawingDuringWrite(storage(), name);
        const run = await publishPackage({ storage: race.storage, config: config() }, ALICE, { name, changes: 'v1', visibility: 'public', resources: rows(1) }, scheduled);
        expect(race.withdrew()).toBe(true);
        expect(!run.ok && run.code).toBe('PACKAGE_WITHDRAWN');
        expect((await trustedPackageOf(storage(), N, ALICE, name))?.trusted.withdrawnAt).toBeTruthy();
        expect((await storage().getStorageFileMeta(ALICE, descriptorKey(name, first.contentHash)))?.visibility).toBe('members');
    });

    it('an owner whose storage is full withdraws: the record says so, though the pointer has no room for the mark', async () => {
        const name = unique('full');
        expect((await publishPackage({ storage: storage(), config: config() }, ALICE, { name, changes: 'v1', visibility: 'public', resources: rows(1) }, byOwner)).ok).toBe(true);
        const full = { ...config(), storageQuotaMb: 0 } as AimeatConfig;
        expect(await withdrawPackage({ storage: storage(), config: full }, caller as never, 'alice', name, { purge: false })).toMatchObject({ ok: true, name });
        expect((await trustedPackageOf(storage(), N, ALICE, name))?.trusted.withdrawnAt).toBeTruthy();
    });

    it('kept: the owner\'s own publish during a withdrawal restores the package', async () => {
        const name = unique('own');
        expect((await publishPackage({ storage: storage(), config: config() }, ALICE, { name, changes: 'v1', visibility: 'public', resources: rows(1) }, byOwner)).ok).toBe(true);
        const race = withdrawingDuringWrite(storage(), name);
        const run = await publishPackage({ storage: race.storage, config: config() }, ALICE, { name, changes: 'v2', visibility: 'public', resources: rows(2) }, byOwner);
        expect(race.withdrew()).toBe(true);
        expect(run.ok).toBe(true);
        expect((await trustedPackageOf(storage(), N, ALICE, name))?.trusted.withdrawnAt).toBeUndefined();
    });

    it('kept: a scheduled run of a package that is not withdrawn publishes', async () => {
        const name = unique('plain');
        expect((await publishPackage({ storage: storage(), config: config() }, ALICE, { name, changes: 'v1', visibility: 'public', resources: rows(1) }, byOwner)).ok).toBe(true);
        const run = await publishPackage({ storage: storage(), config: config() }, ALICE, { name, changes: 'v2', visibility: 'public', resources: rows(2) }, scheduled);
        expect(run.ok).toBe(true);
        expect((await trustedPackageOf(storage(), N, ALICE, name))?.trusted.current).toBe(run.ok ? run.contentHash : '');
    });
});
