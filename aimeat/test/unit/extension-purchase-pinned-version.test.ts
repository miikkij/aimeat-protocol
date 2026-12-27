/**
 * @file test/unit/extension-purchase-pinned-version.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description ctx.buy (services/extension/internal/purchase.ts) under a contract that is pinned to an interface version
 *   of the seller's app tool. The purchase ran the tool's binding of today, so a seller's next version changed
 *   what the contract gave, and a tool with no binding left could not be bought under a contract that works on
 *   every other surface. In process on SQLite, with the real metered decision.
 *
 *   Properties: the version of the contract is what runs, also when the tool's present binding is another one or
 *   none; without a pin the present binding runs; a refusal of the metered decision has the shared code and
 *   words, and takes nothing.
 * @usage cd aimeat && pnpm exec vitest run test/unit/extension-purchase-pinned-version.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-22 — Initial (security review portion 36, coherence C2 and remark 4).
 */
import { describe, it, expect, beforeEach, afterAll } from 'vitest';
import type { CapabilityRecord } from '../../src/storage/interface.js';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import { registerPaymentHandler } from '../../src/commerce/payment-handlers.js';
import { testMoneyPaymentHandler } from '../../src/commerce/test-money-handler.js';
import { setThisNodeId } from '../../src/utils/gaii.js';
import { buyForExtension } from '../../src/services/extension/internal/purchase.js';
import { ensureInterfaceVersion } from '../../src/services/app-record/tool-interfaces.js';
import { changeEntitlement, createEntitlement, readContractForCall } from '../../src/services/metered/entitlements.js';

registerPaymentHandler(testMoneyPaymentHandler());

const NODE = 'unit-buypin-001';
const SELLER = `sally@${NODE}`, BUYER = `bob@${NODE}`;
const EXT = 'apptool:sally/shop.html';
const config = { ...loadConfig().config, nodeId: NODE } as AimeatConfig;
let storage: InstanceType<typeof SqliteStorage>;
let ran: string[] = [];

const cap = (id: string, action: string): CapabilityRecord => {
    const now = new Date().toISOString();
    return {
        id, name: id, summary: '', ownerGhii: SELLER, visibility: 'public', scope: 'local', status: 'active', rejectionReason: null, deprecationMessage: null, replacedBy: null,
        source: { type: 'extension', ref: `ext:sally/tools:${action}`, version: '1.0.0' }, authRequired: 'registered', callable: true, inputSchema: null, outputSchema: null, exports: null,
        usage: '', whenToUse: '', whenNotToUse: '', examples: [], dependencies: [], schemaHash: 'x', webhookUrl: null, cost: null, trustRequired: null,
        trust: { operatorReviewed: false, reviewedAt: null, vouchCount: 0, publisherTrustScore: 0, codeAudited: false, auditNotes: null }, redactedFields: [], operatorOverride: null,
        stats: { totalInvocations: 0, successCount: 0, errorCount: 0, lastInvokedAt: null, avgResponseMs: 0, lastError: null }, tags: [], createdAt: now, updatedAt: now,
    } as CapabilityRecord;
};
async function manifest(actionId: string | null): Promise<void> {
    const now = new Date().toISOString();
    const had = await storage.getMemory(SELLER, 'apps.shop.html.tools');
    await storage.setMemory({
        key: 'apps.shop.html.tools', ownerGaii: SELLER, visibility: 'public', tags: [], ttlHours: null, version: (had?.version ?? 0) + 1, createdAt: now, updatedAt: now,
        value: { version: 1, tools: [{ name: 'brief', description: 'a brief', ...(actionId ? { action_id: actionId } : {}) }] },
    });
}
const publishVersion = (binding: string) => ensureInterfaceVersion(storage, SELLER, 'shop.html', 'brief', { inputSchema: {}, outputSchema: {}, binding });
const contract = (ifaceVersion: number | null) => createEntitlement(storage, {
    consumerGaii: BUYER, providerGhii: SELLER, ext: EXT, action: 'brief', capabilityLabel: 'brief', unit: 'money', pricePerCall: 1000, currency: 'EUR', capUnits: 10_000, contractRef: 'c-1', createdBy: BUYER, tollMorsels: 0,
    ...(ifaceVersion ? { surface: { kind: 'app-tool', appId: 'shop.html', toolName: 'brief', ifaceVersion } as never } : {}),
});
const buy = () => buyForExtension({
    config, storage: storage as never, extName: 'buyerbot', extOwner: 'bob', appRef: 'sally/shop', tool: 'brief', input: {},
    runSellerAction: (async (r: { actionId: string }) => { ran.push(r.actionId); return { kind: 'ok', result: { ran: r.actionId } }; }) as never,
});
const spent = async () => (await readContractForCall(storage, BUYER, EXT, 'brief'))?.budget.spentUnits;

