/**
 * @file test/unit/datapackage-producer-zone.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A data package's freshness reads its producer's cron in the time zone the producer runs
 *   in (services/datapackage/internal/producer-zone.ts). The runs here are at 07:30 in Tokyo, 22:30 UTC the day
 *   before, so a cron read in UTC or in a European server's zone calls the package late:
 *     - a workflow's and an extension schedule's package is fresh the day after its run, and the promise
 *       names the zone;
 *     - so is a version published before the pointer recorded a schedule, from the live producer;
 *     - the recorded zone stays when the producer is deleted, and through an audience change;
 *     - the listings, which hand the cron in from the catalogue manifest, get the same answer;
 *     - another account's schedule gives no zone; a workflow that runs on no clock promises nothing.
 *   A changed schedule shows at the next read, before any new run:
 *     - a new hour, a new zone, a clock taken away and a clock given to a workflow that had none;
 *     - a weekly package made daily counts from the change, so the change alone makes it neither late nor
 *       stale, and it is late when the first run after the change does not come;
 *     - a package that was late when its schedule changed stays late, and so does one whose extension
 *       schedule has run after the change and published nothing;
 *     - a data product's changed schedule counts the same way;
 *     - the DCAT listing states the new interval.
 * @usage cd aimeat && pnpm exec vitest run test/unit/datapackage-producer-zone.test.ts
 * @version-history
 *   v1.1.0 — 2026-12-24 — A changed schedule shows at once.
 *   v1.0.0 — 2026-12-24 — Initial.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import { setThisNodeId } from '../../src/utils/gaii.js';
import { publishPackage, type ProducedBy } from '../../src/services/datapackage/store.js';
import { latestKey, type LatestPointer } from '../../src/services/datapackage-record/contract.js';
import { recordDatapackageAudiencesOnce } from '../../src/services/datapackage-record/audience-record.js';
import { readPointer, setVersionAudience } from '../../src/services/datapackage/version-audience.js';
import { packageFreshness, withLiveSchedules } from '../../src/services/datapackage/freshness-read.js';
import { freshnessOf } from '../../src/services/datapackage-record/freshness.js';
import { DATAPRODUCT_SPEC } from '../../src/services/dataproduct-record/definition.js';

const N = 'dp-zone-node';
const ALICE = `alice@${N}`;
const BOB = `bob@${N}`;
const CRON = '30 7 * * *';
const ZONE = 'Asia/Tokyo';
const RAN = '2026-12-23T22:30:01.000Z';
const NEXT_DAY = new Date('2026-12-24T12:00:00Z');
let storage: SqliteStorage;
let deps: { storage: SqliteStorage; config: AimeatConfig };

const workflow = (id: string, trigger: Record<string, unknown>, updatedAt = RAN) => storage.setMemory({
    key: `workflows.def.${id}`, ownerGaii: ALICE, value: { id, title: id, trigger, steps: [], updatedAt },
    visibility: 'private', tags: [], createdAt: RAN, updatedAt: RAN, version: 1,
} as never);
const job = (id: string, ownerScope: string) => storage.createScheduledJob({
    id, name: id, type: 'extension', cron: CRON, timezone: ZONE, enabled: true, ownerScope, createdBy: ownerScope, createdAt: RAN, updatedAt: RAN,
} as never);

async function publish(name: string, producedBy: Partial<ProducedBy>, visibility = 'public'): Promise<string> {
    const out = await publishPackage(deps, ALICE, { name, changes: 'one row', visibility, resources: [{ name: 'rows', rows: [{ a: 1 }], schema: 'infer' }] },
        { gaii: ALICE, kind: 'workflow', schedule: CRON, ...producedBy } as ProducedBy);
    if (!out.ok) throw new Error(`publish refused: ${out.code} ${out.message}`);
    return out.contentHash;
}
/** The pointer as its run left it at RAN; `old`: as one written before it recorded a schedule. */
async function ran(name: string, old = false): Promise<void> {
    const pointer = { ...(await readPointer(deps, ALICE, name))!, updatedAt: RAN } as LatestPointer;
    if (old) delete pointer.schedule;
    const data = Buffer.from(JSON.stringify(pointer), 'utf8');
    const file = (await storage.getStorageFile(ALICE, latestKey(name)))!;
    await storage.deleteStorageFile(ALICE, latestKey(name));
    await storage.createStorageFile({ ...file, data, size: data.length });
}
const fresh = (name: string, opts: Record<string, unknown> = {}) => packageFreshness(deps, ALICE, name, { now: NEXT_DAY, ...opts });

beforeAll(async () => {
    setThisNodeId(N);
    storage = new SqliteStorage(':memory:');
    deps = { storage, config: { ...loadConfig().config, nodeId: N, baseUrl: 'http://localhost', classificationMode: 'off', aiProvenance: false } as AimeatConfig };
    for (const name of ['alice', 'bob']) await storage.createOwner({ name, displayName: name, publicKey: 'pk', roles: ['owner'], createdAt: RAN } as never);
    await recordDatapackageAudiencesOnce(storage, { nodeId: N });
    await workflow('daily', { kind: 'schedule', cron: CRON, timezone: ZONE });
    await workflow('by-hand', { kind: 'manual' });
    await job('sched-alice', ALICE);
    await job('sched-bob', BOB);
});
afterAll(() => { setThisNodeId(null); storage.close(); });

