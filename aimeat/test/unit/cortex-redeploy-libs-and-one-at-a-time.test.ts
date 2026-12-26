/**
 * @file test/unit/cortex-redeploy-libs-and-one-at-a-time.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Two gaps of the cortex install and redeploy (services/cortex/upsert.ts, lifecycle.ts), on
 *   SQLite storage.
 *
 *   UNDECLARED FILES (F-77c7bfbc48). Every `libs` entry was stored and served, whether or not the
 *   manifest declared it, and the redeploy and the uninstall remove only declared files: a redeploy with
 *   new file names grew the database without a bound. Now only declared files are stored, and the
 *   answer warns of the others; the call itself still succeeds.
 *
 *   TWO REDEPLOYS AT ONCE (F-22b07aeafc). Each read the record once, tore the same old activation down,
 *   activated its own and wrote the artifacts whole: the losing activation's action stayed published
 *   and recorded nowhere, so no deactivation or uninstall removed it. Now one redeploy of a name runs at
 *   a time, on the record as the previous one left it.
 *
 *   KEPT: a declared lib file is stored and read back, and redeploys one after another each replace the
 *   activation.
 * @usage cd aimeat && pnpm exec vitest run test/unit/cortex-redeploy-libs-and-one-at-a-time.test.ts
 * @version-history
 *   2026-12-26 — Initial (security review portion 71, F-77c7bfbc48 and F-22b07aeafc).
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import { rmSync, existsSync } from 'node:fs';
import { randomUUID } from 'node:crypto';

vi.mock('../../src/utils/logger.js', async (importOriginal) => {
    const real = await importOriginal<Record<string, unknown>>();
    const quiet: unknown = new Proxy({}, { get: () => () => quiet });
    return { ...real, logger: quiet };
});

import { createStorage } from '../../src/storage/storage-factory.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import { activateCortex, installCortex } from '../../src/services/cortex/lifecycle.js';
import { upsertCortex } from '../../src/services/cortex/upsert.js';
import type { Storage } from '../../src/storage/interface.js';

const SQLITE_PATH = `./test/.cortex-redeploy-${process.pid}.db`;
let storage: Storage;
const s = randomUUID().slice(0, 8);
const NODE = `aimeat-cxre-${s}`;
const config = { ...loadConfig().config, nodeId: NODE } as AimeatConfig;
const name = `erin${s}`;
const caller = { ownerName: name, gaii: name, identity: `${name}@${NODE}`, isOperator: false };

beforeAll(async () => {
    storage = await createStorage({ provider: 'sqlite', sqlitePath: SQLITE_PATH });
    await storage.createOwner({ name, displayName: name, publicKey: 'pk', roles: ['owner'], createdAt: '2026-01-01T00:00:00.000Z' } as never);
}, 60_000);
afterAll(async () => {
    await (storage as unknown as { close?: () => void | Promise<void> }).close?.();
    for (const suffix of ['', '-wal', '-shm']) {
        const p = SQLITE_PATH + suffix;
        if (existsSync(p)) { try { rmSync(p); } catch { /* the test's own scratch */ } }
    }
});

const SHAPE = { type: 'object', properties: { a: { type: 'string' } } };
const manifest = (cortex: string, version: string, components: unknown[]) => JSON.stringify({
    apiVersion: 'cortex.aimeat.org/v1', kind: 'Extension',
    metadata: { name: cortex, namespace: name }, spec: { version, description: 'a test cortex', components },
});
const lib = { type: 'lib', name: 'main', filename: 'main.js', exports: ['run'], api_surface: 'run()' };
const action = (n: string) => ({ type: 'action', name: n, description: `Action ${n}`, input_schema: SHAPE });
const deploy = (cortex: string, version: string, components: unknown[], libs: Record<string, string>) =>
    upsertCortex({ storage, config }, caller, { name: cortex, manifest: manifest(cortex, version, components), libs } as never);

