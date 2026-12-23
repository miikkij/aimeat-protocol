/**
 * @file test/unit/usage-erasure-at-once.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description An erased account leaves the usage records, also when a call or a rollup run is in
 *   progress beside the erasure: a call another person makes to the account's app while the cascade
 *   runs, and a fold that read its rows before the cascade and writes the counts after it.
 * @usage cd aimeat && pnpm exec vitest run test/unit/usage-erasure-at-once.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-23 — Initial (change-prover, security review portion 49).
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { randomUUID } from 'node:crypto';
import { requirePostgresWhenAsked } from './postgres-arm.js';
import { ownNodeDb } from '../helpers/own-node-db.js';
import { createStorage } from '../../src/storage/storage-factory.js';
import type { Storage, UsageCallRecord } from '../../src/storage/interface.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import { setThisNodeId } from '../../src/utils/gaii.js';
import { eraseOwner } from '../../src/services/owner/erasure.js';
import { runUsageRollup } from '../../src/services/usage/rollup-engine.js';
import { initUsageBuffer, recordUsageCall, flushUsageBuffer, resetUsageBuffer } from '../../src/services/usage/usage-buffer.js';

requirePostgresWhenAsked('usage-erasure-at-once');

const PG_URL = process.env.DATABASE_URL ?? '';
const NODE = 'prover49b-node';
const provs: Array<{ name: string; storage: Storage }> = [];
let config: AimeatConfig;

beforeAll(async () => {
    setThisNodeId(NODE);
    config = { ...loadConfig().config, nodeId: NODE, baseUrl: 'https://node.test' };
    provs.push({ name: 'sqlite', storage: await createStorage({ provider: 'sqlite', sqlitePath: ':memory:' }) });
    if (PG_URL) {
        const { dbUrl } = await ownNodeDb('prover49b-usage', { backend: 'postgres-kysely' });
        provs.push({ name: 'postgres-kysely', storage: await createStorage({ provider: 'postgres-kysely', dbUrl }) });
    }
}, 120_000);
afterAll(async () => {
    for (const { storage } of provs) await (storage as unknown as { close?: () => void | Promise<void> }).close?.();
});

async function account(storage: Storage, prefix: string): Promise<string> {
    const name = `${prefix}${randomUUID().slice(0, 8)}`;
    const now = new Date().toISOString();
    await storage.createOwner({ name, displayName: name, publicKey: 'pk', roles: ['owner'], createdAt: now } as never);
    await storage.createGHII({
        username: name, nodeId: NODE, ghii: `${name}@${NODE}`, displayName: name, verificationLevel: 0, ownerName: name,
        totpEnabled: false, morselBalance: 0, loginCount: 0, createdAt: now, updatedAt: now,
    } as never);
    return name;
}

/** `storage` with one method replaced. */
function withMethod(storage: Storage, name: string, make: (real: (...a: never[]) => Promise<unknown>) => unknown): Storage {
    return new Proxy(storage, {
        get(t, p) {
            const v = Reflect.get(t, p) as unknown;
            if (typeof v !== 'function') return v;
            const bound = v.bind(t) as (...a: never[]) => Promise<unknown>;
            return p === name ? make(bound) : bound;
        },
    });
}

function callRow(ownerGhii: string, ts: string, over: Partial<UsageCallRecord> = {}): UsageCallRecord {
    return {
        id: randomUUID(), ts, ownerGhii, actorGaii: `claude#${ownerGhii}`, actorKind: 'agent', surface: 'mcp',
        coordinate: 'aimeat_memory_write', appId: '', counterpartyGhii: '', outcome: 'ok', reason: '', durationMs: 1,
        answerChars: 0, chargedUnits: 0, unit: '', currency: '', entitlementId: '', runId: '', meta: {}, ...over,
    };
}

describe('an erased account leaves the usage records', () => {
    it('a call another person made to its app while the erasure ran does not name it', async () => {
        for (const { name, storage } of provs) {
            const carol = await account(storage, 'carol');
            const bob = `${await account(storage, 'bob')}@${NODE}`;
            const carolGhii = `${carol}@${NODE}`;
            resetUsageBuffer();
            initUsageBuffer(storage, 3_600_000);
            const call = (coordinate: string) => recordUsageCall({ ownerGhii: bob, surface: 'apptool', coordinate, counterpartyGhii: carolGhii });
            call('before the erasure');
            const beside = withMethod(storage, 'deleteOwner', (real) => async (...a: never[]) => { call('while the erasure runs'); return real(...a); });
            await eraseOwner(beside, NODE, carol, config);
            await flushUsageBuffer();
            const rows = await storage.listUsageCalls({ ownerGhii: bob });
            expect.soft(rows, name).toHaveLength(2);
            for (const r of rows) expect.soft(r.counterpartyGhii, `${name}: ${r.coordinate}`).toMatch(/^erased:/);
        }
    }, 60_000);

    it('a rollup run in progress beside the erasure does not write it back into the reports', async () => {
        for (const { name, storage } of provs) {
            const carol = await account(storage, 'carol');
            const bob = `${await account(storage, 'bob')}@${NODE}`;
            const carolGhii = `${carol}@${NODE}`;
            resetUsageBuffer();
            const day = new Date(Date.now() - 86_400_000).toISOString().slice(0, 10);
            for (const stream of ['llm', 'call'] as const) await storage.advanceUsageRollup({ stream, deltas: [], lastTs: `${day}T01:00:00.000Z`, lastId: '' });
            await storage.appendUsageCall([
                callRow(carolGhii, `${day}T10:00:00.000Z`),
                callRow(bob, `${day}T10:00:01.000Z`, { counterpartyGhii: carolGhii, coordinate: 'apptool:carol/shop.html' }),
            ]);
            let go: () => void = () => {};
            const erased = new Promise<void>((r) => { go = r; });
            let read: () => void = () => {};
            const hasRead = new Promise<void>((r) => { read = r; });
            const fold = runUsageRollup(withMethod(storage, 'listUsageCallsForFold', (real) => async (...a: never[]) => {
                const page = await real(...a); read(); await erased; return page;
            }));
            await hasRead;
            await eraseOwner(storage, NODE, carol, config);
            go();
            await fold;
            await runUsageRollup(storage);
            expect.soft(await storage.listUsageCalls({ ownerGhii: carolGhii }), `${name}: the raw rows are gone`).toEqual([]);
            expect.soft((await storage.queryUsageRollup({ cut: 'call.owner', ownerGhii: carolGhii })).length, `${name}: the next holder of the name reads the erased person's own usage`).toBe(0);
            expect.soft((await storage.queryUsageRollup({ cut: 'call.provider.coordinate', counterpartyGhii: carolGhii })).length, `${name}: the next holder of the name reads the erased person's sales`).toBe(0);
        }
    }, 60_000);
});
