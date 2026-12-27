/**
 * @file test/unit/datapackage-catalogue-address-keep.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The catalogue address of a data package published before 2026-12-14, after the node's
 *   once-only start steps (server-bootstrap/once-only-keep-steps.ts runOnceOnlyKeepSteps), on SQLite and,
 *   with DATABASE_URL, on PostgreSQL (decision 5 of 2026-12-14, F-2dbd677541).
 *     Red on the old code: an entry whose audience record was written as the code before 2026-12-14
 *     wrote it (no descriptor address, no tables) took the host of its catalogue address from the
 *     manifest, which any principal of the owner with memory:write rewrites. After the start, the
 *     listing names the address the record holds, whatever the manifest says.
 *     Kept: a package published today lists as it did before the start and its record is not
 *     rewritten; an older entry whose manifest names another version stays out of the listing, as it
 *     was; the step run a second time, and run again after its claim is cleared, changes no record.
 * @usage cd aimeat && pnpm exec vitest run test/unit/datapackage-catalogue-address-keep.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-14 — Initial (decision 5 of 2026-12-14).
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { existsSync, rmSync } from 'node:fs';
import { requirePostgresWhenAsked } from './postgres-arm.js';
import { createStorage } from '../../src/storage/storage-factory.js';
import type { Storage } from '../../src/storage/interface.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import { setThisNodeId } from '../../src/utils/gaii.js';
import { publishPackage, type ProducedBy } from '../../src/services/datapackage/store.js';
import { recordDatapackageAudiencesOnce, audienceRecordKey } from '../../src/services/datapackage-record/audience-record.js';
import { allDatasetFacts, invalidateDatasetFacts, type DatasetFacts } from '../../src/services/datapackage/catalogue-facts.js';
import { catalogueKeyRoot } from '../../src/utils/package-catalogue-key.js';
import { runOnceOnlyKeepSteps } from '../../src/server-bootstrap/once-only-keep-steps.js';

requirePostgresWhenAsked('datapackage-catalogue-address-keep');

const PG_URL = process.env.DATABASE_URL ?? '';
const STAMP = `${process.pid}${Date.now().toString(36)}`;
const SQLITE_PATH = `./test/.catalogue-address-keep-${process.pid}.db`;
/** The record the start step leaves under system@<node> (services/datapackage/catalogue-address-keep.ts). */
const STEP_KEY = 'migrations.datapackage-catalogue-addresses';
const FORGED_HOST = 'https://elsewhere.example';

interface Run { name: string; storage: Storage; config: AimeatConfig; node: string; owner: string; ghii: string }
const runs: Run[] = [];

beforeAll(async () => {
    const backends: Array<[string, () => Promise<Storage>]> = [['sqlite', () => createStorage({ provider: 'sqlite', sqlitePath: SQLITE_PATH })]];
    if (PG_URL) backends.push(['postgres-kysely', () => createStorage({ provider: 'postgres-kysely', dbUrl: PG_URL })]);
    for (const [name, open] of backends) {
        const node = `dp-addr-${name.slice(0, 2)}-${STAMP}`;
        const owner = `dpa${name.slice(0, 2)}${STAMP}`.toLowerCase();
        runs.push({
            name, storage: await open(), node, owner, ghii: `${owner}@${node}`,
            config: { ...loadConfig().config, nodeId: node, baseUrl: 'http://localhost', aiProvenance: false } as AimeatConfig,
        });
    }
}, 60_000);

afterAll(async () => {
    for (const r of runs) {
        // The test's own records and files, the account and the start steps' records of its node.
        for (const f of await r.storage.listStorageFiles(r.ghii)) await r.storage.deleteStorageFile(r.ghii, f.key);
        for (const m of await r.storage.listMemory(r.ghii, { limit: 1000 })) await r.storage.deleteMemory(r.ghii, m.key);
        for (const m of await r.storage.listMemory(`system@${r.node}`, { limit: 1000 })) await r.storage.deleteMemory(`system@${r.node}`, m.key);
        await r.storage.deleteOwner(r.owner);
        await (r.storage as unknown as { close?: () => void | Promise<void> }).close?.();
    }
    setThisNodeId(null);
    for (const suffix of ['', '-wal', '-shm']) {
        const p = SQLITE_PATH + suffix;
        if (existsSync(p)) { try { rmSync(p); } catch { /* the test's own scratch file */ } }
    }
});

