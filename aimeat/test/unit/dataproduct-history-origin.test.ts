/**
 * @file test/unit/dataproduct-history-origin.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What a collected history was made of (services/dataproduct/internal/history.ts): its earlier days stay
 *   under the audience they were read under, its personal columns stay personal after the definition is
 *   deleted and made again, and the owner's confirmation holds for the source column and the keeping time
 *   it was given for. Two acts at once are here too, one done while the other reads its sources. Each
 *   refusal has its control: the same act where it is allowed.
 * @usage cd aimeat && pnpm exec vitest run test/unit/dataproduct-history-origin.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-23 — Initial.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import { loadConfig } from '../../src/config.js';
import { setThisNodeId } from '../../src/utils/gaii.js';
import { callerFromAuth } from '../../src/services/caller-context.js';
import { defineProduct, deleteProduct, getProduct, runStored, type DataProductCtx } from '../../src/services/dataproduct/service.js';
import { readRows } from '../../src/services/datapackage/search.js';
import { appDataMapKey, DATA_MAP_SPEC } from '../../src/services/data-map-record/data-map-types.js';
import { recordDatapackageAudiencesOnce } from '../../src/services/datapackage-record/audience-record.js';

/** The extension's action reads the item its input names: a private one for `secret`, a public one otherwise. */
vi.mock('../../src/services/extension/system-run.js', async importOriginal => ({
    ...(await importOriginal<Record<string, unknown>>()),
    runExtensionActionAsSystem: async (_deps: unknown, call: { input: { list?: string }; storageOwnerGhii: string }) => ({
        result: { rows: [{ note: `row of ${call.input.list}` }] }, labelSources: [],
        readAudiences: [{ kind: 'stored', visibility: call.input.list === 'secret' ? 'private' : 'public', address: `${call.storageOwnerGhii}/${call.input.list}` }],
    }),
}));

type Row = Record<string, unknown>;
const NODE = 'origin-test';
const ALICE = `alice@${NODE}`;
const config = { ...loadConfig().config, nodeId: NODE, baseUrl: 'http://localhost:1' };
const READER = { owner: 'alice', sub: 'alice', roles: ['owner'], scopes: [] };
let storage: SqliteStorage;

const write = (key: string, value: unknown, visibility = 'private') => storage.setMemory({
    key, ownerGaii: ALICE, value, visibility, tags: [], ttlHours: null, version: 1,
    createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(), lastAccessedAt: new Date().toISOString(),
} as never);
/** One publishable family of the app's data map. */
const family = (what: string, personalData: string) => ({
    what, holds: 'x', kind: 'register', usedFor: 'shown-as-a-list', where: 'owner-memory-private', owner: 'person', readers: 'owner-only',
    writers: ['the-app-for-the-person'], shape: 'one-per-thing', keptFor: 'until-deleted', lossRisk: 'only-copy', personalData, domains: [], publishable: true, why: 't',
});
const owner = (s: SqliteStorage = storage): DataProductCtx => ({ deps: { storage: s, config }, caller: callerFromAuth(READER as never, NODE, storage) });
const app = (s: SqliteStorage = storage): DataProductCtx => ({
    deps: { storage: s, config }, app: 'alice/crm.html', appGrant: 'alice/crm.html',
    caller: callerFromAuth({ sub: 'alice', owner: 'alice', roles: ['app'], scopes: ['memory:read', 'memory:write', 'storage:read', 'storage:write'] } as never, NODE, storage),
} as never);
const must = <T extends { ok: boolean }>(out: T): Extract<T, { ok: true }> => {
    if (!out.ok) throw new Error(JSON.stringify(out));
    return out as Extract<T, { ok: true }>;
};
const at = (iso: string) => vi.setSystemTime(new Date(iso));
const define = (ctx: DataProductCtx, body: Row) => defineProduct(ctx, 'pp', { schedule: { cron: '0 6 * * *', timezone: 'UTC' }, ...body });
const run = () => runStored({ ...owner(), acceptShapeChange: true }, 'pp');
const rowsAs = async (reader: unknown) => {
    const out = await readRows({ storage, config } as never, 'pkg:alice/pp', NODE, 'rows', {}, reader as never);
    return out && !('refused' in out) ? out.rows : null;
};
const daysOf = async () => (await rowsAs(READER))!.map(r => r.snapshot_date);
/** The product over the app's people, with one personal column shown as `name`. */
const people = (from: string, history: unknown) => ({ history, sources: [{ kind: 'app', app: 'crm.html', key_prefix: 'crm.people' }], columns: [{ source: 'A', from, name: 'name', include: true }] });
const memory = (key: string, history: unknown) => ({ history, sources: [{ kind: 'memory', key, rows_at: 'rows' }] });
const listed = (list: string, over: Row = {}) => ({ history: {}, sources: [{ kind: 'extension', ext: 'lister', action: 'list', input: { list }, rows_at: 'rows' }], ...over });
const confirmedNow = async () => (must(await getProduct(owner(), 'pp')).data.definition as { history?: { confirmed?: Row } }).history?.confirmed;
/** The storage, with `act` done once just before `key` is read. */
const during = (key: string, act: () => Promise<unknown>): SqliteStorage => {
    let done = false;
    return new Proxy(storage, {
        get(target, prop) {
            const value = (target as never)[prop] as unknown;
            if (typeof value !== 'function') return value;
            return async (...args: unknown[]) => {
                if (prop === 'getMemory' && args[1] === key && !done) { done = true; await act(); }
                return (value as (...a: unknown[]) => unknown).apply(target, args);
            };
        },
    });
};

