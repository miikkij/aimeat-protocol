/**
 * @file test/unit/datapackage-withdrawn-publish.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A withdrawn data package and the earlier versions of a narrowed one (secaudit m11),
 *   against SqliteStorage(':memory:') with the audience boot step run, as on a node that serves:
 *     F-fb89fd1c88  GET /v1/pub (routes/storage-files.ts) serves an earlier public version of a package
 *                   narrowed to members, or withdrawn, to no reader the package's audience refuses; the
 *                   owner and a member still read it, and a public package's earlier public version
 *                   stays open to anyone.
 *     F-70b50d77ab  after a withdrawal the publish gate asks a raise to public as of a first version; an
 *                   extension's publish and an approved publish request made before the withdrawal do
 *                   not bring the package back; the owner's and an agent's own publish do.
 *     F-36e7ad6604  a scheduled data product run does not publish a withdrawn package and says how to
 *                   restore it; the owner's run by hand restores it, and a scheduled run of a package
 *                   that is not withdrawn publishes as before.
 *     F-8c8f28f01c  a failure recorded for a name with no published version is private, and a name that
 *                   is no package name is refused; a published package keeps its tier and its error.
 *     C4            the owner's package list and the data product list take the withdrawal from the
 *                   service's record, so a pointer with its mark cleared still lists withdrawn.
 *     C8            a pointer that is not JSON is no package to openPackage and listPackages.
 *   Each was seen red on the source before the change.
 * @usage cd aimeat && pnpm exec vitest run test/unit/datapackage-withdrawn-publish.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-14 — Initial (secaudit m11).
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import express from 'express';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import { setThisNodeId } from '../../src/utils/gaii.js';
import { storageFilesRouter } from '../../src/routes/storage-files.js';
import { publishPackage, openPackage, listPackages, recordFailure, type ProducedBy } from '../../src/services/datapackage/store.js';
import { withdrawPackage } from '../../src/services/datapackage/withdraw.js';
import { recordDatapackageAudiencesOnce, trustedPackageOf } from '../../src/services/datapackage-record/audience-record.js';
import { datapackageGateOf } from '../../src/services/datapackage/publish-ask.js';
import { makeExtensionDataPackage } from '../../src/services/datapackage/ext-capability.js';
import { applyDatapackagePublish } from '../../src/services/publish-decisions/internal/apply-datapackage.js';
import { latestKey } from '../../src/services/datapackage-record/contract.js';
import { callerFromAuth } from '../../src/services/caller-context.js';
import { defineProduct, runStored } from '../../src/services/dataproduct/service.js';
import { productListFacts } from '../../src/services/dataproduct/internal/list-facts.js';
import type { PublishRequest } from '../../src/services/publish-requests/store.js';

const N = 'dp-m11-node';
const ALICE = `alice@${N}`;
const AGENT = `claude#alice@${N}`;
let storage: SqliteStorage;
let config: AimeatConfig;
let deps: { storage: SqliteStorage; config: AimeatConfig };

const byOwner: ProducedBy = { gaii: ALICE, kind: 'manual' };
const caller = { owner: 'alice', visitor: false, kind: 'owner', anonymous: false, has: () => true };

async function publish(name: string, rows: Array<Record<string, unknown>>, visibility: string, producedBy: ProducedBy = byOwner) {
    return publishPackage(deps, ALICE, { name, changes: `rows ${rows.length}`, visibility, resources: [{ name: 'rows', rows, schema: 'infer' }] }, producedBy);
}
function okHash(out: Awaited<ReturnType<typeof publish>>): { hash: string; csvPath: string } {
    if (!out.ok) throw new Error(`publish refused: ${out.code} ${out.message}`);
    return { hash: out.contentHash, csvPath: new URL(out.resources[0]!.url).pathname };
}
const withdrawnAt = async (name: string) => (await trustedPackageOf(storage, N, ALICE, name))?.trusted.withdrawnAt;

beforeAll(async () => {
    setThisNodeId(N);
    storage = new SqliteStorage(':memory:');
    config = { ...loadConfig().config, nodeId: N, baseUrl: 'http://localhost', classificationMode: 'off', aiProvenance: false } as AimeatConfig;
    deps = { storage, config };
    const stamp = new Date().toISOString();
    for (const name of ['alice', 'bob']) await storage.createOwner({ name, displayName: name, publicKey: 'pk', roles: ['owner'], createdAt: stamp } as never);
    await recordDatapackageAudiencesOnce(storage, { nodeId: N });
});
afterAll(() => { setThisNodeId(null); storage.close(); });

describe('GET /v1/pub and an earlier public version (F-fb89fd1c88)', () => {
    let server: http.Server;
    let base: string;
    const as: Record<string, unknown> = {
        owner: { sub: 'alice', owner: 'alice', roles: ['owner'], scopes: [] },
        bob: { sub: 'bob', owner: 'bob', roles: ['owner'], scopes: [] },
    };
    const get = async (path: string, who?: string) => (await fetch(`${base}${path}`, { headers: who ? { 'x-test-as': who } : {} })).status;
    let narrowed: string; let pubpub: string; let gone: string;

    beforeAll(async () => {
        const app = express();
        app.use((req, _res, next) => { const w = req.headers['x-test-as']; if (typeof w === 'string' && as[w]) req.auth = as[w] as never; next(); });
        app.use(storageFilesRouter(config, storage));
        server = http.createServer(app);
        await new Promise<void>(r => server.listen(0, '127.0.0.1', r));
        base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
        narrowed = okHash(await publish('narrowed', [{ a: 1 }], 'public')).csvPath;
        okHash(await publish('narrowed', [{ a: 2 }], 'members'));
        pubpub = okHash(await publish('pubpub', [{ a: 1 }], 'public')).csvPath;
        okHash(await publish('pubpub', [{ a: 2 }], 'public'));
        gone = okHash(await publish('gone', [{ a: 1 }], 'public')).csvPath;
        okHash(await publish('gone', [{ a: 2 }], 'members'));
        expect((await withdrawPackage(deps, caller, 'alice', 'gone', { purge: false })).ok).toBe(true);
    });
    afterAll(async () => { await new Promise<void>(r => server.close(() => r())); });

    it('a package narrowed to members: its earlier public version is absent to a reader with no account', async () => {
        expect(await get(narrowed)).toBe(404);
    });
    it('a withdrawn package: its earlier public version is absent to a reader with no account', async () => {
        expect(await get(gone)).toBe(404);
    });
    it('kept: the owner and a member read the earlier version, and a public package\'s earlier public version stays open to anyone', async () => {
        expect(await get(narrowed, 'owner')).toBe(200);
        expect(await get(narrowed, 'bob')).toBe(200);
        expect(await get(pubpub)).toBe(200);
    });
});

describe('a withdrawn package is brought back only by a publish a person asked for (F-70b50d77ab, F-36e7ad6604)', () => {
    it('the gate asks a raise to public of a withdrawn public package, as of a first version', async () => {
        okHash(await publish('asked', [{ a: 1 }], 'public'));
        await withdrawPackage(deps, caller, 'alice', 'asked', { purge: false });
        const gate = await datapackageGateOf(deps, () => ({ kind: 'ask', requester: { principal: AGENT, kind: 'agent' } as never }), ALICE, 'asked', 'public');
        expect(gate.kind === 'go' && gate.requester !== null && gate.visibility === 'private').toBe(true);
    });

    it('an extension does not publish a withdrawn package again; the withdrawal stands and nothing opens', async () => {
        okHash(await publish('ext-pkg', [{ a: 1 }], 'public'));
        await withdrawPackage(deps, caller, 'alice', 'ext-pkg', { purge: false });
        const ext = makeExtensionDataPackage({ config, storage, ownerGhii: ALICE, producedBy: { gaii: ALICE, kind: 'manual', extension: 'feeder' } });
        await expect(ext.publish({ name: 'ext-pkg', changes: 'again', resources: [{ name: 'rows', rows: [{ a: 1 }], schema: 'infer' }] }))
            .rejects.toThrow(/PACKAGE_WITHDRAWN: .*restore it/);
        expect(await withdrawnAt('ext-pkg')).toBeTruthy();
        expect(await openPackage(deps, 'pkg:alice/ext-pkg', N, null)).toBeNull();
    });

    it('an app grant does not publish a withdrawn package again', async () => {
        okHash(await publish('app-pkg', [{ a: 1 }], 'members'));
        await withdrawPackage(deps, caller, 'alice', 'app-pkg', { purge: false });
        const out = await publish('app-pkg', [{ a: 1 }], 'members', { gaii: ALICE, kind: 'app', app: 'alice/shop.html' });
        expect(!out.ok && out.code).toBe('PACKAGE_WITHDRAWN');
        expect(await withdrawnAt('app-pkg')).toBeTruthy();
    });

    it('an approved publish request made before the withdrawal does not make the package public again', async () => {
        const { hash } = okHash(await publish('req-pkg', [{ a: 1 }], 'members'));
        await withdrawPackage(deps, caller, 'alice', 'req-pkg', { purge: false });
        const request = { target: { owner: ALICE, name: 'req-pkg', version: hash }, change: { field: 'visibility', from: 'members', to: 'public' } } as unknown as PublishRequest;
        const applied = await applyDatapackagePublish(deps, ALICE, request);
        expect(applied.ok).toBe(false);
        expect(!applied.ok && applied.reason).toMatch(/withdrawn/);
        expect(await withdrawnAt('req-pkg')).toBeTruthy();
        expect(await openPackage(deps, 'pkg:alice/req-pkg', N, null)).toBeNull();
    });

    it('kept: the owner\'s own publish and an agent\'s publish restore a withdrawn package', async () => {
        okHash(await publish('own-pkg', [{ a: 1 }], 'public'));
        await withdrawPackage(deps, caller, 'alice', 'own-pkg', { purge: false });
        okHash(await publish('own-pkg', [{ a: 1 }], 'public'));
        expect(await withdrawnAt('own-pkg')).toBeUndefined();
        expect(await openPackage(deps, 'pkg:alice/own-pkg', N, null)).not.toBeNull();
        okHash(await publish('agent-pkg', [{ a: 1 }], 'private'));
        await withdrawPackage(deps, caller, 'alice', 'agent-pkg', { purge: false });
        okHash(await publish('agent-pkg', [{ a: 2 }], 'private', { gaii: AGENT, kind: 'agent' }));
        expect(await withdrawnAt('agent-pkg')).toBeUndefined();
    });

    describe('a data product run', () => {
        const ownerCaller = () => callerFromAuth({ sub: 'alice', owner: 'alice', roles: ['owner'], scopes: [] }, N, storage);
        const ctx = (schedule?: string) => ({ deps, caller: ownerCaller(), ...(schedule ? { schedule } : {}) });
        beforeAll(async () => {
            const at = new Date().toISOString();
            await storage.setMemory({ key: 'dpr.budget', ownerGaii: ALICE, value: { items: [{ kunta: 'Espoo', b: 1 }, { kunta: 'Vantaa', b: 2 }] },
                visibility: 'private', tags: [], ttlHours: null, version: 1, createdAt: at, updatedAt: at } as never);
            const d = await defineProduct(ctx(), 'budget', { visibility: 'private', sources: [{ kind: 'memory', key: 'dpr.budget', rows_at: 'items' }] });
            expect(d.ok).toBe(true);
        });

        it('kept: a scheduled run of a package that is not withdrawn publishes', async () => {
            const r = await runStored(ctx('0 7 * * 1'), 'budget');
            expect(r.ok).toBe(true);
        });

        it('a scheduled run does not publish the withdrawn package, says how to restore it, and the withdrawal stands', async () => {
            await withdrawPackage(deps, caller, 'alice', 'budget', { purge: false });
            const r = await runStored(ctx('0 7 * * 1'), 'budget');
            expect(r.ok).toBe(false);
            expect(!r.ok && r.code).toBe('PACKAGE_WITHDRAWN');
            expect(!r.ok && r.message).toMatch(/runs its data product by hand/);
            expect(await withdrawnAt('budget')).toBeTruthy();
            expect(await openPackage(deps, 'pkg:alice/budget', N, ownerCaller().auth)).toBeNull();
        });

        it('C4: a pointer with its mark cleared still lists withdrawn, in the package list and the product list', async () => {
            const file = await storage.getStorageFile(ALICE, latestKey('budget'));
            const p = JSON.parse(file!.data.toString('utf8')) as Record<string, unknown>;
            delete p.status; delete p.withdrawnAt;
            const data = Buffer.from(JSON.stringify(p), 'utf8');
            await storage.createStorageFile({ ...file!, data, size: data.length, createdAt: new Date().toISOString() });
            expect((await listPackages(deps, ALICE)).find(x => x.name === 'budget')?.status).toBe('withdrawn');
            expect((await productListFacts(deps, ALICE, ['budget'])).get('budget')?.package?.withdrawn).toBe(true);
        });

        it('kept: the owner\'s run by hand restores it', async () => {
            const r = await runStored(ctx(), 'budget');
            expect(r.ok).toBe(true);
            expect(await withdrawnAt('budget')).toBeUndefined();
            expect(await openPackage(deps, 'pkg:alice/budget', N, ownerCaller().auth)).not.toBeNull();
        });
    });
});

describe('a recorded failure (F-8c8f28f01c)', () => {
    it('for a name with no published version is private, and a name that is no package name is refused', async () => {
        const ext = makeExtensionDataPackage({ config, storage, ownerGhii: ALICE, producedBy: { gaii: ALICE, kind: 'manual', extension: 'feeder' } });
        await ext.fail('never-published', 'the caller\'s text');
        expect((await storage.getStorageFileMeta(ALICE, latestKey('never-published')))?.visibility).toBe('private');
        await expect(ext.fail('../escape', 'x')).rejects.toThrow(/INVALID_INPUT/);
        expect(await storage.getStorageFileMeta(ALICE, latestKey('../escape'))).toBeNull();
    });

    it('kept: a published package keeps its tier and carries the error', async () => {
        okHash(await publish('failing', [{ a: 1 }], 'public'));
        await recordFailure(deps, ALICE, 'failing', 'SOURCE_UNAVAILABLE: the source did not answer');
        expect((await storage.getStorageFileMeta(ALICE, latestKey('failing')))?.visibility).toBe('public');
        expect((await listPackages(deps, ALICE)).find(x => x.name === 'failing')?.lastError?.message).toMatch(/SOURCE_UNAVAILABLE/);
        expect(await openPackage(deps, 'pkg:alice/failing', N, null)).not.toBeNull();
    });
});

describe('a pointer that is not JSON (C8)', () => {
    it('is no package to openPackage and listPackages, as to every other read', async () => {
        const data = Buffer.from('{ not json', 'utf8');
        await storage.createStorageFile({ key: latestKey('broken'), ownerGaii: ALICE, visibility: 'private', mimeType: 'application/json', size: data.length, data, createdAt: new Date().toISOString() });
        expect(await openPackage(deps, 'pkg:alice/broken', N, { sub: 'alice', owner: 'alice', roles: ['owner'], scopes: [] })).toBeNull();
        expect((await listPackages(deps, ALICE)).some(x => x.name === 'broken')).toBe(false);
    });
});
