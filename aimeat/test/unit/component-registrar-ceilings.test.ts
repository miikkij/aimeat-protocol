/**
 * @file test/unit/component-registrar-ceilings.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A package's extension and cortex parts count against the install ceilings a direct
 *   install asks (security review portion 29, F-3a2878c7f4): the per-owner and node-wide extension
 *   ceilings and the node's cortex ceiling refuse a new part, on the real run and on a dry run, and
 *   nothing is written. A part under the ceilings registers, and a part whose name the owner already
 *   holds (a migration's replacement) is not counted, as a direct install counts only a new name.
 * @usage cd aimeat && pnpm exec vitest run test/unit/component-registrar-ceilings.test.ts
 * @version-history
 *   2026-12-25 — The setup makes each installer's account; no assertion changed.
 *   2026-12-21 — Initial (security review portion 29, F-3a2878c7f4).
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { rmSync, existsSync } from 'node:fs';
import { createStorage } from '../../src/storage/storage-factory.js';
import { standingAccount } from '../helpers/standing-account.js';
import type { Storage, ExtensionRecord, CortexExtensionRecord } from '../../src/storage/interface.js';
import { registerComponent, deleteComponent, type ComponentRegistrationInput } from '../../src/services/component/registrar.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';

const SQLITE_PATH = `./test/.registrar-ceilings-${process.pid}.db`;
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

const extContent = (name: string) => JSON.stringify({
    manifest: `extension: "1.0"\nmetadata:\n  name: "${name}"\n  version: "1.0.0"\n  description: "ceiling test"\n  author: "alice"\nrequired_apis:\n  - memory\nactions:\n  - id: hello\n    method: POST\n    path: "/v1/ext/${name}/hello"\n    script: "actions/hello.js"\nlimits:\n  memory_mb: 16\n  timeout_ms: 2000\n  max_api_calls: 10\nfederation:\n  advertise: false\n`,
    scripts: { 'actions/hello.js': 'export default async function() { return { ok: true }; }' },
});
const cortexContent = (name: string) => JSON.stringify({
    manifest: `apiVersion: cortex.aimeat.org/v1\nkind: Extension\nmetadata:\n  name: ${name}\nspec:\n  version: "1.0.0"\n  components:\n    - type: lib\n      name: v.js\n      filename: v.js\n      exports: [v]\n`,
    libs: { 'v.js': 'window.V = 1;' },
});

function input(config: AimeatConfig, type: 'extension' | 'cortex', registeredAs: string, owner: string, dryRun = false): ComponentRegistrationInput {
    return {
        config, dryRun, componentId: registeredAs, type, registeredAs, label: registeredAs,
        content: type === 'extension' ? extContent('ceilext') : cortexContent('ceilcx'),
        owner, ownerGaii: `${owner}@${NODE}`, packageName: 'ceilings',
    };
}

async function plantExtension(name: string, owner: string): Promise<void> {
    await storage.createExtension({
        name, version: '1.0.0', description: 'planted', author: owner, status: 'active', requiredApis: [], actions: [],
        config: {}, limits: { memoryMb: 16, timeoutMs: 1000, maxApiCalls: 5 }, federation: { advertise: false, capabilities: [] },
        installedBy: owner, installedAt: new Date().toISOString(),
    } as ExtensionRecord);
}

describe("a package's extension and cortex parts ask the install ceilings", () => {
    it('the per-owner extension ceiling refuses a new part on a dry run and on the run, and writes nothing', async () => {
        const owner = `alice${Date.now().toString(36)}`;
        await standingAccount(storage, owner);
        const config = { ...base, maxExtensionsPerOwner: 1, extensionMaxInstalled: 1000 };
        await plantExtension(`${owner}-own-one`, owner);
        const name = `${owner}-pkg-ext`;
        for (const dry of [true, false]) {
            const out = await registerComponent(storage, input(config, 'extension', name, owner, dry));
            expect(out.success, JSON.stringify(out)).toBe(false);
            expect(out.error).toMatch(/^EXTENSION_LIMIT: /);
            // The direct install's status and code, and the setting that raises the ceiling.
            expect(out.refusal?.status).toBe(429);
            expect(out.refusal?.code).toBe('EXTENSION_LIMIT');
            expect(out.refusal?.message).toContain('extensions.max_per_owner');
        }
        expect(await storage.getExtension(name)).toBeNull();
        // Use kept: the part the owner already holds under that name is replaced, not counted.
        const held = `${owner}-own-one`;
        const again = await registerComponent(storage, input(config, 'extension', held, owner, true));
        expect(again.success, JSON.stringify(again)).toBe(true);
    });

    it('the node-wide extension ceiling refuses a new part', async () => {
        const owner = `bob${Date.now().toString(36)}`;
        await standingAccount(storage, owner);
        const installed = (await storage.listExtensions({ lean: true })).length;
        const config = { ...base, maxExtensionsPerOwner: 1000, extensionMaxInstalled: installed };
        const out = await registerComponent(storage, input(config, 'extension', `${owner}-pkg-ext`, owner));
        expect(out.error).toMatch(/^LIMIT_EXCEEDED: /);
        expect(out.refusal).toMatchObject({ status: 409, code: 'LIMIT_EXCEEDED' });
        expect(out.refusal?.message).toContain('extensions.max_installed');
        expect(await storage.getExtension(`${owner}-pkg-ext`)).toBeNull();
    });

    it("the node's cortex ceiling refuses a new cortex part, and one under it registers", async () => {
        const owner = `carol${Date.now().toString(36)}`;
        await standingAccount(storage, owner);
        const installed = (await storage.listCortexExtensions({ lean: true })).length;
        const full = { ...base, cortexMaxInstalled: installed };
        const refused = await registerComponent(storage, input(full, 'cortex', `${owner}-pkg-cx`, owner));
        expect(refused.error).toMatch(/^QUOTA_EXCEEDED: /);
        expect(refused.refusal).toMatchObject({ status: 413, code: 'QUOTA_EXCEEDED' });
        expect(refused.refusal?.message).toContain('cortex.max_installed');
        expect(await storage.getCortexExtension(`${owner}-pkg-cx`)).toBeNull();
        // Use kept: with room, the part registers and is stored.
        const room = { ...base, cortexMaxInstalled: installed + 1 };
        const ok = await registerComponent(storage, input(room, 'cortex', `${owner}-pkg-cx`, owner));
        expect(ok.success, JSON.stringify(ok)).toBe(true);
        expect((await storage.getCortexExtension(`${owner}-pkg-cx`) as CortexExtensionRecord | null)?.installedBy).toBe(owner);
    });

    it('two package installs at the last free place: one registers, the other is refused (F-5b86eef8f8)', async () => {
        const owner = `erin${Date.now().toString(36)}`;
        await standingAccount(storage, owner);
        const config = { ...base, maxExtensionsPerOwner: 1, extensionMaxInstalled: 1000 };
        const outs = await Promise.all([1, 2].map(i => registerComponent(storage, input(config, 'extension', `${owner}-race-${i}`, owner))));
        expect(outs.filter(o => o.success).length, JSON.stringify(outs)).toBe(1);
        expect(outs.filter(o => o.refusal?.code === 'EXTENSION_LIMIT').length).toBe(1);
        expect((await storage.listExtensions({ lean: true, installedBy: owner })).length).toBe(1);

        const cx = `${owner}-cx`;
        const installed = (await storage.listCortexExtensions({ lean: true })).length;
        const one = { ...base, cortexMaxInstalled: installed + 1 };
        const cxs = await Promise.all([1, 2].map(i => registerComponent(storage, input(one, 'cortex', `${cx}-${i}`, owner))));
        expect(cxs.filter(o => o.success).length, JSON.stringify(cxs)).toBe(1);
        expect(cxs.filter(o => o.refusal?.code === 'QUOTA_EXCEEDED').length).toBe(1);
    });

    it("a package install rolled back after its reservation does not block the owner's retry", async () => {
        const owner = `frank${Date.now().toString(36)}`;
        await standingAccount(storage, owner);
        const config = { ...base, maxExtensionsPerOwner: 1, extensionMaxInstalled: 1000 };
        const first = await registerComponent(storage, input(config, 'extension', `${owner}-try-1`, owner));
        expect(first.success, JSON.stringify(first)).toBe(true);
        // The rollback of the failed package install removes the part it registered.
        expect(await deleteComponent(storage, 'extension', `${owner}-try-1`, `${owner}@${NODE}`)).toBe(true);
        // The retry installs under a fresh name, within the reservation's lifetime.
        const retry = await registerComponent(storage, input(config, 'extension', `${owner}-try-2`, owner));
        expect(retry.success, JSON.stringify(retry)).toBe(true);
        expect((await storage.getExtension(`${owner}-try-2`))?.installedBy).toBe(owner);
    });

    it('an extension part under the ceilings registers and is stored', async () => {
        const owner = `dave${Date.now().toString(36)}`;
        await standingAccount(storage, owner);
        const config = { ...base, maxExtensionsPerOwner: 1000, extensionMaxInstalled: 1000 };
        const out = await registerComponent(storage, input(config, 'extension', `${owner}-pkg-ext`, owner));
        expect(out.success, JSON.stringify(out)).toBe(true);
        expect((await storage.getExtension(`${owner}-pkg-ext`))?.installedBy).toBe(owner);
    });
});