beforeEach(async () => {
    setThisNodeId(NODE);
    vi.useFakeTimers({ toFake: ['Date'] });
    at('2026-12-01T06:00:00Z');
    storage = new SqliteStorage(':memory:');
    await recordDatapackageAudiencesOnce(storage, { nodeId: NODE } as never);
    await write(appDataMapKey('crm'), {
        spec: DATA_MAP_SPEC, what: 'a', usedFor: 'b', form: 'one-person', arrangement: 'c', machinery: [], leaves: [], elsewhere: [],
        held: [family('crm.people.*', 'yes'), family('crm.notes.*', 'no')],
    });
    await write('crm.people.1', { name: 'bob', town: 'Oulu' });
    await write('k', { rows: [{ id: 1 }] });
    await write('towns', { rows: [{ name: 'Oulu' }] });
});
afterEach(() => { vi.useRealTimers(); setThisNodeId(null as never); storage.close(); });

describe('the audience of the earlier days', () => {
    it('another input of the same action does not open the days read under a private one', async () => {
        must(await define(owner(), listed('secret')));
        must(await run());
        at('2026-12-02T06:00:00Z');
        expect(await define(owner(), listed('open', { visibility: 'public' }))).toMatchObject({ ok: false, code: 'AUDIENCE_WIDER_THAN_SOURCE' });
        // The definition stands as it was, so the next run publishes to the owner only.
        must(await run());
        expect(await rowsAs(null)).toBeNull();
        expect(await daysOf()).toEqual(['2026-12-01', '2026-12-02']);
    });

    it('a source that was public on every day keeps its history public', async () => {
        must(await define(owner(), listed('open', { visibility: 'public' })));
        must(await run());
        at('2026-12-02T06:00:00Z');
        must(await run());
        expect(await rowsAs(null)).toHaveLength(2);
    });

    it('a record opened later does not open what it held before, and a history started again does', async () => {
        must(await define(owner(), memory('k', {})));
        must(await run());
        at('2026-12-02T06:00:00Z');
        await write('k', { rows: [{ id: 2 }] }, 'public');
        const wide = { ...memory('k', {}), visibility: 'public' };
        expect(await define(owner(), wide)).toMatchObject({ ok: false, code: 'AUDIENCE_WIDER_THAN_SOURCE' });
        must(await define(owner(), memory('k', null)));
        must(await run());
        must(await define(owner(), wide));
        must(await run());
        expect((await rowsAs(null))!.map(r => r.id)).toEqual([2]);
    });

    it('a private record deleted from under an app\'s prefix stays the owner\'s in the history', async () => {
        await write('crm.notes.1', { text: 'closed' });
        await write('crm.notes.2', { text: 'open' }, 'public');
        const notes = { history: {}, sources: [{ kind: 'app', app: 'crm.html', key_prefix: 'crm.notes' }] };
        must(await define(owner(), notes));
        must(await run());
        at('2026-12-02T06:00:00Z');
        await storage.deleteMemory(ALICE, 'crm.notes.1');
        expect(await define(owner(), { ...notes, visibility: 'public' })).toMatchObject({ ok: false, code: 'AUDIENCE_WIDER_THAN_SOURCE' });
        must(await define(owner(), notes));
    });
});

