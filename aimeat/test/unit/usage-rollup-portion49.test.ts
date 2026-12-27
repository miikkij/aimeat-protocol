/**
 * @file usage-rollup-portion49.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The usage reports count every row once and lose none (security review portion 49), on
 *   both databases: a row the database refuses does not stop the reports after it (F-0499263bb0), two
 *   folds at once and a rebuild beside a fold count a row once (F-7a422a1862), a rebuild of one grain
 *   leaves the other one right (F-d8333df702), a row saved late is still counted (F-57fda0a96c), the
 *   archive takes only counted rows, a call an agent reports on the node's key is no house spend and
 *   stays in its owner's own figures (F-a279cecaa2), the last write of a stopping process keeps the
 *   calls recorded meanwhile, and an erased account leaves the usage rows of other people.
 *
 *   A plain local run without DATABASE_URL checks SQLite only, as storage-conformance.test.ts does. The
 *   fold's cursor is one row for the whole database, and visit-retention.test.ts sets it back, so this
 *   file has a PostgreSQL database of its own.
 * @usage cd aimeat && pnpm exec vitest run test/unit/usage-rollup-portion49.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-23 — Initial.
 */
import { describe, it, expect, beforeAll, afterAll, afterEach } from 'vitest';
import { randomBytes, randomUUID } from 'node:crypto';
import { requirePostgresWhenAsked } from './postgres-arm.js';
import { ownNodeDb } from '../helpers/own-node-db.js';
import { createStorage } from '../../src/storage/storage-factory.js';
import type { Storage, UsageCallRecord, AgentUsageEvent } from '../../src/storage/interface.js';
import { runUsageRollup, rebuildUsageRollup, pendingRollupDeltas } from '../../src/services/usage/rollup-engine.js';
import { runUsageArchiveJob } from '../../src/services/usage/archive-job.js';
import { bindUsageSettings, usageSettings } from '../../src/services/usage/usage-settings.js';
import { extractUsageFields, recordUsageEvent } from '../../src/services/usage-metering/metering.js';
import { initUsageBuffer, recordUsageCall, flushUsageBuffer, shutdownUsageBuffer, resetUsageBuffer } from '../../src/services/usage/usage-buffer.js';

requirePostgresWhenAsked('usage-rollup-portion49');

const PG_URL = process.env.DATABASE_URL ?? '';
const NODE = 'aimeat-unit-usage-001';
const provs: Array<{ name: string; storage: Storage }> = [];

beforeAll(async () => {
    provs.push({ name: 'sqlite', storage: await createStorage({ provider: 'sqlite', sqlitePath: ':memory:' }) });
    if (PG_URL) {
        const { dbUrl } = await ownNodeDb('usage-rollup', { backend: 'postgres-kysely' });
        provs.push({ name: 'postgres-kysely', storage: await createStorage({ provider: 'postgres-kysely', dbUrl }) });
    }
}, 120_000);

afterAll(async () => {
    for (const { storage } of provs) await (storage as unknown as { close?: () => void | Promise<void> }).close?.();
});

const DEFAULTS = { ...usageSettings() };
afterEach(() => { bindUsageSettings(DEFAULTS); });

/** Yesterday (UTC), so every row is settled and one day holds them all. */
const DAY = new Date(Date.now() - 86_400_000).toISOString().slice(0, 10);
const at = (hms: string): string => `${DAY}T${hms}.000Z`;
const person = (name: string): string => `${name}${randomUUID().slice(0, 8)}@${NODE}`;

/** Put both cursors right before the rows of a test, whatever else the database holds. */
async function cursorsTo(storage: Storage, ts: string): Promise<void> {
    for (const stream of ['llm', 'call'] as const) await storage.advanceUsageRollup({ stream, deltas: [], lastTs: ts, lastId: '' });
}

function callRow(ownerGhii: string, ts: string, over: Partial<UsageCallRecord> = {}): UsageCallRecord {
    return {
        id: randomUUID(), ts, ownerGhii, actorGaii: `claude#${ownerGhii}`, actorKind: 'agent', surface: 'mcp',
        coordinate: 'aimeat_memory_write', appId: '', counterpartyGhii: '', outcome: 'ok', reason: '', durationMs: 1,
        answerChars: 0, chargedUnits: 0, unit: '', currency: '', entitlementId: '', runId: '', meta: {}, ...over,
    };
}

