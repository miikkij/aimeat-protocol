/**
 * @file test/unit/peer-actions-sweep.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The hourly cleanup removes a peer's action copy when its de-peering grace ended or when
 *   nobody renewed it for STALE_ACTION_DAYS, and it never removes this node's own action however old it
 *   is. Until 2026-12-23 the cycle read the memory prefixes only, so a copy stayed for good. The test
 *   runs the whole cycle on a real SQLite store.
 * @version-history
 *   v1.0.0 — 2026-12-23 — Initial (security review portion 48).
 */
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { createStorage } from '../../src/storage/storage-factory.js';
import type { Storage } from '../../src/storage/interface.js';
import type { AimeatConfig } from '../../src/config.js';
import { runCleanupCycle } from '../../src/services/federation-sync/cache-cleanup.js';
import { storePeerCatalogue } from '../../src/services/federation/peer-actions.js';

const config = { nodeId: 'aimeat-unit-sweep', genesisMemoryCacheTtlHours: 168, depeeringGracePeriodHours: 72 } as AimeatConfig;
const DAY = 24 * 3_600_000;
let storage: Storage & { close?(): void | Promise<void> };

beforeAll(async () => { storage = await createStorage({ provider: 'sqlite', sqlitePath: ':memory:' }) as typeof storage; }, 60_000);
afterEach(() => { vi.useRealTimers(); });
afterAll(async () => { await storage.close?.(); });

const put = (id: string, tags: string[], ageMs: number) => {
    const at = new Date(Date.now() - ageMs).toISOString();
    return storage.createAction({
        id, providerGaii: 'tool#alice@peer-a', displayName: id, description: '', inputSchema: {}, outputSchema: {},
        pricing: { toll_morsels: 0 }, tags, createdAt: at, updatedAt: at,
    } as never);
};

describe('the cleanup cycle and the copies of the peers\' actions', () => {
    it('removes what the grace ended for and what nobody renewed, and keeps the rest', async () => {
        await put('own-old', ['tools'], 400 * DAY);
        await put('copy-fresh', ['federated:peer-a'], 29 * DAY);
        await put('copy-stale', ['federated:peer-a'], 31 * DAY);
        await put('grace-running', ['expiring:peer-a'], 2 * DAY);
        await put('grace-over', ['expiring:peer-a'], 4 * DAY);

        await runCleanupCycle(config, storage);

        expect((await storage.listActions()).map(a => a.id).sort()).toEqual(['copy-fresh', 'grace-running', 'own-old']);
    });

    // An older sender never sends its whole catalogue again while it runs, and an action that did not
    // change is in no incremental sync. Such an action is still offered.
    it('keeps an unchanged action for as long as its peer syncs, and lets it go when the peer stops', async () => {
        const deps = { config: { ...config, federationCatalogueMaxPerPeer: 5000 } as AimeatConfig, storage };
        const t0 = Date.now();
        const day = (n: number): void => { vi.useFakeTimers({ toFake: ['Date'], now: t0 + n * DAY }); };
        const held = async (): Promise<boolean> => (await storage.listActions()).some(a => a.id === 'peer-b:steady');
        await storePeerCatalogue(deps, 'peer-b', [{ id: 'steady', provider_gaii: 'tool#bob@peer-b', display_name: 'Steady' }], true);
        for (let n = 6; n <= 90; n += 6) {
            day(n);
            await storePeerCatalogue(deps, 'peer-b', [], false);
            await runCleanupCycle(config, storage);
            expect(await held(), `day ${n}`).toBe(true);
        }
        day(90 + 46);
        await runCleanupCycle(config, storage);
        expect(await held()).toBe(false);
    });
});
