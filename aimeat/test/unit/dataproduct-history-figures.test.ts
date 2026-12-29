/**
 * @file test/unit/dataproduct-history-figures.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A data product that collects a history and turns from rows to figures (`aggregate`) starts its
 *   history again (services/dataproduct/internal/history.ts historyBase): the version with the figures has no
 *   row of an earlier day, the earlier versions with those days stay stored however many versions follow, and
 *   the audience, the personal columns and the labels of the days left out are not the new version's. Whole
 *   runs over several days, with the clock moved. The controls: figures after figures, rows after rows,
 *   another measure, an unchanged run, and rows after figures go on with the history they have.
 * @usage cd aimeat && pnpm exec vitest run test/unit/dataproduct-history-figures.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-29 — Initial (security review portion 90, A-1).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import { loadConfig } from '../../src/config.js';
import { setThisNodeId } from '../../src/utils/gaii.js';
import { callerFromAuth } from '../../src/services/caller-context.js';
import { defineProduct, previewProductAnswer, runStored, type DataProductCtx } from '../../src/services/dataproduct/service.js';
import { HISTORY_VERSIONS } from '../../src/services/dataproduct/internal/history.js';
import { bare, descriptorKey, type Descriptor } from '../../src/services/datapackage-record/contract.js';
import { recordDatapackageAudiencesOnce, trustedPackageOf } from '../../src/services/datapackage-record/audience-record.js';
import { recordVersionLabelSource, versionLabelSources } from '../../src/services/datapackage-record/source-labels.js';
import { workspaceTarget } from '../../src/services/classification/containers.js';
import { setVersionAudience } from '../../src/services/datapackage/version-audience.js';
import { readRows } from '../../src/services/datapackage/search.js';
import { appDataMapKey, DATA_MAP_SPEC } from '../../src/services/data-map-record/data-map-types.js';

type Row = Record<string, unknown>;
const NODE = 'history-figures-test';
const ALICE = `alice@${NODE}`;
const config = { ...loadConfig().config, nodeId: NODE, baseUrl: 'http://localhost:1' };
const READER = { owner: 'alice', sub: 'alice', roles: ['owner'], scopes: [] };
let storage: SqliteStorage;

const write = (key: string, value: unknown, visibility = 'private') => storage.setMemory({
    key, ownerGaii: ALICE, value, visibility, tags: [], ttlHours: null, version: 1,
    createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(), lastAccessedAt: new Date().toISOString(),
} as never);
const ctx = (): DataProductCtx => ({ deps: { storage, config }, caller: callerFromAuth(READER as never, NODE, storage) });
/** An app of the owner's: its run may not make personal data public, so its version waits for the owner. */
const app = (): DataProductCtx => ({
    deps: { storage, config }, app: 'alice/crm.html', appGrant: 'alice/crm.html',
    caller: callerFromAuth({ sub: 'alice', owner: 'alice', roles: ['app'], scopes: ['memory:read', 'memory:write', 'storage:read', 'storage:write', 'publish:public'] } as never, NODE, storage),
} as never);
const must = <T extends { ok: boolean }>(out: T): Extract<T, { ok: true }> => {
    if (!out.ok) throw new Error(JSON.stringify(out));
    return out as Extract<T, { ok: true }>;
};

const BASE = { title: 'Spending', history: {}, schedule: { cron: '0 6 * * *', timezone: 'UTC' } };
const ROWS = { ...BASE, sources: [{ kind: 'memory', key: 'visits', rows_at: 'rows', resource_name: 'rows' }] };
/** The same table and column names as the rows. */
const FIGURES = { ...ROWS, aggregate: { resource: 'rows', by: [{ column: 'town' }], measures: [{ name: 'amount', fn: 'sum', column: 'amount' }] } };
const visits = (...amounts: number[]) => write('visits', { rows: amounts.map(amount => ({ town: 'Oulu', amount })) });

