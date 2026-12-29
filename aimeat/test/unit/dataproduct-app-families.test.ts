/**
 * @file test/unit/dataproduct-app-families.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Which records an app source of a data product offers when two rows of the app's data map
 *   cover the same key (services/dataproduct/internal/sources-memory.ts): the row that names the family
 *   more closely decides, so a personal family its maker did not mark publishable stays out of a wide
 *   publishable one. Every other pair of rows offers what it offered before.
 * @usage cd aimeat && pnpm exec vitest run test/unit/dataproduct-app-families.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-29 — Initial (security review portion 90).
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import { loadConfig } from '../../src/config.js';
import { setThisNodeId } from '../../src/utils/gaii.js';
import { callerFromAuth } from '../../src/services/caller-context.js';
import { previewProductAnswer, type DataProductCtx } from '../../src/services/dataproduct/service.js';
import { appDataMapKey, DATA_MAP_SPEC } from '../../src/services/data-map-record/data-map-types.js';
import { closestRows } from '../../src/services/data-map-record/app-places.js';

type Row = Record<string, unknown>;
const NODE = 'families-test';
const ALICE = `alice@${NODE}`;
const config = { ...loadConfig().config, nodeId: NODE, baseUrl: 'http://localhost:1' };
let storage: SqliteStorage;

const write = (key: string, value: unknown) => storage.setMemory({
    key, ownerGaii: ALICE, value, visibility: 'private', tags: [], ttlHours: null, version: 1,
    createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(), lastAccessedAt: new Date().toISOString(),
} as never);
const row = (what: string, over: Row) => ({
    what, holds: 'x', kind: 'register', usedFor: 'shown-as-a-list', where: 'owner-memory-private', owner: 'person', readers: 'owner-only',
    writers: ['the-app-for-the-person'], shape: 'one-per-thing', keptFor: 'until-deleted', lossRisk: 'only-copy', personalData: 'no', domains: [], why: 't', ...over,
});
/** What a product over `crm` with this map shows: the names of its rows, or the code of the refusal. */
const offered = async (held: Row[], keyPrefix = 'crm'): Promise<{ names: unknown[]; personal?: unknown } | string> => {
    await write(appDataMapKey('crm'), { spec: DATA_MAP_SPEC, what: 'a', usedFor: 'b', form: 'one-person', arrangement: 'c', machinery: [], leaves: [], elsewhere: [], held });
    const ctx = { deps: { storage, config }, caller: callerFromAuth({ owner: 'alice', sub: 'alice', roles: ['owner'], scopes: [] } as never, NODE, storage) } as DataProductCtx;
    const out = await previewProductAnswer(ctx, 'pp', { sources: [{ kind: 'app', app: 'crm.html', key_prefix: keyPrefix }] });
    if (!out.ok) return out.code;
    const data = out.data as { resources: Array<{ rows: Row[] }>; sources: Row[] };
    return { names: data.resources[0]!.rows.map(r => r.name), ...(data.sources[0]!.personal_columns ? { personal: data.sources[0]!.personal_columns } : {}) };
};

beforeEach(async () => {
    setThisNodeId(NODE);
    storage = new SqliteStorage(':memory:');
    await write('crm.people.1', { name: 'bob' });
    await write('crm.towns.1', { name: 'Oulu' });
});
afterEach(() => { setThisNodeId(null as never); storage.close(); });

describe('a wide publishable row and a narrower one', () => {
    it('a narrower personal family that is not publishable is not offered', async () => {
        expect(await offered([row('crm.*', { publishable: true }), row('crm.people.*', { personalData: 'yes' })])).toEqual({ names: ['Oulu'] });
        // The order of the rows says nothing, and a regulated domain says personal too.
        expect(await offered([row('crm.people.<id>', { domains: ['health'] }), row('crm', { publishable: true })])).toEqual({ names: ['Oulu'] });
        expect(await offered([row('crm.*', { publishable: true }), row('crm.people.*', { personalData: 'yes' })], 'crm.people')).toBe('NOT_PUBLISHABLE');
    });

    it('a narrower family its maker marked not publishable is not offered either', async () => {
        expect(await offered([row('crm.*', { publishable: true }), row('crm.people.*', { publishable: false })])).toEqual({ names: ['Oulu'] });
    });

    it('a narrower family that is publishable and personal is offered, and left out unless it is named', async () => {
        expect(await offered([row('crm.*', { publishable: true }), row('crm.people.*', { personalData: 'yes', publishable: true })])).toBe('NO_COLUMNS');
    });

    it('a still narrower row that says nothing takes no mark away', async () => {
        const silent = row('crm.people.1', { personalData: 'unstated', domains: undefined });
        expect(await offered([row('crm.*', { publishable: true }), row('crm.people.*', { personalData: 'yes' }), silent])).toEqual({ names: ['Oulu'] });
        expect(await offered([row('crm.*', { publishable: true }), row('crm.people.*', { publishable: false }), silent])).toEqual({ names: ['Oulu'] });
        // Offered by its own mark, and still personal: left out unless it is named.
        expect(await offered([row('crm.*', { personalData: 'yes' }), row('crm.people.*', { publishable: true, personalData: 'unstated', domains: undefined })])).toBe('NO_COLUMNS');
    });

    it('two rows for the same family: one that says personal is enough', async () => {
        expect(await offered([row('crm.*', { publishable: true }), row('crm.*', { personalData: 'yes' })])).toBe('NO_COLUMNS');
    });
});

describe('what is offered as before', () => {
    it('a wide row alone, and a narrower one that says nothing of either', async () => {
        expect(await offered([row('crm.*', { publishable: true })])).toEqual({ names: ['bob', 'Oulu'] });
        expect(await offered([row('crm.*', { publishable: true }), row('crm.people.*', {})])).toEqual({ names: ['bob', 'Oulu'] });
    });

    it('a narrower publishable family under a wide personal one that is not', async () => {
        expect(await offered([row('crm.*', { personalData: 'yes' }), row('crm.towns.*', { publishable: true })])).toEqual({ names: ['Oulu'] });
    });

    it('a personal family beside the publishable one', async () => {
        expect(await offered([row('crm.towns.*', { publishable: true }), row('crm.people.*', { personalData: 'yes' })])).toEqual({ names: ['Oulu'] });
    });
});

describe('the closest rows of a key', () => {
    const closest = (rows: string[], key: string) => closestRows(rows.map(what => ({ what })), key).map(r => r.what);
    it('are the ones no other row of the key names more closely', () => {
        expect(closest(['crm.*', 'crm.people.*', 'crm.people.1'], 'crm.people.1')).toEqual(['crm.people.1']);
        expect(closest(['crm', 'crm.people', 'crm.<kind>'], 'crm.people.1')).toEqual(['crm.people']);
        expect(closest(['crm.*', 'crm.towns.*'], 'crm.people.1')).toEqual(['crm.*']);
        expect(closest(['crm.*', 'crm.* (all of it)'], 'crm.people.1')).toEqual(['crm.*', 'crm.* (all of it)']);
        expect(closest(['news.*'], 'crm.people.1')).toEqual([]);
    });
    it('two families that only cross each other both count', () => {
        expect(closest(['crm.*.1', 'crm.people.*'], 'crm.people.1')).toEqual(['crm.*.1', 'crm.people.*']);
    });
});
