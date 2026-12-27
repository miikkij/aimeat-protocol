/**
 * @file test/unit/extension-buy-queue-slots.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A ctx.buy purchase waiting in its buying run's seller queue holds no run slot.
 *
 *   One buying run's seller runs wait in a queue past SELLER_RUNS_PER_RUN at once
 *   (services/extension-record/run-slots.ts createRunQueue), and each seller run counts in the node's run pool
 *   and the buying owner's share while it runs (services/extension/internal/purchase.ts, FY1 of security review
 *   portion 26). The slot was taken before the purchase entered the queue, so twenty purchases started
 *   together held twenty slots while four ran: the pool counted queued work as running, and the buying
 *   owner's share of 16 was full of waiting purchases. The slot is now taken inside the queue.
 *
 *   The real invoke sequence, purchase and queue run here; the sandbox is stood in for (a seller run
 *   lasts 200 ms and reads the pool), and so is the market, as in extension-buy-chain.test.ts.
 *
 *   FAIL FIRST, 2026-12-17: "holds at most" was red on the old code (21 slots in use while the seller
 *   runs ran). Every purchase answering was green before and after.
 * @usage cd aimeat && pnpm exec vitest run test/unit/extension-buy-queue-slots.test.ts
 * @version-history
 *   2026-12-17 — Initial (security review portion 26).
 */
import { describe, it, expect, vi } from 'vitest';

let mostSlots = 0;

vi.mock('../../src/services/extension/runtime.js', async (importOriginal) => {
    const real = await importOriginal<Record<string, unknown>>();
    const { runSlotsInUse } = await import('../../src/services/extension-record/run-slots.js');
    return {
        ...real,
        executeExtensionAction: async (_script: string, ctx: { extension?: { name: string }; buy?: (a: string, t: string, i?: unknown) => Promise<unknown> }) => {
            if (ctx.extension?.name === 'buyer') {
                const all = await Promise.all(Array.from({ length: 20 }, () => ctx.buy!('sally/shop', 'tool', {})));
                return { bought: all.length, ok: all.every(r => (r as { ok?: boolean }).ok === true) };
            }
            mostSlots = Math.max(mostSlots, runSlotsInUse());
            await new Promise(r => setTimeout(r, 200));
            return { sold: true };
        },
    };
});
vi.mock('../../src/services/metered/access.js', async (importOriginal) => ({
    ...(await importOriginal<Record<string, unknown>>()),
    authoriseMeteredCall: async () => ({ kind: 'settled', charged: 0, entitlement: { unit: 'call' }, accrue: async () => {}, refund: async () => {} }),
}));
vi.mock('../../src/services/component-address/address.js', async (importOriginal) => ({
    ...(await importOriginal<Record<string, unknown>>()),
    findBackingCapability: async () => ({ id: 'cap-sally', ownerGhii: 'sally@test-node', callable: true, source: { type: 'extension', ref: 'ext:seller:act' } }),
}));
vi.mock('../../src/services/extension-access/members-only.js', async (importOriginal) => ({
    ...(await importOriginal<Record<string, unknown>>()), membersOnlyRefusalForCapability: async () => null,
}));
vi.mock('../../src/services/app-tools-record/manifest-read.js', async (importOriginal) => ({
    ...(await importOriginal<Record<string, unknown>>()), resolveToolManifestId: async () => 'shop',
}));

const { SqliteStorage } = await import('../../src/storage/providers/sqlite/index.js');
const { invokeExtensionAction } = await import('../../src/services/extension/invoke.js');
const { SELLER_RUNS_PER_RUN } = await import('../../src/services/extension-record/run-slots.js');
const { loadConfig } = await import('../../src/config.js');

function ext(name: string, installedBy: string) {
    return {
        name, version: '1.0.0', description: 'queue slots test', author: 'test', status: 'active', requiredApis: [],
        actions: [{ id: 'act', method: 'POST', path: '/act', inputSchema: {}, outputSchema: {}, scriptContent: 'export default async () => 1;' }],
        config: { __capabilities: ['payments'] }, limits: { memoryMb: 16, timeoutMs: 20_000, maxApiCalls: 100 },
        federation: { advertise: false, capabilities: [] }, installedBy, installedAt: new Date().toISOString(),
    };
}

describe('ctx.buy purchases waiting in the seller queue', () => {
    it('hold at most one run slot per running seller run, and every purchase answers', async () => {
        const config = { ...loadConfig().config, nodeId: 'test-node' };
        const storage = new SqliteStorage(':memory:');
        await storage.createExtension(ext('buyer', 'bob') as never);
        await storage.createExtension(ext('seller', 'sally') as never);
        const at = new Date().toISOString();
        await storage.setMemory({ key: 'apps.shop.tools', ownerGaii: 'sally@test-node', value: { tools: [{ name: 'tool', action_id: 'cap-sally' }] },
            visibility: 'public', tags: [], ttlHours: null, version: 1, createdAt: at, updatedAt: at } as never);
        const out = await invokeExtensionAction({
            config, storage: storage as never, enforcePaywall: (async () => ({ ok: true })) as never,
            extRef: 'buyer', actionId: 'act', method: 'POST', input: {},
            caller: { gaii: 'bob@test-node', metered: 'bob@test-node', owner: 'bob', kind: 'owner', roles: ['owner'], scopes: ['*'], appGrantId: null },
            paywall: { res: {} as never },
        });
        expect(out, JSON.stringify(out)).toMatchObject({ kind: 'ok', result: { bought: 20, ok: true } });
        // The buying run's own slot, and one per seller run running.
        expect(mostSlots).toBeGreaterThan(1);
        expect(mostSlots).toBeLessThanOrEqual(1 + SELLER_RUNS_PER_RUN);
        storage.close();
    }, 60_000);
});
