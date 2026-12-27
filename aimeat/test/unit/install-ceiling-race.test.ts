/**
 * @file test/unit/install-ceiling-race.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Two installs at the same moment at the last free place, on real SQLite storage
 *   (security review portion 29, F-5b86eef8f8): writeExtensionRecord, the one write behind the
 *   extension install routes and tools, takes the per-owner ceiling's last place once, and the second
 *   install is refused with EXTENSION_LIMIT. Kept: one install at the last place, the next extension of
 *   a package after the first was written (a reserved name that is installed counts once), a dry-run
 *   style check that reserves nothing, and the cortex ceiling the same way.
 * @usage cd aimeat && pnpm exec vitest run test/unit/install-ceiling-race.test.ts
 * @version-history
 *   2026-12-25 — The cortex limit of one account, with the operator past it (Jouni, 2026-12-25).
 *   2026-12-25 — The setup makes alice's account; no assertion changed.
 *   2026-12-21 — Initial (security review portion 29, F-5b86eef8f8).
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import type { AimeatConfig } from '../../src/config.js';
import type { Storage, ExtensionRecord } from '../../src/storage/interface.js';
import { createStorage } from '../../src/storage/storage-factory.js';
import { standingAccount } from '../helpers/standing-account.js';
import { buildExtensionRecordFromManifest } from '../../src/services/extension/manifest.js';
import { writeExtensionRecord } from '../../src/services/extension/lifecycle.js';
import { extensionInstallRefusal, cortexInstallRefusal } from '../../src/services/quota/install-quotas.js';

type TestStorage = Storage & { close(): void | Promise<void> };

const config = {
    nodeId: 'test-node', baseUrl: 'http://localhost:40050', encryptionKey: null,
    extensionMaxCodeSizeKb: 512, extensionMaxMemoryMb: 64, extensionTimeoutMs: 10_000,
    extensionMaxApiCalls: 10, extensionMaxDebitPerCall: 100,
    extensionMaxInstalled: 100, maxExtensionsPerOwner: 2, cortexMaxInstalled: 1,
} as unknown as AimeatConfig;

const ALICE = { owner: 'alice', isOperator: false };

let storage: TestStorage;

function record(name: string): ExtensionRecord {
    const manifest = ['metadata:', `  name: ${name}`, '  version: 1.0.0', '  description: A probe', '  author: alice',
        'actions:', '  - id: run', '    method: POST', '    path: /run', '    script: run.js'].join('\n');
    const built = buildExtensionRecordFromManifest(manifest, { 'run.js': 'export default async function () { return {}; }' }, config, 'alice', new Date().toISOString());
    if (!built.ok) throw new Error(`build: ${built.message}`);
    return built.record;
}

const write = (name: string) => writeExtensionRecord({ storage, config, scheduler: null }, record(name),
    { existing: null, ownerName: 'alice', actor: 'alice@test-node', isOperator: false });

beforeEach(async () => { storage = await createStorage({ provider: 'sqlite', sqlitePath: ':memory:' }) as TestStorage; await standingAccount(storage, 'alice'); });
afterEach(async () => { await storage.close(); });

describe('F-5b86eef8f8: the last free place is taken once', () => {
    it('two installs at once at the per-owner ceiling: one is installed, the other is refused', async () => {
        expect((await write('alice-first')).ok).toBe(true);
        const [a, b] = await Promise.all([write('alice-second'), write('alice-third')]);
        // Failed on the old code: both answered ok, and alice held three with a ceiling of two.
        expect([a.ok, b.ok].filter(Boolean)).toHaveLength(1);
        const refused = [a, b].find(o => !o.ok);
        expect(refused && !refused.ok && refused.code).toBe('EXTENSION_LIMIT');
        expect((await storage.listExtensions({ lean: true })).filter(e => e.installedBy === 'alice')).toHaveLength(2);
    });

    it('use kept: installs one after another fill every place, and a reserved name that is installed counts once', async () => {
        expect((await write('alice-one')).ok).toBe(true);
        expect((await write('alice-two')).ok).toBe(true);
        const third = await write('alice-three');
        expect(!third.ok && third.code).toBe('EXTENSION_LIMIT');
    });

    it('use kept: a check without a name (a dry run) reserves nothing', async () => {
        expect((await write('alice-one')).ok).toBe(true);
        expect(await extensionInstallRefusal({ storage, config }, 'alice', false)).toBeNull();
        expect(await extensionInstallRefusal({ storage, config }, 'alice', false)).toBeNull();
        expect((await write('alice-two')).ok).toBe(true);
    });

    it('the cortex ceiling: two reservations at once at the last place, one passes', async () => {
        const [a, b] = await Promise.all([
            cortexInstallRefusal({ storage, config }, true, ALICE, { reserve: 'alice-lib-a' }),
            cortexInstallRefusal({ storage, config }, true, ALICE, { reserve: 'alice-lib-b' }),
        ]);
        expect([a, b].filter(r => r === null)).toHaveLength(1);
        expect([a, b].find(r => r !== null)?.code).toBe('QUOTA_EXCEEDED');
        // The same name again (a retry of the install that holds the place) still passes.
        const holder = a === null ? 'alice-lib-a' : 'alice-lib-b';
        expect(await cortexInstallRefusal({ storage, config }, true, ALICE, { reserve: holder })).toBeNull();
    });

    it('the cortex ceiling of one account: two reservations at once at her last place, one passes, and bob still installs', async () => {
        // -1: the limit grows with the accounts, and never falls under 50.
        const perOwner = { ...config, cortexMaxInstalled: -1, maxCortexPerOwner: 1 } as AimeatConfig;
        const [a, b] = await Promise.all([
            cortexInstallRefusal({ storage, config: perOwner }, true, ALICE, { reserve: 'alice-lib-a' }),
            cortexInstallRefusal({ storage, config: perOwner }, true, ALICE, { reserve: 'alice-lib-b' }),
        ]);
        expect([a, b].filter(r => r === null)).toHaveLength(1);
        expect([a, b].find(r => r !== null)).toMatchObject({ status: 429, code: 'CORTEX_LIMIT' });
        expect(await cortexInstallRefusal({ storage, config: perOwner }, true, { owner: 'bob', isOperator: false }, { reserve: 'bob-lib' })).toBeNull();
        expect(await cortexInstallRefusal({ storage, config: perOwner }, true, { owner: 'alice', isOperator: true }, { reserve: 'alice-lib-c' })).toBeNull();
    });
});