async function event(storage: Storage, ownerGhii: string, ts: string, over: Partial<AgentUsageEvent> = {}): Promise<string> {
    const id = randomUUID();
    await storage.appendUsageEvent({
        id, ts, agentGaii: `claude#${ownerGhii}`, ownerGhii, model: 'example/model-1', provider: 'openrouter',
        promptTokens: 10, completionTokens: 5, costUsd: 0.01, priceRef: 'provider:openrouter', source: 'telemetry',
        apiKeyScope: 'own', appId: '', surface: '', ...over,
    } as AgentUsageEvent);
    return id;
}

const count = async (storage: Storage, cut: 'llm.owner' | 'call.owner', grain: 'day' | 'hour', ownerGhii: string): Promise<number> =>
    (await storage.queryUsageRollup({ cut, grain, ownerGhii })).reduce((n, r) => n + r.calls, 0);

describe('a row the database refuses (F-0499263bb0)', () => {
    it('is passed over alone, and every other row is counted', async () => {
        for (const { name, storage } of provs) {
            const [alice, bob] = [person('alice'), person('bob')];
            await cursorsTo(storage, at('01:00:00'));
            await event(storage, alice, at('10:00:01'));
            // No index entry holds this name on PostgreSQL, and random text does not compress.
            await event(storage, bob, at('10:00:02'), { model: randomBytes(9_000).toString('hex') });
            await event(storage, alice, at('10:00:03'));
            // SQLite holds such a name, so there the refusal is given by hand, with PostgreSQL's code.
            const asked = name !== 'sqlite' ? storage : new Proxy(storage, {
                get(t, p) {
                    if (p !== 'advanceUsageRollup') { const v = Reflect.get(t, p) as unknown; return typeof v === 'function' ? v.bind(t) : v; }
                    return async (args: Parameters<Storage['advanceUsageRollup']>[0]) => {
                        if (args.deltas.some(d => d.model.length > 8_000)) throw Object.assign(new Error('index row size exceeds maximum'), { code: '54000' });
                        return t.advanceUsageRollup(args);
                    };
                },
            });
            await runUsageRollup(asked);
            expect.soft(await count(storage, 'llm.owner', 'day', alice), name).toBe(2);
            expect.soft(await count(storage, 'llm.owner', 'day', bob), `${name}: the refused row is in no report`).toBe(0);
            expect.soft((await storage.getUsageCursor('llm'))!.lastTs >= at('10:00:03'), `${name}: the cursor is past the row`).toBe(true);
        }
    }, 60_000);

    it('a failure of the moment moves nothing: the rows wait for the next run', async () => {
        const { storage } = provs[0];
        const alice = person('alice');
        await cursorsTo(storage, at('01:00:00'));
        await event(storage, alice, at('10:00:01'));
        const broken = new Proxy(storage, {
            get(t, p) {
                if (p === 'advanceUsageRollup') return async () => { throw Object.assign(new Error('connection lost'), { code: '08006' }); };
                const v = Reflect.get(t, p) as unknown; return typeof v === 'function' ? v.bind(t) : v;
            },
        });
        await runUsageRollup(broken);
        expect((await storage.getUsageCursor('llm'))!.lastTs).toBe(at('01:00:00'));
        await runUsageRollup(storage);
        expect(await count(storage, 'llm.owner', 'day', alice)).toBe(1);
    });

    it('a reported name is cut to 200 characters, and a normal one is kept as it is', () => {
        const long = extractUsageFields({ model: 'm'.repeat(5_000), provider: 'p'.repeat(5_000) })!;
        expect(long.model).toHaveLength(200);
        expect(long.provider).toHaveLength(200);
        const normal = extractUsageFields({ model: ' anthropic/claude-opus-5 ', provider: 'openrouter' })!;
        expect([normal.model, normal.provider]).toEqual(['anthropic/claude-opus-5', 'openrouter']);
        expect(extractUsageFields({ model: '  ' })).toBeNull();
    });
});

