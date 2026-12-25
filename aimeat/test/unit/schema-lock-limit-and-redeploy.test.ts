/**
 * @file test/unit/schema-lock-limit-and-redeploy.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Two promises of per-account schema locks (Core 6.6), with the real store (PostgreSQL too
 *   when DATABASE_URL is set):
 *
 *   LIMIT. One account holds at most MAX_ACCOUNT_LOCKS locks on its own records (openapi.yaml, 413
 *   QUOTA_EXCEEDED): one cortex with more schema components than there is room for is refused before
 *   anything is written, and simultaneous sets at the last free place store one lock. An account that held
 *   more when its locks moved to it (move-to-accounts.ts) redeploys its cortex and keeps that number. The
 *   accounts are filled with one storeLocks call, so a batch of MAX_ACCOUNT_LOCKS is stored all or none.
 *   A cortex takes the last places and not all of them: its manifest has a size limit of its own
 *   (cortex.max_lib_size_kb, 512 kB), which some thousands of schema components pass.
 *
 *   REDEPLOY. The operator's node-wide lock from the operator's cortex still governs every account after
 *   the operator's own agent, which is not the operator, redeploys the cortex (services/schema-lock/place.ts).
 * @usage cd aimeat && AIMEAT_UNIT_PG_FRESH=1 pnpm exec vitest run test/unit/schema-lock-limit-and-redeploy.test.ts
 * @version-history
 *   v1.2.0 — 2026-12-25 — The limit is 5000: accounts are filled in one batch, and a batch that names a row
 *     twice stores the later one.
 *   v1.1.0 — 2026-12-25 — An account over the limit from before locks were per account keeps its number.
 *   v1.0.0 — 2026-12-25 — Initial.
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import { rmSync, existsSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { requirePostgresWhenAsked } from './postgres-arm.js';

vi.mock('../../src/utils/logger.js', async (importOriginal) => {
    const real = await importOriginal<Record<string, unknown>>();
    const quiet: unknown = new Proxy({}, { get: () => () => quiet });
    return { ...real, logger: quiet };
});

import { createStorage } from '../../src/storage/storage-factory.js';
import { callerFromAuth } from '../../src/services/caller-context.js';
import { activationRefusal, activateExtension } from '../../src/services/cortex/activation.js';
import { activateCortex, deactivateCortex } from '../../src/services/cortex/lifecycle.js';
import { upsertCortex } from '../../src/services/cortex/upsert.js';
import { accountLockMax, MAX_ACCOUNT_LOCKS } from '../../src/services/schema-lock/limit.js';
import { moveLocksToAccountsOnce } from '../../src/services/schema-lock/move-to-accounts.js';
import { storeLocks } from '../../src/services/schema-lock/place.js';
import { writeSchemaLock } from '../../src/services/schema-lock/write.js';
import type { CortexExtensionRecord, Storage } from '../../src/storage/interface.js';

requirePostgresWhenAsked('schema-lock-limit-and-redeploy');

const SQLITE_PATH = `./test/.schema-lock-limit-${process.pid}.db`;
const PG_URL = process.env.DATABASE_URL ?? '';
const provs: Array<{ name: string; storage: Storage }> = [];

beforeAll(async () => {
    provs.push({ name: 'sqlite', storage: await createStorage({ provider: 'sqlite', sqlitePath: SQLITE_PATH }) });
    if (PG_URL) provs.push({ name: 'postgres-kysely', storage: await createStorage({ provider: 'postgres-kysely', dbUrl: PG_URL }) });
}, 60_000);

afterAll(async () => {
    for (const { storage } of provs) await (storage as unknown as { close?: () => void | Promise<void> }).close?.();
    for (const suffix of ['', '-wal', '-shm']) {
        const p = SQLITE_PATH + suffix;
        if (existsSync(p)) { try { rmSync(p); } catch { /* the test's own scratch */ } }
    }
});

/** A case that fills an account removes the thousands of rows again, one statement each. */
const CASE_MS = 300_000;
const AT = '2026-02-01T00:00:00.000Z';
const SHAPE = { type: 'object', required: ['a'], properties: { a: { type: 'string' } } };
const part = (pattern: string, i = 0) => ({ type: 'schema', name: `s${i}`, key_pattern: pattern, apply_to: 'prefix', schema: SHAPE });

