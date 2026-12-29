/**
 * @file test/unit/dataproduct-personal-through-sources.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A column the data map marks personal stays known as personal when a history reads it from
 *   another data product of the same owner, or from the memory record itself (services/dataproduct/internal/
 *   sources-io.ts, sources-memory.ts, history.ts): the history asks the owner first. The column itself
 *   passes as before, so a product with no history, and one that leaves the column out, change nothing.
 * @usage cd aimeat && pnpm exec vitest run test/unit/dataproduct-personal-through-sources.test.ts
 * @version-history
 *   v1.0.1 — 2026-12-29 — A run that meets such a column later warns in place of stopping (Jouni, 2026-12-29).
 *   v1.0.0 — 2026-12-29 — Initial (security review portion 90, A-5).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import { loadConfig } from '../../src/config.js';
import { setThisNodeId } from '../../src/utils/gaii.js';
import { callerFromAuth } from '../../src/services/caller-context.js';
import { defineProduct, previewProductAnswer, runStored, type DataProductCtx } from '../../src/services/dataproduct/service.js';
import { publishPackage } from '../../src/services/datapackage/store.js';
import { setVersionAudience } from '../../src/services/datapackage/version-audience.js';
import { readRows } from '../../src/services/datapackage/search.js';
import { appDataMapKey, DATA_MAP_SPEC } from '../../src/services/data-map-record/data-map-types.js';
import { audienceRecordKey, recordDatapackageAudiencesOnce } from '../../src/services/datapackage-record/audience-record.js';

type Row = Record<string, unknown>;
const NODE = 'through-test';
const ALICE = `alice@${NODE}`;
const config = { ...loadConfig().config, nodeId: NODE, baseUrl: 'http://localhost:1' };
const READER = { owner: 'alice', sub: 'alice', roles: ['owner'], scopes: [] };
let storage: SqliteStorage;

const write = (key: string, value: unknown, visibility = 'private') => storage.setMemory({
    key, ownerGaii: ALICE, value, visibility, tags: key.endsWith('.datamap') ? ['datamap'] : [], ttlHours: null, version: 1,
    createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(), lastAccessedAt: new Date().toISOString(),
} as never);
const family = (what: string, personalData: string, over: Row = {}) => ({
    what, holds: 'x', kind: 'register', usedFor: 'shown-as-a-list', where: 'owner-memory-private', owner: 'person', readers: 'owner-only',
    writers: ['the-app-for-the-person'], shape: 'one-per-thing', keptFor: 'until-deleted', lossRisk: 'only-copy', personalData, domains: [], publishable: true, why: 't', ...over,
});
const owner = (): DataProductCtx => ({ deps: { storage, config }, caller: callerFromAuth(READER as never, NODE, storage) });
const app = (): DataProductCtx => ({
    deps: { storage, config }, app: 'alice/crm.html', appGrant: 'alice/crm.html',
    caller: callerFromAuth({ sub: 'alice', owner: 'alice', roles: ['app'], scopes: ['memory:read', 'memory:write', 'storage:read', 'storage:write'] } as never, NODE, storage),
} as never);
const must = <T extends { ok: boolean }>(out: T): Extract<T, { ok: true }> => {
    if (!out.ok) throw new Error(JSON.stringify(out));
    return out as Extract<T, { ok: true }>;
};
const rowsOf = async (name: string) => {
    const out = await readRows({ storage, config } as never, `pkg:alice/${name}`, NODE, 'rows', {}, READER as never);
    if (!out || 'refused' in out) throw new Error(JSON.stringify(out));
    return out.rows;
};
const build = async (name: string, body: Row) => { must(await defineProduct(owner(), name, body)); return must(await runStored(owner(), name)); };
/** The first product: the app's people, with the e-mail address included. */
const FIRST = { sources: [{ kind: 'app', app: 'crm.html', key_prefix: 'crm.people' }], columns: [{ source: 'A', from: 'town', include: true }, { source: 'A', from: 'email', name: 'mail', include: true }] };
const over = (name: string, body: Row = {}) => ({ sources: [{ kind: 'datapackage', name }], ...body });
const ASKED = (columns: string[]) => ({ ok: false, code: 'HISTORY_PERSONAL_DATA', details: { columns } });