describe('folds and rebuilds at the same time (F-7a422a1862)', () => {
    it('two folds at once count each row once', async () => {
        for (const { name, storage } of provs) {
            const alice = person('alice');
            await cursorsTo(storage, at('01:00:00'));
            await storage.appendUsageCall(Array.from({ length: 20 }, (_, i) => callRow(alice, at(`11:00:${String(i).padStart(2, '0')}`))));
            await Promise.all([runUsageRollup(storage), runUsageRollup(storage)]);
            expect.soft(await count(storage, 'call.owner', 'day', alice), name).toBe(20);
        }
    }, 60_000);

    it('a rebuild beside a fold counts each row once', async () => {
        for (const { name, storage } of provs) {
            const alice = person('alice');
            await cursorsTo(storage, at('01:00:00'));
            await storage.appendUsageCall(Array.from({ length: 20 }, (_, i) => callRow(alice, at(`12:00:${String(i).padStart(2, '0')}`))));
            await runUsageRollup(storage);
            await Promise.all([rebuildUsageRollup(storage, { from: DAY }), runUsageRollup(storage)]);
            // One of the two may have stopped because the other moved the cursor: the next run ends the work.
            await runUsageRollup(storage);
            expect.soft(await count(storage, 'call.owner', 'day', alice), name).toBe(20);
        }
    }, 60_000);

    it('a rebuild never moves a cursor forward over rows no fold has read', async () => {
        const storage = await createStorage({ provider: 'sqlite', sqlitePath: ':memory:' });
        const alice = person('alice');
        const older = new Date(Date.now() - 5 * 86_400_000).toISOString();
        await storage.appendUsageCall([callRow(alice, older), callRow(alice, at('12:00:00'))]);
        await rebuildUsageRollup(storage, { from: DAY });
        expect(await count(storage, 'call.owner', 'day', alice)).toBe(2);
    });
});

describe('a rebuild of one grain (F-d8333df702)', () => {
    it('leaves the day and the hour numbers right, also from an hour of the day', async () => {
        for (const { name, storage } of provs) {
            const alice = person('alice');
            await cursorsTo(storage, at('01:00:00'));
            await storage.appendUsageCall([callRow(alice, at('08:00:00')), callRow(alice, at('13:00:00'))]);
            await runUsageRollup(storage);
            for (const args of [{ from: DAY, grain: 'day' as const }, { from: DAY, grain: 'hour' as const }, { from: `${DAY}T12` }]) {
                await rebuildUsageRollup(storage, args);
                expect.soft(await count(storage, 'call.owner', 'day', alice), `${name} ${JSON.stringify(args)} day`).toBe(2);
                expect.soft(await count(storage, 'call.owner', 'hour', alice), `${name} ${JSON.stringify(args)} hour`).toBe(2);
            }
        }
    }, 60_000);
});

describe('a row saved after a newer one (F-57fda0a96c)', () => {
    it('is counted with several processes: the cursor stays behind the last minute, and a report shows that minute all the same', async () => {
        bindUsageSettings({ ...DEFAULTS, nodeProcesses: 'multiple' });
        for (const { name, storage } of provs) {
            const alice = person('alice');
            const now = Date.now();
            const ago = (ms: number): string => new Date(now - ms).toISOString();
            await cursorsTo(storage, ago(120_000));
            await storage.appendUsageCall([callRow(alice, ago(90_000)), callRow(alice, ago(1_000))]);
            await runUsageRollup(storage);
            // Another process writes its buffer now: a call that happened before the newest saved one.
            await storage.appendUsageCall([callRow(alice, ago(15_000))]);
            const cursor = (await storage.getUsageCursor('call'))!;
            expect.soft(cursor.lastTs <= ago(60_000), `${name}: the cursor is not inside the last minute`).toBe(true);
            const waiting = (await pendingRollupDeltas(storage, 'call')).filter(d => d.cut === 'call.owner' && d.grain === 'hour' && d.ownerGhii === alice);
            const folded = await count(storage, 'call.owner', 'hour', alice);
            expect.soft(folded + waiting.reduce((n, d) => n + d.calls, 0), `${name}: a report shows all three`).toBe(3);
        }
    }, 60_000);

    it('is counted with one process: a run first ends the writes of its own process, and counts to its start', async () => {
        for (const { name, storage } of provs) {
            const alice = person('alice');
            await cursorsTo(storage, new Date(Date.now() - 1_000).toISOString());
            let letGo: () => void = () => {};
            const held = new Promise<void>(r => { letGo = r; });
            // The first event's insert is slow; a later event is stored before it.
            const slow = new Proxy(storage, {
                get(t, p) {
                    if (p === 'appendUsageEvent') return async (e: AgentUsageEvent) => { await held; return t.appendUsageEvent(e); };
                    const v = Reflect.get(t, p) as unknown; return typeof v === 'function' ? v.bind(t) : v;
                },
            });
            const base = { agentGaii: `claude#${alice}`, ownerGhii: alice, model: 'example/model-1', source: 'ai-complete' };
            const first = recordUsageEvent(slow, base);
            await new Promise(r => setTimeout(r, 5));
            await recordUsageEvent(storage, base);
            resetUsageBuffer();
            initUsageBuffer(storage, 3_600_000);
            recordUsageCall({ ownerGhii: alice, surface: 'mcp', coordinate: 'waits in the buffer' });
            await new Promise(r => setTimeout(r, 5));
            const run = runUsageRollup(storage);
            await new Promise(r => setTimeout(r, 50));
            letGo();
            await Promise.all([first, run]);
            await runUsageRollup(storage);
            expect.soft(await count(storage, 'llm.owner', 'day', alice), `${name}: both events`).toBe(2);
            expect.soft(await count(storage, 'call.owner', 'day', alice), `${name}: the waiting call, at once`).toBe(1);
            await shutdownUsageBuffer();
        }
    }, 60_000);

    it('a batch setting above one storage page still folds page after page', async () => {
        bindUsageSettings({ ...DEFAULTS, usageRollupBatch: 50_000 });
        const limits: number[] = [];
        const storage = new Proxy(provs[0].storage, {
            get(t, p) {
                if (p === 'listUsageCallsForFold') return async (c: { limit: number }) => { limits.push(c.limit); return []; };
                const v = Reflect.get(t, p) as unknown; return typeof v === 'function' ? v.bind(t) : v;
            },
        });
        await runUsageRollup(storage);
        expect(limits).toEqual([20_000]);
    });
});

