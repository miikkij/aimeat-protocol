/**
 * @file test/unit/extension-files-quota-inflight.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description ctx.files.write and the account's storage quota (security review portion 26, FY1).
 *
 *   F-54b5ef2397: one run's writes started together each asked the quota alone, before any of them
 *   was stored, so together they stored past it. The quota is now asked about the run's writes not
 *   stored yet as well.
 *   Coherence C4: a write past the quota that the account's balance covers was stored and the
 *   overage never charged, while POST /v1/storage charges it.
 *
 *   Uses kept: writes that fit the quota together are all stored; a write past the quota with a
 *   balance is still stored.
 * @usage cd aimeat && pnpm exec vitest run test/unit/extension-files-quota-inflight.test.ts
 * @version-history
 *   2026-12-18 — Initial (security review portion 26, FY1).
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import { makeExtensionFiles } from '../../src/services/extension/files.js';
import { loadConfig } from '../../src/config.js';
import type { AimeatConfig } from '../../src/config.js';

let storage: SqliteStorage;
let config: AimeatConfig;
const alice = () => `alice@${config.nodeId}`;

async function account(balance: number): Promise<void> {
    const at = new Date().toISOString();
    await storage.createOwner({ name: 'alice', displayName: 'alice', publicKey: 'pk', roles: ['owner'], createdAt: at });
    await storage.createGHII({ ghii: alice(), username: 'alice', nodeId: config.nodeId, ownerName: 'alice', displayName: 'alice',
        verificationLevel: 0, totpEnabled: false, createdAt: at, updatedAt: at } as never);
    if (balance) await storage.updateGHII(alice(), { morselBalance: balance } as never);
}

const files = () => makeExtensionFiles({ config, storage: storage as never, callerGaii: alice(), callerOwner: 'alice', extName: 'maker' });
const b64 = (kb: number) => Buffer.alloc(kb * 1024, 7).toString('base64');
async function storedBytes(): Promise<number> {
    const list = await storage.listStorageFiles(alice());
    return list.reduce((s, f) => s + f.size, 0);
}

beforeEach(() => {
    config = { ...loadConfig().config, storageQuotaMb: 1 };
    storage = new SqliteStorage(':memory:');
});
afterEach(() => storage.close());

describe('one run\'s ctx.files.write calls and the storage quota', () => {
    it('writes started together store no more than the quota allows', async () => {
        await account(0);
        const ctxFiles = files();
        // Five writes of 300 kB at once against a 1 MB quota, with no balance to pay any overage.
        const out = await Promise.allSettled(Array.from({ length: 5 }, (_, i) => ctxFiles.write(`part${i}`, b64(300))));
        expect(out.filter(o => o.status === 'fulfilled').length).toBe(3);
        expect(await storedBytes()).toBeLessThanOrEqual(1024 * 1024);
        const refused = out.find(o => o.status === 'rejected') as PromiseRejectedResult;
        expect(String(refused.reason.message)).toContain('Storage quota exceeded');
    });

    it('writes that fit the quota together are all stored', async () => {
        await account(0);
        const ctxFiles = files();
        const out = await Promise.all(Array.from({ length: 3 }, (_, i) => ctxFiles.write(`part${i}`, b64(300))));
        expect(out.map(o => o.size)).toEqual([307200, 307200, 307200]);
        expect(await storedBytes()).toBe(3 * 307200);
    });
});

describe('a ctx.files.write past the quota that the balance covers', () => {
    it('is stored, and the overage is charged as an upload charges it', async () => {
        await account(1000);
        const ctxFiles = files();
        await ctxFiles.write('first', b64(900));
        const before = (await storage.getGHIIByOwner('alice'))!.morselBalance ?? 0;
        const second = await ctxFiles.write('second', b64(300));
        expect(second.size).toBe(307200);
        const after = (await storage.getGHIIByOwner('alice'))!.morselBalance ?? 0;
        expect(before - after).toBe(config.storageOverageMorselsPerGbMonth);
        expect(await storedBytes()).toBe(1200 * 1024);
    });
});
