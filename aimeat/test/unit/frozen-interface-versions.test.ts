/**
 * @file test/unit/frozen-interface-versions.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What a contract's pinned interface version means does not change after the sale (security
 *   review portion 36, lead on apptool.iface). The version is a public record in the seller's own memory,
 *   and the seller in person can write it again.
 * @usage cd aimeat && pnpm exec vitest run test/unit/frozen-interface-versions.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-22 — Initial.
 */
import { describe, it, expect, beforeEach } from 'vitest';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import type { Storage } from '../../src/storage/interface.js';
import type { AimeatConfig } from '../../src/config.js';
import { loadConfig } from '../../src/config.js';
import { ensureInterfaceVersion, getInterfaceVersion, getLatestInterface, hashDef, ifaceKeyBase, listInterfaceVersions } from '../../src/services/app-record/tool-interfaces.js';
import { freezeInterfaceVersionsOnce } from '../../src/services/app-record/frozen-interfaces.js';
import { publishPackage } from '../../src/services/datapackage/store.js';
import { datapackageCoordinate } from '../../src/services/exchange/datapackage.js';
import { contractVersionHashes, packageIfaceApp } from '../../src/services/datapackage-record/contract-hashes.js';

const NODE = 'aimeat-local-001-dev';
const BOB = `bob@${NODE}`;
const def = (binding: string) => ({ inputSchema: { type: 'object' }, outputSchema: { type: 'object' }, binding });
const key = `${ifaceKeyBase(BOB, 'shop.html', 'brief')}.v1`;
let storage: Storage;
let config: AimeatConfig;
beforeEach(() => {
    storage = new SqliteStorage(':memory:') as unknown as Storage;
    config = { ...loadConfig().config, nodeId: NODE };
});

/** The seller writes the version record again, as PUT /v1/memory/:key does for the account holder in person. */
async function rewrite(k: string, change: Record<string, unknown>): Promise<void> {
    const rec = (await storage.getMemory(BOB, k))!;
    await storage.setMemory({ ...rec, value: { ...(rec.value as object), ...change } });
}

describe('a pinned interface version after the seller writes its record again', () => {
    it('an app tool contract still runs the capability it was signed for', async () => {
        await ensureInterfaceVersion(storage, BOB, 'shop.html', 'brief', def('ext:bob/shop:full'));
        await rewrite(key, { binding: 'ext:bob/shop:thin', schemaHash: hashDef(def('ext:bob/shop:thin')) });
        expect((await getInterfaceVersion(storage, BOB, 'shop.html', 'brief', 1))?.binding).toBe('ext:bob/shop:full');
        expect((await getLatestInterface(storage, BOB, 'shop.html', 'brief'))?.binding).toBe('ext:bob/shop:full');
        expect((await listInterfaceVersions(storage, BOB, 'shop.html', 'brief')).map(v => v.binding)).toEqual(['ext:bob/shop:full']);
    });

    it('a data package contract still covers the versions it was signed for', async () => {
        const published = await publishPackage({ storage, config }, BOB, {
            name: 'rain', changes: 'First.', visibility: 'private', resources: [{ name: 'days', rows: [{ day: 1, mm: 2 }], schema: 'infer' }],
        } as Parameters<typeof publishPackage>[2], { gaii: BOB, kind: 'manual' });
        expect(published.ok, JSON.stringify(published)).toBe(true);
        const { packageSchemaDef } = await import('../../src/services/datapackage-record/contract-hashes.js');
        const file = (await storage.listStorageFiles(BOB)).find(f => f.key.endsWith('/datapackage.json'))!;
        const stored = await storage.getStorageFile(BOB, file.key);
        const descriptor = JSON.parse(Buffer.from(stored!.data!).toString('utf8'));
        await ensureInterfaceVersion(storage, BOB, packageIfaceApp('rain'), datapackageCoordinate('bob', 'rain').action, packageSchemaDef(descriptor));
        const covered = await contractVersionHashes(storage, BOB, 'rain', 1);
        expect(covered).toHaveLength(1);
        await rewrite(`${ifaceKeyBase(BOB, packageIfaceApp('rain'), 'read')}.v1`, { schemaHash: 'none' });
        expect(await contractVersionHashes(storage, BOB, 'rain', 1)).toEqual(covered);
    });

    it('a version stored before the rule is kept as it stood at the update, once', async () => {
        const at = '2026-12-01T00:00:00.000Z';
        const old = { appId: 'shop.html', ownerName: 'bob', tool: 'brief', ifaceVersion: 1, schemaHash: hashDef(def('ext:bob/shop:full')), ...def('ext:bob/shop:full'), createdAt: at };
        await storage.setMemory({ key, ownerGaii: BOB, value: old, visibility: 'public', tags: [], ttlHours: null, version: 1, createdAt: at, updatedAt: at });
        expect(await freezeInterfaceVersionsOnce(storage, config)).toBe(1);
        expect(await freezeInterfaceVersionsOnce(storage, config)).toBeNull();
        await rewrite(key, { binding: 'ext:bob/shop:thin' });
        expect((await getInterfaceVersion(storage, BOB, 'shop.html', 'brief', 1))?.binding).toBe('ext:bob/shop:full');
    });

    it('use kept: a changed interface is the next version, the public record stays readable', async () => {
        await ensureInterfaceVersion(storage, BOB, 'shop.html', 'brief', def('ext:bob/shop:one'));
        const two = await ensureInterfaceVersion(storage, BOB, 'shop.html', 'brief', def('ext:bob/shop:two'));
        expect(two.ifaceVersion).toBe(2);
        expect((await getInterfaceVersion(storage, BOB, 'shop.html', 'brief', 1))?.binding).toBe('ext:bob/shop:one');
        expect((await storage.getMemory(BOB, key))?.visibility).toBe('public');
    });
});
