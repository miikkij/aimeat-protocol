/**
 * @file test/unit/cortex-activation-memory-ceilings.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The memory limits a cortex activation and a redeploy answer to (services/cortex/activation.ts),
 *   on SQLite storage.
 *
 *   PAST THE LIMITS (security review portion 71, Q3; U5 decision 17). An activation wrote its ontologies,
 *   prompts and seed-data straight to storage, so a cortex grew the principal's memory past the value
 *   size, the key limit and the byte quota, with every redeploy again. Now the activation and the
 *   redeploy ask the ceilings the memory write path asks (services/memory/ceilings.ts) for the whole set
 *   before the first write, and refuse with 413 QUOTA_EXCEEDED. A refusal leaves the memory as it was.
 *
 *   KEPT: a cortex inside the limits activates and redeploys as before.
 * @usage cd aimeat && pnpm exec vitest run test/unit/cortex-activation-memory-ceilings.test.ts
 * @version-history
 *   2026-12-26 — Initial (security review portion 71, Q3; U5 decision 17).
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
import { activateCortex } from '../../src/services/cortex/lifecycle.js';
import { activateExtension } from '../../src/services/cortex/activation.js';
import { upsertCortex } from '../../src/services/cortex/upsert.js';
import type { Storage } from '../../src/storage/interface.js';
import { sameJson } from '../helpers/same-json.js';

const SQLITE_PATH = `./test/.cortex-activation-ceilings-${process.pid}.db`;
let storage: Storage;
const s = randomUUID().slice(0, 8);
const NODE = `aimeat-cxceil-${s}`;
const base = { ...loadConfig().config, nodeId: NODE } as AimeatConfig;
const T0 = '2026-01-01T00:00:00.000Z';

beforeAll(async () => { storage = await createStorage({ provider: 'sqlite', sqlitePath: SQLITE_PATH }); }, 60_000);
afterAll(async () => {
    await (storage as unknown as { close?: () => void | Promise<void> }).close?.();
    for (const suffix of ['', '-wal', '-shm']) {
        const p = SQLITE_PATH + suffix;
        if (existsSync(p)) { try { rmSync(p); } catch { /* the test's own scratch */ } }
    }
});

/** A person with an account; an activation by them stores its public parts under the bare name. */
async function person(name: string) {
    await storage.createOwner({ name, displayName: name, publicKey: 'pk', roles: ['owner'], createdAt: T0 } as never);
    return { ownerName: name, gaii: name, identity: `${name}@${NODE}`, isOperator: false };
}
type Caller = Awaited<ReturnType<typeof person>>;

const manifest = (owner: string, cortex: string, version: string, components: unknown[]) => JSON.stringify({
    apiVersion: 'cortex.aimeat.org/v1', kind: 'Extension',
    metadata: { name: cortex, namespace: owner }, spec: { version, description: 'a test cortex', components },
});
const deploy = (config: AimeatConfig, caller: Caller, cortex: string, version: string, components: unknown[]) =>
    upsertCortex({ storage, config }, caller, { name: cortex, manifest: manifest(caller.ownerName, cortex, version, components), libs: {} } as never);
const seed = (entries: Array<[string, unknown]>) => ({ type: 'seed-data', entries: entries.map(([key, value]) => ({ key, value })) });
const prompt = { type: 'prompt', name: 'greet', content: 'Say hello to {{name}}', variables: ['name'] };
const SHAPE = { type: 'object', properties: { a: { type: 'string' } } };

/** Everything held under the person's two principals: the bare name and the GHII. */
async function memoryOf(c: Caller) {
    return { bare: await storage.listMemory(c.gaii), full: await storage.listMemory(c.identity) };
}