const define = async (body: Row, c = ctx()) => must(await defineProduct(c, 'pp', body));
const run = async (c = ctx()) => must(await runStored({ ...c, acceptShapeChange: true }, 'pp')).data;
const preview = async () => must(await previewProductAnswer(ctx(), 'pp')).data as { resources: Array<{ row_count: number; rows: Row[] }>; warnings?: Array<{ code: string; message: string }> };
const rows = async (version?: string, table = 'rows') => {
    const out = await readRows({ storage, config } as never, `pkg:alice/pp${version ? `@${version}` : ''}`, NODE, table, { limit: 5000 }, READER as never);
    if (!out || 'refused' in out) throw new Error(`no rows: ${JSON.stringify(out)}`);
    return out.rows;
};
const days = async (version?: string) => (await rows(version)).map(r => r.snapshot_date);
const record = async () => (await trustedPackageOf(storage, NODE, ALICE, 'pp'))!.trusted;
const descriptorOf = async (version: string) => JSON.parse((await storage.getStorageFile(ALICE, descriptorKey('pp', version)))!.data.toString('utf8')) as Descriptor;
const sinceOf = async (version: string) => (await descriptorOf(version)).aimeat.content?.history?.since;
const warned = (out: { warnings?: unknown[] }) => (out.warnings ?? []) as Array<{ code: string; message: string }>;
const told = async () => (await storage.listMemory(ALICE, { prefix: 'notif.' })).map(r => r.value as Row).filter(v => v.type === 'dataproduct_earlier_rows');
const day = (n: number) => vi.setSystemTime(new Date(Date.UTC(2026, 11, n, 6)));

beforeEach(async () => {
    setThisNodeId(NODE);
    vi.useFakeTimers({ toFake: ['Date'] });
    day(1);
    storage = new SqliteStorage(':memory:');
    await recordDatapackageAudiencesOnce(storage, { nodeId: NODE } as never);
});
afterEach(() => { vi.useRealTimers(); setThisNodeId(null as never); storage.close(); });

/** Two collected days of rows. Answers the version that has both. */
const twoDaysOfRows = async (): Promise<string> => {
    await visits(1, 2);
    await define(ROWS);
    await run();
    day(2);
    await visits(3, 4);
    return (await run()).content_hash;
};

