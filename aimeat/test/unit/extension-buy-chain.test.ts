/**
 * @file test/unit/extension-buy-chain.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A chain of ctx.buy purchases (security review portion 26, open item run-slots.ts:179).
 *
 *   Two accounts whose extensions sell to each other under a grant that costs nothing built a chain
 *   with no end: bob's extension bought sally's tool, whose run bought bob's, and so on, every link a
 *   sandbox run inside the first run's slot, which the node's run pool never counted. A purchase past
 *   PURCHASE_CHAIN_MAX_DEPTH is now refused with PURCHASE_CHAIN_TOO_DEEP before anything is charged, and
 *   each seller run counts in the pool and the buying owner's share while it runs.
 *
 *   The real sandbox, invoke sequence and purchase run here; what stands in is the market: the settle
 *   (a grant that charges nothing), the tool binding and the members-only check.
 *
 *   Use kept: a chain of purchases up to the depth answers as before.
 * @usage cd aimeat && pnpm exec vitest run test/unit/extension-buy-chain.test.ts
 * @version-history
 *   2026-12-18 — Initial (security review portion 26, FY1).
 */
import { describe, it, expect, vi } from 'vitest';

const slotsSeen: number[] = [];

vi.mock('../../src/services/metered/access.js', async (importOriginal) => {
    const real = await importOriginal<Record<string, unknown>>();
    const { runSlotsInUse } = await import('../../src/services/extension-record/run-slots.js');
    return {
        ...real,
        authoriseMeteredCall: async () => {
            slotsSeen.push(runSlotsInUse());
            return { kind: 'settled', charged: 0, entitlement: { unit: 'call' }, accrue: async () => {}, refund: async () => {} };
        },
    };
});
vi.mock('../../src/services/component-address/address.js', async (importOriginal) => {
    const real = await importOriginal<Record<string, unknown>>();
    return {
        ...real,
        // Each seller's tool is bound to that seller's own extension.
        findBackingCapability: async (_s: unknown, _id: string, sellerOwner: string) => ({
            id: `cap-${sellerOwner}`, ownerGhii: `${sellerOwner}@test-node`, callable: true,
            source: { type: 'extension', ref: `ext:${sellerOwner === 'sally' ? 'yext' : 'xext'}:act` },
        }),
    };
});
vi.mock('../../src/services/extension-access/members-only.js', async (importOriginal) => ({
    ...(await importOriginal<Record<string, unknown>>()), membersOnlyRefusalForCapability: async () => null,
}));
vi.mock('../../src/services/app-tools-record/manifest-read.js', async (importOriginal) => ({
    ...(await importOriginal<Record<string, unknown>>()), resolveToolManifestId: async () => 'shop',
}));

const { SqliteStorage } = await import('../../src/storage/providers/sqlite/index.js');
const { invokeExtensionAction } = await import('../../src/services/extension/invoke.js');
const { loadConfig } = await import('../../src/config.js');
const { PURCHASE_CHAIN_MAX_DEPTH } = await import('../../src/services/extension/internal/purchase.js');

// Buys from the other account until the input's depth reaches 6, and answers how deep it got.
const SCRIPT = (other: string) => `export default async function(ctx, input) {
    const d = input.d || 0;
    if (d >= 6) return { d };
    const r = await ctx.buy('${other}/shop', 'tool', { d: d + 1 });
    return r.ok ? r.result : { d, code: r.code };
}`;

function ext(name: string, installedBy: string, other: string) {
    const now = new Date().toISOString();
    return {
        name, version: '1.0.0', description: 'chain test', author: 'test', status: 'active', requiredApis: [],
        actions: [{ id: 'act', method: 'POST', path: '/act', inputSchema: {}, outputSchema: {}, scriptContent: SCRIPT(other) }],
        config: { __capabilities: ['payments'] }, limits: { memoryMb: 16, timeoutMs: 20_000, maxApiCalls: 100 },
        federation: { advertise: false, capabilities: [] }, installedBy, installedAt: now,
    };
}

async function setup() {
    const config = { ...loadConfig().config, nodeId: 'test-node' };
    const storage = new SqliteStorage(':memory:');
    await storage.createExtension(ext('xext', 'bob', 'sally') as never);
    await storage.createExtension(ext('yext', 'sally', 'bob') as never);
    const at = new Date().toISOString();
    for (const seller of ['bob', 'sally']) {
        await storage.setMemory({ key: 'apps.shop.tools', ownerGaii: `${seller}@test-node`, value: { tools: [{ name: 'tool', action_id: `cap-${seller}` }] },
            visibility: 'public', tags: [], ttlHours: null, version: 1, createdAt: at, updatedAt: at } as never);
    }
    return { config, storage };
}

describe('a chain of ctx.buy purchases between two accounts', () => {
    it('ends at the depth limit with PURCHASE_CHAIN_TOO_DEEP, and every seller run counts in the run pool', async () => {
        slotsSeen.length = 0;
        const { config, storage } = await setup();
        const out = await invokeExtensionAction({
            config, storage: storage as never, enforcePaywall: (async () => ({ ok: true })) as never,
            extRef: 'xext', actionId: 'act', method: 'POST', input: {},
            caller: { gaii: 'bob@test-node', metered: 'bob@test-node', owner: 'bob', kind: 'owner', roles: ['owner'], scopes: ['*'], appGrantId: null },
            paywall: { res: {} as never },
        });
        expect(out, JSON.stringify(out)).toMatchObject({ kind: 'ok', result: { d: PURCHASE_CHAIN_MAX_DEPTH, code: 'PURCHASE_CHAIN_TOO_DEEP' } });
        // The settle of purchase k is asked while the first run and k-1 seller runs hold slots.
        expect(slotsSeen).toEqual([1, 2, 3]);
        storage.close();
    }, 60_000);

    it('a chain within the depth answers as before', async () => {
        const { config, storage } = await setup();
        const out = await invokeExtensionAction({
            config, storage: storage as never, enforcePaywall: (async () => ({ ok: true })) as never,
            extRef: 'xext', actionId: 'act', method: 'POST', input: { d: 6 - PURCHASE_CHAIN_MAX_DEPTH },
            caller: { gaii: 'bob@test-node', metered: 'bob@test-node', owner: 'bob', kind: 'owner', roles: ['owner'], scopes: ['*'], appGrantId: null },
            paywall: { res: {} as never },
        });
        expect(out, JSON.stringify(out)).toMatchObject({ kind: 'ok', result: { d: 6 } });
        storage.close();
    }, 60_000);
});
