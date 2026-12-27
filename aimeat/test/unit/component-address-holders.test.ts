/**
 * @file test/unit/component-address-holders.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A bare extension or cortex name reaches the one account that keeps it under its own
 *   (`<owner>/<name>`), found by the stored name's suffix in the storage rather than by listing every
 *   record of the kind on the node (security review portion 29, F-d5728f246f). A name no record holds
 *   reads no rows; the one holder is found, of two holders the first one answers, and the suffix is
 *   literal and case-sensitive (`_` and `%` match only themselves).
 * @usage cd aimeat && pnpm exec vitest run test/unit/component-address-holders.test.ts
 * @version-history
 *   2026-12-25 — Of two holders the first one answers, where the lookup refused with 409.
 *   2026-12-21 — Initial (security review portion 29, F-d5728f246f).
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { rmSync, existsSync } from 'node:fs';
import { createStorage } from '../../src/storage/storage-factory.js';
import type { Storage, ExtensionRecord, CortexExtensionRecord } from '../../src/storage/interface.js';
import { findExtension, findCortex } from '../../src/services/component-address/address.js';

const SQLITE_PATH = `./test/.address-holders-${process.pid}.db`;
let storage: Storage;
const stamp = Date.now().toString(36);

beforeAll(async () => {
    storage = await createStorage({ provider: 'sqlite', sqlitePath: SQLITE_PATH });
    const now = new Date().toISOString();
    const ext = (name: string, owner: string) => storage.createExtension({
        name, version: '1.0.0', description: 'holder', author: owner, status: 'active', requiredApis: [], actions: [],
        config: {}, limits: { memoryMb: 16, timeoutMs: 1000, maxApiCalls: 5 }, federation: { advertise: false, capabilities: [] },
        installedBy: owner, installedAt: now,
    } as ExtensionRecord);
    for (let i = 0; i < 30; i++) await ext(`filler${i}-${stamp}`, 'erin');
    await ext(`bob/weather-${stamp}`, 'bob');
    await ext(`alice/dup-${stamp}`, 'alice');
    await ext(`carol/dup-${stamp}`, 'carol');
    await ext(`dave/a_b-${stamp}`, 'dave');
    await storage.createCortexExtension({
        name: `bob/maps-${stamp}`, namespace: 'bob', shortName: `maps-${stamp}`, apiVersion: 'v1', version: '1.0.0', description: 'holder',
        author: 'bob', tags: [], labels: {}, status: 'active', visibility: 'private', installedAt: now, installedBy: 'bob',
        manifest: '', components: [],
        activationArtifacts: { schemaKeys: [], promptKeys: [], actionIds: [], boardIds: [], seedDataKeys: [], ontologyKeys: [], libFiles: [] },
    } as unknown as CortexExtensionRecord);
}, 60_000);
afterAll(async () => {
    await (storage as unknown as { close?: () => void | Promise<void> }).close?.();
    for (const s of ['', '-wal', '-shm']) if (existsSync(SQLITE_PATH + s)) { try { rmSync(SQLITE_PATH + s); } catch { /* scratch file */ } }
});

/** The storage with its listings counted: how many rows each lookup read. */
function counted(): { s: Storage; rows: () => number } {
    let rows = 0;
    const s = new Proxy(storage, {
        get(target, prop, receiver) {
            const v = Reflect.get(target, prop, receiver);
            if ((prop === 'listExtensions' || prop === 'listCortexExtensions') && typeof v === 'function') {
                return async (...args: unknown[]) => { const out = await v.apply(target, args); rows += out.length; return out; };
            }
            return typeof v === 'function' ? v.bind(target) : v;
        },
    });
    return { s, rows: () => rows };
}

describe('a bare name reaches its one holder without listing the node', () => {
    it('a name no record holds reads no rows', async () => {
        const { s, rows } = counted();
        expect(await findExtension(s, `nosuch-${stamp}`, 'erin')).toBeNull();
        expect(await findCortex(s, `nosuch-${stamp}`)).toBeNull();
        expect(rows()).toBe(0);
    });

    it('the one holder is found, and of two holders the first one', async () => {
        const { s, rows } = counted();
        expect((await findExtension(s, `weather-${stamp}`, 'erin'))?.name).toBe(`bob/weather-${stamp}`);
        expect((await findCortex(s, `maps-${stamp}`))?.name).toBe(`bob/maps-${stamp}`);
        expect(rows()).toBe(2);
        expect((await findExtension(s, `dup-${stamp}`, 'erin'))?.name).toBe(`alice/dup-${stamp}`);
        expect(rows()).toBe(4);
    });

    it('the suffix is literal and case-sensitive', async () => {
        expect((await findExtension(storage, `a_b-${stamp}`, 'erin'))?.name).toBe(`dave/a_b-${stamp}`);
        expect(await findExtension(storage, `aXb-${stamp}`, 'erin')).toBeNull();
        expect(await findExtension(storage, `A_B-${stamp}`, 'erin')).toBeNull();
        expect((await storage.listExtensions({ lean: true, nameEndsWith: `/a%b-${stamp}` })).length).toBe(0);
    });
});