beforeEach(async () => {
    setThisNodeId(NODE);
    storage = new SqliteStorage(':memory:');
    ran = [];
    const at = new Date(Date.now() - 60_000).toISOString();
    for (const name of ['sally', 'bob']) {
        await storage.createOwner({ name, displayName: name, publicKey: 'pk', roles: ['owner'], createdAt: at });
        await storage.createGHII({ ghii: `${name}@${NODE}`, username: name, nodeId: NODE, ownerName: name, displayName: name, verificationLevel: 0, totpEnabled: false, createdAt: at, updatedAt: at });
    }
    const action = (id: string) => ({ id, method: 'POST', path: `/${id}`, inputSchema: {}, outputSchema: {}, scriptContent: 'export default async () => 1;' });
    await storage.createExtension({
        name: 'sally/tools', version: '1.0.0', description: 'tools', author: 'sally', status: 'active', requiredApis: [], actions: [action('first'), action('second')],
        config: {}, limits: { memoryMb: 16, timeoutMs: 5000, maxApiCalls: 10 }, federation: { advertise: false, capabilities: [] }, installedBy: 'sally', installedAt: at,
    } as never);
    await storage.createCapability(cap('cap-first', 'first'));
    await storage.createCapability(cap('cap-second', 'second'));
    await manifest('cap-first');
    expect((await publishVersion('cap-first')).ifaceVersion).toBe(1);
});
afterAll(() => setThisNodeId(null));

describe('ctx.buy under a pinned contract', () => {
    it('runs the version of the contract after the seller published another one', async () => {
        await contract(1);
        expect(await buy()).toMatchObject({ ok: true, charged: 1000, result: { ran: 'first' } });
        await manifest('cap-second');
        expect((await publishVersion('cap-second')).ifaceVersion).toBe(2);
        expect(await buy()).toMatchObject({ ok: true, charged: 1000, result: { ran: 'first' } });
        expect(ran).toEqual(['first', 'first']);
        expect(await spent()).toBe(2000);
    });

    it('runs it also when the tool is bound to nothing any more', async () => {
        await contract(1);
        await manifest(null);
        expect(await buy()).toMatchObject({ ok: true, result: { ran: 'first' } });
    });

    it('designed use: a contract with no pinned version runs the present binding', async () => {
        await contract(null);
        await manifest('cap-second');
        expect(await buy()).toMatchObject({ ok: true, result: { ran: 'second' } });
    });
});

describe('ctx.buy that is refused', () => {
    it('without a contract: a tool that can run asks for one, a tool bound to nothing says so', async () => {
        expect(await buy()).toMatchObject({ ok: false, code: 'NO_CONTRACT' });
        await manifest(null);
        expect(await buy()).toMatchObject({ ok: false, code: 'TOOL_NOT_INVOKABLE' });
        expect(ran).toEqual([]);
    });

    it('a spent budget and a paused contract have the code and the words of every other surface', async () => {
        await contract(1);
        const at = { consumerGaii: BUYER, ext: EXT, action: 'brief' };
        await changeEntitlement(storage, at, live => live && { ...live, budget: { ...live.budget, capUnits: 500 } });
        const over = await buy();
        expect(over).toMatchObject({ ok: false, code: 'BUDGET_EXHAUSTED' });
        expect(over.message).toContain('has spent its');
        await changeEntitlement(storage, at, live => live && { ...live, state: 'paused' });
        expect(await buy()).toMatchObject({ ok: false, code: 'ENTITLEMENT_INACTIVE' });
        expect(ran).toEqual([]);
        expect(await spent()).toBe(0);
    });
});