describe('a package made on a schedule with a time zone', () => {
    it.each([
        ['a workflow', 'from-workflow', { kind: 'workflow', ref: 'daily/publish' }],
        ['an extension schedule', 'from-extension', { kind: 'extension', ref: 'sched-alice' }],
    ] as const)('%s: fresh the day after its run, and the promise names the zone', async (_label, name, producer) => {
        await publish(name, producer);
        expect((await readPointer(deps, ALICE, name))?.schedule).toEqual({ cron: CRON, timezone: ZONE });
        for (const old of [false, true]) {
            await ran(name, old);
            const f = await fresh(name);
            expect(f?.promise).toMatchObject({ cron: CRON, timezone: ZONE, source: 'producer' });
            expect(f?.due_at).toBe('2026-12-24T22:30:00.000Z');
            expect(f?.state).toBe('fresh');
            // A listing hands in the cron and the kind the catalogue manifest states.
            expect(await fresh(name, { schedule: CRON, producerKind: producer.kind })).toEqual(f);
        }
    });

    it('keeps the zone when the producer is deleted, and through an audience change', async () => {
        await workflow('short-lived', { kind: 'schedule', cron: CRON, timezone: ZONE });
        const hash = await publish('kept', { ref: 'short-lived/publish' });
        await storage.deleteMemory(ALICE, 'workflows.def.short-lived');
        expect((await setVersionAudience(deps, ALICE, 'kept', hash, 'members', { catalogue: true })).ok).toBe(true);
        await ran('kept');
        expect((await fresh('kept'))?.promise?.timezone).toBe(ZONE);
    });

    it('a run that changed no rows records the schedule the producer has now', async () => {
        await workflow('moved', { kind: 'schedule', cron: CRON });
        await publish('moved', { ref: 'moved/publish' });
        expect((await readPointer(deps, ALICE, 'moved'))?.schedule).toEqual({ cron: CRON });
        await workflow('moved', { kind: 'schedule', cron: '30 7 * * 1', timezone: ZONE });
        await publish('moved', { ref: 'moved/publish', schedule: '30 7 * * 1' });
        await ran('moved');
        expect((await fresh('moved', { schedule: CRON, producerKind: 'workflow' }))?.promise).toMatchObject({ cron: '30 7 * * 1', timezone: ZONE });
    });

    it('takes no zone from another account\'s schedule, nor from a producer that is gone', async () => {
        await publish('foreign', { kind: 'extension', ref: 'sched-bob' });
        await publish('gone', { ref: 'never-saved/publish' });
        for (const name of ['foreign', 'gone']) {
            const f = await fresh(name);
            expect(f?.promise?.cron).toBe(CRON);
            expect(f?.promise?.timezone).toBeUndefined();
        }
    });

    it('promises nothing once the workflow runs on no clock', async () => {
        await publish('stopped', { ref: 'by-hand/publish' });
        await ran('stopped', true);
        expect((await fresh('stopped'))?.state).toBe('unscheduled');
    });
});

