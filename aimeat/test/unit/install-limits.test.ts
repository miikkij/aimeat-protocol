/**
 * @file test/unit/install-limits.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The two limits on what people install (services/quota/install-quotas.ts), on real SQLite
 *   storage, at the numbers a node runs with by default: what the node ships counts nowhere, the
 *   node-wide limit grows with the accounts, a number the operator set is the limit as it is, 0 refuses
 *   every new install, and an account past its limit from before is refused only a new one.
 * @usage cd aimeat && pnpm exec vitest run test/unit/install-limits.test.ts
 * @version-history
 *   v1.2.0 — 2026-12-26 — The automatic value is -1 and 0 refuses; beside a node-wide number the operator
 *     set, an account has no cortex limit of its own.
 *   v1.1.0 — 2026-12-25 — The extension limits.
 *   v1.0.0 — 2026-12-25 — Initial.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { applyConfigOverrides, loadConfig, type AimeatConfig } from '../../src/config.js';
import { ConfigProvenance } from '../../src/services/config/provenance.js';
import type { CortexExtensionRecord, ExtensionRecord, OwnerRecord, Storage } from '../../src/storage/interface.js';
import { createStorage } from '../../src/storage/storage-factory.js';
import { cortexInstallRefusal, extensionInstallRefusal } from '../../src/services/quota/install-quotas.js';

type TestStorage = Storage & { close(): void | Promise<void> };
let storage: TestStorage;

const DEFAULTS = { cortexMaxInstalled: -1, maxCortexPerOwner: -1, extensionMaxInstalled: -1, maxExtensionsPerOwner: 100 } as AimeatConfig;
const at = '2026-01-01T00:00:00.000Z';

/** A cortex as an install before the limit stored it: no field this change added. */
const cortexes = async (owner: string, count: number, prefix = owner.replace(/\W/g, '')) => {
    for (let i = 0; i < count; i++) {
        await storage.createCortexExtension({
            name: `${prefix}-lib-${i}`, namespace: owner, shortName: `lib-${i}`, apiVersion: 'v1', version: '1.0.0', description: 'x',
            author: owner, tags: [], labels: {}, status: 'active', visibility: 'private', installedAt: at, installedBy: owner, manifest: '', components: [],
            activationArtifacts: { schemaKeys: [], promptKeys: [], actionIds: [], boardIds: [], seedDataKeys: [], ontologyKeys: [], libFiles: [] },
        } as unknown as CortexExtensionRecord);
    }
};
const account = (name: string, roles: string[] = ['owner']) =>
    storage.createOwner({ name, publicKey: 'pk', roles, createdAt: at } as unknown as OwnerRecord);
const cortex = (owner: string, config = DEFAULTS, isOperator = false) =>
    cortexInstallRefusal({ storage, config }, true, { owner, isOperator });

beforeEach(async () => { storage = await createStorage({ provider: 'sqlite', sqlitePath: ':memory:' }) as TestStorage; });
afterEach(async () => { await storage.close(); });

describe('how many cortexes one account and one node hold', () => {
    it('one account full to its limit leaves room for the next one, and for the operator', async () => {
        await account('alice'); await account('bob'); await account('dave', ['owner', 'operator']);
        await cortexes('system@old-node', 13);
        await cortexes('alice', 100);
        expect(await cortex('alice')).toMatchObject({ status: 429, code: 'CORTEX_LIMIT' });
        // Before, the node-wide 50 was full here for everybody.
        expect(await cortex('bob')).toBeNull();
        expect(await cortex('dave', DEFAULTS, true)).toBeNull();
    });

    it('the operator\'s account is not bound by the number per account, in person or by its agent', async () => {
        await account('dave', ['owner', 'operator']); await account('alice');
        await cortexes('dave', 120);
        expect(await cortex('dave', DEFAULTS, true)).toBeNull();
        expect(await cortex('dave', DEFAULTS, false)).toBeNull();
    });

    it('a small node keeps the 50 places it had, without the shipped ones taking any', async () => {
        await account('alice');
        await cortexes('system@old-node', 13);
        await cortexes('alice', 49);
        expect(await cortex('alice', { ...DEFAULTS, maxCortexPerOwner: 10_000 })).toBeNull();
    });

    it('beside a node-wide number the operator set, an account with 100 installs the next one, up to that number', async () => {
        await account('alice'); await account('bob');
        const config = { ...DEFAULTS, cortexMaxInstalled: 500 };
        await cortexes('system@old-node', 13);
        await cortexes('alice', 100);
        expect(await cortex('alice', config)).toBeNull();
        await cortexes('alice', 399, 'more');
        expect(await cortex('alice', config)).toBeNull();
        await cortexes('alice', 1, 'last');
        const full = { status: 413, code: 'QUOTA_EXCEEDED', message: expect.stringContaining('Maximum 500 ') as string };
        expect(await cortex('alice', config)).toMatchObject(full);
        expect(await cortex('bob', config)).toMatchObject(full);
        expect(await cortex('dave', config, true)).toMatchObject(full);
    });

    it('a number per account the operator set holds exactly, beside a node-wide number too', async () => {
        await account('alice'); await account('bob');
        await cortexes('alice', 3);
        for (const cortexMaxInstalled of [-1, 500]) {
            const config = { ...DEFAULTS, cortexMaxInstalled, maxCortexPerOwner: 3 };
            expect(await cortex('alice', config)).toMatchObject({ status: 429, code: 'CORTEX_LIMIT' });
            expect(await cortex('bob', config)).toBeNull();
            const none = { ...config, maxCortexPerOwner: 0 };
            expect(await cortex('bob', none)).toMatchObject({ code: 'CORTEX_LIMIT' });
            expect(await cortex('bob', none, true)).toBeNull();
        }
    });

    it('an account past its limit from before is asked nothing for a name it has', async () => {
        await account('alice');
        await cortexes('alice', 5);
        const config = { ...DEFAULTS, maxCortexPerOwner: 3 };
        expect(await cortexInstallRefusal({ storage, config }, false, { owner: 'alice', isOperator: false }, { reserve: 'alice-lib-0' })).toBeNull();
        expect(await cortex('alice', config)).toMatchObject({ code: 'CORTEX_LIMIT' });
        expect(await storage.listCortexExtensions({ lean: true })).toHaveLength(5);
    });
});