beforeEach(async () => {
    setThisNodeId(NODE);
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-12-01T06:00:00Z'));
    storage = new SqliteStorage(':memory:');
    await recordDatapackageAudiencesOnce(storage, { nodeId: NODE } as never);
    await write(appDataMapKey('crm'), {
        spec: DATA_MAP_SPEC, what: 'a', usedFor: 'b', form: 'one-person', arrangement: 'c', machinery: [], leaves: [], elsewhere: [],
        held: [family('crm.people.*', 'yes'), family('crm.towns', 'no'), family('drafts', 'yes', { where: 'browser-only' })],
    });
    await write('crm.people.1', { email: 'bob@example.com', town: 'Oulu' });
    await write('crm.towns', { rows: [{ town: 'Oulu' }] });
    await write('drafts', { rows: [{ text: 'x' }] });
});
afterEach(() => { vi.useRealTimers(); setThisNodeId(null as never); storage.close(); });

describe('through another data product', () => {
    it('a history over it asks the owner, under the name the column has there', async () => {
        await build('first', FIRST);
        expect(await defineProduct(owner(), 'second', over('first', { history: {} }))).toMatchObject(ASKED(['town', 'mail']));
        // Renamed again on the way, it is still the same data.
        expect(await defineProduct(owner(), 'second', over('first', { history: {}, columns: [{ source: 'A', from: 'mail', name: 'contact' }] }))).toMatchObject(ASKED(['contact']));
        must(await defineProduct(owner(), 'second', over('first', { history: { confirm_personal: true } })));
        must(await runStored(owner(), 'second'));
        expect(await rowsOf('second')).toEqual([{ snapshot_date: '2026-12-01', town: 'Oulu', mail: 'bob@example.com' }]);
    });

    it('an app does not confirm it for the owner', async () => {
        await build('first', FIRST);
        expect(await defineProduct(app(), 'second', over('first', { history: { confirm_personal: true } }))).toMatchObject({ ok: false, code: 'HISTORY_PERSONAL_DATA' });
    });

    it('it is known after a second product too, and after the version got another audience', async () => {
        const first = await build('first', FIRST);
        must(await setVersionAudience({ storage, config } as never, ALICE, 'first', first.data.content_hash, 'members', { catalogue: false }));
        await build('second', over('first'));
        expect(await defineProduct(owner(), 'third', over('second', { history: {} }))).toMatchObject(ASKED(['town', 'mail']));
    });

    it('a package published before the record kept its personal columns has them after its next run of the same rows', async () => {
        await build('first', FIRST);
        const key = audienceRecordKey('first');
        const { personalColumns, ...older } = (await storage.getMemory(ALICE, key))!.value as Row;
        expect(Object.values(personalColumns as Row)).toEqual([['town', 'mail']]);
        await write(key, older);
        must(await defineProduct(owner(), 'second', over('first', { history: {} })));
        must(await runStored(owner(), 'second'));
        expect(must(await runStored(owner(), 'first')).data.unchanged).toBe(true);
        // The run goes on and warns: until 2026-12-29 it was refused (Jouni, 2026-12-29).
        expect(must(await runStored(owner(), 'second')).data.warnings).toMatchObject([{ code: 'HISTORY_PERSONAL_UNCONFIRMED', columns: ['town', 'mail'] }]);
        must(await defineProduct(owner(), 'second', over('first', { history: { confirm_personal: true } })));
        expect(must(await runStored(owner(), 'second')).data.warnings).toBeUndefined();
    });

    it('a lowest or highest value of it asks, a count does not', async () => {
        await build('first', FIRST);
        const figures = (fn: string) => over('first', { history: {}, columns: [{ source: 'A', from: 'mail' }], aggregate: { measures: [{ name: 'n', fn, column: 'mail' }] } });
        expect(await defineProduct(owner(), 'second', figures('max'))).toMatchObject(ASKED(['n']));
        must(await defineProduct(owner(), 'second', figures('count')));
    });

    it('a column of a joined source that is given another name is asked under that name', async () => {
        await build('first', FIRST);
        await write('left', { rows: [{ town: 'Oulu', mail: 'desk' }] });
        const joined = {
            history: {}, sources: [{ kind: 'memory', key: 'left', rows_at: 'rows' }, { kind: 'datapackage', name: 'first' }],
            combine: { mode: 'join', key: { left: 'A.town', right: 'B.town' } },
        };
        expect(await defineProduct(owner(), 'second', joined)).toMatchObject(ASKED(['mail_b']));
    });
});

