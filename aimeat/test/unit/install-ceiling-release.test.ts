/**
 * @file test/unit/install-ceiling-release.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description An uninstall frees the place an install reserved (quota/install-quotas.ts `reserve`, security
 *   review portion 29, F-5b86eef8f8). An owner at their last free place who uninstalls an extension and
 *   installs another within the reservation's lifetime gets the install; the same for a cortex at the
 *   node's last place; and an account erasure frees the places its installs reserved. The ceiling still
 *   refuses a second install while the first is installed.
 * @usage cd aimeat && pnpm exec vitest run test/unit/install-ceiling-release.test.ts
 * @version-history
 *   2026-12-25 — The setup makes each installer's account; no assertion changed.
 *   2026-12-21 — Initial (security review portion 29, F-5b86eef8f8).
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { rmSync, existsSync } from 'node:fs';
import { createStorage } from '../../src/storage/storage-factory.js';
import { standingAccount } from '../helpers/standing-account.js';
import type { Storage, ExtensionRecord } from '../../src/storage/interface.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import { writeExtensionRecord, uninstallExtension } from '../../src/services/extension/lifecycle.js';
import { installCortex, deleteCortex } from '../../src/services/cortex/lifecycle.js';
import { extensionInstallRefusal, releaseOwnerReservations } from '../../src/services/quota/install-quotas.js';

const SQLITE_PATH = `./test/.ceiling-release-${process.pid}.db`;
const NODE = 'node-1';
let storage: Storage;
let base: AimeatConfig;

beforeAll(async () => {
    storage = await createStorage({ provider: 'sqlite', sqlitePath: SQLITE_PATH });
    base = { ...loadConfig().config, nodeId: NODE, baseUrl: 'https://node.test' };
}, 60_000);
afterAll(async () => {
    await (storage as unknown as { close?: () => void | Promise<void> }).close?.();
    for (const s of ['', '-wal', '-shm']) if (existsSync(SQLITE_PATH + s)) { try { rmSync(SQLITE_PATH + s); } catch { /* scratch file */ } }
});

function ext(name: string, owner: string): ExtensionRecord {
    return {
        name, version: '1.0.0', description: 'ceiling', author: owner, status: 'inactive', requiredApis: [], actions: [],
        config: {}, limits: { memoryMb: 16, timeoutMs: 1000, maxApiCalls: 5 }, federation: { advertise: false, capabilities: [] },
        installedBy: owner, installedAt: new Date().toISOString(),
    } as ExtensionRecord;
}
const install = (config: AimeatConfig, name: string, owner: string) =>
    writeExtensionRecord({ storage, config }, ext(name, owner), { existing: null, ownerName: owner, actor: owner, isOperator: false });

const cortexManifest = (name: string, owner: string) =>
    `apiVersion: cortex.aimeat.org/v1\nkind: Extension\nmetadata:\n  name: ${name}\n  namespace: ${owner}\nspec:\n  version: "1.0.0"\n  components:\n    - type: lib\n      name: v.js\n      filename: v.js\n      exports: [v]\n`;
const cortexCaller = (owner: string) => ({ ownerName: owner, gaii: owner, identity: `${owner}@${NODE}`, isOperator: false });

describe('an uninstall frees the place its install reserved', () => {
    it('an owner at the last place uninstalls an extension and installs another at once', async () => {
        const owner = `alice${Date.now().toString(36)}`;
        await standingAccount(storage, owner);
        const config = { ...base, maxExtensionsPerOwner: 1, extensionMaxInstalled: 1000 };
        const first = await install(config, `${owner}-one`, owner);
        expect(first.ok, JSON.stringify(first)).toBe(true);
        // The ceiling holds while the first is installed.
        const second = await install(config, `${owner}-two`, owner);
        expect(!second.ok && 'code' in second && second.code).toBe('EXTENSION_LIMIT');
        expect(await uninstallExtension({ storage, config }, `${owner}-one`)).toBe(true);
        const again = await install(config, `${owner}-three`, owner);
        expect(again.ok, JSON.stringify(again)).toBe(true);
        expect((await storage.getExtension(`${owner}-three`))?.installedBy).toBe(owner);
    });

    it('a cortex at the node\'s last place is uninstalled and another installs at once', async () => {
        const owner = `bob${Date.now().toString(36)}`;
        await standingAccount(storage, owner);
        const installed = (await storage.listCortexExtensions({ lean: true })).length;
        const config = { ...base, cortexMaxInstalled: installed + 1 };
        const libs = { 'v.js': 'window.V = 1;' };
        const first = await installCortex({ storage, config }, cortexCaller(owner), { manifest: cortexManifest(`${owner}-cx1`, owner), libs });
        expect(first.ok, JSON.stringify(first)).toBe(true);
        const del = await deleteCortex({ storage, config }, cortexCaller(owner), `${owner}-cx1`, { force: true });
        expect(del.ok, JSON.stringify(del)).toBe(true);
        const again = await installCortex({ storage, config }, cortexCaller(owner), { manifest: cortexManifest(`${owner}-cx2`, owner), libs });
        expect(again.ok, JSON.stringify(again)).toBe(true);
        expect((await storage.getCortexExtension(`${owner}-cx2`))?.installedBy).toBe(owner);
    });

    it("an account erasure frees the places its installs reserved", async () => {
        const owner = `carol${Date.now().toString(36)}`;
        const config = { ...base, maxExtensionsPerOwner: 1, extensionMaxInstalled: 1000 };
        // A reservation whose record a storage cascade deleted (the erasure's own delete).
        expect(await extensionInstallRefusal({ storage, config }, owner, false, { reserve: `${owner}-gone` })).toBeNull();
        expect((await extensionInstallRefusal({ storage, config }, owner, false, { reserve: `${owner}-next` }))?.code).toBe('EXTENSION_LIMIT');
        await releaseOwnerReservations(storage, owner);
        // The account name, reused after the erasure, starts with its places free.
        expect(await extensionInstallRefusal({ storage, config }, owner, false, { reserve: `${owner}-next` })).toBeNull();
    });
});
