/**
 * @file test/unit/prover-memory-personal-silence.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A closer row of a data map that says nothing of personal data (`unstated`) does not take away
 *   the mark of a wider row that says yes (docs/specs/datamap.md: silence is not a considered "no", and the
 *   closer row decides when it says something). A history over the memory record asks the owner then too.
 * @usage AIMEAT_VITEST_NO_LOCK=1 node node_modules/vitest/vitest.mjs run test/unit/prover-memory-personal-silence.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-29 — Initial (change-prover, security review portion 90, A-5).
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import { loadConfig } from '../../src/config.js';
import { setThisNodeId } from '../../src/utils/gaii.js';
import { callerFromAuth } from '../../src/services/caller-context.js';
import { defineProduct, type DataProductCtx } from '../../src/services/dataproduct/service.js';
import { appDataMapKey, DATA_MAP_SPEC } from '../../src/services/data-map-record/data-map-types.js';

const NODE = 'silence-test';
const ALICE = `alice@${NODE}`;
const config = { ...loadConfig().config, nodeId: NODE, baseUrl: 'http://localhost:1' };
let storage: SqliteStorage;

const write = (key: string, value: unknown) => storage.setMemory({
    key, ownerGaii: ALICE, value, visibility: 'private', tags: key.endsWith('.datamap') ? ['datamap'] : [], ttlHours: null, version: 1,
    createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(), lastAccessedAt: new Date().toISOString(),
} as never);
const family = (what: string, personalData: unknown) => ({
    what, holds: 'x', kind: 'register', usedFor: 'shown-as-a-list', where: 'owner-memory-private', owner: 'person', readers: 'owner-only',
    writers: ['the-app-for-the-person'], shape: 'one-per-thing', keptFor: 'until-deleted', lossRisk: 'only-copy', personalData, why: 't',
});
const maps = (...held: unknown[]) => write(appDataMapKey('crm'), {
    spec: DATA_MAP_SPEC, what: 'a', usedFor: 'b', form: 'one-person', arrangement: 'c', machinery: [], leaves: [], elsewhere: [], held,
});
const owner = (): DataProductCtx => ({
    deps: { storage, config }, caller: callerFromAuth({ owner: 'alice', sub: 'alice', roles: ['owner'], scopes: [] } as never, NODE, storage),
});
const history = () => defineProduct(owner(), 'second', { sources: [{ kind: 'memory', key: 'crm.people.1' }], history: {} });

beforeEach(async () => {
    setThisNodeId(NODE);
    storage = new SqliteStorage(':memory:');
    await write('crm.people.1', { email: 'bob@example.com' });
});
afterEach(() => { setThisNodeId(null as never); storage.close(); });

describe('a history over a memory record that a wide row marks personal', () => {
    it('asks the owner when the wide row stands alone', async () => {
        await maps(family('crm.*', 'yes'));
        expect(await history()).toMatchObject({ ok: false, code: 'HISTORY_PERSONAL_DATA' });
    });
    it('asks the owner when a closer row says nothing of personal data', async () => {
        await maps(family('crm.*', 'yes'), family('crm.people.*', 'unstated'));
        expect(await history()).toMatchObject({ ok: false, code: 'HISTORY_PERSONAL_DATA' });
    });
    it('asks the owner when the row spells its yes as true (data-map-record/map-read.ts personalMarkOf)', async () => {
        await maps(family('crm.*', true));
        expect(await history()).toMatchObject({ ok: false, code: 'HISTORY_PERSONAL_DATA' });
    });
    it('does not ask when the closer row says no', async () => {
        await maps(family('crm.*', 'yes'), family('crm.people.*', 'no'));
        expect(await history()).toMatchObject({ ok: true });
    });
});
