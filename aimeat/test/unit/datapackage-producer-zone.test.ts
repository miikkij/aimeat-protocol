/**
 * @file test/unit/datapackage-producer-zone.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A data package's freshness reads its producer's cron in the time zone the producer runs
 *   in (services/datapackage/producer-zone.ts). The runs here are at 07:30 in Tokyo, 22:30 UTC the day
 *   before, so a cron read in UTC or in a European server's zone calls the package late:
 *     - a workflow's and an extension schedule's package is fresh the day after its run, and the promise
 *       names the zone;
 *     - so is a version published before the pointer recorded a schedule, from the live producer;
 *     - the recorded zone stays when the producer is deleted, and through an audience change;
 *     - the listings, which hand the cron in from the catalogue manifest, get the same answer;
 *     - another account's schedule gives no zone; a workflow that runs on no clock promises nothing.
 * @usage cd aimeat && pnpm exec vitest run test/unit/datapackage-producer-zone.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-24 — Initial.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import { setThisNodeId } from '../../src/utils/gaii.js';
import { publishPackage, type ProducedBy } from '../../src/services/datapackage/store.js';
import { latestKey, type LatestPointer } from '../../src/services/datapackage/contract.js';
import { recordDatapackageAudiencesOnce } from '../../src/services/datapackage/audience-record.js';
import { readPointer, setVersionAudience } from '../../src/services/datapackage/version-audience.js';
import { packageFreshness } from '../../src/services/datapackage/freshness-read.js';
import { freshnessOf } from '../../src/services/datapackage/freshness.js';

const N = 'dp-zone-node';
const ALICE = `alice@${N}`;
const BOB = `bob@${N}`;
const CRON = '30 7 * * *';
const ZONE = 'Asia/Tokyo';
const RAN = '2026-12-23T22:30:01.000Z';
const NEXT_DAY = new Date('2026-12-24T12:00:00Z');
let storage: SqliteStorage;
let deps: { storage: SqliteStorage; config: AimeatConfig };

const workflow = (id: string, trigger: Record<string, unknown>) => storage.setMemory({
    key: `workflows.def.${id}`, ownerGaii: ALICE, value: { id, title: id, trigger, steps: [] },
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