describe('the owner\'s confirmation', () => {
    it('is for the source column it was given for, not for the name it is shown under', async () => {
        must(await define(owner(), people('name', { confirm_personal: true })));
        must(await run());
        at('2026-12-02T06:00:00Z');
        expect(await define(app(), people('town', { confirm_personal: true }))).toMatchObject({ ok: false, code: 'HISTORY_PERSONAL_DATA', details: { columns: ['name'] } });
        // The same column again is what was confirmed, and the owner may confirm the other one.
        must(await define(app(), people('name', { confirm_personal: true })));
        must(await define(owner(), people('town', { confirm_personal: true })));
        must(await run());
        expect(await daysOf()).toEqual(['2026-12-01', '2026-12-02']);
    });

    it('is for the keeping time it was given for: a shorter one stands, a longer one is asked again', async () => {
        must(await define(owner(), people('name', { confirm_personal: true })));
        expect(await define(app(), people('name', { confirm_personal: true, keep_months: 120 }))).toMatchObject({ ok: false, code: 'HISTORY_PERSONAL_DATA' });
        must(await define(app(), people('name', { confirm_personal: true, keep_months: 6 })));
        // The answer says what was confirmed, without the values the node compares the source with.
        expect(await confirmedNow()).toEqual({ by: ALICE, at: '2026-12-01T06:00:00.000Z', keep_months: 12, columns: ['name'] });
        must(await define(owner(), people('name', { confirm_personal: true, keep_months: 120 })));
        expect(await confirmedNow()).toMatchObject({ keep_months: 120 });
    });

    it('is asked again for the days of a definition that was deleted', async () => {
        must(await define(owner(), people('name', { confirm_personal: true })));
        must(await run());
        at('2026-12-02T06:00:00Z');
        must(await deleteProduct(owner(), 'pp'));
        expect(await define(app(), memory('towns', {}))).toMatchObject({ ok: false, code: 'HISTORY_PERSONAL_DATA' });
        must(await define(owner(), memory('towns', { confirm_personal: true })));
        must(await run());
        expect(await daysOf()).toEqual(['2026-12-01', '2026-12-02']);
    });
});

describe('two acts at once', () => {
    it('a run that ends the history while a definition is made: its days do not come back', async () => {
        must(await define(owner(), memory('k', {})));
        must(await run());
        at('2026-12-02T06:00:00Z');
        must(await define(owner(), memory('k', null)));
        must(await define(owner(during('k', async () => must(await run()))), memory('k', {})));
        at('2026-12-03T06:00:00Z');
        must(await run());
        expect(await daysOf()).toEqual(['2026-12-03']);
    });

    it('a confirmation taken back while an app defines the product stays taken back', async () => {
        must(await define(owner(), people('name', { confirm_personal: true })));
        const late = during(appDataMapKey('crm'), async () => must(await define(owner(), people('name', null))));
        expect(await define(app(late), people('name', { confirm_personal: true }))).toMatchObject({ ok: false, code: 'HISTORY_PERSONAL_DATA' });
        expect(must(await getProduct(owner(), 'pp')).data.definition).not.toHaveProperty('history.confirmed');
    });
});