const byOwner = (r: Run): ProducedBy => ({ gaii: r.ghii, kind: 'manual' });
async function publish(r: Run, name: string, rows: Array<Record<string, unknown>>) {
    const out = await publishPackage({ storage: r.storage, config: r.config }, r.ghii, { name, title: `Title of ${name}`, changes: 'v', visibility: 'public', resources: [{ name: 'rows', rows, schema: 'infer' }] }, byOwner(r));
    if (!out.ok) throw new Error(`${out.code}: ${out.message}`);
    return out;
}
const manifestKeyOf = (r: Run, name: string) => `${catalogueKeyRoot(`pkg:${r.owner}/${name}`)}/manifest`;
/** The audience record as the code before 2026-12-14 wrote it: no descriptor address and no tables. */
async function writeAsOldCode(r: Run, name: string): Promise<void> {
    const rec = (await r.storage.getMemory(r.ghii, audienceRecordKey(name)))!;
    const old = { ...(rec.value as Record<string, unknown>) };
    delete old.descriptorUrl;
    delete old.resources;
    await r.storage.setMemory({ ...rec, version: rec.version + 1, value: old });
}
/** What a principal of the owner with memory:write does to the manifest: the same block on another host, or another version. */
async function rewriteManifest(r: Run, name: string, change: (block: Record<string, unknown>) => Record<string, unknown>): Promise<void> {
    const rec = (await r.storage.getMemory(r.ghii, manifestKeyOf(r, name)))!;
    const value = rec.value as { x_aimeat_datapackage: Record<string, unknown> };
    await r.storage.setMemory({ ...rec, version: rec.version + 1, value: { ...value, x_aimeat_datapackage: change(value.x_aimeat_datapackage) } });
    invalidateDatasetFacts();
}
async function listed(r: Run, name: string): Promise<DatasetFacts | undefined> {
    invalidateDatasetFacts();
    return (await allDatasetFacts(r.storage)).find(f => f.owner === r.owner && f.name === name);
}
const recordVersion = async (r: Run, name: string) => (await r.storage.getMemory(r.ghii, audienceRecordKey(name)))!.version;

describe('a catalogue entry published before 2026-12-14 gets its address from the service\'s record at the start (decision 5)', () => {
    it.each(['sqlite', 'postgres-kysely'])('%s', async (backend) => {
        const r = runs.find(x => x.name === backend);
        if (!r) return; // PostgreSQL only with DATABASE_URL; requirePostgresWhenAsked refuses a run that asked for it without one.
        setThisNodeId(r.node);
        await r.storage.createOwner({ name: r.owner, displayName: r.owner, publicKey: 'pk', roles: ['owner'], createdAt: new Date().toISOString() } as never);
        // A node that has run the audience step, as every node has since 2026-10-31.
        await recordDatapackageAudiencesOnce(r.storage, { nodeId: r.node });

        const old = await publish(r, 'old', [{ a: 1 }, { a: 2 }]);
        await writeAsOldCode(r, 'old');
        const today = await publish(r, 'today', [{ a: 1 }]);
        await publish(r, 'drifted', [{ a: 1 }]);
        await writeAsOldCode(r, 'drifted');
        await rewriteManifest(r, 'drifted', b => ({ ...b, contentHash: `sha256:${'e'.repeat(64)}` }));
        const todayBefore = await listed(r, 'today');
        const todayVersion = await recordVersion(r, 'today');
        expect(todayBefore?.descriptorUrl).toBe(today.descriptorUrl);
        expect(await listed(r, 'drifted')).toBeUndefined();

        // The node starts on the new code.
        await runOnceOnlyKeepSteps(r.storage, r.config);

        // Red on the old code: a principal rewrites the host of the old entry's manifest after the start.
        await rewriteManifest(r, 'old', b => ({ ...b, descriptorUrl: String(b.descriptorUrl).replace('http://localhost', FORGED_HOST) }));
        const oldListed = await listed(r, 'old');
        expect(oldListed?.descriptorUrl).toBe(old.descriptorUrl);
        expect(oldListed?.resources.map(x => [x.rowCount, x.csvUrl.startsWith('http://localhost/')])).toEqual([[2, true]]);
        const rec = (await r.storage.getMemory(r.ghii, audienceRecordKey('old')))!.value as { descriptorUrl?: string; resources?: unknown[] };
        expect(rec.descriptorUrl).toBe(old.descriptorUrl);
        expect(rec.resources).toHaveLength(1);

        // Kept: a package published today lists the same and its record was not rewritten; the drifted
        // entry stays out of the listing.
        expect(await listed(r, 'today')).toEqual(todayBefore);
        expect(await recordVersion(r, 'today')).toBe(todayVersion);
        expect(await listed(r, 'drifted')).toBeUndefined();

        // Kept: the step a second time changes nothing, and nor does a run after its claim is cleared.
        const versions = { old: await recordVersion(r, 'old'), today: todayVersion, drifted: await recordVersion(r, 'drifted') };
        await runOnceOnlyKeepSteps(r.storage, r.config);
        await r.storage.deleteMemory(`system@${r.node}`, STEP_KEY);
        await runOnceOnlyKeepSteps(r.storage, r.config);
        expect({ old: await recordVersion(r, 'old'), today: await recordVersion(r, 'today'), drifted: await recordVersion(r, 'drifted') }).toEqual(versions);
        expect((await listed(r, 'old'))?.descriptorUrl).toBe(old.descriptorUrl);
    }, 120_000);
});