describe('the archive (lead archive-job.ts:40)', () => {
    it('takes the rows the reports have counted, up to the cursor itself, and leaves the others', async () => {
        for (const { name, storage } of provs) {
            const alice = person('alice');
            const old = (min: string): string => `${new Date(Date.now() - 200 * 86_400_000).toISOString().slice(0, 10)}T10:${min}:00.000Z`;
            const [counted, atCursor, waiting] = [callRow(alice, old('01')), callRow(alice, old('02')), callRow(alice, old('03'))];
            await storage.appendUsageCall([counted, atCursor, waiting]);
            const [e1, e2] = [await event(storage, alice, old('01')), await event(storage, alice, old('03'))];
            await storage.advanceUsageRollup({ stream: 'call', deltas: [], lastTs: atCursor.ts, lastId: atCursor.id });
            await storage.advanceUsageRollup({ stream: 'llm', deltas: [], lastTs: old('02'), lastId: '' });
            await runUsageArchiveJob(storage);
            const hotCalls = (await storage.listUsageCalls({ ownerGhii: alice })).map(r => r.id);
            expect.soft(hotCalls, name).toEqual([waiting.id]);
            const hotEvents = (await storage.listUsageEvents({ ownerGhii: alice })).map(r => r.id);
            expect.soft(hotEvents, name).toEqual([e2]);
            expect.soft(hotEvents).not.toContain(e1);
            // Counted by the next fold, the row goes with the next sweep.
            await storage.advanceUsageRollup({ stream: 'call', deltas: [], lastTs: at('00:00:00'), lastId: '' });
            await runUsageArchiveJob(storage);
            expect.soft(await storage.listUsageCalls({ ownerGhii: alice }), name).toEqual([]);
        }
    }, 60_000);
});

describe('a call an agent reports on the node\'s key (F-a279cecaa2)', () => {
    it('is no house spend; its owner reads it as reported; a call the node made is house spend', async () => {
        for (const { name, storage } of provs) {
            const alice = person('alice');
            const base = { agentGaii: `claude#${alice}`, ownerGhii: alice, model: 'example/model-1', provider: 'openrouter', promptTokens: 1, completionTokens: 1 };
            await recordUsageEvent(storage, { ...base, source: 'telemetry', apiKeyScope: 'node', providerCostUsd: 500 });
            await recordUsageEvent(storage, { ...base, source: 'ai-complete', apiKeyScope: 'node', providerCostUsd: 2 });
            await recordUsageEvent(storage, { ...base, source: 'telemetry', apiKeyScope: 'own', providerCostUsd: 3 });

            const house = (await storage.queryUsageDailyAllOwners({})).filter(r => r.ownerGhii === alice && r.apiKeyScope === 'node');
            expect.soft(house.reduce((n, r) => n + r.costUsd, 0), `${name}: the operator's house total`).toBe(2);
            const own = await storage.queryUsageDaily({ ownerGhii: alice });
            const by = (scope: string): number => own.filter(r => r.apiKeyScope === scope).reduce((n, r) => n + r.costUsd, 0);
            expect.soft([by('node'), by('own'), own.reduce((n, r) => n + r.costUsd, 0)], `${name}: the owner's own figures`).toEqual([502, 3, 505]);
            const raw = await storage.listUsageEvents({ ownerGhii: alice });
            expect.soft(raw.filter(e => e.source === 'telemetry').map(e => e.apiKeyScope).sort(), name).toEqual(['node', 'own']);
        }
    }, 60_000);
});