describe('the lib files a cortex stores', () => {
    it('a redeploy stores only the files the manifest declares, and warns of the others', async () => {
        const cortex = `files-${s}`;
        const made = await deploy(cortex, '1.0.0', [lib], { 'main.js': 'window.run = () => 1;' });
        expect(made.ok, JSON.stringify(made)).toBe(true);
        const again = await deploy(cortex, '1.0.1', [lib], { 'main.js': 'window.run = () => 2;', 'extra-1.js': 'x', 'extra-2.js': 'y' });
        expect(again.ok, JSON.stringify(again)).toBe(true);
        expect(await storage.getCortexLibFile(cortex, 'extra-1.js')).toBeNull();
        expect(await storage.getCortexLibFile(cortex, 'extra-2.js')).toBeNull();
        expect(JSON.stringify((again as { value?: { warnings?: string[] } }).value?.warnings ?? [])).toContain('extra-1.js');
        // KEPT: the declared file is the new one.
        expect(await storage.getCortexLibFile(cortex, 'main.js')).toBe('window.run = () => 2;');
    });

    it('a new cortex by the redeploy stores only the declared files, and warns of the others', async () => {
        const cortex = `newput-${s}`;
        const made = await deploy(cortex, '1.0.0', [lib], { 'main.js': 'window.run = () => 1;', 'stray.js': 'z' });
        expect(made.ok, JSON.stringify(made)).toBe(true);
        expect(await storage.getCortexLibFile(cortex, 'stray.js')).toBeNull();
        expect(JSON.stringify((made as { value?: { warnings?: string[] } }).value?.warnings ?? [])).toContain('stray.js');
        expect(await storage.getCortexLibFile(cortex, 'main.js')).toBe('window.run = () => 1;');
    });

    it('an install stores only the declared files, and warns of the others', async () => {
        const cortex = `inst-${s}`;
        const out = await installCortex({ storage, config }, caller, {
            manifest: manifest(cortex, '1.0.0', [lib]), libs: { 'main.js': 'window.run = () => 3;', 'stray.js': 'z' },
        });
        expect(out.ok, JSON.stringify(out)).toBe(true);
        expect(await storage.getCortexLibFile(cortex, 'stray.js')).toBeNull();
        expect(JSON.stringify((out as { value?: { warnings?: string[] } }).value?.warnings ?? [])).toContain('stray.js');
        expect(await storage.getCortexLibFile(cortex, 'main.js')).toBe('window.run = () => 3;');
    });
});

describe('two redeploys of one cortex at once', () => {
    it('leave no published action that the record does not name', async () => {
        const cortex = `race-${s}`;
        expect((await deploy(cortex, '1.0.0', [lib, action('a0')], { 'main.js': 'window.a = 0;' })).ok).toBe(true);
        const on = await activateCortex({ storage, config } as never, caller as never, cortex);
        expect(on.ok, JSON.stringify(on)).toBe(true);
        const [one, two] = await Promise.all([
            deploy(cortex, '1.1.0', [lib, action('a1')], { 'main.js': 'window.a = 1;' }),
            deploy(cortex, '1.2.0', [lib, action('a2')], { 'main.js': 'window.a = 2;' }),
        ]);
        expect(one.ok && two.ok, JSON.stringify([one, two])).toBe(true);
        const record = (await storage.getCortexExtension(cortex))!;
        const published = [];
        for (const n of ['a0', 'a1', 'a2']) {
            const id = `cortex-${cortex}-${n}`;
            if (await storage.getAction(id, caller.identity)) published.push(id);
        }
        expect(published).toEqual(record.activationArtifacts.actionIds);
        expect(published).toHaveLength(1);
    });

    it('KEPT: redeploys one after another each replace the activation', async () => {
        const cortex = `seq-${s}`;
        expect((await deploy(cortex, '1.0.0', [lib, action('b0')], { 'main.js': 'window.b = 0;' })).ok).toBe(true);
        expect((await activateCortex({ storage, config } as never, caller as never, cortex)).ok).toBe(true);
        expect((await deploy(cortex, '1.1.0', [lib, action('b1')], { 'main.js': 'window.b = 1;' })).ok).toBe(true);
        const record = (await storage.getCortexExtension(cortex))!;
        expect(record.version).toBe('1.1.0');
        expect(record.activationArtifacts.actionIds).toEqual([`cortex-${cortex}-b1`]);
        expect(await storage.getAction(`cortex-${cortex}-b0`, caller.identity)).toBeNull();
        expect(await storage.getCortexLibFile(cortex, 'main.js')).toBe('window.b = 1;');
    });
});
