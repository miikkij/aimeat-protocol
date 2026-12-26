/**
 * @file test/unit/reuse-take-unknown-package.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Taking a package the caller cannot open looks for the same package on sale. That lookup
 *   read every market listing of every account on the node, with no cache, for each made-up id a caller
 *   sent (security review portion 70, F-cf4448a5aa). It now reads the listings of the account the id
 *   names, which is the only account whose package it can be.
 * @usage AIMEAT_VITEST_NO_LOCK=1 node node_modules/vitest/vitest.mjs run test/unit/reuse-take-unknown-package.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-26 — Initial (security review portion 70, F-cf4448a5aa).
 */
import { describe, it, expect } from 'vitest';
import { loadConfig } from '../../src/config.js';
import type { Storage } from '../../src/storage/interface.js';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import { callerFromAuth } from '../../src/services/caller-context.js';
import { putOffering, type Offering } from '../../src/services/exchange/market.js';
import { datapackageCoordinate } from '../../src/services/exchange/datapackage.js';
import { takeMaterial } from '../../src/services/reuse/take.js';
import { listReceipts } from '../../src/services/reuse/receipts.js';
import { setThisNodeId } from '../../src/utils/gaii.js';

const N = 'reuse-take-unknown';
const at = '2026-12-26T12:00:00.000Z';

function offering(owner: string, pkg: string, i: number): Offering {
    return {
        offeringId: `off-${owner}-${i}`, providerGhii: `${owner}@${N}`, providerOwner: owner, kind: 'datapackage', ...datapackageCoordinate(owner, pkg),
        surface: { kind: 'datapackage', ownerName: owner, packageName: pkg, ifaceVersion: 1, model: 'per_read' } as never,
        deliversData: true, title: `${pkg} of ${owner}`, description: 'Rents by city', unit: 'money', basePrice: 2_000_000, currency: 'EUR', plans: [],
        provenance: null, usageTerms: null, state: 'listed', createdAt: at, updatedAt: at,
    } as unknown as Offering;
}

async function world() {
    setThisNodeId(N);
    const storage = new SqliteStorage(':memory:');
    const config = { ...loadConfig().config, nodeId: N, baseUrl: 'http://localhost', reuseCatalogues: [] };
    for (const name of ['alice', 'bob', 'carol']) {
        await storage.createOwner({ name, displayName: name, publicKey: 'pk', roles: ['owner'], createdAt: at });
        await storage.createGHII({ ghii: `${name}@${N}`, username: name, nodeId: N, ownerName: name, displayName: name, verificationLevel: 0, totpEnabled: false, createdAt: at, updatedAt: at });
    }
    // Other sellers' listings: the whole market, which a miss must not read.
    for (let i = 0; i < 30; i++) await putOffering(storage, offering('carol', `set-${i}`, i));
    await putOffering(storage, offering('bob', 'rents', 1));
    let marketScans = 0;
    const counted = new Proxy(storage, {
        get(target, prop) {
            const own = Reflect.get(target, prop, target) as unknown;
            if (typeof own !== 'function') return own;
            if (prop !== 'listAllMemory') return own.bind(target) as unknown;
            return (opts?: { prefix?: string }) => {
                if (opts?.prefix?.startsWith('exchange.offering.') && opts.prefix === 'exchange.offering.') marketScans++;
                return target.listAllMemory(opts as never);
            };
        },
    }) as Storage;
    const alice = callerFromAuth({ sub: 'alice', owner: 'alice', roles: ['owner'], scopes: [] }, N, counted);
    return { deps: { storage: counted, config }, raw: storage, alice, scans: () => marketScans };
}

describe('take: a package id the caller cannot open', () => {
    it('a made-up id is refused without a read of every account\'s listings', async () => {
        const w = await world();
        const out = await takeMaterial(w.deps, w.alice, { id: 'pkg:dave/nothing-here', purpose: 'City newsletter' });
        expect(out).toMatchObject({ ok: false, code: 'NOT_FOUND' });
        expect(w.scans()).toBe(0);
        // Nothing was put on a receipt.
        expect(await listReceipts(w.raw, `alice@${N}`)).toHaveLength(0);
        w.raw.close();
    });

    it('a package on sale that the caller cannot read is still found by its package id', async () => {
        const w = await world();
        const out = await takeMaterial(w.deps, w.alice, { id: 'pkg:bob/rents', purpose: 'City newsletter' }, { freeOnly: true });
        expect(out).toMatchObject({ ok: false, code: 'ON_SALE' });
        expect(w.scans()).toBe(0);
        w.raw.close();
    });
});