describe('through the memory record itself', () => {
    const one = (key: string, body: Row = {}) => ({ sources: [{ kind: 'memory', key }], ...body });
    it('a history over a record the data map marks personal asks the owner', async () => {
        expect(await defineProduct(owner(), 'second', one('crm.people.1', { history: {} }))).toMatchObject(ASKED(['email', 'town']));
        must(await defineProduct(owner(), 'second', one('crm.people.1', { history: { confirm_personal: true } })));
        must(await runStored(owner(), 'second'));
        expect(await rowsOf('second')).toHaveLength(1);
    });
    it('a record its row does not mark, and one a map keeps elsewhere under the same name, are not asked', async () => {
        expect(await defineProduct(owner(), 'second', one('crm.towns', { history: {} }))).toMatchObject({ ok: true });
        expect(await defineProduct(owner(), 'third', one('drafts', { history: {} }))).toMatchObject({ ok: true });
    });
});

describe('what stays as it was', () => {
    it('a product with no history over them publishes every column, with nothing asked', async () => {
        await build('first', FIRST);
        await build('second', over('first'));
        expect(await rowsOf('second')).toEqual([{ town: 'Oulu', mail: 'bob@example.com' }]);
        await build('third', { sources: [{ kind: 'memory', key: 'crm.people.1' }] });
        expect(await rowsOf('third')).toEqual([{ email: 'bob@example.com', town: 'Oulu' }]);
    });

    it('a history that leaves the columns out is not asked', async () => {
        // The town is from a record that is not personal, the address from the app's people.
        await build('first', {
            sources: [{ kind: 'memory', key: 'crm.towns', rows_at: 'rows' }, ...FIRST.sources], combine: { mode: 'join', key: { left: 'A.town', right: 'B.town' } },
            columns: [{ source: 'A', from: 'town' }, { source: 'B', from: 'email', include: true }],
        });
        expect(await defineProduct(owner(), 'second', over('first', { history: {} }))).toMatchObject(ASKED(['email']));
        must(await defineProduct(owner(), 'second', over('first', { history: {}, columns: [{ source: 'A', from: 'town' }] })));
        must(await runStored(owner(), 'second'));
        expect(await rowsOf('second')).toEqual([{ snapshot_date: '2026-12-01', town: 'Oulu' }]);
        // A package made by hand carries no mark, so nothing is asked of it.
        must(await publishPackage({ storage, config } as never, ALICE, { name: 'hand', changes: 'x', resources: [{ name: 'rows', rows: [{ mail: 'a' }], schema: 'infer' }], visibility: 'private' } as never, { gaii: ALICE, kind: 'manual' } as never));
        must(await defineProduct(owner(), 'third', over('hand', { history: {} })));
    });

    it('the preview names the columns, so the page can show them and ask', async () => {
        await build('first', FIRST);
        const out = must(await previewProductAnswer(owner(), 'second', over('first')));
        expect((out.data.sources as Row[])[0]).toMatchObject({ personal_columns: ['town', 'mail'] });
    });
});