describe('the version that turns to figures', () => {
    it('has no row of an earlier day, with equal names, and collects its own days from there', async () => {
        const withRows = await twoDaysOfRows();
        day(3);
        await define(FIGURES);
        const turned = await run();
        expect(await rows()).toEqual([{ snapshot_date: '2026-12-03', town: 'Oulu', amount: 7 }]);
        expect(await sinceOf(turned.content_hash)).toBe('2026-12-03T06:00:00.000Z');
        expect(turned.rows).toBe(1);
        day(4);
        await visits(5, 6);
        const next = await run();
        expect(await rows()).toEqual([{ snapshot_date: '2026-12-03', town: 'Oulu', amount: 7 }, { snapshot_date: '2026-12-04', town: 'Oulu', amount: 11 }]);
        expect(await sinceOf(next.content_hash), 'the history goes on from the figures').toBe('2026-12-03T06:00:00.000Z');
        expect(await days(withRows), 'the collected days are in the version before').toEqual(['2026-12-01', '2026-12-01', '2026-12-02', '2026-12-02']);
    });

    it('nor with one name in common', async () => {
        await twoDaysOfRows();
        day(3);
        await define({ ...FIGURES, aggregate: { resource: 'rows', by: [{ column: 'town' }], measures: [{ name: 'total', fn: 'sum', column: 'amount' }] } });
        await run();
        expect(await rows()).toEqual([{ snapshot_date: '2026-12-03', town: 'Oulu', total: 7 }]);
    });

    it('carries no audience, personal column or label that only the left-out days had', async () => {
        await write(appDataMapKey('crm'), {
            spec: DATA_MAP_SPEC, what: 'a', usedFor: 'b', form: 'one-person', arrangement: 'c', machinery: [], leaves: [], elsewhere: [],
            held: [{
                what: 'crm.people.*', holds: 'x', kind: 'register', usedFor: 'shown-as-a-list', where: 'owner-memory-private', owner: 'person', readers: 'owner-only',
                writers: ['the-app-for-the-person'], shape: 'one-per-thing', keptFor: 'until-deleted', lossRisk: 'only-copy', personalData: 'yes', domains: [], publishable: true, why: 't',
            }],
        });
        await write('crm.people.1', { town: 'bob' });
        await write('open', { rows: [{ town: 'Oulu', amount: 1 }] }, 'public');
        await define({ ...BASE, history: { confirm_personal: true }, sources: [{ kind: 'app', app: 'crm.html', key_prefix: 'crm.people', resource_name: 'rows' }], columns: [{ source: 'A', from: 'town', include: true }] });
        const withRows = await run();
        expect((await record()).history).toMatchObject({ audience: 'private', personal: [{ name: 'town' }] });
        // As if a row of that day was copied from a labelled workspace.
        await recordVersionLabelSource(storage, ALICE, 'pp', withRows.content_hash, [workspaceTarget('org-1', 'ws-1')]);
        day(2);
        const goesOn = await run();
        expect(await versionLabelSources(storage, ALICE, 'pp', goesOn.content_hash), 'USE: rows after rows carry the label of the earlier day').toHaveLength(1);
        day(3);
        // Public and unconfirmed: allowed, because nothing of the private person is in the version.
        await define({ ...FIGURES, visibility: 'public', sources: [{ kind: 'memory', key: 'open', rows_at: 'rows', resource_name: 'rows' }] });
        const turned = await run();
        expect((await record()).history).toMatchObject({ audience: 'public', personal: [] });
        expect(await versionLabelSources(storage, ALICE, 'pp', turned.content_hash)).toEqual([]);
        expect(await rows()).toEqual([{ snapshot_date: '2026-12-03', town: 'Oulu', amount: 1 }]);
    });
});