/** An extension as an install before the limit stored it. */
const extensions = async (owner: string, count: number, prefix = owner.replace(/\W/g, '')) => {
    for (let i = 0; i < count; i++) {
        await storage.createExtension({
            name: `${prefix}-ext-${i}`, version: '1.0.0', description: 'x', author: owner, status: 'active', requiredApis: [], actions: [], config: {},
            limits: { memoryMb: 16, timeoutMs: 1000, maxApiCalls: 10 }, federation: { advertise: false, capabilities: [] }, installedBy: owner, installedAt: at,
        } as ExtensionRecord);
    }
};
const extension = (owner: string, config = DEFAULTS, isOperator = false) =>
    extensionInstallRefusal({ storage, config }, owner, isOperator);

describe('how many extensions one account and one node hold', () => {
    it('five accounts full to their limit leave room for the sixth, and for the operator', async () => {
        const full = ['alice', 'bob', 'carol', 'erin', 'frank'];
        for (const n of [...full, 'grace']) await account(n);
        await account('dave', ['owner', 'operator']);
        for (const n of full) await extensions(n, 100);
        // Before, the node-wide 500 was full here for everybody.
        expect(await extension('grace')).toBeNull();
        expect(await extension('dave', DEFAULTS, true)).toBeNull();
        expect(await extension('alice')).toMatchObject({ status: 429, code: 'EXTENSION_LIMIT' });
    });

    it('a small node keeps the 500 places it had, without the shipped ones taking any', async () => {
        await account('dave', ['owner', 'operator']);
        await extensions('system@old-node', 5);
        await extensions('dave', 499);
        expect(await extension('dave', DEFAULTS, true)).toBeNull();
        await extensions('dave', 1, 'more');
        expect(await extension('dave', DEFAULTS, true)).toMatchObject({ status: 409, code: 'LIMIT_EXCEEDED', message: 'Maximum 500 extensions allowed' });
    });

    it('a number the operator set is the limit as it is, however many accounts there are', async () => {
        for (const n of ['alice', 'bob', 'carol']) await account(n);
        const config = { ...DEFAULTS, extensionMaxInstalled: 7 };
        await extensions('alice', 6);
        expect(await extension('bob', config)).toBeNull();
        await extensions('bob', 1);
        expect(await extension('carol', config)).toMatchObject({ code: 'LIMIT_EXCEEDED', message: 'Maximum 7 extensions allowed' });
    });

    it('the operator\'s account is not bound by the number per account when its agent installs', async () => {
        await account('dave', ['owner', 'operator']); await account('alice');
        await extensions('dave', 120);
        await extensions('alice', 120);
        expect(await extension('dave')).toBeNull();
        expect(await extension('alice')).toMatchObject({ code: 'EXTENSION_LIMIT' });
    });
});

describe('0 refuses every new install, as before', () => {
    afterEach(() => { vi.unstubAllEnvs(); });

    const refusesAll = async (config: AimeatConfig) => {
        await account('alice'); await account('dave', ['owner', 'operator']);
        for (const [who, isOperator] of [['alice', false], ['dave', true]] as const) {
            expect(await cortex(who, config, isOperator)).toMatchObject({ status: 413, code: 'QUOTA_EXCEEDED' });
            expect(await extension(who, config, isOperator)).toMatchObject({ status: 409, code: 'LIMIT_EXCEEDED' });
        }
        // What is installed is updated as before.
        expect(await cortexInstallRefusal({ storage, config }, false, { owner: 'alice', isOperator: false })).toBeNull();
    };

    it('0 in the environment', async () => {
        vi.stubEnv('AIMEAT_CORTEX_MAX_INSTALLED', '0');
        vi.stubEnv('AIMEAT_EXT_MAX_INSTALLED', '0');
        const { config } = loadConfig();
        expect([config.cortexMaxInstalled, config.extensionMaxInstalled]).toEqual([0, 0]);
        await refusesAll(config);
    });

    it('0 stored by the Config tab, on a node whose environment sets nothing', async () => {
        vi.stubEnv('AIMEAT_CORTEX_MAX_INSTALLED', undefined);
        vi.stubEnv('AIMEAT_EXT_MAX_INSTALLED', undefined);
        vi.stubEnv('AIMEAT_MAX_CORTEX_PER_OWNER', undefined);
        const { config } = loadConfig();
        expect([config.cortexMaxInstalled, config.maxCortexPerOwner, config.extensionMaxInstalled]).toEqual([-1, -1, -1]);
        for (const path of ['cortex.max_installed', 'extensions.max_installed']) await storage.setConfigValue(path, '0');
        // A start skips the stored values of an in-memory store; a node's file has them.
        vi.spyOn(storage, 'supportsConfigPersistence').mockReturnValue(true);
        const { applied } = await applyConfigOverrides(config, storage, new ConfigProvenance());
        expect(applied.sort()).toEqual(['cortex.max_installed', 'extensions.max_installed']);
        await refusesAll(config);
    });
});