describe('a schedule changed after the last run', () => {
    const at = (iso: string) => ({ now: new Date(iso) });
    const weekly = { kind: 'schedule', cron: '30 7 * * 4', timezone: ZONE }; // Thursday 07:30 in Tokyo: RAN is one
    /** A package the workflow `name` published at RAN on `trigger`. */
    async function made(name: string, trigger: Record<string, unknown>): Promise<void> {
        await workflow(name, trigger);
        await publish(name, { ref: `${name}/publish`, schedule: trigger.cron as string | undefined });
        await ran(name);
    }

    it('a new hour and a new zone are the promise at once', async () => {
        await made('hour', { kind: 'schedule', cron: CRON, timezone: ZONE });
        await workflow('hour', { kind: 'schedule', cron: '0 18 * * *', timezone: 'UTC' }, '2026-12-24T10:00:00.000Z');
        const f = await fresh('hour');
        expect(f?.promise).toMatchObject({ cron: '0 18 * * *', timezone: 'UTC' });
        expect([f?.state, f?.due_at]).toEqual(['fresh', '2026-12-24T18:00:00.000Z']);
        // The manifest still states the cron of the version, and the listing gets the new one.
        expect(await fresh('hour', { schedule: CRON, producerKind: 'workflow' })).toEqual(f);
    });

    it('a weekly package made daily counts from the change, and is late when the first daily run is missed', async () => {
        await made('denser', weekly);
        await workflow('denser', { kind: 'schedule', cron: CRON, timezone: ZONE }, '2026-12-28T10:00:00.000Z');
        const f = await fresh('denser', at('2026-12-28T12:00:00Z'));
        expect([f?.state, f?.due_at]).toEqual(['fresh', '2026-12-28T22:30:00.000Z']);
        expect((await fresh('denser', at('2026-12-29T06:00:00Z')))?.state).toBe('late');
        expect((await fresh('denser', at('2027-01-01T06:00:00Z')))?.state).toBe('stale');
    });

    it('a package that was late when its schedule changed stays late', async () => {
        await made('already-late', { kind: 'schedule', cron: CRON, timezone: ZONE });
        await workflow('already-late', { kind: 'schedule', cron: '0 8 * * *', timezone: ZONE }, '2026-12-25T10:00:00.000Z');
        expect((await fresh('already-late', at('2026-12-25T12:00:00Z')))?.state).toBe('late');
    });

    it('a clock given to a workflow that had none, and one taken away, show at once', async () => {
        await made('gets-one', { kind: 'manual' });
        expect((await fresh('gets-one'))?.state).toBe('unscheduled');
        await workflow('gets-one', { kind: 'schedule', cron: CRON, timezone: ZONE }, '2026-12-24T10:00:00.000Z');
        const f = await fresh('gets-one', { schedule: '', producerKind: 'workflow' });
        expect([f?.state, f?.due_at]).toEqual(['fresh', '2026-12-24T22:30:00.000Z']);
        await workflow('gets-one', { kind: 'manual' }, '2026-12-24T11:00:00.000Z');
        expect((await fresh('gets-one'))?.promise).toBeNull();
    });

    it('an extension schedule: from the change on, and by the last success once a run published nothing', async () => {
        await job('sched-moved', ALICE);
        await storage.updateScheduledJob('sched-moved', { cron: '30 7 * * 4' });
        await publish('ext-moved', { kind: 'extension', ref: 'sched-moved', schedule: '30 7 * * 4' });
        await ran('ext-moved');
        await storage.updateScheduledJob('sched-moved', { cron: CRON, updatedAt: '2026-12-28T10:00:00.000Z', lastRunAt: '2026-12-23T22:30:02.000Z', lastRunDurationMs: 2000 });
        expect((await fresh('ext-moved', at('2026-12-28T12:00:00Z')))?.state).toBe('fresh');
        await storage.updateScheduledJob('sched-moved', { updatedAt: '2026-12-28T22:30:05.000Z', lastRunAt: '2026-12-28T22:30:05.000Z', lastRunDurationMs: 4000, lastRunResult: 'error' });
        expect((await fresh('ext-moved', at('2026-12-28T23:00:00Z')))?.state).not.toBe('fresh');
    });

    it('a data product made daily is not late because of the change', async () => {
        const define = (schedule: Record<string, unknown>, updatedAt: string) => storage.setMemory({
            key: 'dataproducts.product', ownerGaii: ALICE, visibility: 'private', tags: [], createdAt: RAN, updatedAt, version: 1,
            value: { spec: DATAPRODUCT_SPEC, name: 'product', sources: [{ id: 's', kind: 'memory', key: 'x' }], combine: { mode: 'union' }, schedule, definedBy: ALICE, createdAt: RAN, updatedAt },
        } as never);
        await define({ cron: '30 7 * * 4', timezone: ZONE }, RAN);
        await publish('product', { kind: 'dataproduct', ref: 'dataproducts.product', schedule: '30 7 * * 4' });
        await ran('product');
        await define({ cron: CRON, timezone: ZONE }, '2026-12-28T10:00:00.000Z');
        const f = await fresh('product', at('2026-12-28T12:00:00Z'));
        expect(f?.promise).toMatchObject({ cron: CRON, timezone: ZONE, source: 'dataproduct' });
        expect([f?.state, f?.due_at]).toEqual(['fresh', '2026-12-28T22:30:00.000Z']);
    });

    it('the DCAT listing states the interval of the new schedule', async () => {
        await made('listed', weekly);
        await workflow('listed', { kind: 'schedule', cron: CRON, timezone: ZONE }, '2026-12-24T10:00:00.000Z');
        const facts = { ownerGhii: ALICE, name: 'listed', packageId: 'pkg:alice/listed', schedule: '30 7 * * 4', producerKind: 'workflow' };
        expect((await withLiveSchedules(deps, [facts as never]))[0]!.schedule).toBe(CRON);
    });
});

describe('a cron in Europe/Helsinki', () => {
    it.each([
        ['winter', '2026-12-24T05:30:01Z', '2026-12-24T12:00:00Z', '2026-12-25T05:30:00.000Z'],
        ['summer', '2026-07-01T04:30:01Z', '2026-07-01T12:00:00Z', '2026-07-02T04:30:00.000Z'],
    ])('is due at 07:30 local time in %s', (_season, lastSuccessAt, now, due) => {
        const f = freshnessOf({ promise: { cron: CRON, timezone: 'Europe/Helsinki', source: 'producer' }, lastSuccessAt, now: new Date(now) });
        expect(f.due_at).toBe(due);
        expect(f.state).toBe('fresh');
    });
});
