/**
 * @file test/unit/exchange-package-versions.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The version range of a data package contract: what one read of it takes from the store, and
 *   that a new, a removed and a withdrawn version are seen at once (security review portion 36,
 *   F-2ca78e7b0d). Real packages on real SQLite storage; the storage calls are counted, not replaced.
 * @usage cd aimeat && pnpm exec vitest run test/unit/exchange-package-versions.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-22 — Initial.
 */
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import type { Storage } from '../../src/storage/interface.js';
import type { AimeatConfig } from '../../src/config.js';
import { loadConfig } from '../../src/config.js';
import { publishPackage } from '../../src/services/datapackage/store.js';
import { withdrawPackage } from '../../src/services/datapackage/withdraw.js';
import { localAccountName } from '../../src/utils/gaii.js';
import { descriptorKey } from '../../src/services/datapackage-record/contract.js';
import { ensureInterfaceVersion } from '../../src/services/app-record/tool-interfaces.js';
import { packageDescriptor } from '../../src/services/exchange/datapackage.js';
import {
  contractVersionHashes, DATAPACKAGE_ACTION, packageIfaceApp, packageSchemaDef,
} from '../../src/services/datapackage-record/contract-hashes.js';

const NODE = 'aimeat-local-001-dev';
let n = 0;
let bob = '';
let storage: Storage;
let config: AimeatConfig;
beforeEach(() => {
    bob = `bob${++n}@${NODE}`;
    storage = new SqliteStorage(':memory:') as unknown as Storage;
    config = { ...loadConfig().config, nodeId: NODE };
});

type Policy = { keep: number; unit: 'versions' | 'months' };

/** Publish one version; `column` names its second column, so another name is another interface. */
async function publish(value: number, column = 'mm', retentionPolicy?: Policy): Promise<string> {
    const out = await publishPackage({ storage, config }, bob, {
        name: 'rain', changes: `Version ${value}.`, visibility: 'private',
        resources: [{ name: 'days', rows: [{ day: 1, [column]: value }], schema: 'infer' }],
        ...(retentionPolicy ? { retentionPolicy } : {}),
    } as Parameters<typeof publishPackage>[2], { gaii: bob, kind: 'manual' });
    expect(out.ok, JSON.stringify(out)).toBe(true);
    const hash = (out as { contentHash: string }).contentHash;
    // Two versions of one millisecond have no order of time.
    await new Promise(r => setTimeout(r, 3));
    return hash;
}

/** The interface version the schemas of a stored version are, as a listing of it pins them. */
async function interfaceOf(hash: string): Promise<number> {
    const d = (await packageDescriptor(storage, bob, 'rain', hash))!;
    return (await ensureInterfaceVersion(storage, bob, packageIfaceApp('rain'), DATAPACKAGE_ACTION, packageSchemaDef(d))).ifaceVersion;
}

const range = (iface: number) => contractVersionHashes(storage, bob, 'rain', iface);

describe('what one read of the range takes from the store', () => {
    it('a second read opens no descriptor again and never lists the whole account', async () => {
        const hashes: string[] = [];
        for (let i = 1; i <= 12; i++) hashes.unshift(await publish(i));
        const iface = await interfaceOf(hashes[0]!);
        const listed = vi.spyOn(storage, 'listStorageFiles');
        const opened = vi.spyOn(storage, 'getStorageFile');

        expect(await range(iface)).toEqual(hashes);
        expect(listed, 'the account\'s other files are not part of the question').not.toHaveBeenCalled();
        opened.mockClear();
        for (let i = 0; i < 5; i++) expect(await range(iface)).toEqual(hashes);
        expect(opened).not.toHaveBeenCalled();

        // One more version is one more descriptor.
        const newest = await publish(13);
        opened.mockClear();
        expect(await range(iface)).toEqual([newest, ...hashes]);
        expect(opened.mock.calls.map(c => c[1])).toEqual([descriptorKey('rain', newest)]);
    });

    it('requests that arrive together read each descriptor once', async () => {
        const hashes = [await publish(1), await publish(2)].reverse();
        const iface = await interfaceOf(hashes[0]!);
        const opened = vi.spyOn(storage, 'getStorageFile');
        const all = await Promise.all(Array.from({ length: 8 }, () => range(iface)));
        for (const r of all) expect(r).toEqual(hashes);
        expect(opened).toHaveBeenCalledTimes(2);
    });
});

describe('the range follows the package', () => {
    it('use kept: a new version of the same schemas is covered at once, one of other schemas is not', async () => {
        const first = await publish(1);
        const iface = await interfaceOf(first);
        expect(await range(iface)).toEqual([first]);
        const second = await publish(2);
        expect(await range(iface)).toEqual([second, first]);
        const other = await publish(3, 'inches');
        expect(await range(iface)).toEqual([second, first]);
        expect(await range(await interfaceOf(other))).toEqual([other]);
    });

    it('a version retention removed is not covered any more', async () => {
        const first = await publish(1);
        const iface = await interfaceOf(first);
        const second = await publish(2);
        expect(await range(iface)).toEqual([second, first]);
        const third = await publish(3, 'mm', { keep: 1, unit: 'versions' });
        expect(await storage.getStorageFile(bob, descriptorKey('rain', first)), 'retention removed the version').toBeNull();
        expect(await range(iface)).toEqual([third]);
    });

    it('a newest version whose file is removed past the service gives way to the one before it', async () => {
        const first = await publish(1);
        const iface = await interfaceOf(first);
        const second = await publish(2);
        expect(await range(iface)).toEqual([second, first]);
        await storage.deleteStorageFile(bob, descriptorKey('rain', second));
        expect(await range(iface)).toEqual([first]);
    });

    it('a purged package has no version, also under the name when it is published again', async () => {
        const first = await publish(1);
        const iface = await interfaceOf(first);
        expect(await range(iface)).toEqual([first]);
        const name = localAccountName(bob);
        const caller = { owner: name, ownerGhii: bob, principal: bob, visitor: false, anonymous: false, inPerson: true, has: () => true };
        const gone = await withdrawPackage({ storage, config }, caller as unknown as Parameters<typeof withdrawPackage>[1], name, 'rain', { purge: true });
        expect(gone).toMatchObject({ ok: true });
        expect(await range(iface)).toEqual([]);
        const again = await publish(2);
        expect(await range(iface)).toEqual([again]);
    });
});
