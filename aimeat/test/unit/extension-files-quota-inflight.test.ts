/**
 * @file test/unit/extension-files-quota-inflight.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description ctx.files.write and the account's storage quota (security review portion 26, FY1).
 *
 *   F-54b5ef2397: one run's writes started together each asked the quota alone, before any of them
 *   was stored, so together they stored past it. The quota is now asked about the run's writes not
 *   stored yet as well.
 *   Coherence C4: a write past the quota gets the answer POST /v1/storage gives, which is a refusal
 *   since 2026-12-22 (Jouni, 2026-12-22).
 *
 *   Uses kept: writes that fit the quota together are all stored, and over the quota a smaller version
 *   of a file is stored.
 * @usage cd aimeat && pnpm exec vitest run test/unit/extension-files-quota-inflight.test.ts
 * @version-history
 *   2026-12-18 — Initial (security review portion 26, FY1).
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import { makeExtensionFiles } from '../../src/services/extension/internal/files.js';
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
        // Five writes of 300 kB at once against a 1 MB quota.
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

// Until 2026-12-22 this write was stored and charged in morsels; past a quota a write is refused (Jouni, 2026-12-22).
describe('a ctx.files.write past the quota with a balance of morsels', () => {
    it('is refused as an upload is, and nothing is taken from the balance', async () => {
        await account(1000);
        const ctxFiles = files();
        await ctxFiles.write('first', b64(900));
        await expect(ctxFiles.write('second', b64(300))).rejects.toThrow(/Storage quota exceeded/);
        expect((await storage.getGHIIByOwner('alice'))!.morselBalance).toBe(1000);
        expect(await storedBytes()).toBe(900 * 1024);
        expect((await ctxFiles.write('first', b64(800))).size).toBe(800 * 1024);
    });
});
