/**
 * @file test/unit/cortex-holder-bare-host-and-versioned.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Two gaps in the cortex holder-change hold (services/cortex/holder-change.ts), on SQLite
 *   storage as the library route reads it.
 *
 *   THE BARE APP HOST (F-4fc0d8ebc9). An app with no label of its own runs on the bare app host in
 *   the path form and loads the library from the apex. The node's Referrer-Policy cuts that request's
 *   Referer to the origin, so the hold read no app and served the new holder's library to the very app
 *   it held. Now such a request is held while an owner in the change with an unlabelled app has not
 *   allowed it. KEPT: a Referer with the app's path is held as before, an owner who allowed is served,
 *   an app with a label is named by its own origin, and a request with no page behind it is served.
 *
 *   ONE RECORD, MANY ANSWERS (coherence C4). Every write put back the whole record it had read, and
 *   the lock holds in one process only: an owner's allow written by another process between the read
 *   and the write was lost, and the app stayed held with its request already approved. Now each write
 *   is made on the record's version and changes only its own part.
 * @usage cd aimeat && pnpm exec vitest run test/unit/cortex-holder-bare-host-and-versioned.test.ts
 * @version-history
 *   2026-12-26 — Initial (security review portion 71, F-4fc0d8ebc9 and coherence C4).
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import { rmSync, existsSync } from 'node:fs';
import { createStorage } from '../../src/storage/storage-factory.js';
import type { Storage, CortexExtensionRecord } from '../../src/storage/interface.js';
import type { AimeatConfig } from '../../src/config.js';

/** Runs while a question is being filed: the other process's write, when a test sets one. */
let duringFiling: (() => Promise<void>) | null = null;
let filed = 0;

vi.mock('../../src/services/publish-requests/ask.js', async (importOriginal) => {
    const real = await importOriginal<typeof import('../../src/services/publish-requests/ask.js')>();
    return {
        ...real,
        fileAsk: vi.fn(async () => {
            if (duringFiling) { const f = duringFiling; duringFiling = null; await f(); }
            filed++;
            return { ok: true, request: { id: `req-${filed}` } };
        }),
    };
});

const { heldForRequest, askAgainIfDue, allowHolderChange, HOLDER_CHANGE_KEY } = await import('../../src/services/cortex/holder-change.js');
type CortexHolderChange = import('../../src/services/cortex/holder-change.js').CortexHolderChange;

const SQLITE_PATH = `./test/.cortex-holder-bare-${process.pid}.db`;
const NODE = 'holder-bare-node';
const config = { nodeId: NODE, baseUrl: 'http://node.test', appHost: 'apps.node.test' } as unknown as AimeatConfig;
let storage: Storage;

beforeAll(async () => { storage = await createStorage({ provider: 'sqlite', sqlitePath: SQLITE_PATH }); }, 60_000);
afterAll(async () => {
    await (storage as unknown as { close?: () => void | Promise<void> }).close?.();
    for (const suffix of ['', '-wal', '-shm']) {
        const p = SQLITE_PATH + suffix;
        if (existsSync(p)) { try { rmSync(p); } catch { /* the test's own scratch file */ } }
    }
});

const stamp = () => `${Date.now().toString(36)}${Math.floor(Math.random() * 1e6).toString(36)}`;

/** A cortex held by erin, and the node's record that the listed owners' apps loaded it before. */
async function heldSetup(owners: string[]): Promise<{ name: string; apps: Record<string, string> }> {
    const s = stamp();
    const name = `cxb${s}`, holder = `erin${s}`;
    const now = new Date().toISOString();
    await storage.createCortexExtension({
        name, namespace: holder, shortName: name, apiVersion: 'v1', version: '1.0.0', description: 'held', author: holder,
        tags: [], labels: {}, status: 'active', visibility: 'public', installedAt: now, installedBy: holder, manifest: '',
        components: [], activationArtifacts: { schemaKeys: [], promptKeys: [], actionIds: [], boardIds: [], seedDataKeys: [], ontologyKeys: [], libFiles: [] },
    } as CortexExtensionRecord);
    const apps: Record<string, string> = {};
    const change: CortexHolderChange = { name, holder, freedAt: now, since: now, asker: `${holder}@${NODE}`, owners: {} };
    for (const o of owners) {
        apps[o] = `${o}${s}/uses.html`;
        change.owners[`${o}${s}`] = { apps: [apps[o]], request_id: null, allowed: false };
    }
    await storage.setMemory({
        key: HOLDER_CHANGE_KEY(name), ownerGaii: `system@${NODE}`, value: change as unknown as Record<string, unknown>, visibility: 'private',
        tags: [], ttlHours: null, version: 1, createdAt: now, updatedAt: now,
    });
    return { name, apps };
}

