/**
 * @file test/unit/component-name-operator-update.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description An operator who has their own `<operator>/<name>` updates that one by its plain name, not
 *   the record another account holds under the plain name (services/component-address/address.ts extensionToUpdate,
 *   cortexToUpdate).
 * @usage cd aimeat && pnpm exec vitest run test/unit/component-name-operator-update.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-26 — Initial.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { cortexToUpdate, extensionToUpdate, placeCortexInstall, placeExtensionInstall } from '../../src/services/component-address/address.js';
import type { CortexExtensionRecord, ExtensionRecord, Storage } from '../../src/storage/interface.js';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';

const ext = (name: string, installedBy: string): ExtensionRecord => ({
    name, version: '1.0.0', description: 'op', author: installedBy, status: 'active', requiredApis: [], actions: [], config: {},
    limits: { memoryMb: 16, timeoutMs: 1000, maxApiCalls: 1 }, federation: { advertise: false, capabilities: [] }, installedBy, installedAt: new Date().toISOString(),
} as ExtensionRecord);
const cortex = (name: string, installedBy: string): CortexExtensionRecord => ({
    name, namespace: 'community', shortName: name, apiVersion: 'cortex.aimeat.org/v1', version: '1.0.0', description: 'op',
    author: installedBy, tags: [], labels: {}, status: 'installed', visibility: 'public', installedAt: new Date().toISOString(), installedBy, manifest: '', components: [],
    activationArtifacts: { schemaKeys: [], promptKeys: [], actionIds: [], boardIds: [], seedDataKeys: [], ontologyKeys: [], libFiles: [] },
} as unknown as CortexExtensionRecord);

describe('an operator with their own extension or cortex of a name another account holds', () => {
    let db: SqliteStorage;
    let storage: Storage;
    beforeEach(() => { db = new SqliteStorage(':memory:'); storage = db as unknown as Storage; });
    afterEach(() => { db.close(); });
    const bea = { owner: 'bea' }, post = { owner: 'root', operator: true }, put = { ...post, replacesOthers: true };

    it('the plain name in an extension update is the operator\'s own', async () => {
        for (const by of [bea, post]) { const r = ext('weather', by.owner); await placeExtensionInstall(storage, by, r); await storage.createExtension(r); }
        expect((await storage.getExtension('root/weather'))?.installedBy).toBe('root');
        expect((await extensionToUpdate(storage, put, 'weather'))?.name).toBe('root/weather');
        expect((await extensionToUpdate(storage, put, 'bea/weather'))?.name, 'the exact address still reaches the other').toBe('weather');
    });

    it('and in a cortex update', async () => {
        for (const by of [bea, post]) { const r = cortex('sky', by.owner); await placeCortexInstall(storage, by, r); await storage.createCortexExtension(r); }
        expect((await storage.getCortexExtension('root/sky'))?.installedBy).toBe('root');
        expect((await cortexToUpdate(storage, put, 'sky'))?.name).toBe('root/sky');
        expect((await cortexToUpdate(storage, put, 'bea/sky'))?.name).toBe('sky');
    });
});
