/**
 * @file test/unit/component-name-reinstall.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description An account that uninstalls its `<account>/<name>` and installs it again keeps what its
 *   published apps reach: its own extension and library, not the ones another account holds under the
 *   plain name (services/component-address/address.ts, newPlace).
 * @usage cd aimeat && pnpm exec vitest run test/unit/component-name-reinstall.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-26 — Initial.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { existsSync, rmSync } from 'node:fs';
import { requirePostgresWhenAsked } from './postgres-arm.js';
import { createStorage } from '../../src/storage/storage-factory.js';
import { loadConfig } from '../../src/config.js';
import { newAppId } from '../../src/utils/app-id.js';
import type { CortexExtensionRecord, ExtensionRecord, Storage } from '../../src/storage/interface.js';
import { cortexMeantInPage, findExtension, placeCortexInstall, placeExtensionInstall } from '../../src/services/component-address/address.js';
import { appNameContext } from '../../src/services/component-address/app-name-context.js';
import { uninstallExtension } from '../../src/services/extension/lifecycle.js';
import { removeCortex } from '../../src/services/cortex/lifecycle.js';

requirePostgresWhenAsked('component-name-reinstall');

const NODE = 'n';
const SQLITE_PATH = `./test/.component-name-reinstall-${process.pid}.db`;
const PG_URL = process.env.DATABASE_URL ?? '';
const config = { ...loadConfig().config, nodeId: NODE, baseUrl: 'https://n.test' };
const provs: Array<{ name: string; storage: Storage }> = [];
const pause = () => new Promise(r => setTimeout(r, 5));

beforeAll(async () => {
    provs.push({ name: 'sqlite', storage: await createStorage({ provider: 'sqlite', sqlitePath: SQLITE_PATH }) });
    if (PG_URL) provs.push({ name: 'postgres-kysely', storage: await createStorage({ provider: 'postgres-kysely', dbUrl: PG_URL }) });
}, 60_000);
afterAll(async () => {
    for (const { storage } of provs) await (storage as unknown as { close?: () => void | Promise<void> }).close?.();
    for (const s of ['', '-wal', '-shm']) if (existsSync(SQLITE_PATH + s)) { try { rmSync(SQLITE_PATH + s); } catch { /* scratch file */ } }
});

const ext = (name: string, installedBy: string): ExtensionRecord => ({
    name, version: '1.0.0', description: 'reinstall', author: installedBy, status: 'active', requiredApis: [], actions: [], config: {},
    limits: { memoryMb: 16, timeoutMs: 1000, maxApiCalls: 1 }, federation: { advertise: false, capabilities: [] }, installedBy, installedAt: new Date().toISOString(),
} as ExtensionRecord);
const cortex = (name: string, installedBy: string): CortexExtensionRecord => ({
    name, namespace: 'community', shortName: name, apiVersion: 'cortex.aimeat.org/v1', version: '1.0.0', description: 'reinstall',
    author: installedBy, tags: [], labels: {}, status: 'installed', visibility: 'public', installedAt: new Date().toISOString(), installedBy, manifest: '', components: [],
    activationArtifacts: { schemaKeys: [], promptKeys: [], actionIds: [], boardIds: [], seedDataKeys: [], ontologyKeys: [], libFiles: [] },
} as unknown as CortexExtensionRecord);
const installExt = async (storage: Storage, owner: string, n: string) => { const r = ext(n, owner); await placeExtensionInstall(storage, { owner }, r); await storage.createExtension(r); return r.name; };
const installCx = async (storage: Storage, owner: string, n: string) => { const r = cortex(n, owner); await placeCortexInstall(storage, { owner }, r); await storage.createCortexExtension(r); return r.name; };

async function each(run: (a: { storage: Storage; at: string; ann: string; bea: string; n: string; app: () => NonNullable<ReturnType<typeof appNameContext>> }) => Promise<void>): Promise<void> {
    for (const { name, storage } of provs) {
        const s = `${Date.now().toString(36)}${Math.floor(Math.random() * 1e6).toString(36)}`;
        const ann = `ann${s}`, bea = `bea${s}`, n = `weather${s}`;
        await run({ storage, at: name, ann, bea, n, app: () => appNameContext({ storage, config }, `${ann}/shop.html`, null)! });
    }
}
const publishShop = (storage: Storage, owner: string) =>
    storage.ensureAppIdentity({ ownerGhii: `${owner}@${NODE}`, ownerName: owner, filename: 'shop.html', appId: newAppId(), createdAt: new Date().toISOString() });

describe('DELETE and then POST of an account\'s own extension or library', () => {
    it('her published app goes on reaching her extension, not the other account\'s', () => each(async ({ storage, at, ann, bea, n, app }) => {
        expect(await installExt(storage, bea, n)).toBe(n);
        expect(await installExt(storage, ann, n)).toBe(`${ann}/${n}`);
        await pause();
        await publishShop(storage, ann);
        expect((await findExtension(storage, n, app()))?.name, `${at}: before`).toBe(`${ann}/${n}`);
        await uninstallExtension({ storage, config }, `${ann}/${n}`);
        await pause();
        expect(await installExt(storage, ann, n)).toBe(`${ann}/${n}`);
        expect.soft((await findExtension(storage, n, app()))?.name, `${at}: after`).toBe(`${ann}/${n}`);
    }));

    it('a record from before the dates has none after a reinstall either', () => each(async ({ storage, at, ann, n }) => {
        await storage.createExtension(ext(`${ann}/${n}`, ann));
        await uninstallExtension({ storage, config }, `${ann}/${n}`);
        const again = ext(`${ann}/${n}`, ann);
        await placeExtensionInstall(storage, { owner: ann }, again);
        expect(again.nameSince, at).toBeUndefined();
    }));

    it('the date is the account\'s own: another account\'s install of the name takes none, and an erasure removes it', () => each(async ({ storage, at, ann, bea, n }) => {
        await storage.createOwner({ name: ann, displayName: ann, publicKey: `pk-${ann}`, roles: ['owner'], createdAt: '2026-12-01T00:00:00.000Z' } as never);
        await installExt(storage, bea, n);
        await installExt(storage, ann, n);
        await uninstallExtension({ storage, config }, `${ann}/${n}`);
        expect((await storage.getReleasedComponentName('extension', `${ann}/${n}`))?.holder, at).toBe(ann);
        const carol = ext(n, `carol${ann}`);
        const before = Date.now();
        await placeExtensionInstall(storage, { owner: `carol${ann}` }, carol);
        expect(Date.parse(carol.nameSince!), at).toBeGreaterThanOrEqual(before);
        await storage.deleteOwner(ann);
        expect(await storage.getReleasedComponentName('extension', `${ann}/${n}`), at).toBeNull();
    }));

    it('and her page goes on loading her library', () => each(async ({ storage, at, ann, bea, n, app }) => {
        expect(await installCx(storage, bea, n)).toBe(n);
        expect(await installCx(storage, ann, n)).toBe(`${ann}/${n}`);
        await pause();
        await publishShop(storage, ann);
        expect((await cortexMeantInPage(storage, n, app()))?.name, `${at}: before`).toBe(`${ann}/${n}`);
        await removeCortex(storage, (await storage.getCortexExtension(`${ann}/${n}`))!, { gaii: ann, identity: `${ann}@${NODE}` });
        await pause();
        expect(await installCx(storage, ann, n)).toBe(`${ann}/${n}`);
        expect.soft((await cortexMeantInPage(storage, n, app()))?.name ?? n, `${at}: after`).toBe(`${ann}/${n}`);
    }));
});