const readChange = async (name: string) =>
    (await storage.getMemory(`system@${NODE}`, HOLDER_CHANGE_KEY(name)))!.value as unknown as CortexHolderChange;
const settle = () => new Promise(r => setTimeout(r, 200));

describe('a library request from the bare app host', () => {
    it('is held when its Referer carries only the origin and a listed owner has not allowed it', async () => {
        const { name } = await heldSetup(['carol']);
        expect(await heldForRequest({ storage, config }, name, { referer: 'http://apps.node.test/' })).toBe(true);
        await settle();
    });

    it('is held when the request sends only the bare host as its Origin', async () => {
        const { name } = await heldSetup(['carol']);
        expect(await heldForRequest({ storage, config }, name, { origin: 'http://apps.node.test' })).toBe(true);
        await settle();
    });

    it('KEPT: a Referer with the app\'s path is held, and an owner who allowed is served', async () => {
        const { name, apps } = await heldSetup(['carol']);
        expect(await heldForRequest({ storage, config }, name, { referer: `http://apps.node.test/${apps.carol}` })).toBe(true);
        await settle();
        const owner = apps.carol.split('/')[0];
        const ask = (await readChange(name)).owners[owner];
        expect(await allowHolderChange({ storage, config }, name, (await readChange(name)).holder, owner, { id: ask.request_id!, ask: ask.ask! })).toBe(true);
        expect((await readChange(name)).owners[owner].allowed).toBe(true);
        expect(await heldForRequest({ storage, config }, name, { referer: 'http://apps.node.test/' })).toBe(false);
        expect(await heldForRequest({ storage, config }, name, { referer: `http://apps.node.test/${apps.carol}` })).toBe(false);
    });

    it('KEPT: an app with a label of its own is not held on the bare host, and a request with no page is served', async () => {
        const { name, apps } = await heldSetup(['dave']);
        const now = new Date().toISOString();
        await storage.createSubdomainSite({
            subdomain: `l${stamp()}`, kind: 'app', target: apps.dave, enabled: true, createdBy: `system@${NODE}`, createdAt: now, updatedAt: now,
        } as never);
        expect(await heldForRequest({ storage, config }, name, { referer: 'http://apps.node.test/' })).toBe(false);
        expect(await heldForRequest({ storage, config }, name, {})).toBe(false);
        expect(await heldForRequest({ storage, config }, name, { referer: 'http://elsewhere.example/' })).toBe(false);
    });
});

describe('the holder-change record is written on its version', () => {
    it('an allow another process writes while a question is filed for another owner stays', async () => {
        const { name, apps } = await heldSetup(['dave', 'carol']);
        const dave = apps.dave.split('/')[0];
        const carol = apps.carol.split('/')[0];
        // The other process: dave allows, written straight to storage beside this process's lock.
        duringFiling = async () => {
            const row = (await storage.getMemory(`system@${NODE}`, HOLDER_CHANGE_KEY(name)))!;
            const v = row.value as unknown as CortexHolderChange;
            v.owners[dave] = { ...v.owners[dave], request_id: 'req-dave', allowed: true };
            await storage.setMemory({ ...row, value: v as unknown as Record<string, unknown>, version: row.version + 1 });
        };
        await askAgainIfDue({ storage, config }, name, carol);
        const after = await readChange(name);
        expect(after.owners[dave].allowed).toBe(true);
        expect(after.owners[carol].request_id).toBeTruthy();
        expect(after.owners[carol].allowed).toBe(false);
    });
});