describe.each([['sqlite'], ...(PG_URL ? [['postgres-kysely']] : [])])('per-account schema locks (%s)', (provider) => {
    const at = () => provs.find(p => p.name === provider)!.storage;
    const setup = async (roles: string[]) => {
        const storage = at();
        const s = randomUUID().slice(0, 8);
        const name = `lim${s}`;
        const config = { nodeId: `aimeat-locklim-${s}`, memoryQuotaMb: 10, cortexMaxLibSizeKb: 512 } as never;
        await storage.createOwner({ name, displayName: name, publicKey: 'pk', roles, createdAt: '2026-01-01T00:00:00.000Z' } as never);
        const clean = async () => {
            const held = await storage.listAccountSchemas(name);
            for (let i = 0; i < held.length; i += 100) {
                await Promise.all(held.slice(i, i + 100).map(l => storage.deleteSchema(l.keyPattern, l.applyTo, name)));
            }
        };
        /** Set `n` locks of the account in one call, as a cortex sets its own. */
        const fill = (family: string, n: number, limit = MAX_ACCOUNT_LOCKS) => storeLocks(storage, Array.from({ length: n }, (_, i) => ({
            record: { keyPattern: `${family}${i}`, applyTo: 'prefix' as const, schemaJson: SHAPE, schemaMode: 'strict' as const, lockedBy: name, setAt: AT, updatedAt: AT },
            place: { account: name, replacesNodeWide: false },
        })), limit);
        return { storage, s, name, config, clean, fill };
    };

    it('refuses a cortex whose schema components would take the account over the limit', async () => {
        const { storage, s, name, config, clean, fill } = await setup(['owner']);
        expect(await fill(`h${s}.k`, MAX_ACCOUNT_LOCKS - 99)).toBe(true);
        const components = Array.from({ length: 100 }, (_, i) => part(`c${s}.k${i}`, i));
        const ask = (n: number) => activationRefusal({ name: `big-${s}`, components: components.slice(0, n), installedBy: name } as never, config, storage, name);
        const refused = await ask(100);
        const fits = await ask(99);
        await clean();
        expect(refused).toMatchObject({ status: 413, code: 'QUOTA_EXCEEDED' });
        expect(fits).toBeNull();
    }, CASE_MS);

    it('redeploys a cortex of a full account when its new locks take the places of its old ones, and refuses one lock more', async () => {
        const { storage, s, name, config, clean, fill } = await setup(['owner']);
        const { nodeId } = config as { nodeId: string };
        const cortex = `full-${s}`;
        const manifest = (version: string, patterns: string[]) => JSON.stringify({ apiVersion: 'cortex.aimeat.org/v1', kind: 'Extension',
            metadata: { name: cortex, namespace: name }, spec: { version, description: 'fills the account', components: patterns.map(part) } });
        const caller = { ownerName: name, gaii: name, identity: `${name}@${nodeId}`, isOperator: false };
        const deploy = (version: string, patterns: string[]) => upsertCortex({ storage, config }, caller, { name: cortex, manifest: manifest(version, patterns), libs: {} } as never);
        expect(await fill(`f${s}.k`, MAX_ACCOUNT_LOCKS - 2)).toBe(true);
        expect((await deploy('1.0.0', [`f${s}.a`, `f${s}.b`])).ok).toBe(true);
        const on = await activateCortex({ storage, config } as never, caller as never, cortex);
        expect(on.ok, JSON.stringify(on)).toBe(true);

        const over = await deploy('1.0.1', [`f${s}.a`, `f${s}.b`, `f${s}.c`]);
        expect(over).toMatchObject({ ok: false, refusal: { status: 413, code: 'QUOTA_EXCEEDED' } });
        expect((await storage.getCortexExtension(cortex))?.version, 'a refused redeploy changes nothing').toBe('1.0.0');
        const swapped = await deploy('1.0.2', [`f${s}.c`, `f${s}.d`]);
        expect(swapped.ok, JSON.stringify(swapped)).toBe(true);
        const held = (await storage.listAccountSchemas(name)).map(l => l.keyPattern);
        await clean();
        await storage.deleteCortexExtension(cortex);
        expect(held.length).toBe(MAX_ACCOUNT_LOCKS);
        expect(held).toEqual(expect.arrayContaining([`f${s}.c`, `f${s}.d`]));
        expect(held).not.toContain(`f${s}.a`);
    }, CASE_MS);

    it('lets an account that held more than the limit before locks were per account go on with its number', async () => {
        const { storage, s, name, config, clean, fill } = await setup(['owner']);
        const { nodeId } = config as { nodeId: string };
        const cortex = `kept-${s}`;
        const count = MAX_ACCOUNT_LOCKS + 1;
        // Some locks are the cortex's and the rest set one by one: together one more than the limit.
        const patterns = Array.from({ length: 20 }, (_, i) => `k${s}.k${i}`);
        const others = count - patterns.length;
        const manifest = (version: string, keys: string[]) => JSON.stringify({ apiVersion: 'cortex.aimeat.org/v1', kind: 'Extension',
            metadata: { name: cortex, namespace: name }, spec: { version, description: 'locks many families', components: keys.map(part) } });
        const caller = { ownerName: name, gaii: name, identity: `${name}@${nodeId}`, isOperator: false };
        const deploy = (version: string, keys: string[]) => upsertCortex({ storage, config }, caller, { name: cortex, manifest: manifest(version, keys), libs: {} } as never);
        const state = async () => ({ status: (await storage.getCortexExtension(cortex))?.status, held: (await storage.listAccountSchemas(name)).length });
        // As the version before stored it: an active cortex, and its locks node-wide. The others have moved
        // already, as when the step stopped between two locks and the next start goes on.
        expect(await fill(`o${s}.k`, others)).toBe(true);
        expect((await deploy('1.0.0', patterns)).ok).toBe(true);
        const stored = (await storage.getCortexExtension(cortex))!;
        await storage.updateCortexExtension(cortex, { status: 'active', activatedAt: AT, activationArtifacts: { ...stored.activationArtifacts, schemaKeys: patterns } });
        // The holder names this test's node, so the step of another file on the same database leaves the lock.
        for (const keyPattern of patterns) {
            await storage.setSchema({ keyPattern, applyTo: 'prefix', schemaJson: SHAPE, schemaMode: 'strict', lockedBy: `${name}@${nodeId}`, setAt: AT, updatedAt: AT });
        }
        try {
            expect((await moveLocksToAccountsOnce(storage, { nodeId }))?.moved).toBeGreaterThanOrEqual(patterns.length);
            expect(await state()).toEqual({ status: 'active', held: count });

            const again = await deploy('1.0.1', patterns);
            expect(again.ok, JSON.stringify(again).slice(0, 400)).toBe(true);
            expect(await state()).toEqual({ status: 'active', held: count });
            // Turned off and on again, with the others removed and set again: the account goes through no locks at all.
            expect((await deactivateCortex({ storage, config } as never, caller as never, cortex)).ok).toBe(true);
            expect((await state()).held).toBe(others);
            await clean();
            expect((await state()).held).toBe(0);
            expect(await fill(`o${s}.k`, others, await accountLockMax(storage, nodeId, name))).toBe(true);
            const on = await activateCortex({ storage, config } as never, caller as never, cortex);
            expect(on.ok, JSON.stringify(on).slice(0, 400)).toBe(true);
            expect(await state()).toEqual({ status: 'active', held: count });

            // Its number is where it stops: by one more in the cortex, and by one more by hand.
            const over = await deploy('1.0.2', [...patterns, `k${s}.more`]);
            expect(over).toMatchObject({ ok: false, refusal: { status: 413, code: 'QUOTA_EXCEEDED' } });
            expect(JSON.stringify(over)).toContain(`can hold ${count} structure locks`);
            const me = callerFromAuth({ sub: name, owner: name, roles: ['owner'], scopes: [] }, nodeId, storage);
            expect(await writeSchemaLock({ storage, config }, me, `k${s}.more`, { schema: SHAPE, apply_to: 'prefix' })).toMatchObject({ ok: false, status: 413 });
            expect(await state()).toEqual({ status: 'active', held: count });
        } finally {
            await clean();
            for (const keyPattern of patterns) await storage.deleteSchema(keyPattern, 'prefix');
            await storage.deleteCortexExtension(cortex);
        }
    }, CASE_MS);

    it('stores the later of two locks on one pattern in one batch, and counts them as one', async () => {
        const { storage, s, name, clean } = await setup(['owner']);
        const row = (keyPattern: string, applyTo: 'exact' | 'prefix', mode: 'strict' | 'open') => ({
            record: { keyPattern, applyTo, schemaJson: { ...SHAPE, title: mode }, schemaMode: mode, lockedBy: name, setAt: AT, updatedAt: AT },
            place: { account: name, replacesNodeWide: false },
        });
        const twice = [row(`t${s}.a`, 'prefix', 'strict'), row(`t${s}.a`, 'exact', 'strict'), row(`t${s}.a`, 'prefix', 'open')];
        expect(await storeLocks(storage, twice, 1)).toBe(false);
        expect(await storage.listAccountSchemas(name)).toEqual([]);
        expect(await storeLocks(storage, twice, 2)).toBe(true);
        // Set again over the stored rows, in one batch with a new one.
        expect(await storeLocks(storage, [row(`t${s}.a`, 'exact', 'open'), row(`t${s}.b`, 'exact', 'strict')], 3)).toBe(true);
        const held = (await storage.listAccountSchemas(name)).map(l => [l.keyPattern, l.applyTo, l.schemaMode, (l.schemaJson as { title: string }).title]);
        await clean();
        expect(held.sort((a, b) => a.join().localeCompare(b.join()))).toEqual([
            [`t${s}.a`, 'exact', 'open', 'open'], [`t${s}.a`, 'prefix', 'open', 'open'], [`t${s}.b`, 'exact', 'strict', 'strict'],
        ]);
    });

    it('gives no more room to an account that was under the limit then, or came later', async () => {
        const { storage, s, name, config, clean, fill } = await setup(['owner']);
        const { nodeId } = config as { nodeId: string };
        await storage.setSchema({ keyPattern: `u${s}.k`, applyTo: 'prefix', schemaJson: SHAPE, schemaMode: 'strict', lockedBy: `${name}@${nodeId}`, setAt: AT, updatedAt: AT });
        await moveLocksToAccountsOnce(storage, { nodeId });
        await storage.deleteSchema(`u${s}.k`, 'prefix', name);
        const max = await accountLockMax(storage, nodeId, name);
        expect(max).toBe(MAX_ACCOUNT_LOCKS);
        expect(await fill(`u${s}.n`, MAX_ACCOUNT_LOCKS + 1, max)).toBe(false);
        expect(await storage.listAccountSchemas(name)).toEqual([]);
        expect(await fill(`u${s}.n`, MAX_ACCOUNT_LOCKS, max)).toBe(true);
        expect((await storage.listAccountSchemas(name)).length).toBe(MAX_ACCOUNT_LOCKS);
        await clean();
    }, CASE_MS);

    it('stores one lock when several are set at once at the last free place', async () => {
        const { storage, s, name, config, clean, fill } = await setup(['owner']);
        expect(await fill(`r${s}.k`, MAX_ACCOUNT_LOCKS - 1)).toBe(true);
        const { nodeId } = config as { nodeId: string };
        const set = (key: string) => writeSchemaLock({ storage, config },
            callerFromAuth({ sub: name, owner: name, roles: ['owner'], scopes: [] }, nodeId, storage), key, { schema: SHAPE, apply_to: 'prefix' });
        // Several rounds: on PostgreSQL the first one also opens the pool's connections, which spreads the calls.
        const rounds: Array<{ held: number; stored: number }> = [];
        for (let round = 0; round < 5; round++) {
            const keys = Array.from({ length: 8 }, (_, i) => `r${s}.new${round}x${i}`);
            const answers = await Promise.all(keys.map(set));
            rounds.push({ held: (await storage.listAccountSchemas(name)).length, stored: answers.filter(x => x.ok).length });
            for (const key of keys) await storage.deleteSchema(key, 'prefix', name);
        }
        await clean();
        expect(rounds).toEqual(rounds.map(() => ({ held: MAX_ACCOUNT_LOCKS, stored: 1 })));
    }, CASE_MS);

    it('keeps the operator\'s cortex lock node-wide when the operator\'s agent redeploys the cortex', async () => {
        const { storage, s, name, config, clean } = await setup(['owner', 'operator']);
        const { nodeId } = config as { nodeId: string };
        const family = `rd${s}:*`, cortex = `rd-${s}`;
        const manifest = (version: string) => JSON.stringify({ apiVersion: 'cortex.aimeat.org/v1', kind: 'Extension',
            metadata: { name: cortex, namespace: name }, spec: { version, description: 'locks a family', components: [part(family)] } });
        const operator = { ownerName: name, gaii: name, identity: `${name}@${nodeId}`, isOperator: true };
        const agent = { ownerName: name, gaii: `bot#${name}@${nodeId}`, identity: `bot#${name}@${nodeId}`, isOperator: false };
        const made = await upsertCortex({ storage, config }, operator, { name: cortex, manifest: manifest('1.0.0'), libs: {} } as never);
        expect(made.ok, JSON.stringify(made)).toBe(true);
        const ext = (await storage.getCortexExtension(cortex)) as CortexExtensionRecord;
        await storage.updateCortexExtension(cortex, { status: 'active', activatedAt: AT, activationArtifacts: await activateExtension(ext, config, storage, operator, true) });
        expect((await storage.findApplicableSchema(`rd${s}:1`, 'someoneelse'))?.keyPattern).toBe(family);

        const again = await upsertCortex({ storage, config }, agent, { name: cortex, manifest: manifest('1.0.1'), libs: {} } as never);
        expect(again.ok, JSON.stringify(again)).toBe(true);
        const governs = await storage.findApplicableSchema(`rd${s}:1`, 'someoneelse');
        await storage.deleteSchema(family, 'prefix');
        await clean();
        await storage.deleteCortexExtension(cortex);
        expect(governs?.keyPattern, 'the lock that governs another account after the redeploy').toBe(family);
    });
});