describe('the days collected before', () => {
    it('stay stored after more runs than a history keeps versions', async () => {
        const withRows = await twoDaysOfRows();
        await define(FIGURES);
        for (let d = 3; d < 3 + HISTORY_VERSIONS + 4; d++) { day(d); await run(); }
        expect(await days(withRows)).toEqual(['2026-12-01', '2026-12-01', '2026-12-02', '2026-12-02']);
        expect(await days(), 'and every day of the figures').toHaveLength(HISTORY_VERSIONS + 4);
    });

    it('stay stored also when their files were written again after the change', async () => {
        const withRows = await twoDaysOfRows();
        day(3);
        await define(FIGURES);
        await run();
        day(4);
        // The owner opens the earlier version to the accounts of the node, which writes its files again.
        must(await setVersionAudience({ storage, config } as never, ALICE, 'pp', withRows, 'members', { catalogue: false }));
        const file = await storage.getStorageFileMeta(ALICE, descriptorKey('pp', withRows));
        expect(file!.createdAt, 'the file is from after the change').toBe('2026-12-04T06:00:00.000Z');
        for (let d = 5; d < 5 + HISTORY_VERSIONS + 4; d++) { day(d); await run(); }
        expect(await days(withRows)).toEqual(['2026-12-01', '2026-12-01', '2026-12-02', '2026-12-02']);
        const stored = new Set((await storage.listStorageFiles(ALICE)).map(f => /^datapkg\/pp\/([a-f0-9]{64})\//.exec(f.key)?.[1]).filter(Boolean));
        expect(stored.size, 'USE: the versions of the history are still kept to the newest').toBe(HISTORY_VERSIONS + 2);
    });
});

describe('USE: a history that goes on', () => {
    it('figures after figures, with another measure too, and a run with nothing new makes no version', async () => {
        await visits(1, 2);
        await define(FIGURES);
        const first = await run();
        expect((await run()).unchanged).toBe(true);
        day(2);
        await define({ ...FIGURES, aggregate: { ...FIGURES.aggregate, measures: [...FIGURES.aggregate.measures, { name: 'n', fn: 'count' }] } });
        const second = await run();
        expect(await rows()).toEqual([{ snapshot_date: '2026-12-01', town: 'Oulu', amount: 3, n: null }, { snapshot_date: '2026-12-02', town: 'Oulu', amount: 3, n: 2 }]);
        expect(await sinceOf(second.content_hash)).toBe(await sinceOf(first.content_hash));
        expect(warned(second)).toEqual([]);
    });

    it('the run after the change makes no version when nothing changed that day', async () => {
        await twoDaysOfRows();
        day(3);
        await define(FIGURES);
        await run();
        vi.setSystemTime(new Date(Date.UTC(2026, 11, 3, 9)));
        const again = await run();
        expect(again.unchanged).toBe(true);
        expect(warned(again)).toEqual([]);
        expect(await told()).toHaveLength(1);
    });

    it('rows after rows, and rows after figures', async () => {
        const withRows = await twoDaysOfRows();
        expect(await days(withRows)).toHaveLength(4);
        day(3);
        await define(FIGURES);
        await run();
        day(4);
        await define(ROWS);
        const back = await run();
        expect(await rows()).toEqual([{ snapshot_date: '2026-12-03', town: 'Oulu', amount: 7 }, { snapshot_date: '2026-12-04', town: 'Oulu', amount: 3 }, { snapshot_date: '2026-12-04', town: 'Oulu', amount: 4 }]);
        expect(warned(back)).toEqual([]);
    });
});

describe('what the owner is told', () => {
    it('the preview, the run and the notice say that the history starts again and where the days are', async () => {
        const withRows = await twoDaysOfRows();
        expect((await preview()).warnings).toBeUndefined();
        day(3);
        await define(FIGURES);
        const seen = await preview();
        expect(seen.resources[0]!.row_count).toBe(1);
        expect(seen.warnings).toEqual([{ code: 'HISTORY_STARTS_AGAIN', message: expect.stringMatching(/earlier versions/) as unknown as string }]);
        const turned = await run();
        expect(turned.rows).toBe(1);
        expect(warned(turned).map(w => w.code)).toEqual(['EARLIER_ROWS_STORED']);
        expect(warned(turned)[0]!.message).toMatch(/history starts again/);
        expect(await told()).toMatchObject([{ i18n: { key: 'dataproduct_earlier_rows_history' }, body: expect.stringMatching(/history starts again/) as unknown as string }]);
        expect(await days(withRows)).toHaveLength(4);
        expect((await preview()).warnings, 'the next run goes on').toBeUndefined();
    });

    it('a product with no history is told nothing about one', async () => {
        await visits(1, 2);
        await define({ ...ROWS, history: null });
        await run();
        day(2);
        await define({ ...FIGURES, history: null });
        expect((await preview()).warnings).toBeUndefined();
        expect(warned(await run())[0]!.message).not.toMatch(/history/);
        expect(await told()).toMatchObject([{ i18n: { key: 'dataproduct_earlier_rows' } }]);
    });

    it('a product that keeps only its newest version is told that the days went with the run', async () => {
        const withRows = await twoDaysOfRows();
        day(3);
        await define({ ...FIGURES, retention: { keep: 1, unit: 'versions' } });
        expect((await preview()).warnings![0]!.message).toMatch(/retention/);
        const turned = await run();
        expect(await storage.getStorageFileMeta(ALICE, descriptorKey('pp', withRows))).toBeNull();
        expect(warned(turned).map(w => w.code)).toEqual(['HISTORY_STARTS_AGAIN']);
        expect(warned(turned)[0]!.message).not.toMatch(/still stored/);
        expect(await told()).toMatchObject([{ i18n: { key: 'dataproduct_history_again' } }]);
    });
});

describe('a version that waits for the owner\'s word', () => {
    const PEOPLE = {
        ...BASE, history: { confirm_personal: true }, visibility: 'public', confirm_personal_public: true,
        sources: [{ kind: 'app', app: 'crm.html', key_prefix: 'crm.people', resource_name: 'rows' }],
        columns: [{ source: 'A', from: 'town', include: true }, { source: 'A', from: 'amount', include: true }],
    };
    const PEOPLE_FIGURES = { ...PEOPLE, aggregate: FIGURES.aggregate };
    beforeEach(async () => {
        await write(appDataMapKey('crm'), {
            spec: DATA_MAP_SPEC, what: 'a', usedFor: 'b', form: 'one-person', arrangement: 'c', machinery: [], leaves: [], elsewhere: [],
            held: [{
                what: 'crm.people.*', holds: 'x', kind: 'register', usedFor: 'shown-as-a-list', where: 'owner-memory-public', owner: 'person', readers: 'anyone',
                writers: ['the-app-for-the-person'], shape: 'one-per-thing', keptFor: 'until-deleted', lossRisk: 'only-copy', personalData: 'yes', domains: [], publishable: true, why: 't',
            }],
        });
        await write('crm.people.1', { town: 'Oulu', amount: 1 }, 'public');
        await write('crm.people.2', { town: 'Oulu', amount: 2 }, 'public');
        await write('visits', { rows: [{ town: 'Oulu', amount: 1 }, { town: 'Oulu', amount: 2 }] }, 'public');
    });
    /** The public version the package stands on: of data that is not personal, so nobody was asked about it. */
    const standsOn = async (body: Row): Promise<string> => { await define({ ...body, visibility: 'public' }); return (await run()).content_hash; };
    /** The version the last run recorded for the history, which is not the one the package stands on. */
    const waiting = async (): Promise<string> => {
        const { history, current } = await record();
        expect(bare(history!.version), 'the version waits').not.toBe(bare(current!));
        return history!.version;
    };

    it('with rows: the figures that follow start the history again, and both versions with rows stay', async () => {
        const first = await standsOn(ROWS);
        day(2);
        await define(PEOPLE);
        await run(app());
        const second = await waiting();
        day(3);
        await define(PEOPLE_FIGURES);
        const turned = await run();
        expect(await rows(turned.content_hash)).toEqual([{ snapshot_date: '2026-12-03', town: 'Oulu', amount: 3 }]);
        expect(await days(second)).toEqual(['2026-12-01', '2026-12-01', '2026-12-02', '2026-12-02']);
        expect(await days(first)).toHaveLength(2);
        expect(warned(turned).filter(w => w.code === 'EARLIER_ROWS_STORED')).toHaveLength(1);
    });

    it('with rows, while the package stands on figures: they start again too, and the owner is told', async () => {
        await standsOn(FIGURES);
        day(2);
        await define(PEOPLE);
        await run(app());
        await waiting();
        day(3);
        await define(PEOPLE_FIGURES);
        const turned = await run();
        expect(await rows(turned.content_hash)).toEqual([{ snapshot_date: '2026-12-03', town: 'Oulu', amount: 3 }]);
        expect(warned(turned).filter(w => w.code === 'EARLIER_ROWS_STORED')).toHaveLength(1);
    });

    it('USE: with figures, while the package stands on rows: the history goes on from the figures', async () => {
        await standsOn(ROWS);
        day(2);
        await define(PEOPLE_FIGURES);
        await run(app());
        await waiting();
        day(3);
        const next = await run();
        expect(await days(next.content_hash)).toEqual(['2026-12-02', '2026-12-03']);
        expect(warned(next).map(w => w.message).join(' ')).not.toMatch(/history starts again/);
    });
});