describe('a cortex activation past the memory limits', () => {
    it('refuses a seed-data value past the value size with 413, and the memory is unchanged', async () => {
        const config = { ...base, memoryMaxValueSizeKb: 1 } as AimeatConfig;
        const c = await person(`alice${s}`);
        const cortex = `big-${s}`;
        const lockKey = `big${s}.rec`;
        expect((await deploy(config, c, cortex, '1.0.0', [
            { type: 'schema', name: 'rec', key_pattern: lockKey, apply_to: 'prefix', schema: SHAPE },
            seed([[`notes.${s}.big`, { text: 'x'.repeat(2000) }]]),
        ])).ok).toBe(true);
        const before = await memoryOf(c);

        const out = await activateCortex({ storage, config } as never, c as never, cortex);
        expect(out.ok).toBe(false);
        expect((out as { refusal?: { status: number; code: string } }).refusal).toMatchObject({ status: 413, code: 'QUOTA_EXCEEDED' });
        expect(sameJson(await memoryOf(c), before)).toBe(true);
        expect(await storage.getSchema(lockKey, 'prefix', c.ownerName)).toBeNull();
        expect((await storage.getCortexExtension(cortex))?.status).not.toBe('active');
    });

    it('refuses seed keys past the key limit with 413, and the memory is unchanged', async () => {
        const config = { ...base, memoryMaxKeysPerAgent: 1 } as AimeatConfig;
        const c = await person(`bob${s}`);
        const cortex = `keys-${s}`;
        expect((await deploy(config, c, cortex, '1.0.0', [seed([[`notes.${s}.a`, 1], [`notes.${s}.b`, 2]])])).ok).toBe(true);
        const before = await memoryOf(c);

        const out = await activateCortex({ storage, config } as never, c as never, cortex);
        expect((out as { refusal?: { status: number; code: string } }).refusal).toMatchObject({ status: 413, code: 'QUOTA_EXCEEDED' });
        expect(sameJson(await memoryOf(c), before)).toBe(true);
    });

    it('refuses a prompt and seed-data past the byte quota with 413, and the memory is unchanged', async () => {
        const config = { ...base, memoryQuotaMb: 1 } as AimeatConfig;
        const c = await person(`carol${s}`);
        // What an earlier cortex of hers stored under the same principal.
        await storage.setMemory({
            key: `held.${s}`, ownerGaii: c.gaii, value: { text: 'h'.repeat(1_000_000) }, visibility: 'public',
            tags: [], ttlHours: null, version: 1, createdAt: T0, updatedAt: T0,
        });
        const cortex = `bytes-${s}`;
        expect((await deploy(config, c, cortex, '1.0.0', [prompt, seed([[`notes.${s}.c`, { text: 'c'.repeat(100_000) }]])])).ok).toBe(true);
        const before = await memoryOf(c);

        const out = await activateCortex({ storage, config } as never, c as never, cortex);
        expect((out as { refusal?: { status: number; code: string } }).refusal).toMatchObject({ status: 413, code: 'QUOTA_EXCEEDED' });
        expect(sameJson(await memoryOf(c), before)).toBe(true);
    });

    it('activateExtension itself refuses with 413 QUOTA_EXCEEDED before its first write', async () => {
        const config = { ...base, memoryMaxValueSizeKb: 1 } as AimeatConfig;
        const c = await person(`dave${s}`);
        const cortex = `direct-${s}`;
        const lockKey = `direct${s}.rec`;
        expect((await deploy(config, c, cortex, '1.0.0', [
            { type: 'schema', name: 'rec', key_pattern: lockKey, apply_to: 'prefix', schema: SHAPE },
            seed([[`notes.${s}.d`, { text: 'd'.repeat(2000) }]]),
        ])).ok).toBe(true);
        const before = await memoryOf(c);
        const ext = (await storage.getCortexExtension(cortex))!;

        const err = await activateExtension(ext, config, storage, c).then(() => null, (e: unknown) => e);
        expect(err).toMatchObject({ status: 413, answerCode: 'QUOTA_EXCEEDED' });
        expect(sameJson(await memoryOf(c), before)).toBe(true);
        expect(await storage.getSchema(lockKey, 'prefix', c.ownerName)).toBeNull();
    });

    it('KEPT: a cortex inside the limits activates, its seed-data, prompt and ontology stored', async () => {
        const c = await person(`erin${s}`);
        const cortex = `fits-${s}`;
        expect((await deploy(base, c, cortex, '1.0.0', [
            prompt,
            { type: 'ontology', name: 'words', description: 'Words', concepts: [{ id: 'hello', label: 'Hello' }] },
            seed([[`notes.${s}.e`, { text: 'hello' }]]),
        ])).ok).toBe(true);
        const out = await activateCortex({ storage, config: base } as never, c as never, cortex);
        expect(out.ok, JSON.stringify(out)).toBe(true);
        expect((await storage.getMemory(c.gaii, `notes.${s}.e`))?.value).toEqual({ text: 'hello' });
        expect((await storage.getMemory(c.gaii, `__cortex__/${cortex}/prompts/greet`))?.value).toMatchObject({ content: 'Say hello to {{name}}' });
        expect(await storage.getMemory(c.gaii, `__cortex__/${cortex}/ontology/words`)).not.toBeNull();
    });
});

describe('a redeploy of an active cortex past the memory limits', () => {
    it('is refused with 413 before anything changes: the memory and the active record stay', async () => {
        const config = { ...base, memoryMaxValueSizeKb: 1 } as AimeatConfig;
        const c = await person(`frank${s}`);
        const cortex = `redeploy-${s}`;
        expect((await deploy(config, c, cortex, '1.0.0', [prompt, seed([[`notes.${s}.f`, { text: 'small' }]])])).ok).toBe(true);
        expect((await activateCortex({ storage, config } as never, c as never, cortex)).ok).toBe(true);
        const before = await memoryOf(c);
        const record = await storage.getCortexExtension(cortex);

        const out = await deploy(config, c, cortex, '1.1.0', [prompt, seed([[`notes.${s}.f`, { text: 'f'.repeat(2000) }]])]);
        expect(out.ok).toBe(false);
        expect((out as { refusal?: { status: number; code: string } }).refusal).toMatchObject({ status: 413, code: 'QUOTA_EXCEEDED' });
        expect(sameJson(await memoryOf(c), before)).toBe(true);
        const after = await storage.getCortexExtension(cortex);
        expect(after?.status).toBe('active');
        expect(after?.version).toBe(record?.version);
    });

    it('KEPT: a redeploy inside the limits replaces the seed value', async () => {
        const config = { ...base, memoryMaxValueSizeKb: 1 } as AimeatConfig;
        const c = await person(`grace${s}`);
        const cortex = `redeploy-ok-${s}`;
        expect((await deploy(config, c, cortex, '1.0.0', [seed([[`notes.${s}.g`, { text: 'one' }]])])).ok).toBe(true);
        expect((await activateCortex({ storage, config } as never, c as never, cortex)).ok).toBe(true);
        const out = await deploy(config, c, cortex, '1.1.0', [seed([[`notes.${s}.g`, { text: 'two' }]])]);
        expect(out.ok, JSON.stringify(out)).toBe(true);
        expect((await storage.getMemory(c.gaii, `notes.${s}.g`))?.value).toEqual({ text: 'two' });
        expect((await storage.getCortexExtension(cortex))?.version).toBe('1.1.0');
    });
});