describe('the last write of a stopping process (lead usage-buffer.ts:51)', () => {
    it('waits for the write in progress and saves the calls recorded meanwhile', async () => {
        const { storage } = provs[0];
        const alice = person('alice');
        let letGo: () => void = () => {};
        const held = new Promise<void>(r => { letGo = r; });
        let writes = 0;
        const slow = new Proxy(storage, {
            get(t, p) {
                if (p === 'appendUsageCall') return async (rows: UsageCallRecord[]) => { if (++writes === 1) await held; return t.appendUsageCall(rows); };
                const v = Reflect.get(t, p) as unknown; return typeof v === 'function' ? v.bind(t) : v;
            },
        });
        resetUsageBuffer();
        initUsageBuffer(slow, 3_600_000);
        recordUsageCall({ ownerGhii: alice, surface: 'mcp', coordinate: 'first' });
        const first = flushUsageBuffer();
        recordUsageCall({ ownerGhii: alice, surface: 'mcp', coordinate: 'second' });
        const stopped = shutdownUsageBuffer();
        letGo();
        await Promise.all([first, stopped]);
        expect((await storage.listUsageCalls({ ownerGhii: alice })).map(r => r.coordinate).sort()).toEqual(['first', 'second']);
    });
});

describe('an erased account in the usage rows of other people (lead erased-account-records.ts:85)', () => {
    it('is named by the pseudonym in the raw, archived and counted rows, and other people stay as they are', async () => {
        for (const { name, storage } of provs) {
            const seller = `carol${randomUUID().slice(0, 8)}`;
            const carol = `${seller}@${NODE}`;
            const [bob, dave] = [person('bob'), person('dave')];
            const now = new Date().toISOString();
            await storage.createOwner({ name: seller, displayName: seller, publicKey: 'pk', roles: ['owner'], createdAt: now } as never);
            await storage.createGHII({
                username: seller, nodeId: NODE, ghii: carol, displayName: seller, verificationLevel: 0, ownerName: seller,
                totpEnabled: false, morselBalance: 0, loginCount: 0, createdAt: now, updatedAt: now,
            } as never);
            const old = `${new Date(Date.now() - 200 * 86_400_000).toISOString().slice(0, 10)}T09:00:00.000Z`;
            const sold = callRow(bob, at('14:00:00'), { counterpartyGhii: carol, coordinate: 'apptool:carol/shop.html' });
            const read = callRow(bob, at('14:00:01'), { counterpartyGhii: carol, meta: { inspected: carol, returned: 3 } });
            const others = callRow(bob, at('14:00:02'), { counterpartyGhii: dave, meta: { inspected: dave } });
            const archived = callRow(bob, old, { counterpartyGhii: carol, meta: { inspected: carol } });
            await storage.appendUsageCall([archived]);
            await cursorsTo(storage, at('01:00:00'));
            await runUsageArchiveJob(storage);
            await storage.appendUsageCall([sold, read, others]);
            await runUsageRollup(storage);
            const report = (counterpartyGhii: string) => storage.queryUsageRollup({ cut: 'call.provider.coordinate', counterpartyGhii });
            expect.soft((await report(carol)).length, `${name}: the seller's report before`).toBeGreaterThan(0);

            await storage.deleteOwner(seller);

            expect.soft(await report(carol), `${name}: the next holder of the name reads no sales`).toEqual([]);
            expect.soft((await report(dave)).reduce((n, r) => n + r.calls, 0), `${name}: another seller keeps the report`).toBe(1);
            const hot = new Map((await storage.listUsageCalls({ ownerGhii: bob })).map(r => [r.id, r]));
            expect.soft(hot.size, `${name}: the caller keeps every row`).toBe(3);
            expect.soft(hot.get(sold.id)?.counterpartyGhii, name).toMatch(/^erased:/);
            expect.soft(hot.get(read.id)?.meta, name).toEqual({ inspected: hot.get(read.id)?.counterpartyGhii, returned: 3 });
            expect.soft([hot.get(others.id)?.counterpartyGhii, hot.get(others.id)?.meta], name).toEqual([dave, { inspected: dave }]);
            const kept = await storage.listOwnerUsageCalls({ ownerGhii: bob, archive: true, limit: 100 });
            expect.soft(kept.map(r => r.id), `${name}: the archived row stays`).toEqual([archived.id]);
            expect.soft(kept[0]?.counterpartyGhii, name).toMatch(/^erased:/);
            expect.soft(kept[0]?.meta, name).toEqual({ inspected: kept[0]?.counterpartyGhii });
        }
    }, 60_000);
});
