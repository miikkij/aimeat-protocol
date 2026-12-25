/**
 * @file test/unit/schema-locks-to-accounts.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The once-per-node boot step that makes the schema locks ordinary accounts set before
 *   2026-12-25 locks on those accounts' own records (services/schema-lock/move-to-accounts.ts; Core 6.6),
 *   with the real store (PostgreSQL too when DATABASE_URL is set).
 *
 *   Moved: a lock whose holder is an existing ordinary account, its GHII or its agent, set after the
 *   account was registered; its content, mode and time stay, and after it another account's key is free.
 *   Left node-wide: the operator's, the node's own, an organism's, a CSM's, one older than the account of
 *   its holder's name, one under an erasure pseudonym and one whose account is unknown. A newer lock the
 *   account already holds on its own records stays as it is. A second run does nothing, and a lock left
 *   node-wide becomes the account's own when the account sets it again (place.ts).
 *
 *   The limit on one account's locks (rule 6 of services/schema-lock-rule.ts): the next new one is refused,
 *   one of the account's own is still changed, and another account and the operator are not held by it.
 * @usage cd aimeat && pnpm exec vitest run test/unit/schema-locks-to-accounts.test.ts
 * @version-history
 *   v1.1.1 — 2026-12-25 — The full account is filled in one batch, because the limit is 5000.
 *   v1.1.0 — 2026-12-25 — A second account whose cortex shared a moved lock gets the same lock of its own.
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
import { moveLocksToAccountsOnce } from '../../src/services/schema-lock/move-to-accounts.js';
import { schemaLockRefusal } from '../../src/services/schema-lock-rule.js';
import { MAX_ACCOUNT_LOCKS } from '../../src/services/schema-lock/limit.js';
import { lockPlace, storeLocks } from '../../src/services/schema-lock/place.js';
import type { SchemaRecord, Storage } from '../../src/storage/interface.js';

requirePostgresWhenAsked('schema-locks-to-accounts');

const SQLITE_PATH = `./test/.schema-locks-to-accounts-${process.pid}.db`;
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

const LOCK_AT = '2026-02-01T00:00:00.000Z';
const SHAPE = { type: 'object', properties: { theirs: { type: 'string' } } };
const lock = (keyPattern: string, lockedBy: string, applyTo: 'exact' | 'prefix' = 'prefix'): SchemaRecord => ({
    keyPattern, applyTo, schemaJson: SHAPE, schemaMode: 'strict', lockedBy, setAt: LOCK_AT, updatedAt: LOCK_AT,
});

describe.each([['sqlite'], ...(PG_URL ? [['postgres-kysely']] : [])])('locks ordinary accounts set before (%s)', (provider) => {
    it('moves each to its account, leaves every other one node-wide, and runs once', async () => {
        const storage = provs.find(p => p.name === provider)!.storage;
        const node = `aimeat-acclocks-${randomUUID().slice(0, 8)}`;
        const config = { nodeId: node };
        const s = Date.now() % 1_000_000;
        const alice = `ala${s}`, bob = `alb${s}`, late = `all${s}`, op = `alop${s}`;
        const owner = (name: string, createdAt: string, roles = ['owner']) =>
            storage.createOwner({ name, displayName: name, publicKey: 'pk', roles, createdAt } as never);
        await owner(alice, '2026-01-01T00:00:00.000Z');
        await owner(bob, '2026-01-01T00:00:00.000Z');
        await owner(late, '2026-06-01T00:00:00.000Z');
        await owner(op, '2026-01-01T00:00:00.000Z', ['owner', 'operator']);

        const f = `acl${s}`;
        const moves: Array<[SchemaRecord, string]> = [
            [lock(`${f}.name`, alice), alice],
            [lock(`${f}.ghii`, `${alice}@${node}`, 'exact'), alice],
            [lock(`${f}.agent`, `bot#${bob}@${node}`), bob],
        ];
        const held = lock(`${f}.both`, bob);
        const stays = [
            lock(`${f}.op`, op), lock(`${f}.opagent`, `bot#${op}@${node}`), lock(`${f}.system`, `system@${node}`),
            lock(`organism.${f}.x`, alice), lock(`csm.${f}.x`, alice),
            lock(`${f}.late`, late), lock(`${f}.erased`, 'erased:0123456789abcdef01234567'), lock(`${f}.gone`, `nobody${s}`),
        ];
        const mine = { type: 'object', properties: { newer: { type: 'string' } } };
        for (const l of [...moves.map(([l]) => l), held, ...stays]) await storage.setSchema(l);
        await storage.setSchema({ ...held, schemaJson: mine, account: bob });

        // Before the step the lock governs everybody: that is the defect it ends.
        expect((await storage.findApplicableSchema(`${f}.name.k`, bob))?.lockedBy).toBe(alice);

        const ran = await moveLocksToAccountsOnce(storage, config);
        expect(ran?.moved).toBe(moves.length + 1);

        for (const [l, account] of moves) {
            expect(await storage.getSchema(l.keyPattern, l.applyTo), l.keyPattern).toBeNull();
            const now = (await storage.getSchema(l.keyPattern, l.applyTo, account))!;
            expect(now, l.keyPattern).toMatchObject({ schemaJson: SHAPE, schemaMode: 'strict', lockedBy: l.lockedBy, account });
            expect(Date.parse(now.setAt)).toBe(Date.parse(LOCK_AT));
        }
        expect(await storage.findApplicableSchema(`${f}.name.k`, bob)).toBeNull();
        expect((await storage.findApplicableSchema(`${f}.name.k`, alice))?.lockedBy).toBe(alice);
        expect(await storage.getSchema(held.keyPattern, 'prefix')).toBeNull();
        expect((await storage.getSchema(held.keyPattern, 'prefix', bob))!.schemaJson).toEqual(mine);
        for (const l of stays) {
            expect((await storage.getSchema(l.keyPattern, l.applyTo))?.lockedBy, l.keyPattern).toBe(l.lockedBy);
        }

        // A second run does nothing.
        await storage.setSchema(lock(`${f}.second`, bob));
        expect(await moveLocksToAccountsOnce(storage, config)).toBeNull();
        expect((await storage.getSchema(`${f}.second`, 'prefix'))?.lockedBy).toBe(bob);

        // A lock left node-wide becomes the account's own when that account sets it again; the operator's stays.
        const again = { keyPattern: `${f}.late`, applyTo: 'prefix' as const };
        const place = await lockPlace(storage, node, { ...again, owner: late, isOperator: false });
        expect(await storeLocks(storage, [{ record: lock(`${f}.late`, late), place }], MAX_ACCOUNT_LOCKS)).toBe(true);
        expect(await storage.getSchema(`${f}.late`, 'prefix')).toBeNull();
        expect((await storage.getSchema(`${f}.late`, 'prefix', late))?.lockedBy).toBe(late);
        expect(await lockPlace(storage, node, { ...again, keyPattern: `${f}.op`, owner: op, isOperator: false }))
            .toEqual({ account: undefined, replacesNodeWide: false });

        for (const l of [...stays, lock(`${f}.second`, bob)]) await storage.deleteSchema(l.keyPattern, l.applyTo);
        for (const account of [alice, bob, late]) {
            for (const l of await storage.listAccountSchemas(account)) await storage.deleteSchema(l.keyPattern, l.applyTo, account);
        }
    });

    it('gives a second account whose active cortex shared a moved lock the same lock on its own records', async () => {
        const storage = provs.find(p => p.name === provider)!.storage;
        const node = `aimeat-accshared-${randomUUID().slice(0, 8)}`;
        const s = Date.now() % 1_000_000;
        const first = `alp${s}`, second = `alq${s}`, other = `alr${s}`, off = `alu${s}`;
        for (const name of [first, second, other, off]) {
            await storage.createOwner({ name, displayName: name, publicKey: 'pk', roles: ['owner'], createdAt: '2026-01-01T00:00:00.000Z' } as never);
        }
        const pattern = `shared${s}`;
        // As two installs of one package stored it: the first install set the lock and recorded it, the
        // second found the same structure and recorded none.
        const cortex = (owner: string, schema: unknown, status: string, schemaKeys: string[]) => storage.createCortexExtension({
            name: `cx-${owner}`, namespace: owner, shortName: `cx-${owner}`, apiVersion: 'v1', version: '1.0.0', description: 'd', author: owner, tags: [], labels: {},
            status, visibility: 'private', installedAt: LOCK_AT, installedBy: owner, manifest: '',
            components: [{ type: 'schema', name: 'shape', key_pattern: pattern, apply_to: 'prefix', schema }],
            activationArtifacts: { schemaKeys, promptKeys: [], actionIds: [], boardIds: [], seedDataKeys: [], ontologyKeys: [], libFiles: [] },
        } as never);
        await cortex(first, SHAPE, 'active', [pattern]);
        await cortex(second, SHAPE, 'active', []);
        await cortex(other, { type: 'array' }, 'active', []);
        await cortex(off, SHAPE, 'inactive', []);
        await storage.setSchema(lock(pattern, `${first}@${node}`));

        expect(await moveLocksToAccountsOnce(storage, { nodeId: node })).toMatchObject({ shared: 1 });

        expect(await storage.getSchema(pattern, 'prefix')).toBeNull();
        expect((await storage.findApplicableSchema(`${pattern}.k`, first))?.lockedBy).toBe(`${first}@${node}`);
        expect(await storage.findApplicableSchema(`${pattern}.k`, second)).toMatchObject({ lockedBy: `${second}@${node}`, schemaJson: SHAPE, schemaMode: 'strict' });
        // Recorded on the cortex, so its uninstall removes the lock with it.
        expect((await storage.getCortexExtension(`cx-${second}`))!.activationArtifacts.schemaKeys).toEqual([pattern]);
        for (const name of [other, off]) expect(await storage.findApplicableSchema(`${pattern}.k`, name), name).toBeNull();

        for (const name of [first, second]) await storage.deleteSchema(pattern, 'prefix', name);
        for (const name of [first, second, other, off]) await storage.deleteCortexExtension(`cx-${name}`);
    });

    it('refuses a new lock of an account that holds the most one account can, and no other caller', async () => {
        const storage = provs.find(p => p.name === provider)!.storage;
        const config = { nodeId: `aimeat-acclimit-${randomUUID().slice(0, 8)}` } as never;
        const s = Date.now() % 1_000_000;
        const full = `alf${s}`, other = `alo${s}`;
        const filled = Array.from({ length: MAX_ACCOUNT_LOCKS }, (_, i) => ({ record: lock(`f${s}.k${i}`, full), place: { account: full, replacesNodeWide: false } }));
        expect(await storeLocks(storage, filled, MAX_ACCOUNT_LOCKS)).toBe(true);
        const ask = (owner: string, key: string, isOperator = false) => schemaLockRefusal({ storage, config },
            { principal: owner, owner, roles: ['owner'], isOperator }, key, 'prefix', async () => isOperator);
        expect(await ask(full, `f${s}.new`)).toMatchObject({ status: 413, code: 'QUOTA_EXCEEDED' });
        expect(await ask(full, `f${s}.k7`)).toBeNull();
        expect(await ask(other, `f${s}.new`)).toBeNull();
        expect(await ask(full, `f${s}.new`, true)).toBeNull();
        await storage.deleteSchema(`f${s}.k0`, 'prefix', full);
        expect(await ask(full, `f${s}.new`)).toBeNull();
        const held = await storage.listAccountSchemas(full);
        for (let i = 0; i < held.length; i += 100) {
            await Promise.all(held.slice(i, i + 100).map(l => storage.deleteSchema(l.keyPattern, l.applyTo, full)));
        }
    }, 300_000);
});
